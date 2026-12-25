import { t } from "../lib/i18n";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { exportStrips, visibleRows } from "../lib/longImage";
import { toolStatus } from "./AnnotationTools";
import type { EditorTool, AnnotationPoint, AnnotationShape } from "../types";

export interface AnnotationCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnnotationCanvasSource {
  id: string;
  imageSource: string;
  imageWidth: number;
  imageHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  crop?: AnnotationCrop;
  initialShapes?: AnnotationShape[];
}

export interface AnnotationCanvasHandle {
  deleteSelected(): void;
  exportPng(write?: (part: Uint8Array) => Promise<void>): Promise<Uint8Array>;
  getShapes(): AnnotationShape[];
  redo(): void;
  undo(): void;
}

interface AnnotationCanvasProps {
  source: AnnotationCanvasSource | null;
  tool: EditorTool;
  active?: boolean;
  color: string;
  lineWidth: number;
  fontSize: number;
  onHistoryChange?: (undoDepth: number, redoDepth: number) => void;
  onLoadError?: (message: string) => void;
  onMoveRequest?: () => void;
  onBlankDoubleClick?: () => void;
  onReady?: () => void;
  onSelectionChange?: (selected: boolean) => void;
  onShapesChange?: (shapes: AnnotationShape[]) => void;
  onStatus?: (status: string) => void;
}

const MIN_FONT_SIZE = 12;
const DEFAULT_FONT_SIZE = 32;
const HISTORY_LIMIT = 50;
const TEXT_INPUT_WIDTH = 200;
const TEXT_INPUT_CONTENT_OFFSET_X = 9;
const TEXT_INPUT_CONTENT_OFFSET_Y = 7;

type Bounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

type TextDraft = {
  point: AnnotationPoint;
  left: number;
  top: number;
  displayFontSize: number;
  value: string;
  editingIndex: number | null;
};

type MoveState = {
  index: number;
  start: AnnotationPoint;
  originalShapes: AnnotationShape[];
};

function canvasPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error(t("无法生成当前图片")));
        return;
      }
      void blob
        .arrayBuffer()
        .then((buffer) => resolve(new Uint8Array(buffer)))
        .catch(reject);
    }, "image/png");
  });
}

function drawArrow(
  context: CanvasRenderingContext2D,
  start: AnnotationPoint,
  end: AnnotationPoint,
  lineWidth: number,
) {
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const head = Math.max(12, lineWidth * 4);
  context.beginPath();
  context.moveTo(start.x, start.y);
  context.lineTo(end.x, end.y);
  context.lineTo(
    end.x - head * Math.cos(angle - Math.PI / 6),
    end.y - head * Math.sin(angle - Math.PI / 6),
  );
  context.moveTo(end.x, end.y);
  context.lineTo(
    end.x - head * Math.cos(angle + Math.PI / 6),
    end.y - head * Math.sin(angle + Math.PI / 6),
  );
  context.stroke();
}

function mosaicBrushWidth(lineWidth: number) {
  return Math.max(28, Math.round(lineWidth * 6));
}

function createMosaicSource(
  image: CanvasImageSource,
  width: number,
  height: number,
) {
  const blockSize = Math.min(
    40,
    Math.max(14, Math.round(Math.min(width, height) / 80)),
  );
  const reduced = document.createElement("canvas");
  reduced.width = Math.max(1, Math.ceil(width / blockSize));
  reduced.height = Math.max(1, Math.ceil(height / blockSize));
  const reducedContext = reduced.getContext("2d");
  if (!reducedContext) {
    return null;
  }
  reducedContext.drawImage(
    image,
    0,
    0,
    width,
    height,
    0,
    0,
    reduced.width,
    reduced.height,
  );

  if (image instanceof HTMLImageElement) return reduced;
  const pixelated = document.createElement("canvas");
  pixelated.width = width;
  pixelated.height = height;
  const context = pixelated.getContext("2d");
  if (!context) {
    return null;
  }
  context.imageSmoothingEnabled = false;
  context.drawImage(
    reduced,
    0,
    0,
    reduced.width,
    reduced.height,
    0,
    0,
    width,
    height,
  );
  return pixelated;
}

