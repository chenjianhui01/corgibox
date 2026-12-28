import { describe, expect, it } from "vitest";
import {
  dragSelection,
  gifArea,
  validGifArea,
  handles,
  moveSelection,
  imagePixel,
  windowAt,
} from "./captureSelection";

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

describe("辅助框选", () => {
  it("重叠区域优先选择最上层窗口，公共边界只命中一个窗口", () => {
    const top = { x: 40, y: 60, width: 60, height: 80 };
    const bottom = { x: 0, y: 0, width: 180, height: 140 };
    expect(windowAt([top, bottom], { x: 40, y: 60 })).toBe(top);
    expect(windowAt([top, bottom], { x: 100, y: 60 })).toBe(bottom);
    expect(windowAt([top, bottom], { x: 40, y: 140 })).toBeUndefined();
  });

  it("根据原图像素和逻辑尺寸分别换算两轴，边缘限制到最后一个像素", () => {
    expect(imagePixel({ x: 10.5, y: 20.5 }, bounds, 1600, 1000)).toEqual({
      x: 21,
      y: 41,
    });
    expect(imagePixel({ x: 400, y: 250 }, bounds, 1200, 900)).toEqual({
      x: 600,
      y: 450,
    });
    expect(imagePixel({ x: 800, y: -2 }, bounds, 1600, 1000)).toEqual({
      x: 1599,
      y: 0,
    });
  });
});

it("GIF 固定比例向左上拖动时对角锚点不移动", () => {
  const result = gifArea(original, bounds, "16:9", {
    start: { x: 50, y: 40 },
    original,
    mode: "nw",
    pointerId: 1,
  });
  expect(result.width / result.height).toBeCloseTo(16 / 9);
  expect(result.x + result.width).toBe(150);
  expect(result.y + result.height).toBe(120);
});
it("GIF 上次选区随屏幕边界校验", () => {
  expect(validGifArea(JSON.stringify(original), bounds)).toEqual(original);
  expect(
    validGifArea(JSON.stringify({ ...original, x: 799 }), bounds),
  ).toBeNull();
  expect(validGifArea("{", bounds)).toBeNull();
});
