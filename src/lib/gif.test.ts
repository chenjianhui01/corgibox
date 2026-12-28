import { expect, it } from "vitest";
import { gifFrames } from "./gif";
const bytes = Uint8Array.from(
  atob("R0lGODlhAQABAIAAAAAAAP///yH5BAQKAAAALAAAAAABAAEAAAICRAEAOw=="),
  (c) => c.charCodeAt(0),
);
const source = {
  id: "tiny",
  width: 1,
  height: 1,
  duration: 100,
  fps: 10,
  bytes: bytes.length,
};
const split = (data: Uint8Array) =>
  gifFrames(source, async (offset) => data.slice(offset, offset + 3).buffer);
it("跨分块解析控制块、调色板和帧延时", async () => {
  const frames = split(bytes);
  const first = await frames.next();
  expect(first.value).toMatchObject({ x: 0, y: 0, delay: 100 });
  expect((await frames.next()).done).toBe(true);
});
it("拒绝截断帧和不支持的处置方式，交由原生预览", async () => {
  await expect(split(bytes.slice(0, -3)).next()).rejects.toThrow("Incomplete");
  const unsupported = bytes.slice();
  unsupported[22] = 8;
  await expect(split(unsupported).next()).rejects.toThrow("Unsupported");
});
