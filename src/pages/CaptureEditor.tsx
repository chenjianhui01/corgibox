import { errorText, t, useInterfaceLanguage } from "../lib/i18n";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  ShieldCheck,
  Copy,
  Download,
  Languages,
  Pin,
  Redo2,
  ScanText,
  Undo2,
  Trash2,
  X,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AnnotationTools,
  useAnnotationStyle,
  toolStatus,
} from "../components/AnnotationTools";
import {
  AnnotationCanvas,
  type AnnotationCanvasHandle,
  type AnnotationCanvasSource,
} from "../components/AnnotationCanvas";
import {
  confirmAction,
  chooseCaptureSavePath,
  captureSaveFileName,
  copyCaptureFile,
  getCaptureAnnotations,
  getEditorSession,
  getCaptureImage,
  ocrRecognizeCapture,
  pinCapture,
  saveCaptureAnnotations,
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

export function CaptureEditor() {
  useInterfaceLanguage();
  const params = new URLSearchParams(window.location.search);
  const initialId = params.get("id") ?? "";
  const initialPath = params.get("path") ?? "";
  const initialWidth = Number(params.get("width") ?? 0);
  const initialHeight = Number(params.get("height") ?? 0);
  const annotationRef = useRef<AnnotationCanvasHandle>(null);
  const loadStartedAt = useRef(performance.now());
  const [capture, setCapture] = useState<CaptureImage | null>(null);
  const part = capture?.id.match(/-part-(\d+)-of-(\d+)$/);
  const [annotationReady, setAnnotationReady] = useState(false);
  const [annotationSource, setAnnotationSource] =
    useState<AnnotationCanvasSource | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [hasSelectedShape, setHasSelectedShape] = useState(false);
  const [tool, setTool] = useState<Tool>("move");
  const toolRef = useRef<Tool>("move");
  const style = useAnnotationStyle(tool);
  const { color, lineWidth, fontSize } = style;
  const [status, setStatus] = useState(t("正在载入截图…"));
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
        const interactiveMs = Math.round(
          performance.now() - loadStartedAt.current,
        );
        void writeDiagnosticLog(
          "capture",
          `editor interactive: ${capture.width}x${capture.height} total_ms=${interactiveMs}`,
        );
      });
    });
  };

  const handleAnnotationLoadError = () => {
    setAnnotationReady(false);
    if (
      annotationSource &&
      !annotationSource.imageSource.startsWith("data:image/")
    ) {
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
          setStatus(t("读取截图失败"));
          setLoadError(t("截图加载失败"));
        });
      return;
    }
    setStatus(t("读取截图失败"));
    setLoadError(t("截图加载失败"));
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
      if (lastLoadedId.current && lastLoadedId.current !== id) return;
      setLoadError(t("无法读取标注，请重新打开截图"));
      return;
    }
    if (lastLoadedId.current && lastLoadedId.current !== id) return;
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
    setStatus(t("正在载入截图…"));
    void loadCaptureImage(source.id, source.path, source.width, source.height);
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
        const annotations = await getCaptureAnnotations(image.id);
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
        const message = t("读取截图失败：{0}", errorText(error));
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

  // 标注每次提交后立即使旧输出失效。拖动中的临时笔迹不写数据库。
  const draft = useRef<{
    id: string;
    shapes: Shape[];
    saved: ReturnType<typeof saveCaptureAnnotations>;
  } | null>(null);
  const persist = (id: string, current: Shape[]) => {
    if (draft.current?.id === id && draft.current.shapes === current) {
      return draft.current.saved;
    }
    const entry = {
      id,
      shapes: current,
      saved: saveCaptureAnnotations(id, current),
    };
    draft.current = entry;
    void entry.saved.catch((error) => {
      if (draft.current === entry) {
        draft.current = null;
        setStatus(t("保存标注失败：") + errorText(error));
      }
    });
    return entry.saved;
  };

  useEffect(() => {
    if (capture && annotationReady) void persist(capture.id, shapes);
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
    if (target.closest("button, input, select, textarea, label, a, canvas")) {
      return;
    }
    event.preventDefault();
    void getCurrentWindow()
      .startDragging()
      .catch((error) => setStatus(t("移动窗口失败：{0}", errorText(error))));
  };

  const selectTool = (nextTool: Tool) => {
    toolRef.current = nextTool;
    setTool(nextTool);
    setStatus(toolStatus(nextTool));
  };

  const exporting = useRef(false);
  const currentCanvasSnapshot = async (
    copy = false,
  ): Promise<string | null> => {
    if (exporting.current) return null;
    const canvas = annotationRef.current;
    if (!capture || !canvas || !annotationReady) {
      setStatus(t("截图画布尚未准备完成"));
      return null;
    }
    exporting.current = true;
    try {
      const current = canvas.getShapes();
      const saved = await persist(capture.id, current);
      if (current !== canvas.getShapes())
        throw new Error(t("标注已变化，请重试"));
      if (saved.path) {
        if (copy) await copyCaptureFile(saved.path);
        return saved.path;
      }
      let token: string | undefined;
      try {
        const bytes = await canvas.exportPng(async (part) => {
          token ??= await invoke<string>("begin_long_export", {
            id: capture.id,
            version: saved.version,
          });
          await invoke("append_long_export", part, {
            headers: { "x-export-id": token },
          });
        });
        if (current !== canvas.getShapes())
          throw new Error(t("标注已变化，请重试"));
        const path = token
          ? await invoke<string>("finish_long_export", { token, copy })
          : await storeEditorSnapshot(capture.id, bytes, saved.version, copy);
        token = undefined;
        saved.path = path;
        return path;
      } finally {
        if (token) await invoke("abort_long_export", { token }).catch(() => {});
      }
    } catch (error) {
      setStatus(t("生成当前图片失败：") + errorText(error));
      return null;
    } finally {
      exporting.current = false;
    }
  };

  const hideEditor = async () => {
    await getCurrentWindow().hide();
    lastLoadedId.current = "";
    draft.current = null;
    setAnnotationReady(false);
    setAnnotationSource(null);
    setCapture(null);
    setShapes([]);
  };

  const handleCopy = async () => {
    if (!(await currentCanvasSnapshot(true))) return;
    try {
      setStatus(t("当前编辑结果已复制到剪贴板"));
      await hideEditor();
    } catch (error) {
      setStatus(t("复制失败：{0}", errorText(error)));
    }
  };

  const handleSaveAs = async () => {
    const sourcePath = await currentCanvasSnapshot();
    if (!sourcePath || !capture) {
      return;
    }
    try {
      const path = await chooseCaptureSavePath(captureSaveFileName());
      if (!path) {
        return;
      }
      const savedPath = await saveCaptureCopyFromFile(sourcePath, path);
      setStatus(t("已另存为：{0}", savedPath));
      await hideEditor();
    } catch (error) {
      setStatus(t("另存失败：{0}", errorText(error)));
    }
  };

  const handlePin = async () => {
    const sourcePath = await currentCanvasSnapshot();
    if (!sourcePath || !capture) {
      return;
    }
    try {
      await pinCapture(capture.id);
      setStatus(t("当前截图已固定到桌面"));
      await hideEditor();
    } catch (error) {
      setStatus(t("固定到桌面失败：{0}", errorText(error)));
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
    setStatus(t("正在识别文字…"));
    try {
      await ocrRecognizeCapture({
        captureId: capture.id,
        force: false,
        options: { mode: "translate" },
      });
      setStatus(t("OCR 结果已打开"));
      await hideEditor();
    } catch (error) {
      setStatus(t("文字识别失败：{0}", errorText(error)));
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
    setStatus(t("正在识别并翻译…"));
    try {
      await ocrRecognizeCapture({
        captureId: capture.id,
        force: false,
        options: { mode: "raw" },
        autoTranslate: true,
      });
      setStatus(t("翻译结果已打开"));
      await hideEditor();
    } catch (error) {
      setStatus(t("截图翻译失败：{0}", errorText(error)));
    } finally {
      setOcrBusy(false);
    }
  };

  const [sealing, setSealing] = useState(false);
  const seal = async () => {
    if (!capture || sealing || ocrBusy || exporting.current) return;
    const id = capture.id;
    setSealing(true);
    try {
      if (
        !(await confirmAction(
          t(
            "将全部标注合并到当前记录，移除原图和旧识别结果，关闭关联贴图。无法撤销，不影响已复制或另存的内容。",
          ),
          t("永久遮挡"),
        ))
      )
        return;
      if (lastLoadedId.current !== id) return;
      const path = await currentCanvasSnapshot();
      if (path) await invoke("flatten_redaction", { id, path });
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      setSealing(false);
    }
  };
  const handleClose = async () => {
    if (sealing) return;
    if (
      capture &&
      annotationReady &&
      !loadError &&
      !(await currentCanvasSnapshot())
    )
      return;
    await hideEditor();
  };

  return (
    <main className="editor-page" onPointerDown={handleBackgroundPointerDown}>
      <section className="editor-stage" inert={sealing}>
        <span className="editor-status">
          {part &&
            t("长截图 ") +
              part[1] +
              "/" +
              part[2] +
              t(" · 所有分段已保存到历史 · ")}
          {status}
        </span>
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
                .catch((error) =>
                  setStatus(t("移动窗口失败：{0}", errorText(error))),
                )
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
            <strong>{t("正在准备截图")}</strong>
            <small>{t("图片加载完成后即可标注")}</small>
          </div>
        )}
        {!annotationReady && loadError && (
          <div className="editor-loading editor-load-error" role="alert">
            <strong>{t("无法打开截图编辑器")}</strong>
            <small>{loadError}</small>
            <button type="button" onClick={() => void handleClose()}>
              {t("关闭")}
            </button>
          </div>
        )}
      </section>

      <footer className="editor-bottom-bar">
        <div className="editor-drag-handle" data-tauri-drag-region>
          {t("截图标注")}
        </div>
        <AnnotationTools tool={tool} onSelect={selectTool} style={style} />
        <div className="editor-actions">
          {shapes.some((s) => s.tool === "redact") && (
            <button
              className="icon-button"
              disabled={ocrBusy || sealing}
              title={t("永久遮挡")}
              aria-label={t("永久遮挡")}
              onClick={() => void seal()}
            >
              <ShieldCheck size={17} />
            </button>
          )}
          <button
            className="icon-button"
            aria-label={t("删除选中标注")}
            title={t("删除选中标注")}
            data-tooltip={t("删除选中标注")}
            disabled={!hasSelectedShape}
            onClick={() => annotationRef.current?.deleteSelected()}
          >
            <Trash2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("撤销")}
            title={t("撤销")}
            data-tooltip={t("撤销")}
            disabled={undoDepth === 0}
            onClick={() => annotationRef.current?.undo()}
          >
            <Undo2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("重做")}
            title={t("重做")}
            data-tooltip={t("重做")}
            disabled={redoDepth === 0}
            onClick={() => annotationRef.current?.redo()}
          >
            <Redo2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("识别文字")}
            title={t("识别文字")}
            data-tooltip={t("OCR 识别文字")}
            disabled={ocrBusy}
            onClick={() => void handleOcr()}
          >
            <ScanText size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("翻译截图")}
            title={t("翻译截图")}
            data-tooltip={t("识别并翻译文字")}
            disabled={ocrBusy}
            onClick={() => void handleTranslate()}
          >
            <Languages size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("复制当前图片")}
            title={t("复制")}
            data-tooltip={t("复制当前图片")}
            onClick={() => void handleCopy()}
          >
            <Copy size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("另存为")}
            title={t("另存为")}
            data-tooltip={t("另存为 PNG")}
            onClick={() => void handleSaveAs()}
          >
            <Download size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("置顶悬浮")}
            title={t("置顶悬浮")}
            data-tooltip={t("固定到桌面")}
            onClick={() => void handlePin()}
          >
            <Pin size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("关闭标注窗口")}
            data-tooltip={t("关闭（Esc）")}
            onClick={() => void handleClose()}
          >
            <X size={18} />
          </button>
        </div>
      </footer>
    </main>
  );
}
