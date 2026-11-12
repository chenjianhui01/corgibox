import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  Copy,
  Download,
  Hand,
  Pencil,
  Pin,
  ScanText,
  Square,
  Type,
  Undo2,
  X,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  chooseCaptureSavePath,
  copyCaptureData,
  getEditorSession,
  getCaptureImage,
  ocrRecognizeCapture,
  pinCaptureSnapshot,
  saveCaptureAnnotation,
  saveCaptureCopy,
  writeDiagnosticLog,
} from "../lib/tauri";
import type { CaptureImage } from "../types";

type Tool = "move" | "rect" | "arrow" | "pen" | "text";
type Point = { x: number; y: number };
type Shape = {
  tool: Tool;
  color: string;
  lineWidth: number;
  points: Point[];
  text?: string;
};

type EditorSource = {
  id: string;
  path: string;
  width: number;
  height: number;
};

const tools: Array<{ id: Tool; label: string; icon: typeof Square }> = [
  { id: "move", label: "移动截图", icon: Hand },
  { id: "rect", label: "矩形", icon: Square },
  { id: "arrow", label: "箭头", icon: ArrowUpRight },
  { id: "pen", label: "画笔", icon: Pencil },
  { id: "text", label: "文字", icon: Type },
];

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

function drawShape(context: CanvasRenderingContext2D, shape: Shape) {
  context.strokeStyle = shape.color;
  context.fillStyle = shape.color;
  context.lineWidth = shape.lineWidth;
  context.lineCap = "round";
  context.lineJoin = "round";
  const first = shape.points[0];
  const last = shape.points[shape.points.length - 1];
  if (!first || !last) {
    return;
  }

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
    context.font = `${Math.max(18, shape.lineWidth * 5)}px -apple-system, sans-serif`;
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
  const draft = useRef<Shape | null>(null);
  const [capture, setCapture] = useState<CaptureImage | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [tool, setTool] = useState<Tool>("move");
  const [color, setColor] = useState("#e8833a");
  const [lineWidth, setLineWidth] = useState(4);
  const [status, setStatus] = useState("正在载入截图…");
  const [textDraft, setTextDraft] = useState<{
    point: Point;
    left: number;
    top: number;
    value: string;
  } | null>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const lastLoadedId = useRef("");

  const prepareImage = async (
    imageSource: string,
    imageWidth: number,
    imageHeight: number,
    imageId: string,
  ) => {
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
      context?.drawImage(base, 0, 0);
      setStatus(tool === "move" ? "拖动画布可移动截图" : "拖动鼠标进行标注");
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
            ),
          )
          .catch(() => {
            setStatus("读取截图失败");
          });
      } else {
        setStatus("读取截图失败");
      }
    };
    base.src = imageSource;
  };

  const applyEditorSource = (source: EditorSource) => {
    if (!source.id || lastLoadedId.current === source.id) {
      return;
    }
    lastLoadedId.current = source.id;
    draft.current = null;
    setShapes([]);
    setTextDraft(null);
    setStatus("正在载入截图…");
    void prepareImage(
      convertFileSrc(source.path),
      source.width,
      source.height,
      source.id,
    );
  };

  useEffect(() => {
    if (!initialId) {
      return;
    }
    if (initialPath && initialWidth > 0 && initialHeight > 0) {
      void prepareImage(
        convertFileSrc(initialPath),
        initialWidth,
        initialHeight,
        initialId,
      );
      return;
    }
    void getCaptureImage(initialId)
      .then((image) =>
        prepareImage(
          image.dataUrl,
          image.width,
          image.height,
          image.id,
        ),
      )
      .catch((error) => setStatus(`读取截图失败：${String(error)}`));
  }, [initialHeight, initialId, initialPath, initialWidth]);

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
    shapes.forEach((shape) => drawShape(context, shape));
    if (currentDraft) {
      drawShape(context, currentDraft);
    }
  };

  useEffect(() => {
    redraw();
  }, [shapes]);

  useEffect(() => {
    if (textDraft) {
      requestAnimationFrame(() => textInputRef.current?.focus());
    }
  }, [textDraft]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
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
  }, [textDraft, shapes, capture]);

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
      setShapes((current) => [
        ...current,
        { tool: "text", color, lineWidth, points: [textDraft.point], text: value },
      ]);
    }
    setTextDraft(null);
    setStatus("拖动鼠标进行标注");
  };

  const selectTool = (nextTool: Tool) => {
    setTool(nextTool);
    setStatus(
      nextTool === "move" ? "拖动画布可移动截图" : "拖动鼠标进行标注",
    );
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!draft.current) {
      return;
    }
    const point = pointFromEvent(event);
    if (draft.current.tool === "pen") {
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
    setShapes((current) => [...current, completed]);
  };

  const currentCanvasData = () => {
    try {
      const canvas = canvasRef.current;
      if (!canvas) {
        setStatus("截图画布尚未准备完成");
        return null;
      }
      redraw();
      return canvas.toDataURL("image/png");
    } catch (error) {
      setStatus(`生成当前图片失败：${String(error)}`);
      return null;
    }
  };

  const handleCopy = async () => {
    const image = currentCanvasData();
    if (!image) {
      return;
    }
    try {
      await copyCaptureData(image);
      setStatus("当前编辑结果已复制到剪贴板");
    } catch (error) {
      setStatus(`复制失败：${String(error)}`);
    }
  };

  const handleSaveAs = async () => {
    const image = currentCanvasData();
    if (!image || !capture) {
      return;
    }
    try {
      const path = await chooseCaptureSavePath(
        `柯基盒-${new Date().toISOString().slice(0, 10)}.png`,
      );
      if (!path) {
        return;
      }
      const savedPath = await saveCaptureCopy(image, path);
      setStatus(`已另存为：${savedPath}`);
    } catch (error) {
      setStatus(`另存失败：${String(error)}`);
    }
  };

  const handlePin = async () => {
    const image = currentCanvasData();
    if (!image || !capture) {
      return;
    }
    try {
      await pinCaptureSnapshot(image, capture.width, capture.height);
      setStatus("当前截图已固定到桌面");
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`固定到桌面失败：${String(error)}`);
    }
  };

  const handleOcr = async () => {
    const image = currentCanvasData();
    if (!image || !capture) {
      return;
    }
    setStatus("正在识别文字…");
    try {
      await ocrRecognizeCapture({
        captureId: capture.id,
        imageDataUrl: image,
        force: true,
        options: { mode: "paragraph" },
      });
      setStatus("OCR 结果已打开");
    } catch (error) {
      setStatus(`文字识别失败：${String(error)}`);
    }
  };

  const handleClose = async () => {
    if (capture && shapes.length > 0) {
      const image = currentCanvasData();
      if (image) {
        try {
          await saveCaptureAnnotation(capture.id, image);
        } catch {
          // Closing must not be blocked by a failed annotation save.
        }
      }
    }
    await getCurrentWindow().hide();
  };

  return (
    <main
      className="editor-page"
      onPointerDown={handleBackgroundPointerDown}
    >
      <section className="editor-stage">
        <span className="editor-status">{status}</span>
        <canvas
          ref={canvasRef}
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
        {!capture && (
          <div className="editor-loading">
            <span className="editor-spinner" />
            <strong>正在准备截图</strong>
            <small>图片加载完成后即可标注</small>
          </div>
        )}
        {textDraft && (
          <input
            ref={textInputRef}
            className="editor-text-input"
            style={{ left: textDraft.left, top: textDraft.top }}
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
          <label>
            颜色
            <input
              type="color"
              value={color}
              onChange={(event) => setColor(event.target.value)}
            />
          </label>
          <label>
            粗细
            <input
              type="range"
              min="2"
              max="12"
              value={lineWidth}
              onChange={(event) => setLineWidth(Number(event.target.value))}
            />
          </label>
        </div>
        <div className="editor-actions">
          <button
            className="icon-button"
            aria-label="撤销"
            title="撤销"
            data-tooltip="撤销"
            onClick={() => setShapes((current) => current.slice(0, -1))}
          >
            <Undo2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="识别文字"
            title="识别文字"
            data-tooltip="OCR 识别文字"
            onClick={() => void handleOcr()}
          >
            <ScanText size={17} />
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
