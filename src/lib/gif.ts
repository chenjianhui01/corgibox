export const gifAutoplayLimit = 10 * 1024 * 1024;
export type GifMeta = { duration: number; fps: number; bytes: number };
export function formatGifSize(bytes: number) {
  return bytes >= 1048576
    ? (bytes / 1048576).toFixed(1) + " MB"
    : Math.ceil(bytes / 1024) + " KB";
}

export interface GifSource extends GifMeta {
  id: string;
  width: number;
  height: number;
  temporary?: boolean;
}
const word = (data: Uint8Array, i: number) => data[i] | (data[i + 1] << 8);
const tableSize = (packed: number) =>
  packed & 128 ? 3 * (2 << (packed & 7)) : 0;
// The recorder writes an opaque first image followed by transparent Keep
// rectangles. Send each compressed rectangle to WebKit as a single image.
// LZW stays in the system decoder. Other disposal modes use native playback.
export async function* gifFrames(
  source: GifSource,
  read: (offset: number) => Promise<ArrayBuffer>,
) {
  let data: Uint8Array = new Uint8Array(),
    at = 0,
    offset = 0;
  async function fill(count: number) {
    if (count > 4 * 1024 * 1024) throw Error("GIF block too large");
    while (data.length - at < count) {
      const more = new Uint8Array(await read(offset));
      if (!more.length) throw Error("Incomplete GIF");
      offset += more.length;
      const next = new Uint8Array(data.length - at + more.length);
      next.set(data.subarray(at));
      next.set(more, data.length - at);
      data = next;
      at = 0;
    }
  }
  await fill(13);
  const headSize = 13 + tableSize(data[10]);
  await fill(headSize);
  const header = data.slice(0, headSize);
  at = headSize;
  if (
    String.fromCharCode(...header.slice(0, 3)) !== "GIF" ||
    word(header, 6) !== source.width ||
    word(header, 8) !== source.height ||
    source.width > 1280 ||
    source.height > 1280
  )
    throw Error("Invalid GIF dimensions");
  let control = new Uint8Array(0),
    frames = 0;
  for (;;) {
    await fill(1);
    if (data[at] === 59) return;
    const ext = data[at] === 33;
    if (!ext && data[at] !== 44) throw Error("Invalid GIF block");
    await fill(ext ? 2 : 10);
    let size = ext ? 2 : 11 + tableSize(data[at + 9]);
    for (;;) {
      if (data.length - at <= size) await fill(size + 1);
      const len = data[at + size++];
      if (!len) break;
      size += len;
    }
    const block = data.slice(at, at + size);
    at += size;
    if (ext) {
      if (block[1] === 249) control = block;
      continue;
    }
    const x = word(block, 1),
      y = word(block, 3),
      w = word(block, 5),
      h = word(block, 7);
    if (
      ++frames > 600 ||
      !w ||
      !h ||
      x + w > source.width ||
      y + h > source.height ||
      control.length !== 8 ||
      ((control[3] >> 2) & 7) > 1
    )
      throw Error("Unsupported GIF frame");
    const local = header.slice();
    local.set(block.subarray(5, 9), 6);
    block.fill(0, 1, 5);
    yield {
      x,
      y,
      delay: Math.max(10, word(control, 4) * 10),
      blob: new Blob([local, control, block, new Uint8Array([59])], {
        type: "image/gif",
      }),
    };
    control = new Uint8Array(0);
  }
}
