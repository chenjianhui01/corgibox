export type Point = { x: number; y: number };
export type Selection = Point & { width: number; height: number };
export const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Handle = (typeof handles)[number];
type Bounds = { logicalWidth: number; logicalHeight: number };
export type Drag = {
  pointerId: number;
  start: Point;
  original: Selection | null;
  mode: Handle | "move" | "draw";
};

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

export function moveSelection(
  rect: Selection,
  dx: number,
  dy: number,
  bounds: Bounds,
) {
  return {
    ...rect,
    x: clamp(rect.x + dx, 0, bounds.logicalWidth - rect.width),
    y: clamp(rect.y + dy, 0, bounds.logicalHeight - rect.height),
  };
}

export function dragSelection(
  drag: Drag,
  point: Point,
  bounds: Bounds,
): Selection {
  const { start, original, mode } = drag;
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  if (!original || mode === "draw") {
    return {
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      width: Math.abs(dx),
      height: Math.abs(dy),
    };
  }
  if (mode === "move") return moveSelection(original, dx, dy, bounds);

  // 固定对边，避免在最小选区处拖过对边导致控制点翻转。
  let { x, y } = original;
  let right = x + original.width;
  let bottom = y + original.height;
  const minWidth = Math.min(5, original.width);
  const minHeight = Math.min(5, original.height);
  if (mode.includes("w")) x = clamp(x + dx, 0, right - minWidth);
  if (mode.includes("e"))
    right = clamp(right + dx, x + minWidth, bounds.logicalWidth);
  if (mode.includes("n")) y = clamp(y + dy, 0, bottom - minHeight);
  if (mode.includes("s"))
    bottom = clamp(bottom + dy, y + minHeight, bounds.logicalHeight);
  return { x, y, width: right - x, height: bottom - y };
}

// 窗口列表保留系统的前后顺序。右、下边界属于相邻窗口。
export function windowAt<T extends Selection>(windows: T[], point: Point) {
  return windows.find(
    (item) =>
      point.x >= item.x &&
      point.x < item.x + item.width &&
      point.y >= item.y &&
      point.y < item.y + item.height,
  );
}

export function imagePixel(
  point: Point,
  bounds: Bounds,
  width: number,
  height: number,
): Point {
  return {
    x: clamp(Math.floor((point.x * width) / bounds.logicalWidth), 0, width - 1),
    y: clamp(
      Math.floor((point.y * height) / bounds.logicalHeight),
      0,
      height - 1,
    ),
  };
}
