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

// Keep the opposite handle anchored when a constrained GIF area is resized.
export function gifArea(
  rect: Selection,
  bounds: Bounds,
  ratio: string,
  drag?: Drag,
  fixed?: { width: number; height: number },
): Selection {
  if (ratio === "free" || drag?.mode === "move") return rect;
  const [a, b] = ratio.split(":").map(Number);
  const factor = fixed ? fixed.width / fixed.height : a / b;
  if (!Number.isFinite(factor) || factor <= 0) return rect;
  const original = drag?.original;
  const west =
    drag?.mode === "draw" ? rect.x < drag.start.x : drag?.mode.includes("w");
  const north =
    drag?.mode === "draw" ? rect.y < drag.start.y : drag?.mode.includes("n");
  const ox =
    drag?.mode === "draw"
      ? drag.start.x
      : original
        ? west
          ? original.x + original.width
          : original.x
        : 0;
  const oy =
    drag?.mode === "draw"
      ? drag.start.y
      : original
        ? north
          ? original.y + original.height
          : original.y
        : 0;
  const maxWidth = west ? ox : bounds.logicalWidth - ox;
  const maxHeight = north ? oy : bounds.logicalHeight - oy;
  const desired =
    drag?.mode === "n" || drag?.mode === "s"
      ? rect.height * factor
      : rect.width;
  const w = Math.min(fixed?.width ?? desired, maxWidth, maxHeight * factor),
    h = w / factor;
  if (w <= 4 || h <= 4) return drag?.original ?? rect;
  return moveSelection(
    {
      x: drag ? (west ? ox - w : ox) : rect.x + (rect.width - w) / 2,
      y: drag ? (north ? oy - h : oy) : rect.y + (rect.height - h) / 2,
      width: w,
      height: h,
    },
    0,
    0,
    bounds,
  );
}

export function validGifArea(
  raw: string | null,
  size: Bounds,
): Selection | null {
  try {
    const box = JSON.parse(raw ?? "null");
    if (
      box &&
      [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
      box.width > 4 &&
      box.height > 4 &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= size.logicalWidth &&
      box.y + box.height <= size.logicalHeight
    )
      return box;
  } catch {}
  return null;
}
