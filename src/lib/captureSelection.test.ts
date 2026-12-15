import { describe, expect, it } from "vitest";
import { dragSelection, handles, moveSelection } from "./captureSelection";

const bounds = { logicalWidth: 800, logicalHeight: 500 };
const original = { x: 50, y: 40, width: 100, height: 80 };

describe("选区几何", () => {
  it.each(handles)("拖动 %s 只改变对应边", (mode) => {
    const rect = dragSelection(
      { start: { x: 50, y: 40 }, mode, original, pointerId: 1 },
      { x: 60, y: 60 },
      bounds,
    );
    expect(rect.x).toBe(mode.includes("w") ? 60 : 50);
    expect(rect.y).toBe(mode.includes("n") ? 60 : 40);
    expect(rect.x + rect.width).toBe(mode.includes("e") ? 160 : 150);
    expect(rect.y + rect.height).toBe(mode.includes("s") ? 140 : 120);
  });

  it("移动和缩放不越界，拖过对边时保留最小尺寸", () => {
    expect(moveSelection(original, 1000, -200, bounds)).toEqual({
      ...original,
      x: 700,
      y: 0,
    });
    const drag = { start: { x: 50, y: 40 }, original, pointerId: 1 };
    expect(
      dragSelection({ ...drag, mode: "nw" }, { x: 200, y: 200 }, bounds),
    ).toEqual({ x: 145, y: 115, width: 5, height: 5 });
    expect(
      dragSelection({ ...drag, mode: "se" }, { x: 800, y: 500 }, bounds),
    ).toEqual({ ...original, width: 750, height: 460 });
  });
});
