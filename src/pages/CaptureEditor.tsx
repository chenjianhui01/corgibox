import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  Blocks,
  Copy,
  Download,
  Hand,
  Languages,
  Pencil,
  Pin,
  Redo2,
  ScanText,
  Square,
  Type,
  Undo2,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  chooseCaptureSavePath,
  captureSaveFileName,
  completeCaptureOverlay,
  copyCaptureFile,
  getCaptureAnnotations,
  getEditorSession,
  getCaptureImage,
  ocrRecognizeCapture,
  pinCaptureSnapshotFromFile,
  saveCaptureAnnotations,
  saveCaptureAnnotationFromFile,
  saveCaptureCopyFromFile,
  storeEditorSnapshot,
  writeDiagnosticLog,
} from "../lib/tauri";
import type {
  AnnotationPoint as Point,
  AnnotationShape as Shape,
  AnnotationTool,
  CaptureImage,
} from "../types";

type Tool = AnnotationTool;

type EditorSource = {
  id: string;
  path: string;
  width: number;
  height: number;
  inline: boolean;
  toolbarAbove: boolean;
  toolbarInside: boolean;
};

const tools: Array<{ id: Tool; label: string; icon: typeof Square }> = [
  { id: "move", label: "移动截图", icon: Hand },
  { id: "rect", label: "矩形", icon: Square },
  { id: "arrow", label: "箭头", icon: ArrowUpRight },
  { id: "pen", label: "画笔", icon: Pencil },
  { id: "mosaic", label: "马赛克", icon: Blocks },
  { id: "text", label: "文字", icon: Type },
];

const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 96;
const DEFAULT_FONT_SIZE = 32;
const DEFAULT_ANNOTATION_COLOR = "#ff3b30";
const HISTORY_LIMIT = 50;

function rangeProgress(value: number, minimum: number, maximum: number) {
  const progress = ((value - minimum) / Math.max(maximum - minimum, 1)) * 100;
  return `${Math.min(100, Math.max(0, progress)).toFixed(1)}%`;
}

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

function toolStatus(tool: Tool) {
  if (tool === "move") {
    return "拖动画布可移动截图";
  }
  return tool === "mosaic" ? "拖动鼠标涂抹马赛克" : "拖动鼠标进行标注";
}

function drawArrow(
  context: CanvasRenderingContext2D,
  start: Point,
  end: Point,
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
  shape: Shape,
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
  shape: Shape,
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
    context.fillText(shape.text, first.x, first.y);
  }
}