function drawMosaicShape(
  context: CanvasRenderingContext2D,
  shape: AnnotationShape,
  mosaicSource: HTMLCanvasElement,
  fullSize?: { width: number; height: number },
) {
  const first = shape.points[0];
  if (!first) {
    return;
  }
  const pattern = context.createPattern(mosaicSource, "no-repeat");
  if (!pattern) {
    return;
  }

  const brushWidth = mosaicBrushWidth(shape.lineWidth);
  const hasMovement = shape.points.some(
    (point) =>
      Math.abs(point.x - first.x) > 0.5 || Math.abs(point.y - first.y) > 0.5,
  );
  context.save();
  if (fullSize) {
    pattern.setTransform(
      new DOMMatrix().scale(
        fullSize.width / mosaicSource.width,
        fullSize.height / mosaicSource.height,
      ),
    );
    context.imageSmoothingEnabled = false;
  }
  context.strokeStyle = pattern;
  context.fillStyle = pattern;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = brushWidth;
  if (hasMovement) {
    const path = new Path2D();
    path.moveTo(first.x, first.y);
    shape.points.slice(1).forEach((point) => path.lineTo(point.x, point.y));
    context.stroke(path);
  } else {
    context.beginPath();
    context.arc(first.x, first.y, brushWidth / 2, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
}

function markerRadius(shape: AnnotationShape) {
  return 12 + shape.lineWidth * 2.5;
}

function highlightWidth(shape: AnnotationShape) {
  return Math.max(12, shape.lineWidth * 5);
}

// 序号跟随图中顺序。实色遮挡始终在最上层，后画的马赛克不能重新带出底图。
function orderedShapes(shapes: AnnotationShape[]) {
  let number = 0;
  const ordinary: AnnotationShape[] = [];
  const masks: AnnotationShape[] = [];
  for (const shape of shapes) {
    if (shape.tool === "redact") masks.push(shape);
    else if (shape.tool === "number")
      ordinary.push({ ...shape, text: String(++number) });
    else ordinary.push(shape);
  }
  return ordinary.concat(masks);
}

function drawMarker(
  context: CanvasRenderingContext2D,
  shape: AnnotationShape,
  point: AnnotationPoint,
) {
  const radius = markerRadius(shape);
  const rgb = parseInt(shape.color.slice(1), 16);
  const bright =
    (rgb >> 16) * 299 + ((rgb >> 8) & 255) * 587 + (rgb & 255) * 114 > 145000;
  context.save();
  context.beginPath();
  context.arc(point.x, point.y, radius, 0, Math.PI * 2);
  context.fill();
  context.lineWidth = Math.max(1, radius / 12);
  context.strokeStyle = bright ? "#0006" : "#fffd";
  context.stroke();
  context.fillStyle = bright ? "#15171b" : "#ffffff";
  context.font = `bold ${Math.round(radius * 1.24)}px -apple-system, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(shape.text ?? "", point.x, point.y, radius * 1.65);
  context.restore();
}

function drawShape(
  context: CanvasRenderingContext2D,
  shape: AnnotationShape,
  mosaicSource: HTMLCanvasElement | null,
  fullSize?: { width: number; height: number },
) {
  const first = shape.points[0];
  const last = shape.points[shape.points.length - 1];
  if (!first || !last) {
    return;
  }
  if (shape.tool === "mosaic") {
    if (mosaicSource) {
      drawMosaicShape(context, shape, mosaicSource, fullSize);
    }
    return;
  }

  context.strokeStyle = shape.color;
  context.fillStyle = shape.color;
  context.lineWidth = shape.lineWidth;
  context.lineCap = "round";
  context.lineJoin = "round";

  if (shape.tool === "rect") {
    context.strokeRect(first.x, first.y, last.x - first.x, last.y - first.y);
  } else if (shape.tool === "redact") {
    // 按像素向外取整，防止边缘抗锯齿透出底图。
    const x = Math.floor(Math.min(first.x, last.x));
    const y = Math.floor(Math.min(first.y, last.y));
    context.save();
    context.globalAlpha = 1;
    context.fillStyle = "#000000";
    context.fillRect(
      x,
      y,
      Math.ceil(Math.max(first.x, last.x)) - x,
      Math.ceil(Math.max(first.y, last.y)) - y,
    );
    context.restore();
  } else if (shape.tool === "number") {
    drawMarker(context, shape, first);
  } else if (shape.tool === "ellipse") {
    context.beginPath();
    context.ellipse(
      (first.x + last.x) / 2,
      (first.y + last.y) / 2,
      Math.abs(last.x - first.x) / 2,
      Math.abs(last.y - first.y) / 2,
      0,
      0,
      Math.PI * 2,
    );
    context.stroke();
  } else if (shape.tool === "arrow") {
    drawArrow(context, first, last, shape.lineWidth);
  } else if (
    shape.tool === "pen" ||
    shape.tool === "line" ||
    shape.tool === "highlight"
  ) {
    context.save();
    if (shape.tool === "highlight") {
      context.lineWidth = highlightWidth(shape);
      context.globalAlpha = 0.38;
    }
    context.beginPath();
    context.moveTo(first.x, first.y);
    shape.points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
    context.stroke();
    context.restore();
  } else if (shape.tool === "text" && shape.text) {
    context.font = `${shape.fontSize ?? DEFAULT_FONT_SIZE}px -apple-system, sans-serif`;
    context.textAlign = "left";
    context.textBaseline = "top";
    context.fillText(shape.text, first.x, first.y);
  }
}

function textWidth(text: string, fontSize: number) {
  return [...text].reduce((width, character) => {
    return width + fontSize * (/^[\u0000-\u00ff]$/.test(character) ? 0.62 : 1);
  }, 0);
}

function shapeBounds(shape: AnnotationShape): Bounds | null {
  const first = shape.points[0];
  if (!first) {
    return null;
  }
  if (shape.tool === "text") {
    const text = shape.text ?? "";
    return {
      left: first.x,
      top: first.y,
      right:
        first.x +
        Math.max(1, textWidth(text, shape.fontSize ?? DEFAULT_FONT_SIZE)),
      bottom: first.y + (shape.fontSize ?? DEFAULT_FONT_SIZE) * 1.25,
    };
  }
  let left = first.x;
  let top = first.y;
  let right = first.x;
  let bottom = first.y;
  shape.points.forEach((point) => {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  });
  const padding =
    shape.tool === "mosaic"
      ? mosaicBrushWidth(shape.lineWidth) / 2
      : shape.tool === "number"
        ? markerRadius(shape)
        : shape.tool === "highlight"
          ? highlightWidth(shape) / 2
          : shape.tool === "redact"
            ? 0
            : Math.max(4, shape.lineWidth / 2);
  return {
    left: left - padding,
    top: top - padding,
    right: right + padding,
    bottom: bottom + padding,
  };
}

function pointDistance(left: AnnotationPoint, right: AnnotationPoint) {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

function pointSegmentDistance(
  point: AnnotationPoint,
  start: AnnotationPoint,
  end: AnnotationPoint,
) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) {
    return pointDistance(point, start);
  }
  const time = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) /
        (dx * dx + dy * dy),
    ),
  );
  return pointDistance(point, {
    x: start.x + time * dx,
    y: start.y + time * dy,
  });
}

function hitTestShape(shape: AnnotationShape, point: AnnotationPoint) {
  const first = shape.points[0];
  const last = shape.points[shape.points.length - 1];
  if (!first || !last) {
    return false;
  }
  if (shape.tool === "text") {
    const bounds = shapeBounds(shape);
    if (!bounds) {
      return false;
    }
    const padding = 8;
    return (
      point.x >= bounds.left - padding &&
      point.x <= bounds.right + padding &&
      point.y >= bounds.top - padding &&
      point.y <= bounds.bottom + padding
    );
  }
  if (shape.tool === "number")
    return pointDistance(first, point) <= markerRadius(shape) + 3;
  if (shape.tool === "ellipse") {
    const pad = Math.max(4, shape.lineWidth / 2);
    const dx =
      (point.x - (first.x + last.x) / 2) /
      (Math.abs(last.x - first.x) / 2 + pad);
    const dy =
      (point.y - (first.y + last.y) / 2) /
      (Math.abs(last.y - first.y) / 2 + pad);
    return dx * dx + dy * dy <= 1;
  }
  if (shape.tool === "rect" || shape.tool === "redact") {
    const bounds = shapeBounds(shape);
    return Boolean(
      bounds &&
        point.x >= bounds.left &&
        point.x <= bounds.right &&
        point.y >= bounds.top &&
        point.y <= bounds.bottom,
    );
  }
  if (shape.tool === "arrow" || shape.tool === "line") {
    return (
      pointSegmentDistance(point, first, last) <=
      Math.max(9, shape.lineWidth * 2)
    );
  }
  const threshold =
    shape.tool === "mosaic"
      ? mosaicBrushWidth(shape.lineWidth) / 2 + 4
      : shape.tool === "highlight"
        ? highlightWidth(shape) / 2 + 4
        : Math.max(7, shape.lineWidth + 4);
  if (shape.points.length === 1) {
    return pointDistance(point, first) <= threshold;
  }
  return shape.points.some((start, index) => {
    const end = shape.points[index + 1];
    return end ? pointSegmentDistance(point, start, end) <= threshold : false;
  });
}

function topmostShapeIndex(shapes: AnnotationShape[], point: AnnotationPoint) {
  for (let index = shapes.length - 1; index >= 0; index -= 1) {
    if (hitTestShape(shapes[index], point)) {
      return index;
    }
  }
  return null;
}

function cloneShapes(shapes: AnnotationShape[]) {
  return shapes.map((shape) => ({
    ...shape,
    points: shape.points.map((point) => ({ ...point })),
  }));
}

function translateShape(shape: AnnotationShape, dx: number, dy: number) {
  return {
    ...shape,
    points: shape.points.map((point) => ({
      x: point.x + dx,
      y: point.y + dy,
    })),
  };
}

function drawSelection(
  context: CanvasRenderingContext2D,
  shape: AnnotationShape,
) {
  const bounds = shapeBounds(shape);
  if (!bounds) {
    return;
  }
  const padding = 6;
  context.save();
  context.strokeStyle = "#4da3ff";
  context.lineWidth = 1.5;
  context.setLineDash?.([6, 4]);
  context.strokeRect(
    bounds.left - padding,
    bounds.top - padding,
    bounds.right - bounds.left + padding * 2,
    bounds.bottom - bounds.top + padding * 2,
  );
  context.setLineDash?.([]);
  context.restore();
}

export const AnnotationCanvas = forwardRef<
  AnnotationCanvasHandle,
  AnnotationCanvasProps
>(function AnnotationCanvas(
  {
    source,
    tool,
    active = true,
    onBlankDoubleClick,
    color,
    lineWidth,
    fontSize,
    onHistoryChange,
    onLoadError,
    onMoveRequest,
    onReady,
    onSelectionChange,
    onShapesChange,
    onStatus,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gestureCanvas = useRef<HTMLCanvasElement>(null);
  const gestureFrame = useRef<number | null>(null);
  // 长图只保留一个解码源，画布大小跟随可见区域，所有标注仍使用原图坐标。
  const baseCanvas = useRef<HTMLCanvasElement | HTMLImageElement | null>(null);
  const rowOffset = useRef(0);
  const mosaicSource = useRef<HTMLCanvasElement | null>(null);
  const draft = useRef<AnnotationShape | null>(null);
  const moveState = useRef<MoveState | null>(null);
  const shapesRef = useRef<AnnotationShape[]>([]);
  const undoStackRef = useRef<AnnotationShape[][]>([]);
  const redoStackRef = useRef<AnnotationShape[][]>([]);
  const selectedIndexRef = useRef<number | null>(null);
  const suppressTextCommit = useRef(false);
  const activeRef = useRef(active);
  const toolRef = useRef(tool);
  const callbacksRef = useRef({
    onHistoryChange,
    onLoadError,
    onReady,
    onSelectionChange,
    onShapesChange,
    onStatus,
  });
  const textInputRef = useRef<HTMLInputElement>(null);
  const [renderVersion, setRenderVersion] = useState(0);
  const [, setSelectedIndex] = useState<number | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);

  useEffect(() => {
    toolRef.current = tool;
    if (tool !== "select") {
      moveState.current = null;
      selectedIndexRef.current = null;
      setSelectedIndex(null);
      callbacksRef.current.onSelectionChange?.(false);
    }
  }, [tool]);

  useEffect(() => {
    activeRef.current = active;
    if (!active) {
      if (moveState.current)
        shapesRef.current = moveState.current.originalShapes;
      draft.current = null;
      moveState.current = null;
      selectedIndexRef.current = null;
      setSelectedIndex(null);
      setTextDraft(null);
      callbacksRef.current.onSelectionChange?.(false);
      if (baseCanvas.current) redraw();
    }
  }, [active]);

  useEffect(() => {
    callbacksRef.current = {
      onHistoryChange,
      onLoadError,
      onReady,
      onSelectionChange,
      onShapesChange,
      onStatus,
    };
  }, [
    onHistoryChange,
    onLoadError,
    onReady,
    onSelectionChange,
    onShapesChange,
    onStatus,
  ]);

  const applyAnnotationState = (
    nextShapes: AnnotationShape[],
    nextUndo: AnnotationShape[][],
    nextRedo: AnnotationShape[][],
  ) => {
    shapesRef.current = orderedShapes(nextShapes);
    undoStackRef.current = nextUndo.slice(-HISTORY_LIMIT);
    redoStackRef.current = nextRedo.slice(-HISTORY_LIMIT);
    callbacksRef.current.onHistoryChange?.(
      undoStackRef.current.length,
      redoStackRef.current.length,
    );
    callbacksRef.current.onShapesChange?.(shapesRef.current);
    setRenderVersion((version) => version + 1);
  };

  const selectShape = useCallback((index: number | null) => {
    selectedIndexRef.current = index;
    setSelectedIndex(index);
    callbacksRef.current.onSelectionChange?.(index !== null);
  }, []);

  const commitChange = useCallback(
    (previous: AnnotationShape[], nextShapes: AnnotationShape[]) => {
      if (JSON.stringify(previous) === JSON.stringify(nextShapes)) {
        setRenderVersion((version) => version + 1);
        return;
      }
      applyAnnotationState(nextShapes, [...undoStackRef.current, previous], []);
    },
    [],
  );

  const commitAnnotations = (nextShapes: AnnotationShape[]) => {
    const previous = shapesRef.current;
    commitChange(previous, nextShapes);
  };

  const undo = () => {
    const previous = undoStackRef.current.at(-1);
    if (!previous) {
      return;
    }
    selectShape(null);
    applyAnnotationState(previous, undoStackRef.current.slice(0, -1), [
      ...redoStackRef.current,
      shapesRef.current,
    ]);
    callbacksRef.current.onStatus?.(t("已撤销上一步标注"));
  };

  const redo = () => {
    const next = redoStackRef.current.at(-1);
    if (!next) {
      return;
    }
    selectShape(null);
    applyAnnotationState(
      next,
      [...undoStackRef.current, shapesRef.current],
      redoStackRef.current.slice(0, -1),
    );
    callbacksRef.current.onStatus?.(t("已重做标注"));
  };

  const deleteSelected = useCallback(() => {
    const index = selectedIndexRef.current;
    if (index === null) {
      return;
    }
    const previous = shapesRef.current;
    const nextShapes = previous.filter((_, shapeIndex) => shapeIndex !== index);
    selectShape(null);
    commitChange(previous, nextShapes);
    callbacksRef.current.onStatus?.(t("已删除选中标注"));
  }, [commitChange, selectShape]);

  const paintShape = (
    context: CanvasRenderingContext2D,
    shape: AnnotationShape,
  ) => {
    const base = baseCanvas.current;
    if (!base) return;
    if (shape.tool === "mosaic" && !mosaicSource.current) {
      mosaicSource.current = createMosaicSource(base, base.width, base.height);
    }
    drawShape(
      context,
      shape,
      mosaicSource.current,
      base instanceof HTMLImageElement ? base : undefined,
    );
  };

  const paintMasks = (context: CanvasRenderingContext2D) => {
    const shapes = shapesRef.current;
    for (
      let i = shapes.length - 1;
      i >= 0 && shapes[i].tool === "redact";
      i--
    ) {
      paintShape(context, shapes[i]);
    }
  };

  const clearGesture = () => {
    if (gestureFrame.current !== null) {
      cancelAnimationFrame(gestureFrame.current);
      gestureFrame.current = null;
    }
    const layer = gestureCanvas.current;
    if (layer && !layer.hidden) layer.hidden = true;
  };

  const redraw = (
    currentDraft: AnnotationShape | null = draft.current,
    includeSelection = true,
    omitIndex: number | null = null,
  ) => {
    clearGesture();
    const canvas = canvasRef.current;
    const base = baseCanvas.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !base || !context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (rowOffset.current) {
      context.save();
      context.translate(0, -rowOffset.current);
    }
    context.drawImage(base, 0, 0);
    shapesRef.current.forEach((shape, index) => {
      if (index !== omitIndex) paintShape(context, shape);
    });
    if (currentDraft) {
      paintShape(context, currentDraft);
      if (currentDraft.tool !== "redact") paintMasks(context);
    }
    const selected = selectedIndexRef.current;
    if (includeSelection && selected !== null && shapesRef.current[selected]) {
      drawSelection(context, shapesRef.current[selected]);
    }
    if (rowOffset.current) context.restore();
  };

  // 大图绘制时固定已提交的底图，只在透明层绘制当前笔迹或移动对象。
  // 导出始终从原图和标注数组合成，避免将控制框或临时笔迹写入图片。
  const paintGesture = () => {
    const canvas = canvasRef.current;
    const layer = gestureCanvas.current;
    const moving = moveState.current;
    const shape = moving ? shapesRef.current[moving.index] : draft.current;
    if (
      !canvas ||
      !layer ||
      !shape ||
      canvas.width * canvas.height < 1024 * 1024
    ) {
      redraw();
      return;
    }
    if (layer.hidden) {
      if (layer.width !== canvas.width || layer.height !== canvas.height) {
        layer.width = canvas.width;
        layer.height = canvas.height;
      }
      if (moving) redraw(null, false, moving.index);
      layer.hidden = false;
    }
    const context = layer.getContext("2d");
    if (!context) {
      redraw();
      return;
    }
    context.clearRect(0, 0, layer.width, layer.height);
    if (rowOffset.current) {
      context.save();
      context.translate(0, -rowOffset.current);
    }
    paintShape(context, shape);
    if (shape.tool !== "redact") paintMasks(context);
    if (moving) drawSelection(context, shape);
    if (rowOffset.current) context.restore();
  };

  const scheduleGesture = () => {
    if (gestureFrame.current !== null) return;
    gestureFrame.current = requestAnimationFrame(() => {
      gestureFrame.current = null;
      paintGesture();
    });
  };

  useEffect(() => {
    redraw();
    return clearGesture;
  }, [renderVersion, tool, active]);

  useEffect(() => {
    if (!source) {
      baseCanvas.current = null;
      mosaicSource.current = null;
      shapesRef.current = [];
      undoStackRef.current = [];
      redoStackRef.current = [];
      moveState.current = null;
      selectedIndexRef.current = null;
      setSelectedIndex(null);
      callbacksRef.current.onSelectionChange?.(false);
      onHistoryChange?.(0, 0);
      setTextDraft(null);
      return;
    }
    let disposed = false;
    const display = canvasRef.current;
    const gesture = gestureCanvas.current;
    let stopViewport: (() => void) | undefined;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.decoding = "async";
    image.onload = async () => {
      try {
        await image.decode();
      } catch {
        // WebKit may reject decode() for already-decoded images.
      }
      const canvas = canvasRef.current;
      if (disposed || !canvas) {
        return;
      }
      const scaleX = source.imageWidth / Math.max(source.logicalWidth, 1);
      const scaleY = source.imageHeight / Math.max(source.logicalHeight, 1);
      const crop = source.crop ?? {
        x: 0,
        y: 0,
        width: source.logicalWidth,
        height: source.logicalHeight,
      };
      const left = Math.max(0, Math.round(crop.x * scaleX));
      const top = Math.max(0, Math.round(crop.y * scaleY));
      const right = Math.min(
        source.imageWidth,
        Math.round((crop.x + crop.width) * scaleX),
      );
      const bottom = Math.min(
        source.imageHeight,
        Math.round((crop.y + crop.height) * scaleY),
      );
      const width = Math.max(1, right - left);
      const height = Math.max(1, bottom - top);
      canvas.width = width;
      const stage = canvas.parentElement;
      const scroller = stage?.closest<HTMLElement>(".editor-scroll-area");
      if (
        stage &&
        scroller &&
        !source.crop &&
        (width * height > 12_000_000 || height > 8192)
      ) {
        baseCanvas.current = image;
        scroller.scrollTop = 0;
        const updateViewport = () => {
          const scale = width / Math.max(1, stage.clientWidth);
          const { top, rows } = visibleRows(
            width,
            height,
            scroller.scrollTop,
            scroller.clientHeight,
            scale,
          );
          stage.style.height = height / scale + "px";
          const offset = top / scale + "px";
          if (gesture) gesture.style.top = offset;
          canvas.style.position = "absolute";
          canvas.style.top = offset;
          if (rowOffset.current === top && canvas.height === rows) return;
          rowOffset.current = top;
          canvas.height = rows;
          redraw();
        };
        const observer = new ResizeObserver(updateViewport);
        observer.observe(scroller);
        scroller.addEventListener("scroll", updateViewport, { passive: true });
        stopViewport = () => {
          observer.disconnect();
          scroller.removeEventListener("scroll", updateViewport);
          stage.style.height = canvas.style.position = canvas.style.top = "";
          if (gesture) gesture.style.top = "";
        };
        updateViewport();
      } else {
        const base = document.createElement("canvas");
        base.width = width;
        base.height = height;
        base
          .getContext("2d")
          ?.drawImage(image, left, top, width, height, 0, 0, width, height);
        canvas.height = height;
        baseCanvas.current = base;
      }
      mosaicSource.current = null;
      moveState.current = null;
      selectedIndexRef.current = null;
      setSelectedIndex(null);
      callbacksRef.current.onSelectionChange?.(false);
      draft.current = null;
      applyAnnotationState(source.initialShapes ?? [], [], []);
      callbacksRef.current.onStatus?.(toolStatus(toolRef.current));
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!disposed) callbacksRef.current.onReady?.();
        });
      });
    };
    image.onerror = () => {
      callbacksRef.current.onLoadError?.(t("截图加载失败"));
    };
    image.src = source.imageSource;
    return () => {
      disposed = true;
      image.onload = null;
      image.onerror = null;
      clearGesture();
      stopViewport?.();
      rowOffset.current = 0;
      if (gesture) gesture.width = gesture.height = 0;
      if (display) display.width = display.height = 0;
      const base = baseCanvas.current;
      if (base instanceof HTMLCanvasElement) base.width = base.height = 0;
      baseCanvas.current = null;
      mosaicSource.current = null;
      image.removeAttribute?.("src");
    };
  }, [
    source?.id,
    source?.imageSource,
    source?.imageWidth,
    source?.imageHeight,
    source?.logicalWidth,
    source?.logicalHeight,
    source?.crop?.x,
    source?.crop?.y,
    source?.crop?.width,
    source?.crop?.height,
  ]);

  useEffect(() => {
    if (textDraft) {
      requestAnimationFrame(() => textInputRef.current?.focus());
    }
  }, [textDraft]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLElement &&
        target.closest(
          "input, textarea, select, button, [contenteditable='true']",
        )
      ) {
        return;
      }
      if (
        (event.key === "Backspace" || event.key === "Delete") &&
        selectedIndexRef.current !== null
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        deleteSelected();
        return;
      }
      if (event.key === "Escape" && selectedIndexRef.current !== null) {
        event.preventDefault();
        event.stopImmediatePropagation();
        selectShape(null);
        redraw();
        callbacksRef.current.onStatus?.(toolStatus(toolRef.current));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, deleteSelected, selectShape]);

  useImperativeHandle(
    ref,
    () => ({
      deleteSelected,
      async exportPng(write) {
        if (draft.current || moveState.current)
          throw new Error(t("请先完成当前标注"));
        const base = baseCanvas.current;
        if (base instanceof HTMLImageElement) {
          const strip = document.createElement("canvas");
          strip.width = base.naturalWidth;
          const committed = shapesRef.current;
          try {
            if (!write) throw new Error(t("缺少长图输出目标"));
            await exportStrips(
              base.naturalWidth,
              base.naturalHeight,
              (top, rows) => {
                if (
                  base !== baseCanvas.current ||
                  committed !== shapesRef.current
                )
                  throw new Error(t("图片已变更"));
                strip.height = rows;
                const ctx = strip.getContext("2d", {
                  willReadFrequently: true,
                });
                if (!ctx) throw new Error(t("无法生成长图"));
                ctx.translate(0, -top);
                ctx.drawImage(base, 0, 0);
                for (const shape of committed) paintShape(ctx, shape);
                return ctx.getImageData(0, 0, strip.width, rows).data;
              },
              write,
            );
            return new Uint8Array();
          } finally {
            strip.width = strip.height = 0;
          }
        }
        redraw(null, false);
        const canvas = canvasRef.current;
        if (!canvas) {
          throw new Error(t("截图画布尚未准备完成"));
        }
        try {
          return await canvasPngBytes(canvas);
        } finally {
          redraw();
        }
      },
      getShapes() {
        return shapesRef.current;
      },
      redo,
      undo,
    }),
    [],
  );

  const pointFromEvent = (
    event: React.MouseEvent<HTMLCanvasElement>,
  ): AnnotationPoint => {
    const canvas = canvasRef.current!;
    const bounds = canvas.getBoundingClientRect();
    return {
      x:
        ((event.clientX - bounds.left) / Math.max(bounds.width, 1)) *
        canvas.width,
      y:
        rowOffset.current +
        ((event.clientY - bounds.top) / Math.max(bounds.height, 1)) *
          canvas.height,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active || event.button !== 0) {
      return;
    }
    if (tool === "move") {
      event.preventDefault();
      onMoveRequest?.();
      return;
    }
    event.currentTarget.focus();
    const point = pointFromEvent(event);
    if (tool === "select") {
      const index = topmostShapeIndex(shapesRef.current, point);
      selectShape(index);
      moveState.current = null;
      if (index === null) {
        redraw();
        onStatus?.(toolStatus(tool));
        return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      moveState.current = {
        index,
        start: point,
        originalShapes: cloneShapes(shapesRef.current),
      };
      paintGesture();
      onStatus?.(t("拖动可移动选中标注"));
      return;
    }
    if (tool === "number") {
      const marker = {
        tool,
        color,
        lineWidth,
        points: [point],
      } satisfies AnnotationShape;
      const radius = markerRadius(marker);
      const clamp = (n: number, size: number) =>
        size < 2 * radius
          ? size / 2
          : Math.max(radius, Math.min(size - radius, n));
      marker.points = [
        {
          x: clamp(point.x, event.currentTarget.width),
          y: clamp(
            point.y,
            baseCanvas.current?.height ?? event.currentTarget.height,
          ),
        },
      ];
      commitAnnotations([...shapesRef.current, marker]);
      return;
    }
    if (tool === "text") {
      const canvas = event.currentTarget;
      const stage = canvas.parentElement;
      if (!stage) {
        return;
      }
      const canvasBounds = canvas.getBoundingClientRect();
      const stageBounds = stage.getBoundingClientRect();
      const inputLeft = Math.max(
        0,
        Math.min(
          event.clientX - stageBounds.left - TEXT_INPUT_CONTENT_OFFSET_X,
          Math.max(0, stageBounds.width - TEXT_INPUT_WIDTH),
        ),
      );
      const inputTop = Math.max(
        0,
        Math.min(
          event.clientY - stageBounds.top - TEXT_INPUT_CONTENT_OFFSET_Y,
          Math.max(0, stageBounds.height - 40),
        ),
      );
      const contentClientX =
        stageBounds.left + inputLeft + TEXT_INPUT_CONTENT_OFFSET_X;
      const contentClientY =
        stageBounds.top + inputTop + TEXT_INPUT_CONTENT_OFFSET_Y;
      const textPoint = {
        x: Math.min(
          canvas.width,
          Math.max(
            0,
            ((contentClientX - canvasBounds.left) /
              Math.max(canvasBounds.width, 1)) *
              canvas.width,
          ),
        ),
        y: Math.min(
          baseCanvas.current?.height ?? canvas.height,
          Math.max(
            0,
            rowOffset.current +
              ((contentClientY - canvasBounds.top) /
                Math.max(canvasBounds.height, 1)) *
                canvas.height,
          ),
        ),
      };
      setTextDraft({
        point: textPoint,
        left: inputLeft,
        top: inputTop,
        displayFontSize: Math.max(
          MIN_FONT_SIZE,
          fontSize * (canvasBounds.width / Math.max(canvas.width, 1)),
        ),
        value: "",
        editingIndex: null,
      });
      onStatus?.(t("输入文字后按回车"));
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    draft.current = { tool, color, lineWidth, points: [point, point] };
    paintGesture();
  };

  const updateDrawing = (
    shape: AnnotationShape,
    event: React.PointerEvent<HTMLCanvasElement>,
  ) => {
    const point = pointFromEvent(event);
    if (
      shape.tool === "pen" ||
      shape.tool === "mosaic" ||
      shape.tool === "highlight"
    ) {
      shape.points.push(point);
      return;
    }
    const start = shape.points[0];
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    if (event.shiftKey && shape.tool === "line") {
      const step = Math.PI / 4;
      const angle = Math.round(Math.atan2(dy, dx) / step) * step;
      const length = Math.hypot(dx, dy);
      shape.points[1] = {
        x: start.x + length * Math.cos(angle),
        y: start.y + length * Math.sin(angle),
      };
    } else if (event.shiftKey && shape.tool === "ellipse") {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      shape.points[1] = {
        x: start.x + (dx < 0 ? -side : side),
        y: start.y + (dy < 0 ? -side : side),
      };
    } else {
      shape.points[1] = point;
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (moveState.current) {
      const point = pointFromEvent(event);
      const { index, start, originalShapes } = moveState.current;
      const selected = originalShapes[index];
      const bounds = selected ? shapeBounds(selected) : null;
      const canvas = event.currentTarget;
      const dx = bounds
        ? Math.max(
            -bounds.left,
            Math.min(canvas.width - bounds.right, point.x - start.x),
          )
        : point.x - start.x;
      const dy = bounds
        ? Math.max(
            -bounds.top,
            Math.min(
              (baseCanvas.current?.height ?? canvas.height) - bounds.bottom,
              point.y - start.y,
            ),
          )
        : point.y - start.y;
      shapesRef.current = originalShapes.map((shape, shapeIndex) =>
        shapeIndex === index ? translateShape(shape, dx, dy) : shape,
      );
      scheduleGesture();
      return;
    }
    if (!draft.current) {
      return;
    }
    updateDrawing(draft.current, event);
    scheduleGesture();
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    clearGesture();
    if (moveState.current) {
      const previous = moveState.current.originalShapes;
      moveState.current = null;
      commitChange(previous, shapesRef.current);
      onStatus?.(toolStatus(tool));
      return;
    }
    if (!draft.current) {
      return;
    }
    const completed = draft.current;
    draft.current = null;
    if (completed.tool === "highlight") updateDrawing(completed, event);
    // 双击会先收到两次按下和松开，不把原地点击记为标注。
    if (
      onBlankDoubleClick &&
      completed.points.every((p) => pointDistance(p, completed.points[0]) < 1)
    ) {
      redraw();
      return;
    }
    if (
      completed.tool === "line" ||
      completed.tool === "ellipse" ||
      completed.tool === "redact"
    ) {
      updateDrawing(completed, event);
      const [a, b] = completed.points;
      if (
        completed.tool === "line"
          ? pointDistance(a, b) < 1
          : a.x === b.x || a.y === b.y
      ) {
        redraw();
        return;
      }
    }
    commitAnnotations([...shapesRef.current, completed]);
  };

  const handlePointerCancel = () => {
    if (moveState.current) {
      shapesRef.current = moveState.current.originalShapes;
      moveState.current = null;
      redraw();
      return;
    }
    if (draft.current) {
      draft.current = null;
      redraw();
    }
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || textDraft || draft.current || moveState.current)
      return;
    const point = pointFromEvent(event);
    if (
      onBlankDoubleClick &&
      (!active || (tool !== "number" && tool !== "text")) &&
      topmostShapeIndex(shapesRef.current, point) === null
    ) {
      onBlankDoubleClick();
      return;
    }
    if (!active || tool !== "select") return;
    for (let index = shapesRef.current.length - 1; index >= 0; index -= 1) {
      const shape = shapesRef.current[index];
      if (shape.tool !== "text" || !hitTestShape(shape, point)) {
        continue;
      }
      const canvas = event.currentTarget;
      const stage = canvas.parentElement;
      const first = shape.points[0];
      if (!stage || !first) {
        return;
      }
      const canvasBounds = canvas.getBoundingClientRect();
      const stageBounds = stage.getBoundingClientRect();
      const left = Math.max(
        0,
        Math.min(
          canvasBounds.left -
            stageBounds.left +
            (first.x / Math.max(canvas.width, 1)) * canvasBounds.width -
            TEXT_INPUT_CONTENT_OFFSET_X,
          Math.max(0, stageBounds.width - TEXT_INPUT_WIDTH),
        ),
      );
      const top = Math.max(
        0,
        Math.min(
          canvasBounds.top -
            stageBounds.top +
            ((first.y - rowOffset.current) / Math.max(canvas.height, 1)) *
              canvasBounds.height -
            TEXT_INPUT_CONTENT_OFFSET_Y,
          Math.max(0, stageBounds.height - 40),
        ),
      );
      selectShape(index);
      suppressTextCommit.current = false;
      setTextDraft({
        point: { ...first },
        left,
        top,
        displayFontSize: Math.max(
          MIN_FONT_SIZE,
          (shape.fontSize ?? DEFAULT_FONT_SIZE) *
            (canvasBounds.width / Math.max(canvas.width, 1)),
        ),
        value: shape.text ?? "",
        editingIndex: index,
      });
      onStatus?.(t("编辑文字后按回车"));
      return;
    }
    selectShape(null);
    redraw();
  };

  const commitTextDraft = () => {
    if (!textDraft) {
      return;
    }
    const value = textDraft.value.trim();
    const previous = shapesRef.current;
    let nextShapes = previous;
    if (textDraft.editingIndex !== null) {
      nextShapes = value
        ? previous.map((shape, index) =>
            index === textDraft.editingIndex
              ? { ...shape, text: value }
              : shape,
          )
        : previous.filter((_, index) => index !== textDraft.editingIndex);
      if (!value) {
        selectShape(null);
      }
    } else if (value) {
      nextShapes = [
        ...previous,
        {
          tool: "text",
          color,
          lineWidth,
          fontSize,
          points: [textDraft.point],
          text: value,
        },
      ];
    }
    commitChange(previous, nextShapes);
    setTextDraft(null);
    onStatus?.(toolStatus(tool));
  };

  return (
    <div className="annotation-canvas-stage">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label={t("截图编辑画布")}
        className={
          tool === "move"
            ? "move-cursor"
            : tool === "select"
              ? "select-cursor"
              : ""
        }
        onDoubleClick={handleDoubleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      />
      <canvas
        ref={gestureCanvas}
        hidden
        aria-hidden="true"
        width={0}
        height={0}
        className="annotation-gesture-layer"
      />
      {textDraft && (
        <input
          ref={textInputRef}
          className="editor-text-input"
          style={{
            left: textDraft.left,
            top: textDraft.top,
            fontSize: textDraft.displayFontSize,
          }}
          value={textDraft.value}
          onChange={(event) =>
            setTextDraft((current) =>
              current ? { ...current, value: event.target.value } : current,
            )
          }
          onBlur={() => {
            if (suppressTextCommit.current) {
              suppressTextCommit.current = false;
              return;
            }
            commitTextDraft();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              suppressTextCommit.current = true;
              setTextDraft(null);
              onStatus?.(toolStatus(tool));
            } else if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              suppressTextCommit.current = true;
              commitTextDraft();
            }
          }}
          placeholder={t("输入标注文字")}
        />
      )}
    </div>
  );
});
