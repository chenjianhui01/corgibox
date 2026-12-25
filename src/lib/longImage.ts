import { t } from "./i18n";
// Only full-width strips are rasterized. PNG scanlines share one zlib stream across IDAT chunks.
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let v = index;
  for (let bit = 0; bit < 8; bit++)
    v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
  return v;
});

function chunk(name: string, bytes: Uint8Array) {
  const result = new Uint8Array(bytes.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, bytes.length);
  for (let i = 0; i < 4; i++) result[i + 4] = name.charCodeAt(i);
  result.set(bytes, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < result.length - 4; i++) {
    crc = crcTable[(crc ^ result[i]) & 255] ^ (crc >>> 8);
  }
  view.setUint32(result.length - 4, crc ^ 0xffffffff);
  return result;
}

export async function exportStrips(
  width: number,
  height: number,
  read: (top: number, rows: number) => Uint8ClampedArray,
  write: (part: Uint8Array) => Promise<void>,
) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6], 8); // 8-bit RGBA
  // 固定大小输出缓冲，等待上一块写入后才复用，避免保留完整 PNG。
  const buffer = new Uint8Array(512 * 1024);
  let used = 0;
  const append = async (bytes: Uint8Array) => {
    for (let offset = 0; offset < bytes.length; ) {
      const size = Math.min(bytes.length - offset, buffer.length - used);
      buffer.set(bytes.subarray(offset, offset + size), used);
      used += size;
      offset += size;
      if (used === buffer.length) {
        await write(buffer);
        used = 0;
      }
    }
  };
  await append(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
  await append(chunk("IHDR", header));
  const stride = width * 4;
  const block = Math.max(1, Math.min(512, Math.floor(4194304 / stride)));
  let y = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (y === height) {
        controller.close();
        return;
      }
      const rows = Math.min(height - y, block);
      const data = read(y, rows);
      if (data.length !== rows * stride)
        throw new Error(t("分块图像尺寸不匹配"));
      const filtered = new Uint8Array(rows * (stride + 1));
      for (let row = 0; row < rows; row++) {
        // Filter 0. Reset at each row, including the first row after a strip boundary.
        filtered.set(
          data.subarray(row * stride, (row + 1) * stride),
          row * (stride + 1) + 1,
        );
      }
      controller.enqueue(filtered);
      y += rows;
    },
  });
  await source.pipeThrough(new CompressionStream("deflate")).pipeTo(
    new WritableStream({
      write(bytes) {
        return append(chunk("IDAT", bytes));
      },
    }),
  );
  await append(chunk("IEND", new Uint8Array()));
  if (used) await write(buffer.subarray(0, used));
}

export function visibleRows(
  width: number,
  height: number,
  scrollTop: number,
  viewHeight: number,
  scale: number,
) {
  const top = Math.min(
    height - 1,
    Math.max(0, Math.floor((scrollTop * scale) / 512) * 512 - 512),
  );
  const end = Math.min(height, top + Math.ceil(viewHeight * scale) + 1536);
  return { top, rows: Math.max(1, end - top), width };
}