export function CaptureEditor() {
  const params = new URLSearchParams(window.location.search);
  const initialId = params.get("id") ?? "";
  const initialPath = params.get("path") ?? "";
  const initialWidth = Number(params.get("width") ?? 0);
  const initialHeight = Number(params.get("height") ?? 0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseImage = useRef<HTMLImageElement | null>(null);
  const mosaicSource = useRef<HTMLCanvasElement | null>(null);
  const draft = useRef<Shape | null>(null);
  const [capture, setCapture] = useState<CaptureImage | null>(null);
  const [inlineMode, setInlineMode] = useState(false);
  const [toolbarAbove, setToolbarAbove] = useState(false);
  const [toolbarInside, setToolbarInside] = useState(false);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const shapesRef = useRef<Shape[]>([]);
  const undoStackRef = useRef<Shape[][]>([]);
  const redoStackRef = useRef<Shape[][]>([]);
  const annotationsHydrated = useRef(false);
  const [tool, setTool] = useState<Tool>("move");
  const toolRef = useRef<Tool>("move");
  const [color, setColor] = useState(DEFAULT_ANNOTATION_COLOR);
  const [lineWidth, setLineWidth] = useState(4);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [status, setStatus] = useState("正在载入截图…");
  const [loadError, setLoadError] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [textDraft, setTextDraft] = useState<{
    point: Point;
    left: number;
    top: number;
    displayFontSize: number;
    value: string;
  } | null>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const lastLoadedId = useRef("");
  const overlayCompletedId = useRef("");

  const completeOverlayFor = (id: string) => {
    if (!id || overlayCompletedId.current === id) {
      return;
    }
    overlayCompletedId.current = id;
    void completeCaptureOverlay(id).catch(() => {
      overlayCompletedId.current = "";
    });
  };

  const applyAnnotationState = (
    nextShapes: Shape[],
    nextUndo: Shape[][],
    nextRedo: Shape[][],
  ) => {
    shapesRef.current = nextShapes;
    undoStackRef.current = nextUndo.slice(-HISTORY_LIMIT);
    redoStackRef.current = nextRedo.slice(-HISTORY_LIMIT);
    setShapes(nextShapes);
    setUndoDepth(undoStackRef.current.length);
    setRedoDepth(redoStackRef.current.length);
  };

  const replaceAnnotations = (nextShapes: Shape[]) => {
    applyAnnotationState(nextShapes, [], []);
  };

  const commitAnnotations = (nextShapes: Shape[]) => {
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

  const undoAnnotations = () => {
    const previous = undoStackRef.current.at(-1);
    if (!previous) {
      return;
    }
    applyAnnotationState(
      previous,
      undoStackRef.current.slice(0, -1),
      [...redoStackRef.current, shapesRef.current],
    );
    setStatus("已撤销上一步标注");
  };

  const redoAnnotations = () => {
    const next = redoStackRef.current.at(-1);
    if (!next) {
      return;
    }
    applyAnnotationState(
      next,
      [...undoStackRef.current, shapesRef.current],
      redoStackRef.current.slice(0, -1),
    );
    setStatus("已重做标注");
  };

  const prepareImage = async (
    imageSource: string,
    imageWidth: number,
    imageHeight: number,
    imageId: string,
    annotations: Shape[] = [],
  ) => {
    mosaicSource.current = null;
    const loadStartedAt = performance.now();
    const base = new Image();
    base.crossOrigin = "anonymous";
    base.decoding = "async";
    base.onload = async () => {
      try {
        await base.decode();
      } catch {
        // WebKit may reject decode() for already-decoded images.
      }
      baseImage.current = base;
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      canvas.width = imageWidth;
      canvas.height = imageHeight;
      const context = canvas.getContext("2d");
      mosaicSource.current = createMosaicSource(
        base,
        imageWidth,
        imageHeight,
      );
      replaceAnnotations(annotations);
      annotationsHydrated.current = true;
      if (context) {
        context.drawImage(base, 0, 0);
        annotations.forEach((shape) =>
          drawShape(context, shape, mosaicSource.current),
        );
      }
      setStatus(toolStatus(toolRef.current));
      setCapture({
        id: imageId,
        path: imageSource,
        width: imageWidth,
        height: imageHeight,
        dataUrl: imageSource,
      });
      const decodeMs = Math.round(performance.now() - loadStartedAt);
      void writeDiagnosticLog(
        "capture",
        `editor image ready: ${imageWidth}x${imageHeight} decode_ms=${decodeMs}`,
      );
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const interactiveMs = Math.round(performance.now() - loadStartedAt);
          void writeDiagnosticLog(
            "capture",
            `editor interactive: ${imageWidth}x${imageHeight} total_ms=${interactiveMs}`,
          );
          completeOverlayFor(imageId);
        });
      });
    };
    base.onerror = () => {
      if (!imageSource.startsWith("data:image/")) {
        void getCaptureImage(imageId)
          .then((fallback) =>
            prepareImage(
              fallback.dataUrl,
              fallback.width,
              fallback.height,
              fallback.id,
              annotations,
            ),
          )
          .catch(() => {
            setStatus("读取截图失败");
            setLoadError("截图加载失败");
            completeOverlayFor(imageId);
          });
      } else {
        setStatus("读取截图失败");
        setLoadError("截图加载失败");
        completeOverlayFor(imageId);
      }
    };
    base.src = imageSource;
  };

  const loadCaptureImage = async (
    id: string,
    path: string,
    width: number,
    height: number,
  ) => {
    let annotations: Shape[] = [];
    try {
      annotations = await getCaptureAnnotations(id);
    } catch {
      // Older captures without structured annotations open as an empty draft.
    }
    await prepareImage(convertFileSrc(path), width, height, id, annotations);
  };

  const applyEditorSource = (source: EditorSource) => {
    if (!source.id) {
      return;
    }
    const initialTool: Tool = source.inline ? "rect" : "move";
    toolRef.current = initialTool;
    setTool(initialTool);
    setInlineMode(source.inline);
    setToolbarAbove(source.toolbarAbove);
    setToolbarInside(source.toolbarInside);
    setLoadError("");
    draft.current = null;
    setTextDraft(null);
    if (lastLoadedId.current === source.id) {
      setStatus(toolStatus(initialTool));
      return;
    }
    lastLoadedId.current = source.id;
    annotationsHydrated.current = false;
    replaceAnnotations([]);
    setStatus("正在载入截图…");
    void loadCaptureImage(
      source.id,
      source.path,
      source.width,
      source.height,
    );
  };

  useEffect(() => {
    if (!initialId) {
      return;
    }
    if (initialPath && initialWidth > 0 && initialHeight > 0) {
      void loadCaptureImage(
        initialId,
        initialPath,
        initialWidth,
        initialHeight,
      );
      return;
    }
    void getCaptureImage(initialId)
      .then((image) =>
        getCaptureAnnotations(image.id)
          .catch(() => [])
          .then((annotations) =>
            prepareImage(
              image.dataUrl,
              image.width,
              image.height,
              image.id,
              annotations,
            ),
          ),
      )
      .catch((error) => {
        const message = `读取截图失败：${String(error)}`;
        setStatus(message);
        setLoadError(message);
      });
  }, [initialHeight, initialId, initialPath, initialWidth]);

  useEffect(() => {
    if (capture && !loadError) {
      canvasRef.current?.focus();
    }
  }, [capture, loadError]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) {
      return;
    }
    let unlisten: (() => void) | undefined;
    void getEditorSession().then((session) => {
      if (session) {
        applyEditorSource(session);
      }
    });
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      unlisten = await listen<EditorSource>("editor-prepare", (event) => {
        applyEditorSource(event.payload);
      });
    });
    return () => unlisten?.();
  }, []);

  const redraw = (currentDraft: Shape | null = draft.current) => {
    const canvas = canvasRef.current;
    const base = baseImage.current;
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
  }, [shapes]);

  useEffect(() => {
    if (!capture || !annotationsHydrated.current) {
      return;
    }
    const timeout = window.setTimeout(() => {
      void saveCaptureAnnotations(capture.id, shapesRef.current).catch(
        (error) => setStatus(`保存标注失败：${String(error)}`),
      );
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [capture, shapes]);

  useEffect(() => {
    if (textDraft) {
      requestAnimationFrame(() => textInputRef.current?.focus());
    }
  }, [textDraft]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (
        !textDraft &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "z"
      ) {
        event.preventDefault();
        if (event.shiftKey) {
          redoAnnotations();
        } else {
          undoAnnotations();
        }
        return;
      }
      if (event.key !== "Escape") {
        return;
      }
      if (textDraft) {
        setTextDraft(null);
        return;
      }
      void handleClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  });

  const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current!;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * canvas.width,
      y: ((event.clientY - bounds.top) / bounds.height) * canvas.height,
    };
  };

  const handleBackgroundPointerDown = (
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    if (event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement;
    if (
      target.closest(
        "button, input, select, textarea, label, a, canvas",
      )
    ) {
      return;
    }
    event.preventDefault();
    void getCurrentWindow()
      .startDragging()
      .catch((error) => setStatus(`移动窗口失败：${String(error)}`));
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (tool === "move") {
      event.preventDefault();
      void getCurrentWindow()
        .startDragging()
        .catch((error) => setStatus(`移动窗口失败：${String(error)}`));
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
      setTextDraft({
        point,
        left: Math.min(
          event.clientX - stageBounds.left,
          Math.max(12, stageBounds.width - 210),
        ),
        top: Math.min(
          event.clientY - stageBounds.top,
          Math.max(12, stageBounds.height - 40),
        ),
        displayFontSize: Math.max(
          MIN_FONT_SIZE,
          fontSize * (canvasBounds.width / Math.max(canvas.width, 1)),
        ),
        value: "",
      });
      setStatus("输入文字后按回车");
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    draft.current = { tool, color, lineWidth, points: [point, point] };
    redraw();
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
    setStatus("拖动鼠标进行标注");
  };

  const selectTool = (nextTool: Tool) => {
    toolRef.current = nextTool;
    setTool(nextTool);
    setStatus(toolStatus(nextTool));
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!draft.current) {
      return;
    }
    const point = pointFromEvent(event);
    if (
      draft.current.tool === "pen" ||
      draft.current.tool === "mosaic"
    ) {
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

  const currentCanvasSnapshot = async (): Promise<string | null> => {
    try {
      const canvas = canvasRef.current;
      if (!canvas || !capture) {
        setStatus("截图画布尚未准备完成");
        return null;
      }
      redraw();
      const bytes = await canvasPngBytes(canvas);
      const snapshotPath = await storeEditorSnapshot(capture.id, bytes);
      await saveCaptureAnnotationFromFile(
        capture.id,
        snapshotPath,
        shapesRef.current,
      );
      return snapshotPath;
    } catch (error) {
      setStatus(`生成当前图片失败：${String(error)}`);
      return null;
    }
  };

  const handleCopy = async () => {
    const sourcePath = await currentCanvasSnapshot();
    if (!sourcePath) {
      return;
    }
    try {
      await copyCaptureFile(sourcePath);
      setStatus("当前编辑结果已复制到剪贴板");
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`复制失败：${String(error)}`);
    }
  };

  const handleSaveAs = async () => {
    const sourcePath = await currentCanvasSnapshot();
    if (!sourcePath || !capture) {
      return;
    }
    try {
      const path = await chooseCaptureSavePath(
        captureSaveFileName(),
      );
      if (!path) {
        return;
      }
      const savedPath = await saveCaptureCopyFromFile(sourcePath, path);
      setStatus(`已另存为：${savedPath}`);
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`另存失败：${String(error)}`);
    }
  };

  const handlePin = async () => {
    const sourcePath = await currentCanvasSnapshot();
    if (!sourcePath || !capture) {
      return;
    }
    try {
      await pinCaptureSnapshotFromFile(
        sourcePath,
        capture.width,
        capture.height,
      );
      setStatus("当前截图已固定到桌面");
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`固定到桌面失败：${String(error)}`);
    }
  };

  const handleOcr = async () => {
    if (ocrBusy) {
      return;
    }
    const sourcePath = await currentCanvasSnapshot();
    if (!sourcePath || !capture) {
      return;
    }
    setOcrBusy(true);
    setStatus("正在识别文字…");
    try {
      await ocrRecognizeCapture({
        captureId: capture.id,
        imagePath: sourcePath,
        force: true,
        options: { mode: "translate" },
      });
      setStatus("OCR 结果已打开");
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`文字识别失败：${String(error)}`);
    } finally {
      setOcrBusy(false);
    }
  };

  const handleTranslate = async () => {
    if (ocrBusy) {
      return;
    }
    const sourcePath = await currentCanvasSnapshot();
    if (!sourcePath || !capture) {
      return;
    }
    setOcrBusy(true);
    setStatus("正在识别并翻译…");
    try {
      await ocrRecognizeCapture({
        captureId: capture.id,
        imagePath: sourcePath,
        force: true,
        options: { mode: "raw" },
        autoTranslate: true,
      });
      setStatus("翻译结果已打开");
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`截图翻译失败：${String(error)}`);
    } finally {
      setOcrBusy(false);
    }
  };

  const handleClose = async () => {
    if (capture?.id) {
      completeOverlayFor(capture.id);
    }
    if (capture) {
      await currentCanvasSnapshot();
    }
    await getCurrentWindow().hide();
  };

  return (
    <main
      className={[
        "editor-page",
        inlineMode ? "inline-editor" : "",
        inlineMode && toolbarAbove ? "toolbar-above" : "",
        inlineMode && toolbarInside ? "toolbar-inside" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onPointerDown={handleBackgroundPointerDown}
    >
      <section className="editor-stage">
        <span className="editor-status">{status}</span>
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label="截图编辑画布"
          className={[
            tool === "move" ? "move-cursor" : "",
            !capture ? "editor-canvas-loading" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        />
        {!capture && !loadError && (
          <div className="editor-loading">
            <span className="editor-spinner" />
            <strong>正在准备截图</strong>
            <small>图片加载完成后即可标注</small>
          </div>
        )}
        {!capture && loadError && (
          <div className="editor-loading editor-load-error" role="alert">
            <strong>无法打开截图编辑器</strong>
            <small>{loadError}</small>
            <button type="button" onClick={() => void handleClose()}>
              关闭
            </button>
          </div>
        )}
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
                setStatus("拖动鼠标进行标注");
              } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                commitTextDraft();
              }
            }}
            placeholder="输入标注文字"
          />
        )}
      </section>

      <footer className="editor-bottom-bar">
        <div className="editor-drag-handle" data-tauri-drag-region>
          截图标注
        </div>
        <div className="editor-tools">
          {tools.map(({ id: toolId, label, icon: Icon }) => (
            <button
              key={toolId}
              className={tool === toolId ? "active" : ""}
              aria-label={label}
              title={label}
              data-tooltip={label}
              onClick={() => selectTool(toolId)}
            >
              <Icon size={17} />
            </button>
          ))}
        </div>
        <div className="editor-properties">
          {tool !== "mosaic" && (
            <label>
              颜色
              <input
                type="color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
              />
            </label>
          )}
          {tool === "text" ? (
            <label className="editor-font-size">
              字号
              <input
                type="range"
                min={MIN_FONT_SIZE}
                max={MAX_FONT_SIZE}
                step="2"
                value={fontSize}
                style={
                  {
                    "--range-progress": rangeProgress(
                      fontSize,
                      MIN_FONT_SIZE,
                      MAX_FONT_SIZE,
                    ),
                  } as CSSProperties
                }
                onChange={(event) => setFontSize(Number(event.target.value))}
              />
              <output>{fontSize}px</output>
            </label>
          ) : (
            <label className={tool === "mosaic" ? "" : "editor-line-width"}>
              {tool === "mosaic" ? "范围" : "粗细"}
              <span className="editor-range-control">
                {tool !== "mosaic" && (
                  <span
                    className="editor-line-weight-icon thin"
                    data-line-weight="thin"
                    aria-hidden="true"
                  />
                )}
                <input
                  type="range"
                  min="2"
                  max="12"
                  value={lineWidth}
                  style={
                    {
                      "--range-progress": rangeProgress(lineWidth, 2, 12),
                    } as CSSProperties
                  }
                  onChange={(event) =>
                    setLineWidth(Number(event.target.value))
                  }
                />
                {tool !== "mosaic" && (
                  <span
                    className="editor-line-weight-icon thick"
                    data-line-weight="thick"
                    aria-hidden="true"
                  />
                )}
              </span>
            </label>
          )}
        </div>
        <div className="editor-actions">
          <button
            className="icon-button"
            aria-label="撤销"
            title="撤销"
            data-tooltip="撤销"
            disabled={undoDepth === 0}
            onClick={undoAnnotations}
          >
            <Undo2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="重做"
            title="重做"
            data-tooltip="重做"
            disabled={redoDepth === 0}
            onClick={redoAnnotations}
          >
            <Redo2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="识别文字"
            title="识别文字"
            data-tooltip="OCR 识别文字"
            disabled={ocrBusy}
            onClick={() => void handleOcr()}
          >
            <ScanText size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="翻译截图"
            title="翻译截图"
            data-tooltip="识别并翻译文字"
            disabled={ocrBusy}
            onClick={() => void handleTranslate()}
          >
            <Languages size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="复制当前图片"
            title="复制"
            data-tooltip="复制当前图片"
            onClick={() => void handleCopy()}
          >
            <Copy size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="另存为"
            title="另存为"
            data-tooltip="另存为 PNG"
            onClick={() => void handleSaveAs()}
          >
            <Download size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="置顶悬浮"
            title="置顶悬浮"
            data-tooltip="固定到桌面"
            onClick={() => void handlePin()}
          >
            <Pin size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="关闭标注窗口"
            data-tooltip="关闭（Esc）"
            onClick={() => void handleClose()}
          >
            <X size={18} />
          </button>
        </div>
      </footer>
    </main>
  );
}
