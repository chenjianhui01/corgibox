import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type {
  AnnotationPoint,
  AnnotationShape,
  AnnotationTool,
} from "../types";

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
  exportPng(): Promise<Uint8Array>;
  getShapes(): AnnotationShape[];
  redo(): void;
  undo(): void;
}

interface AnnotationCanvasProps {
  source: AnnotationCanvasSource | null;
  tool: AnnotationTool;
  color: string;
  lineWidth: number;
  fontSize: number;
  onHistoryChange?: (undoDepth: number, redoDepth: number) => void;
  onLoadError?: (message: string) => void;
  onMoveRequest?: () => void;
  onReady?: () => void;
  onShapesChange?: (shapes: AnnotationShape[]) => void;
  onStatus?: (status: string) => void;
}

const MIN_FONT_SIZE = 12;
const DEFAULT_FONT_SIZE = 32;
const HISTORY_LIMIT = 50;
const TEXT_INPUT_WIDTH = 200;
const TEXT_INPUT_CONTENT_OFFSET_X = 9;
const TEXT_INPUT_CONTENT_OFFSET_Y = 7;

function canvasPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("无法生成当前图片"));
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

function drawShape(
  context: CanvasRenderingContext2D,
  shape: AnnotationShape,
  mosaicSource: HTMLCanvasElement | null,
) {
  const first = shape.points[0];
  const last = shape.points[shape.points.length - 1];
  if (!first || !last) {
    return;
  }
  if (shape.tool === "mosaic") {
    if (mosaicSource) {
      drawMosaicShape(context, shape, mosaicSource);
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
  } else if (shape.tool === "arrow") {
    drawArrow(context, first, last, shape.lineWidth);
  } else if (shape.tool === "pen") {
    context.beginPath();
    context.moveTo(first.x, first.y);
    shape.points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
    context.stroke();
  } else if (shape.tool === "text" && shape.text) {
    context.font = `${shape.fontSize ?? DEFAULT_FONT_SIZE}px -apple-system, sans-serif`;
    context.textAlign = "left";
    context.textBaseline = "top";
    context.fillText(shape.text, first.x, first.y);
  }
}

function toolStatus(tool: AnnotationTool) {
  if (tool === "move") {
    return "拖动画布可移动截图";
  }
  return tool === "mosaic" ? "拖动鼠标涂抹马赛克" : "拖动鼠标进行标注";
}

export const AnnotationCanvas = forwardRef<
  AnnotationCanvasHandle,
  AnnotationCanvasProps
>(function AnnotationCanvas(
  {
    source,
    tool,
    color,
    lineWidth,
    fontSize,
    onHistoryChange,
    onLoadError,
    onMoveRequest,
    onReady,
    onShapesChange,
    onStatus,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseCanvas = useRef<HTMLCanvasElement | null>(null);
  const mosaicSource = useRef<HTMLCanvasElement | null>(null);
  const draft = useRef<AnnotationShape | null>(null);
  const shapesRef = useRef<AnnotationShape[]>([]);
  const undoStackRef = useRef<AnnotationShape[][]>([]);
  const redoStackRef = useRef<AnnotationShape[][]>([]);
  const toolRef = useRef(tool);
  const callbacksRef = useRef({
    onHistoryChange,
    onLoadError,
    onReady,
    onShapesChange,
    onStatus,
  });
  const textInputRef = useRef<HTMLInputElement>(null);
  const [renderVersion, setRenderVersion] = useState(0);
  const [textDraft, setTextDraft] = useState<{
    point: AnnotationPoint;
    left: number;
    top: number;
    displayFontSize: number;
    value: string;
  } | null>(null);

  useEffect(() => {
    toolRef.current = tool;
  }, [tool]);

  useEffect(() => {
    callbacksRef.current = {
      onHistoryChange,
      onLoadError,
      onReady,
      onShapesChange,
      onStatus,
    };
  }, [onHistoryChange, onLoadError, onReady, onShapesChange, onStatus]);

  const applyAnnotationState = (
    nextShapes: AnnotationShape[],
    nextUndo: AnnotationShape[][],
    nextRedo: AnnotationShape[][],
  ) => {
    shapesRef.current = nextShapes;
    undoStackRef.current = nextUndo.slice(-HISTORY_LIMIT);
    redoStackRef.current = nextRedo.slice(-HISTORY_LIMIT);
    callbacksRef.current.onHistoryChange?.(
      undoStackRef.current.length,
      redoStackRef.current.length,
    );
    callbacksRef.current.onShapesChange?.(nextShapes);
    setRenderVersion((version) => version + 1);
  };

  const commitAnnotations = (nextShapes: AnnotationShape[]) => {
    const previous = shapesRef.current;
    if (JSON.stringify(previous) === JSON.stringify(nextShapes)) {
      return;
    }
    applyAnnotationState(
      nextShapes,
      [...undoStackRef.current, previous],
      [],
    );
  };

  const undo = () => {
    const previous = undoStackRef.current.at(-1);
    if (!previous) {
      return;
    }
    applyAnnotationState(
      previous,
      undoStackRef.current.slice(0, -1),
      [...redoStackRef.current, shapesRef.current],
    );
    callbacksRef.current.onStatus?.("已撤销上一步标注");
  };

  const redo = () => {
    const next = redoStackRef.current.at(-1);
    if (!next) {
      return;
    }
    applyAnnotationState(
      next,
      [...undoStackRef.current, shapesRef.current],
      redoStackRef.current.slice(0, -1),
    );
    callbacksRef.current.onStatus?.("已重做标注");
  };

  const redraw = (currentDraft: AnnotationShape | null = draft.current) => {
    const canvas = canvasRef.current;
    const base = baseCanvas.current;
    if (!canvas || !base) {
      return;
    }
    const context = canvas.getContext("2d");
    if (!context) {
      return;
    }
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(base, 0, 0);
    shapesRef.current.forEach((shape) =>
      drawShape(context, shape, mosaicSource.current),
    );
    if (currentDraft) {
      drawShape(context, currentDraft, mosaicSource.current);
    }
  };

  useEffect(() => {
    redraw();
  }, [renderVersion, tool]);

  useEffect(() => {
    if (!source) {
      baseCanvas.current = null;
      mosaicSource.current = null;
      shapesRef.current = [];
      undoStackRef.current = [];
      redoStackRef.current = [];
      onHistoryChange?.(0, 0);
      setTextDraft(null);
      return;
    }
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
      if (!canvas) {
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
      const base = document.createElement("canvas");
      base.width = width;
      base.height = height;
      base.getContext("2d")?.drawImage(
        image,
        left,
        top,
        width,
        height,
        0,
        0,
        width,
        height,
      );
      canvas.width = width;
      canvas.height = height;
      baseCanvas.current = base;
      mosaicSource.current = createMosaicSource(base, width, height);
      applyAnnotationState(source.initialShapes ?? [], [], []);
      redraw(null);
      callbacksRef.current.onStatus?.(toolStatus(toolRef.current));
      requestAnimationFrame(() => {
        requestAnimationFrame(() => callbacksRef.current.onReady?.());
      });
    };
    image.onerror = () => {
      callbacksRef.current.onLoadError?.("截图加载失败");
    };
    image.src = source.imageSource;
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

  useImperativeHandle(
    ref,
    () => ({
      async exportPng() {
        redraw(null);
        const canvas = canvasRef.current;
        if (!canvas) {
          throw new Error("截图画布尚未准备完成");
        }
        return canvasPngBytes(canvas);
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
    event: React.PointerEvent<HTMLCanvasElement>,
  ): AnnotationPoint => {
    const canvas = canvasRef.current!;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) / Math.max(bounds.width, 1)) * canvas.width,
      y: ((event.clientY - bounds.top) / Math.max(bounds.height, 1)) * canvas.height,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) {
      return;
    }
    if (tool === "move") {
      event.preventDefault();
      onMoveRequest?.();
      return;
    }
    const point = pointFromEvent(event);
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
          canvas.height,
          Math.max(
            0,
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
      });
      onStatus?.("输入文字后按回车");
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    draft.current = { tool, color, lineWidth, points: [point, point] };
    redraw();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draft.current) {
      return;
    }
    const point = pointFromEvent(event);
    if (draft.current.tool === "pen" || draft.current.tool === "mosaic") {
      draft.current.points.push(point);
    } else {
      draft.current.points[1] = point;
    }
    redraw();
  };

  const handlePointerUp = () => {
    if (!draft.current) {
      return;
    }
    const completed = draft.current;
    draft.current = null;
    commitAnnotations([...shapesRef.current, completed]);
  };

  const commitTextDraft = () => {
    if (!textDraft) {
      return;
    }
    const value = textDraft.value.trim();
    if (value) {
      commitAnnotations([
        ...shapesRef.current,
        {
          tool: "text",
          color,
          lineWidth,
          fontSize,
          points: [textDraft.point],
          text: value,
        },
      ]);
    }
    setTextDraft(null);
    onStatus?.(toolStatus(tool));
  };

  return (
    <div className="annotation-canvas-stage">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="截图编辑画布"
        className={tool === "move" ? "move-cursor" : ""}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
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
          onBlur={commitTextDraft}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setTextDraft(null);
              onStatus?.(toolStatus(tool));
            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              commitTextDraft();
            }
          }}
          placeholder="输入标注文字"
        />
      )}
    </div>
  );
});
