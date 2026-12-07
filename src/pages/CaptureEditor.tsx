import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  Blocks,
  Copy,
  Download,
  Hand,
  Languages,
  MousePointer2,
  Pencil,
  Pin,
  Redo2,
  ScanText,
  Square,
  Type,
  Undo2,
  Trash2,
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
  AnnotationCanvas,
  type AnnotationCanvasHandle,
  type AnnotationCanvasSource,
} from "../components/AnnotationCanvas";
import {
  chooseCaptureSavePath,
  captureSaveFileName,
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
  AnnotationShape as Shape,
  CaptureImage,
  EditorTool,
} from "../types";

type Tool = EditorTool;

type EditorSource = {
  id: string;
  path: string;
  width: number;
  height: number;
};

const tools: Array<{ id: Tool; label: string; icon: typeof Square }> = [
  { id: "move", label: "移动截图", icon: Hand },
  { id: "select", label: "选择标注", icon: MousePointer2 },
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

function rangeProgress(value: number, minimum: number, maximum: number) {
  const progress = ((value - minimum) / Math.max(maximum - minimum, 1)) * 100;
  return `${Math.min(100, Math.max(0, progress)).toFixed(1)}%`;
}

function toolStatus(tool: Tool) {
  if (tool === "move") {
    return "拖动画布可移动截图";
  }
  if (tool === "select") {
    return "点击标注对象进行选择，拖动可移动";
  }
  return tool === "mosaic" ? "拖动鼠标涂抹马赛克" : "拖动鼠标进行标注";
}

export function CaptureEditor() {
  const params = new URLSearchParams(window.location.search);
  const initialId = params.get("id") ?? "";
  const initialPath = params.get("path") ?? "";
  const initialWidth = Number(params.get("width") ?? 0);
  const initialHeight = Number(params.get("height") ?? 0);
  const annotationRef = useRef<AnnotationCanvasHandle>(null);
  const loadStartedAt = useRef(performance.now());
  const [capture, setCapture] = useState<CaptureImage | null>(null);
  const [annotationReady, setAnnotationReady] = useState(false);
  const [annotationSource, setAnnotationSource] =
    useState<AnnotationCanvasSource | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [hasSelectedShape, setHasSelectedShape] = useState(false);
  const [tool, setTool] = useState<Tool>("move");
  const toolRef = useRef<Tool>("move");
  const [color, setColor] = useState(DEFAULT_ANNOTATION_COLOR);
  const [lineWidth, setLineWidth] = useState(4);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [status, setStatus] = useState("正在载入截图…");
  const [loadError, setLoadError] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const lastLoadedId = useRef("");

  const handleAnnotationReady = () => {
    setAnnotationReady(true);
    setStatus(toolStatus(toolRef.current));
    if (!capture) {
      return;
    }
    const decodeMs = Math.round(performance.now() - loadStartedAt.current);
    void writeDiagnosticLog(
      "capture",
      `editor image ready: ${capture.width}x${capture.height} decode_ms=${decodeMs}`,
    );
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const interactiveMs = Math.round(performance.now() - loadStartedAt.current);
        void writeDiagnosticLog(
          "capture",
          `editor interactive: ${capture.width}x${capture.height} total_ms=${interactiveMs}`,
        );
      });
    });
  };

  const handleAnnotationLoadError = () => {
    setAnnotationReady(false);
    if (annotationSource && !annotationSource.imageSource.startsWith("data:image/")) {
      void getCaptureImage(annotationSource.id)
        .then((fallback) => {
          setCapture({
            id: fallback.id,
            path: fallback.dataUrl,
            width: fallback.width,
            height: fallback.height,
            dataUrl: fallback.dataUrl,
          });
          setAnnotationSource({
            id: fallback.id,
            imageSource: fallback.dataUrl,
            imageWidth: fallback.width,
            imageHeight: fallback.height,
            logicalWidth: fallback.width,
            logicalHeight: fallback.height,
            initialShapes: shapes,
          });
        })
        .catch(() => {
          setStatus("读取截图失败");
          setLoadError("截图加载失败");
        });
      return;
    }
    setStatus("读取截图失败");
    setLoadError("截图加载失败");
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
    loadStartedAt.current = performance.now();
    const imageSource = convertFileSrc(path);
    setShapes(annotations);
    setAnnotationReady(false);
    setUndoDepth(0);
    setRedoDepth(0);
    setCapture({
      id,
      path: imageSource,
      width,
      height,
      dataUrl: imageSource,
    });
    setAnnotationSource({
      id,
      imageSource,
      imageWidth: width,
      imageHeight: height,
      logicalWidth: width,
      logicalHeight: height,
      initialShapes: annotations,
    });
  };

  const applyEditorSource = (source: EditorSource) => {
    if (!source.id) {
      return;
    }
    const initialTool: Tool = "move";
    toolRef.current = initialTool;
    setTool(initialTool);
    setLoadError("");
    if (lastLoadedId.current === source.id) {
      setStatus(toolStatus(initialTool));
      return;
    }
    lastLoadedId.current = source.id;
    setAnnotationReady(false);
    setAnnotationSource(null);
    setShapes([]);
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
      .then(async (image) => {
        const annotations = await getCaptureAnnotations(image.id).catch(() => []);
        loadStartedAt.current = performance.now();
        setShapes(annotations);
        setCapture({
          id: image.id,
          path: image.dataUrl,
          width: image.width,
          height: image.height,
          dataUrl: image.dataUrl,
        });
        setAnnotationSource({
          id: image.id,
          imageSource: image.dataUrl,
          imageWidth: image.width,
          imageHeight: image.height,
          logicalWidth: image.width,
          logicalHeight: image.height,
          initialShapes: annotations,
        });
      })
      .catch((error) => {
        const message = `读取截图失败：${String(error)}`;
        setStatus(message);
        setLoadError(message);
      });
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

  useEffect(() => {
    if (!capture || !annotationReady) {
      return;
    }
    const timeout = window.setTimeout(() => {
      void saveCaptureAnnotations(capture.id, shapes).catch(
        (error) => setStatus(`保存标注失败：${String(error)}`),
      );
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [annotationReady, capture, shapes]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "z"
      ) {
        event.preventDefault();
        if (event.shiftKey) {
          annotationRef.current?.redo();
        } else {
          annotationRef.current?.undo();
        }
        return;
      }
      if (event.key !== "Escape") {
        return;
      }
      void handleClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  });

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

  const selectTool = (nextTool: Tool) => {
    toolRef.current = nextTool;
    setTool(nextTool);
    setStatus(toolStatus(nextTool));
  };

  const currentCanvasSnapshot = async (): Promise<string | null> => {
    try {
      if (!capture || !annotationRef.current) {
        setStatus("截图画布尚未准备完成");
        return null;
      }
      const bytes = await annotationRef.current.exportPng();
      const snapshotPath = await storeEditorSnapshot(capture.id, bytes);
      await saveCaptureAnnotationFromFile(
        capture.id,
        snapshotPath,
        annotationRef.current.getShapes(),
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
    if (capture) {
      await currentCanvasSnapshot();
    }
    await getCurrentWindow().hide();
  };

  const showAnnotationProperties = tool !== "move" && tool !== "select";

  return (
    <main className="editor-page" onPointerDown={handleBackgroundPointerDown}>
      <section className="editor-stage">
        <span className="editor-status">{status}</span>
        <div className="editor-scroll-area">
          <AnnotationCanvas
            ref={annotationRef}
            source={annotationSource}
            tool={tool}
            color={color}
            lineWidth={lineWidth}
            fontSize={fontSize}
            onHistoryChange={(nextUndoDepth, nextRedoDepth) => {
              setUndoDepth(nextUndoDepth);
              setRedoDepth(nextRedoDepth);
            }}
            onLoadError={handleAnnotationLoadError}
            onMoveRequest={() =>
              void getCurrentWindow()
                .startDragging()
                .catch((error) => setStatus(`移动窗口失败：${String(error)}`))
            }
            onReady={handleAnnotationReady}
            onSelectionChange={setHasSelectedShape}
            onShapesChange={setShapes}
            onStatus={setStatus}
          />
        </div>
        {!annotationReady && !loadError && (
          <div className="editor-loading">
            <span className="editor-spinner" />
            <strong>正在准备截图</strong>
            <small>图片加载完成后即可标注</small>
          </div>
        )}
        {!annotationReady && loadError && (
          <div className="editor-loading editor-load-error" role="alert">
            <strong>无法打开截图编辑器</strong>
            <small>{loadError}</small>
            <button type="button" onClick={() => void handleClose()}>
              关闭
            </button>
          </div>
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
        {showAnnotationProperties && (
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
        )}
        <div className="editor-actions">
          <button
            className="icon-button"
            aria-label="删除选中标注"
            title="删除选中标注"
            data-tooltip="删除选中标注"
            disabled={!hasSelectedShape}
            onClick={() => annotationRef.current?.deleteSelected()}
          >
            <Trash2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="撤销"
            title="撤销"
            data-tooltip="撤销"
            disabled={undoDepth === 0}
            onClick={() => annotationRef.current?.undo()}
          >
            <Undo2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="重做"
            title="重做"
            data-tooltip="重做"
            disabled={redoDepth === 0}
            onClick={() => annotationRef.current?.redo()}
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
