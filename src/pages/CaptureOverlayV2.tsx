import {
  ArrowUpRight,
  Blocks,
  ChevronLeft,
  Copy,
  GalleryVerticalEnd,
  Languages,
  LoaderCircle,
  MousePointer2,
  Pencil,
  Pin,
  Redo2,
  Save,
  ScanText,
  Square,
  Type,
  Undo2,
  Trash2,
  X,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AnnotationCanvas,
  type AnnotationCanvasHandle,
  type AnnotationCanvasSource,
} from "../components/AnnotationCanvas";
import {
  claimUnifiedCaptureOverlay,
  closeUnifiedCaptureOverlay,
  completeUnifiedAnnotatedCapture,
  completeUnifiedCaptureSelection,
  getUnifiedCaptureOverlay,
  getUnifiedWindowCandidates,
  markUnifiedCaptureOverlayPainted,
  startUnifiedLongCapture,
  type UnifiedCaptureAction,
  type UnifiedCaptureFrameReadyEvent,
  type UnifiedCaptureIntent,
  type UnifiedCaptureOverlayPayload,
  writeDiagnosticLog,
} from "../lib/tauri";
import type {
  AnnotationShape,
  EditorTool,
  WindowPickerWindow,
} from "../types";

type Point = { x: number; y: number };
type Selection = { x: number; y: number; width: number; height: number };

const EDITOR_TOOLS: Array<{
  id: EditorTool;
  label: string;
  icon: typeof Square;
}> = [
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

function rangeProgress(value: number, minimum: number, maximum: number) {
  const progress = ((value - minimum) / Math.max(maximum - minimum, 1)) * 100;
  return `${Math.min(100, Math.max(0, progress)).toFixed(1)}%`;
}

function pointFromEvent(
  event: React.PointerEvent<HTMLElement>,
): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.min(Math.max(0, event.clientX - rect.left), rect.width),
    y: Math.min(Math.max(0, event.clientY - rect.top), rect.height),
  };
}

