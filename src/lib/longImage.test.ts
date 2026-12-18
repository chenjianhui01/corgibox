// @vitest-environment node
import { expect, it } from "vitest";
import { exportStrips, visibleRows } from "./longImage";

it("长图视口覆盖当前区域并限制上方预载", () => {
  const { top, rows } = visibleRows(2000, 20000, 4000, 500, 2);
  expect(top).toBeLessThanOrEqual(8000);
  expect(top + rows).toBeGreaterThanOrEqual(9000);
  expect(rows).toBeLessThan(3000);
  const bottom = visibleRows(2000, 20000, 9700, 500, 2);
  expect(bottom.top + bottom.rows).toBe(20000);
});

it("多段 PNG 在跨块遮挡边界保留完整 RGBA", async () => {
  const rowsRead: number[] = [];
  const output: Uint8Array<ArrayBuffer>[] = [];
  await exportStrips(
    5,
    1100,
    (top, count) => {
      rowsRead.push(top);
      const data = new Uint8ClampedArray(5 * 4 * count).fill(255);
      for (let i = 0; i < count; i++) {
        if (top + i >= 510 && top + i < 515) data.fill(0, i * 20, i * 20 + 3);
      }
      return data;
    },
    async (part) => {
      output.push(part.slice());
    },
  );
  const bytes = new Uint8Array(await new Blob(output).arrayBuffer());
  expect(rowsRead).toEqual([0, 512, 1024]);
  const chunks: BlobPart[] = [];
  for (let offset = 8; offset < bytes.length; ) {
    const n = new DataView(bytes.buffer).getUint32(offset);
    const type = new TextDecoder().decode(
      bytes.subarray(offset + 4, offset + 8),
    );
    if (type === "IDAT") chunks.push(bytes.slice(offset + 8, offset + 8 + n));
    offset += n + 12;
  }
  const stream = new Blob(chunks)
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  expect(raw.length).toBe(21 * 1100);
  for (let y = 509; y <= 515; y++) {
    expect([...raw.slice(y * 21 + 1, y * 21 + 5)]).toEqual(
      y >= 510 && y < 515 ? [0, 0, 0, 255] : [255, 255, 255, 255],
    );
  }
});

it("逐块等待写入，单块不超过 512 KiB，写入失败时停止导出", async () => {
  let seed = 1;
  const read = (_: number, rows: number) => {
    const block = new Uint8ClampedArray(512 * 4 * rows);
    for (let i = 0; i < block.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      block[i] = seed >>> 24;
    }
    return block;
  };
  const sizes: number[] = [];
  let busy = false;
  await exportStrips(512, 650, read, async (part) => {
    expect(busy).toBe(false);
    busy = true;
    await Promise.resolve();
    sizes.push(part.byteLength);
    busy = false;
  });
  expect(sizes.length).toBeGreaterThanOrEqual(3);
  expect(Math.max(...sizes)).toBe(512 * 1024);
  let writes = 0;
  await expect(
    exportStrips(512, 650, read, async () => {
      writes++;
      throw new Error("磁盘写入失败");
    }),
  ).rejects.toThrow("磁盘写入失败");
  expect(writes).toBe(1);
});