function selectionFrom(start: Point, end: Point): Selection {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

function currentDisplayId(override?: number): number {
  if (override !== undefined) {
    return override;
  }
  return Number(
    new URLSearchParams(window.location.search).get("displayId") ?? "",
  );
}

function currentIntent(override?: UnifiedCaptureIntent): UnifiedCaptureIntent {
  if (override) {
    return override;
  }
  return (
    (new URLSearchParams(window.location.search).get(
      "intent",
    ) as UnifiedCaptureIntent | null) ?? "region"
  );
}

export function CaptureOverlayV2({
  displayId: displayIdOverride,
  intent: intentOverride,
}: {
  displayId?: number;
  intent?: UnifiedCaptureIntent;
} = {}) {
  const displayId = currentDisplayId(displayIdOverride);
  const intent = currentIntent(intentOverride);
  const startPoint = useRef<Point | null>(null);
  const claiming = useRef(false);
  const annotationRef = useRef<AnnotationCanvasHandle>(null);
  const mountedAt = useRef(performance.now());
  const payloadId = useRef("");
  const [payload, setPayload] =
    useState<UnifiedCaptureOverlayPayload | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [activeAction, setActiveAction] = useState<UnifiedCaptureAction | null>(
    null,
  );
  const [selectionLocked, setSelectionLocked] = useState(false);
  const [windowCandidates, setWindowCandidates] = useState<WindowPickerWindow[]>(
    [],
  );
  const [activeWindowId, setActiveWindowId] = useState<number | null>(null);
  const [hasEditor, setHasEditor] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editorTool, setEditorTool] = useState<EditorTool>("rect");
  const [annotationColor, setAnnotationColor] = useState("#ff3b30");
  const [annotationLineWidth, setAnnotationLineWidth] = useState(4);
  const [annotationFontSize, setAnnotationFontSize] =
    useState(DEFAULT_FONT_SIZE);
  const [annotationShapes, setAnnotationShapes] = useState<AnnotationShape[]>(
    [],
  );
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [hasSelectedAnnotation, setHasSelectedAnnotation] = useState(false);
  const [annotationReady, setAnnotationReady] = useState(false);
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    if (!Number.isInteger(displayId) || displayId <= 0) {
      void closeUnifiedCaptureOverlay();
      return;
    }
    void getUnifiedCaptureOverlay(displayId)
      .then((nextPayload) => {
        payloadId.current = nextPayload?.id ?? "";
        setPreviewReady(!nextPayload?.previewPath);
        setPayload(nextPayload);
        void writeDiagnosticLog(
          "capture",
          `overlay-v2 payload received frontend_ms=${Math.round(performance.now() - mountedAt.current)}`,
        );
      })
      .catch((error: unknown) => {
        void writeDiagnosticLog(
          "capture",
          `overlay-v2 payload failed: ${String(error)}`,
          "error",
        );
      });
  }, [displayId]);

  useEffect(() => {
    if (!payload) {
      return;
    }
    let disposed = false;
    const firstFrame = window.requestAnimationFrame(() => {
      const secondFrame = window.requestAnimationFrame(() => {
        if (!disposed) {
          void markUnifiedCaptureOverlayPainted(payload.id, displayId).catch(
            (error: unknown) => {
              void writeDiagnosticLog(
                "capture",
                `overlay-v2 painted notification failed: ${String(error)}`,
                "error",
              );
            },
          );
        }
      });
      if (disposed) {
        window.cancelAnimationFrame(secondFrame);
      }
    });
    return () => {
      disposed = true;
      window.cancelAnimationFrame(firstFrame);
    };
  }, [displayId, payload?.id]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<UnifiedCaptureFrameReadyEvent>(
      "capture-overlay-v2-frame-ready",
      (event) => {
        if (
          disposed ||
          event.payload.id !== payloadId.current ||
          event.payload.displayId !== displayId
        ) {
          return;
        }
        setPayload((current) =>
          current && current.id === event.payload.id
            ? { ...current, frameReady: true }
            : current,
        );
      },
    ).then((dispose) => {
      if (disposed) {
        dispose();
      } else {
        unlisten = dispose;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [displayId]);

  useEffect(() => {
    if (!payload || payload.frameReady) {
      return;
    }
    let disposed = false;
    const timer = window.setInterval(() => {
      void getUnifiedCaptureOverlay(displayId)
        .then((nextPayload) => {
          if (!disposed && nextPayload?.frameReady) {
            setPayload(nextPayload);
          }
        })
        .catch(() => {
          // The helper readiness event remains the primary synchronization path.
        });
    }, 50);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [displayId, payload]);

  useEffect(() => {
    if (!payload || !frameReady) {
      return;
    }
    if (intent === "window") {
      void getUnifiedWindowCandidates(payload.id, displayId)
        .then(setWindowCandidates)
        .catch((error: unknown) => {
          setActionError("无法读取窗口列表");
          void writeDiagnosticLog(
            "capture",
            `overlay-v2 window candidates failed: ${String(error)}`,
            "error",
          );
        });
      return;
    }
    if (intent === "fullscreen") {
      void claimUnifiedCaptureOverlay(payload.id, displayId).then((claimed) => {
        if (!claimed) {
          setSelectionLocked(true);
          return;
        }
        setSelection({
          x: 0,
          y: 0,
          width: payload.logicalWidth,
          height: payload.logicalHeight,
        });
      });
    }
  }, [displayId, frameReady, intent, payload]);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void listen<number>("capture-overlay-v2-selected", (event) => {
      const locked = event.payload !== displayId;
      setSelectionLocked(locked);
      if (locked) {
        startPoint.current = null;
        setSelection(null);
      }
    }).then((unlisten) => {
      if (cancelled) {
        unlisten();
      } else {
        dispose = unlisten;
      }
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [displayId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (editing) {
          setEditing(false);
          return;
        }
        void closeUnifiedCaptureOverlay();
      }
      if (
        editing &&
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
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editing]);

  const annotationSource = useMemo<AnnotationCanvasSource | null>(() => {
    if (!payload || !selection) {
      return null;
    }
    return {
      id: `${payload.id}-${payload.displayId}`,
      imageSource: convertFileSrc(payload.imagePath),
      imageWidth: Math.round(payload.logicalWidth * payload.scale),
      imageHeight: Math.round(payload.logicalHeight * payload.scale),
      logicalWidth: payload.logicalWidth,
      logicalHeight: payload.logicalHeight,
      crop: selection,
      initialShapes: [],
    };
  }, [
    payload,
    selection?.x,
    selection?.y,
    selection?.width,
    selection?.height,
  ]);

  const toolbarAbove =
    selection !== null && selection.y + selection.height > window.innerHeight - 68;
  const toolbarWidth = editing ? 760 : 310;
  const toolbarLeft =
    selection === null
      ? 8
      : Math.max(8, Math.min(selection.x, window.innerWidth - toolbarWidth));
  const toolbarTop =
    selection === null
      ? 8
      : toolbarAbove
        ? Math.max(8, selection.y - 52)
        : Math.min(window.innerHeight - 52, selection.y + selection.height + 8);

  const completeSelection = async (
    action: UnifiedCaptureAction,
    selectionOverride: Selection | null = selection,
  ) => {
    if (!payload || !selectionOverride || activeAction) {
      return;
    }
    const startedAt = performance.now();
    setActiveAction(action);
    setActionError("");
    void writeDiagnosticLog("capture", `overlay-v2 action requested action=${action}`);
    try {
      if (action === "long") {
        await startUnifiedLongCapture(
          payload.id,
          displayId,
          selectionOverride,
        );
        return;
      }
      const record =
        hasEditor && annotationRef.current
          ? await annotationRef.current
              .exportPng()
              .then((bytes) =>
                completeUnifiedAnnotatedCapture(
                  payload.id,
                  displayId,
                  action,
                  bytes,
                ),
              )
          : await completeUnifiedCaptureSelection(
              payload.id,
              displayId,
              selectionOverride,
              action,
            );
      void writeDiagnosticLog(
        "capture",
        `overlay-v2 action=${action} capture=${record.id} frontend_ms=${Math.round(performance.now() - startedAt)}`,
      );
      await closeUnifiedCaptureOverlay();
    } catch (error) {
      setActiveAction(null);
      const labels: Record<UnifiedCaptureAction, string> = {
        copy: "复制",
        edit: "编辑",
        long: "长截图",
        ocr: "OCR",
        pin: "贴图",
        save: "保存",
        "silent-ocr": "静默 OCR",
        translate: "翻译",
      };
      setActionError(`${labels[action]}失败，请重试`);
      void writeDiagnosticLog(
        "capture",
        `overlay-v2 action=${action} failed: ${String(error)}`,
        "error",
      );
    }
  };

  return (
    <main
      className={`capture-overlay-v2${frameReady ? " is-ready" : ""}${selectionLocked ? " is-locked" : ""}`}
      onPointerDown={(event) => {
        if (
          !frameReady ||
          intent === "fullscreen" ||
          activeAction ||
          selectionLocked ||
          hasEditor ||
          claiming.current ||
          event.button !== 0
        ) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        const point = pointFromEvent(event);
        if (intent === "window") {
          const candidate = windowCandidates.find(
            (item) =>
              point.x >= item.x &&
              point.x <= item.x + item.width &&
              point.y >= item.y &&
              point.y <= item.y + item.height,
          );
          if (!candidate) {
            return;
          }
          claiming.current = true;
          setActiveWindowId(candidate.id);
          void claimUnifiedCaptureOverlay(payload!.id, displayId)
            .then((claimed) => {
              if (!claimed) {
                setSelectionLocked(true);
                return;
              }
              setSelection({
                x: candidate.x,
                y: candidate.y,
                width: candidate.width,
                height: candidate.height,
              });
            })
            .catch(() => setSelectionLocked(true))
            .finally(() => {
              claiming.current = false;
            });
          return;
        }
        claiming.current = true;
        void claimUnifiedCaptureOverlay(payload!.id, displayId)
          .then((claimed) => {
            if (!claimed) {
              setSelectionLocked(true);
              return;
            }
            startPoint.current = point;
            setSelection(selectionFrom(point, point));
          })
          .catch((error: unknown) => {
            setSelectionLocked(true);
            void writeDiagnosticLog(
              "capture",
              `overlay-v2 claim failed: ${String(error)}`,
              "error",
            );
          })
          .finally(() => {
            claiming.current = false;
          });
      }}
      onPointerMove={(event) => {
        if (intent === "window" && !selection) {
          const point = pointFromEvent(event);
          const candidate = windowCandidates.find(
            (item) =>
              point.x >= item.x &&
              point.x <= item.x + item.width &&
              point.y >= item.y &&
              point.y <= item.y + item.height,
          );
          setActiveWindowId(candidate?.id ?? null);
          return;
        }
        if (startPoint.current) {
          setSelection(selectionFrom(startPoint.current, pointFromEvent(event)));
        }
      }}
      onPointerUp={(event) => {
        if (startPoint.current) {
          const nextSelection = selectionFrom(
            startPoint.current,
            pointFromEvent(event),
          );
          setSelection(nextSelection);
          if (nextSelection.width > 4 && nextSelection.height > 4) {
            const above =
              nextSelection.y + nextSelection.height >
              window.innerHeight - 68;
            const left = Math.max(
              8,
              Math.min(nextSelection.x, window.innerWidth - 270),
            );
            const top = above
              ? Math.max(8, nextSelection.y - 52)
              : Math.min(
                  window.innerHeight - 52,
                  nextSelection.y + nextSelection.height + 8,
                );
            void writeDiagnosticLog(
              "capture",
              `overlay-v2 selection x=${Math.round(nextSelection.x)} y=${Math.round(nextSelection.y)} width=${Math.round(nextSelection.width)} height=${Math.round(nextSelection.height)} toolbar=${Math.round(left)},${Math.round(top)}`,
            );
            if (
              intent === "ocr" ||
              intent === "silent-ocr" ||
              intent === "long"
            ) {
              const action: UnifiedCaptureAction =
                intent === "long"
                  ? "long"
                  : intent === "silent-ocr"
                    ? "silent-ocr"
                    : "ocr";
              void completeSelection(action, nextSelection);
            }
          }
          startPoint.current = null;
        }
      }}
      onPointerCancel={() => {
        startPoint.current = null;
      }}
    >
      {payload?.previewPath && (
        <img
          className={`capture-overlay-v2-frame is-preview${previewReady ? " preview-ready" : ""}`}
          src={convertFileSrc(payload.previewPath)}
          alt=""
          draggable={false}
          onLoad={() => setPreviewReady(true)}
          onError={() => {
            setPreviewReady(true);
            void writeDiagnosticLog(
              "capture",
              "overlay-v2 frozen preview failed to load",
              "error",
            );
          }}
        />
      )}
      {payload?.frameReady && (
        <img
          className="capture-overlay-v2-frame is-final"
          src={convertFileSrc(payload.imagePath)}
          alt=""
          draggable={false}
          onLoad={() => {
            setFrameReady(true);
            void writeDiagnosticLog(
              "capture",
              `overlay-v2 interactive frontend_ms=${Math.round(performance.now() - mountedAt.current)}`,
            );
          }}
          onError={() => {
            void writeDiagnosticLog(
              "capture",
              "overlay-v2 frozen image failed to load",
              "error",
            );
            void closeUnifiedCaptureOverlay();
          }}
        />
      )}
      {(!selection || selection.width <= 4 || selection.height <= 4) && (
        <div className="capture-overlay-v2-dim" />
      )}
      {intent === "window" &&
        !selection &&
        windowCandidates.map((item) => (
          <div
            key={item.id}
            className={`capture-overlay-v2-window-candidate${activeWindowId === item.id ? " active" : ""}`}
            style={{
              left: item.x,
              top: item.y,
              width: item.width,
              height: item.height,
            }}
          >
            {activeWindowId === item.id && (
              <span className="capture-overlay-v2-window-label">
                <strong>{item.ownerName}</strong>
                {item.title && <span>{item.title}</span>}
              </span>
            )}
          </div>
        ))}
      {selection && selection.width > 4 && selection.height > 4 && (
        <>
          <div
            className="capture-overlay-v2-selection"
            style={{
              left: selection.x,
              top: selection.y,
              width: selection.width,
              height: selection.height,
            }}
          />
          {hasEditor && annotationSource && (
            <div
              className={`capture-overlay-v2-editor-canvas${editing ? " is-editing" : ""}${annotationReady ? " is-ready" : ""}`}
              style={{
                left: selection.x,
                top: selection.y,
                width: selection.width,
                height: selection.height,
                pointerEvents: editing && annotationReady ? "auto" : "none",
              }}
            >
              <AnnotationCanvas
                ref={annotationRef}
                source={annotationSource}
                tool={editorTool}
                active={editing}
                color={annotationColor}
                lineWidth={annotationLineWidth}
                fontSize={annotationFontSize}
                onHistoryChange={(nextUndo, nextRedo) => {
                  setUndoDepth(nextUndo);
                  setRedoDepth(nextRedo);
                }}
                onLoadError={() => {
                  setActionError("标注画布加载失败，请重试");
                  setHasEditor(false);
                  setEditing(false);
                }}
                onReady={() => setAnnotationReady(true)}
                onSelectionChange={setHasSelectedAnnotation}
                onShapesChange={setAnnotationShapes}
              />
            </div>
          )}
          <div
            className={`capture-overlay-v2-toolbar${editing ? " is-editing" : ""}${activeAction ? " is-busy" : ""}`}
            data-tooltip-placement={toolbarTop < 48 ? "bottom" : "top"}
            style={{
              left: toolbarLeft,
              top: toolbarTop,
            }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {editing ? (
              <>
                <button
                  type="button"
                  aria-label="退出编辑"
                  data-tooltip="退出编辑"
                  disabled={activeAction !== null}
                  onClick={() => setEditing(false)}
                >
                  <ChevronLeft size={16} />
                </button>
                <span className="capture-overlay-v2-toolbar-divider" />
                {EDITOR_TOOLS.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    className={editorTool === id ? "active" : ""}
                    aria-label={label}
                    data-tooltip={label}
                    disabled={activeAction !== null}
                    onClick={() => setEditorTool(id)}
                  >
                    <Icon size={16} />
                  </button>
                ))}
                {editorTool !== "select" && editorTool !== "mosaic" && (
                  <label
                    className="capture-overlay-v2-color"
                    data-tooltip="标注颜色"
                  >
                    <input
                      aria-label="颜色"
                      type="color"
                      value={annotationColor}
                      onChange={(event) =>
                        setAnnotationColor(event.target.value)
                      }
                    />
                  </label>
                )}
                {editorTool !== "select" && editorTool === "text" ? (
                  <label className="capture-overlay-v2-property">
                    字号
                    <input
                      aria-label="字号"
                      type="range"
                      min={MIN_FONT_SIZE}
                      max={MAX_FONT_SIZE}
                      step="2"
                      value={annotationFontSize}
                      style={
                        {
                          "--range-progress": rangeProgress(
                            annotationFontSize,
                            MIN_FONT_SIZE,
                            MAX_FONT_SIZE,
                          ),
                        } as React.CSSProperties
                      }
                      onChange={(event) =>
                        setAnnotationFontSize(Number(event.target.value))
                      }
                    />
                  </label>
                ) : editorTool !== "select" ? (
                  <label className="capture-overlay-v2-property">
                    {editorTool === "mosaic" ? "范围" : "粗细"}
                    <input
                      aria-label={
                        editorTool === "mosaic" ? "范围" : "粗细"
                      }
                      type="range"
                      min="2"
                      max="12"
                      value={annotationLineWidth}
                      style={
                        {
                          "--range-progress": rangeProgress(
                            annotationLineWidth,
                            2,
                            12,
                          ),
                        } as React.CSSProperties
                      }
                      onChange={(event) =>
                        setAnnotationLineWidth(Number(event.target.value))
                      }
                    />
                  </label>
                ) : null}
                <span className="capture-overlay-v2-toolbar-divider" />
                <button
                  type="button"
                  aria-label="删除选中标注"
                  data-tooltip="删除选中标注"
                  disabled={!hasSelectedAnnotation || activeAction !== null}
                  onClick={() => annotationRef.current?.deleteSelected()}
                >
                  <Trash2 size={16} />
                </button>
                <button
                  type="button"
                  aria-label="撤销"
                  data-tooltip="撤销"
                  disabled={undoDepth === 0 || activeAction !== null}
                  onClick={() => annotationRef.current?.undo()}
                >
                  <Undo2 size={16} />
                </button>
                <button
                  type="button"
                  aria-label="重做"
                  data-tooltip="重做"
                  disabled={redoDepth === 0 || activeAction !== null}
                  onClick={() => annotationRef.current?.redo()}
                >
                  <Redo2 size={16} />
                </button>
                <span className="capture-overlay-v2-toolbar-divider" />
              </>
            ) : (
              <>
                <button
                  type="button"
                  aria-label="编辑截图"
                  data-tooltip="编辑截图"
                  disabled={activeAction !== null}
                  onClick={() => {
                    setActionError("");
                    setHasEditor(true);
                    setEditing(true);
                  }}
                >
                  <Pencil size={16} />
                </button>
                <span className="capture-overlay-v2-toolbar-divider" />
              </>
            )}
            <button
              type="button"
              aria-label="复制截图"
              data-tooltip="复制截图"
              disabled={activeAction !== null || (hasEditor && !annotationReady)}
              onClick={() => void completeSelection("copy")}
            >
              {activeAction === "copy" ? (
                <LoaderCircle className="capture-overlay-v2-spinner" size={16} />
              ) : (
                <Copy size={16} />
              )}
            </button>
            <button
              type="button"
              aria-label="贴到桌面"
              data-tooltip="贴到桌面"
              disabled={activeAction !== null || (hasEditor && !annotationReady)}
              onClick={() => void completeSelection("pin")}
            >
              {activeAction === "pin" ? (
                <LoaderCircle className="capture-overlay-v2-spinner" size={16} />
              ) : (
                <Pin size={16} />
              )}
            </button>
            <button
              type="button"
              aria-label="另存截图"
              data-tooltip="另存截图"
              disabled={activeAction !== null || (hasEditor && !annotationReady)}
              onClick={() => void completeSelection("save")}
            >
              {activeAction === "save" ? (
                <LoaderCircle className="capture-overlay-v2-spinner" size={16} />
              ) : (
                <Save size={16} />
              )}
            </button>
            <button
              type="button"
              aria-label="识别截图文字"
              data-tooltip="识别截图文字"
              disabled={activeAction !== null || (hasEditor && !annotationReady)}
              onClick={() => void completeSelection("ocr")}
            >
              {activeAction === "ocr" ? (
                <LoaderCircle className="capture-overlay-v2-spinner" size={16} />
              ) : (
                <ScanText size={16} />
              )}
            </button>
            <button
              type="button"
              aria-label="长截图"
              data-tooltip="长截图"
              disabled={activeAction !== null || (hasEditor && !annotationReady)}
              onClick={() => void completeSelection("long")}
            >
              {activeAction === "long" ? (
                <LoaderCircle className="capture-overlay-v2-spinner" size={16} />
              ) : (
                <GalleryVerticalEnd size={16} />
              )}
            </button>
            <button
              type="button"
              aria-label="翻译截图"
              data-tooltip="翻译截图"
              disabled={activeAction !== null || (hasEditor && !annotationReady)}
              onClick={() => void completeSelection("translate")}
            >
              {activeAction === "translate" ? (
                <LoaderCircle className="capture-overlay-v2-spinner" size={16} />
              ) : (
                <Languages size={16} />
              )}
            </button>
            <button
              type="button"
              aria-label="关闭覆盖层"
              data-tooltip="关闭覆盖层（Esc）"
              disabled={activeAction !== null}
              onClick={() => void closeUnifiedCaptureOverlay()}
            >
              <X size={16} />
            </button>
          </div>
          {actionError && (
            <div
              className="capture-overlay-v2-error"
              role="alert"
              style={{
                left: toolbarLeft,
                top: Math.min(window.innerHeight - 28, toolbarTop + 48),
              }}
            >
              {actionError}
            </div>
          )}
        </>
      )}
    </main>
  );
}
