import {
  ArrowUpRight,
  Blocks,
  ChevronLeft,
  Copy,
  GalleryVerticalEnd,
  Languages,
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
import { CaptureAssist } from "../components/CaptureAssist";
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
  prepareOverlayImage,
  type OverlayImage,
  startUnifiedLongCapture,
  type UnifiedCaptureAction,
  type UnifiedCaptureFrameReadyEvent,
  type UnifiedCaptureIntent,
  type UnifiedCaptureOverlayPayload,
  writeDiagnosticLog,
} from "../lib/tauri";
import type { EditorTool, WindowPickerWindow } from "../types";

import {
  dragSelection,
  handles,
  moveSelection,
  windowAt,
  type Drag,
  type Point,
  type Selection,
} from "../lib/captureSelection";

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

function pointFromEvent(event: React.PointerEvent<HTMLElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.min(Math.max(0, event.clientX - rect.left), rect.width),
    y: Math.min(Math.max(0, event.clientY - rect.top), rect.height),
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
  const [session, setSession] = useState<UnifiedCaptureOverlayPayload | null>(
    null,
  );
  useEffect(() => {
    if (!Number.isInteger(displayId) || displayId <= 0) return;
    let disposed = false;
    let received = false;
    const subscriptions = [
      listen<UnifiedCaptureOverlayPayload>(
        "capture-overlay-v2-session",
        ({ payload }) => {
          if (disposed || payload.displayId !== displayId) return;
          received = true;
          setSession(payload);
        },
      ),
      listen<string>("capture-overlay-v2-ended", ({ payload }) => {
        if (!disposed)
          setSession((current) => (current?.id === payload ? null : current));
      }),
    ];
    void getUnifiedCaptureOverlay(displayId)
      .then((next) => {
        if (!disposed && !received) setSession(next);
      })
      .catch((error) => {
        void writeDiagnosticLog(
          "capture",
          `overlay-v2 payload failed: ${String(error)}`,
          "error",
        );
      });
    return () => {
      disposed = true;
      subscriptions.forEach(
        (subscription) => void subscription.then((unlisten) => unlisten()),
      );
    };
  }, [displayId]);

  // 页面和监听器常驻，每轮重新挂载交互组件，清空画布、选区和待执行操作。
  return session ? (
    <OverlaySession
      key={session.id}
      initial={session}
      intent={intentOverride ?? session.intent ?? currentIntent()}
    />
  ) : null;
}

function OverlaySession({
  initial,
  intent,
}: {
  initial: UnifiedCaptureOverlayPayload;
  intent: UnifiedCaptureIntent;
}) {
  const displayId = initial.displayId;
  const drag = useRef<Drag | null>(null);
  const snapTarget = useRef<Selection | null>(null);
  const [dragging, setDragging] = useState(false);
  const [claimed, setClaimed] = useState(false);
  const pending = useRef<{
    action: UnifiedCaptureAction;
    startedAt: number;
  } | null>(null);
  const claiming = useRef(false);
  const annotationRef = useRef<AnnotationCanvasHandle>(null);
  const mountedAt = useRef(performance.now());
  const [payload, setPayload] = useState(initial);
  const previewFrame = useRef<HTMLImageElement>(null);
  const finalFrame = useRef<HTMLImageElement>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [fileReady, setFileReady] = useState(false);
  const [fallbackImage, setFallbackImage] = useState<OverlayImage | null>(null);
  const [editorImage, setEditorImage] = useState<OverlayImage | null>(null);
  const frameReady = fileReady || (payload.memoryBacked && previewReady);
  const interactive =
    frameReady ||
    (previewReady && intent !== "window" && intent !== "fullscreen");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [activeAction, setActiveAction] = useState<UnifiedCaptureAction | null>(
    null,
  );
  const [selectionLocked, setSelectionLocked] = useState(false);
  const [windowCandidates, setWindowCandidates] = useState<
    WindowPickerWindow[]
  >([]);
  const [activeWindowId, setActiveWindowId] = useState<number | null>(null);
  const [hasEditor, setHasEditor] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editorTool, setEditorTool] = useState<EditorTool>("rect");
  const [annotationColor, setAnnotationColor] = useState("#ff3b30");
  const [annotationLineWidth, setAnnotationLineWidth] = useState(4);
  const [annotationFontSize, setAnnotationFontSize] =
    useState(DEFAULT_FONT_SIZE);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [hasSelectedAnnotation, setHasSelectedAnnotation] = useState(false);
  const [annotationReady, setAnnotationReady] = useState(false);
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    if (!payload.memoryBacked || !hasEditor || !selection || !frameReady)
      return;
    let disposed = false;
    void prepareOverlayImage(payload.id, displayId, selection)
      .then((image) => {
        if (!disposed) setEditorImage(image);
      })
      .catch((error) => {
        if (disposed) return;
        setHasEditor(false);
        setEditing(false);
        setActionError("无法载入无损选区，请重试或重新截图");
        void writeDiagnosticLog(
          "capture",
          `overlay-v2 editor crop failed: ${String(error)}`,
          "error",
        );
      });
    return () => {
      disposed = true;
    };
  }, [
    payload.id,
    payload.memoryBacked,
    displayId,
    hasEditor,
    selection,
    frameReady,
  ]);

  const canPaint = !payload.memoryBacked || frameReady;
  useEffect(() => {
    if (!canPaint) return;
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
  }, [displayId, payload.id, canPaint]);

  useEffect(() => {
    if (initial.frameReady) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<UnifiedCaptureFrameReadyEvent>(
      "capture-overlay-v2-frame-ready",
      (event) => {
        if (
          disposed ||
          event.payload.id !== initial.id ||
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
          if (
            !disposed &&
            nextPayload?.frameReady &&
            nextPayload.id === payload.id
          ) {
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
    if (intent === "window" || intent === "region") {
      void getUnifiedWindowCandidates(payload.id, displayId)
        .then(setWindowCandidates)
        .catch((error: unknown) => {
          if (intent === "window") setActionError("无法读取窗口列表");
          void writeDiagnosticLog(
            "capture",
            `overlay-v2 window candidates failed: ${String(error)}`,
            "error",
          );
        });
    }
  }, [displayId, intent, payload.id]);

  useEffect(() => {
    if (intent === "fullscreen" && frameReady) {
      void claimUnifiedCaptureOverlay(payload.id, displayId).then((claimed) => {
        if (!claimed) {
          setSelectionLocked(true);
          return;
        }
        setClaimed(true);
        setSelection({
          x: 0,
          y: 0,
          width: payload.logicalWidth,
          height: payload.logicalHeight,
        });
      });
    }
  }, [displayId, intent, payload, frameReady]);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void listen<UnifiedCaptureFrameReadyEvent>(
      "capture-overlay-v2-selected",
      (event) => {
        if (cancelled || event.payload.id !== initial.id) return;
        const locked = event.payload.displayId !== displayId;
        setSelectionLocked(locked);
        if (locked) {
          drag.current = null;
          pending.current = null;
          setDragging(false);
          setClaimed(false);
          setSelection(null);
        }
      },
    ).then((unlisten) => {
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
    if (interactive) {
      void writeDiagnosticLog(
        "capture",
        `overlay-v2 interactive frontend_ms=${Math.round(performance.now() - mountedAt.current)}`,
      );
    }
  }, [interactive]);

  const annotationSource = useMemo<AnnotationCanvasSource | null>(() => {
    if (!payload || !selection) {
      return null;
    }
    if (payload.memoryBacked) {
      if (!editorImage) return null;
      return {
        id: payload.id,
        imageSource: convertFileSrc(editorImage.path),
        imageWidth: editorImage.width,
        imageHeight: editorImage.height,
        logicalWidth: selection.width,
        logicalHeight: selection.height,
      };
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
    editorImage,
    selection?.x,
    selection?.y,
    selection?.width,
    selection?.height,
  ]);

  const toolbarAbove =
    selection !== null &&
    selection.y + selection.height > window.innerHeight - 68;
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

  const adjustable =
    intent === "region" && !hasEditor && !activeAction && !selectionLocked;
  const claimSelection = () => {
    if (claimed) return;
    claiming.current = true;
    void claimUnifiedCaptureOverlay(payload.id, displayId)
      .catch((error: unknown) => {
        void writeDiagnosticLog(
          "capture",
          `overlay-v2 claim failed: ${String(error)}`,
          "error",
        );
        return false;
      })
      .then((won) => {
        claiming.current = false;
        if (won) {
          setClaimed(true);
        } else {
          drag.current = null;
          pending.current = null;
          setSelectionLocked(true);
          setDragging(false);
          setSelection(null);
        }
      });
  };
  const completeSelection = (action: UnifiedCaptureAction) => {
    if (
      activeAction ||
      pending.current ||
      selectionLocked ||
      drag.current ||
      (hasEditor && !annotationReady)
    ) {
      return;
    }
    pending.current = { action, startedAt: performance.now() };
    setActiveAction(action);
    setActionError("");
    void writeDiagnosticLog(
      "capture",
      `overlay-v2 action requested action=${action}`,
    );
  };

  // 预览可用于选区定位，所有输出都必须等无损原图和当前屏幕的选择权就绪。
  useEffect(() => {
    if (
      !activeAction ||
      !pending.current ||
      !payload ||
      !selection ||
      !frameReady ||
      !claimed ||
      selectionLocked
    ) {
      return;
    }
    const { action, startedAt } = pending.current;
    pending.current = null;
    void runAction(payload.id, selection, action, startedAt);
  }, [activeAction, payload, selection, frameReady, claimed, selectionLocked]);

  const runAction = async (
    id: string,
    selectionOverride: Selection,
    action: UnifiedCaptureAction,
    startedAt: number,
  ) => {
    try {
      if (action === "long") {
        await startUnifiedLongCapture(id, displayId, selectionOverride);
        return;
      }
      const record =
        hasEditor && annotationRef.current
          ? await annotationRef.current
              .exportPng()
              .then((bytes) =>
                completeUnifiedAnnotatedCapture(id, displayId, action, bytes),
              )
          : await completeUnifiedCaptureSelection(
              id,
              displayId,
              selectionOverride,
              action,
            );
      void writeDiagnosticLog(
        "capture",
        `overlay-v2 action=${action} capture=${record.id} frontend_ms=${Math.round(performance.now() - startedAt)}`,
      );
      await closeUnifiedCaptureOverlay(payload.id);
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
      setActionError(
        String(error).includes("冻结原图已失效")
          ? "冻结原图已失效，请按 Esc 后重新截图"
          : `${labels[action]}失败，请重试`,
      );
      void writeDiagnosticLog(
        "capture",
        `overlay-v2 action=${action} failed: ${String(error)}`,
        "error",
      );
    }
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        if (editing) {
          setEditing(false);
          return;
        }
        pending.current = null;
        drag.current = null;
        void closeUnifiedCaptureOverlay(payload.id);
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.matches("input, textarea, select"))
      )
        return;
      if (
        editing &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "z"
      ) {
        event.preventDefault();
        if (event.shiftKey) annotationRef.current?.redo();
        else annotationRef.current?.undo();
        return;
      }
      if (
        !payload ||
        !selection ||
        selection.width <= 4 ||
        selection.height <= 4 ||
        drag.current ||
        activeAction ||
        selectionLocked ||
        event.altKey ||
        event.ctrlKey
      )
        return;
      if (
        (event.key === "Enter" &&
          !event.metaKey &&
          !(event.target instanceof HTMLButtonElement)) ||
        (event.metaKey && event.key.toLowerCase() === "c" && !event.shiftKey)
      ) {
        event.preventDefault();
        if (!event.repeat) completeSelection("copy");
        return;
      }
      if (!adjustable || event.metaKey || !event.key.startsWith("Arrow"))
        return;
      const delta = (event.shiftKey ? 10 : 1) / (payload.scale || 1);
      const directions: Record<string, [number, number]> = {
        ArrowLeft: [-delta, 0],
        ArrowRight: [delta, 0],
        ArrowUp: [0, -delta],
        ArrowDown: [0, delta],
      };
      const offset = directions[event.key];
      if (!offset) return;
      event.preventDefault();
      setSelection(moveSelection(selection, offset[0], offset[1], payload));
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  return (
    <main
      className={`capture-overlay-v2${interactive ? " is-ready" : ""}${selectionLocked ? " is-locked" : ""}`}
      onPointerDown={(event) => {
        if (
          !interactive ||
          !payload ||
          drag.current ||
          intent === "fullscreen" ||
          activeAction ||
          selectionLocked ||
          hasEditor ||
          claiming.current ||
          event.button !== 0
        ) {
          return;
        }
        const target = event.target as HTMLElement;
        target.setPointerCapture(event.pointerId);
        const point = pointFromEvent(event);
        if (intent === "window") {
          const candidate = windowAt(windowCandidates, point);
          if (!candidate) {
            return;
          }
          claiming.current = true;
          setActiveWindowId(candidate.id);
          void claimUnifiedCaptureOverlay(payload.id, displayId)
            .then((claimed) => {
              if (!claimed) {
                setSelectionLocked(true);
                return;
              }
              setClaimed(true);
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
        const handle = handles.find((name) => name === target.dataset.handle);
        const move = target.classList.contains("capture-overlay-v2-selection");
        const mode =
          adjustable && selection
            ? (handle ?? (move ? "move" : "draw"))
            : "draw";
        const gesture: Drag = {
          pointerId: event.pointerId,
          start: point,
          original: selection,
          mode,
        };
        if (mode === "draw") {
          void writeDiagnosticLog(
            "capture",
            `overlay-v2 drag started display=${displayId} frame_ready=${frameReady}`,
          );
        }
        snapTarget.current =
          adjustable && !selection && !event.altKey
            ? (windowAt(windowCandidates, point) ?? null)
            : null;
        drag.current = gesture;
        setDragging(true);
        if (mode === "draw")
          setSelection(dragSelection(gesture, point, payload));
        if (!adjustable) claimSelection();
      }}
      onPointerMove={(event) => {
        if (intent === "window" && !selection) {
          const point = pointFromEvent(event);
          const candidate = windowAt(windowCandidates, point);
          setActiveWindowId(candidate?.id ?? null);
          return;
        }
        if (
          payload &&
          drag.current &&
          drag.current.pointerId === event.pointerId
        ) {
          const next = dragSelection(
            drag.current,
            pointFromEvent(event),
            payload,
          );
          if (event.altKey || next.width > 3 || next.height > 3)
            snapTarget.current = null;
          setSelection(next);
        }
      }}
      onPointerUp={(event) => {
        const gesture = drag.current;
        if (!gesture || !payload || gesture.pointerId !== event.pointerId)
          return;
        drag.current = null;
        setDragging(false);
        let next = dragSelection(gesture, pointFromEvent(event), payload);
        const snap = snapTarget.current;
        snapTarget.current = null;
        if (snap && !event.altKey && next.width <= 3 && next.height <= 3) {
          const { x, y, width, height } = snap;
          next = { x, y, width, height };
        }
        if (next.width <= 4 || next.height <= 4) {
          setSelection(gesture.original);
          return;
        }
        // 空白处单击或取消手势不应锁住其他屏幕。
        if (adjustable) claimSelection();
        setSelection(next);
        void writeDiagnosticLog(
          "capture",
          `overlay-v2 selection x=${next.x} y=${next.y} width=${next.width} height=${next.height}`,
        );
        if (intent === "ocr" || intent === "silent-ocr" || intent === "long") {
          completeSelection(intent);
        }
      }}
      onPointerCancel={(event) => {
        if (!drag.current || drag.current.pointerId !== event.pointerId) return;
        setSelection(drag.current.original);
        drag.current = null;
        setDragging(false);
      }}
    >
      {payload?.previewPath && (
        <img
          ref={previewFrame}
          className={`capture-overlay-v2-frame is-preview${previewReady ? " preview-ready" : ""}`}
          src={convertFileSrc(payload.previewPath)}
          alt=""
          draggable={false}
          onLoad={() => setPreviewReady(true)}
          onError={() => {
            setPreviewReady(false);
            if (payload.memoryBacked) {
              void prepareOverlayImage(payload.id, displayId, {
                x: 0,
                y: 0,
                width: payload.logicalWidth,
                height: payload.logicalHeight,
              })
                .then(setFallbackImage)
                .catch(() => closeUnifiedCaptureOverlay(payload.id));
            }
            void writeDiagnosticLog(
              "capture",
              "overlay-v2 frozen preview failed to load",
              "error",
            );
          }}
        />
      )}
      {((payload.frameReady && !payload.memoryBacked) || fallbackImage) && (
        <img
          ref={finalFrame}
          crossOrigin="anonymous"
          className={`capture-overlay-v2-frame is-final${frameReady ? " frame-ready" : ""}`}
          src={convertFileSrc(fallbackImage?.path ?? payload.imagePath)}
          alt=""
          draggable={false}
          onLoad={() => setFileReady(true)}
          onError={() => {
            void writeDiagnosticLog(
              "capture",
              "overlay-v2 frozen image failed to load",
              "error",
            );
            void closeUnifiedCaptureOverlay(payload.id);
          }}
        />
      )}
      {(!selection || selection.width <= 4 || selection.height <= 4) && (
        <div className="capture-overlay-v2-dim" />
      )}
      {interactive &&
        adjustable &&
        (!selection || (dragging && drag.current?.mode !== "move")) && (
          <CaptureAssist
            payload={payload}
            frame={fileReady ? finalFrame.current : previewFrame.current}
            frameReady={frameReady}
            candidates={windowCandidates}
            dragging={dragging}
          />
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
            className={`capture-overlay-v2-selection${adjustable ? " adjustable" : ""}`}
            onDoubleClick={(event) => {
              if (adjustable && event.target === event.currentTarget)
                completeSelection("copy");
            }}
            style={{
              left: selection.x,
              top: selection.y,
              width: selection.width,
              height: selection.height,
            }}
          >
            {adjustable &&
              handles.map((name) => (
                <span
                  key={name}
                  className="capture-selection-handle"
                  data-handle={name}
                  style={{
                    left: name.includes("w")
                      ? -2
                      : name.includes("e")
                        ? "calc(100% + 2px)"
                        : "50%",
                    top: name.includes("n")
                      ? -2
                      : name.includes("s")
                        ? "calc(100% + 2px)"
                        : "50%",
                    cursor: `${name}-resize`,
                  }}
                />
              ))}
          </div>
          {hasEditor && frameReady && annotationSource && (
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
                  setEditorImage(null);
                  setActionError("标注画布加载失败，请重试");
                  setHasEditor(false);
                  setEditing(false);
                }}
                onReady={() => setAnnotationReady(true)}
                onSelectionChange={setHasSelectedAnnotation}
              />
            </div>
          )}
          <div
            hidden={dragging || !claimed}
            className={`capture-overlay-v2-toolbar${editing ? " is-editing" : ""}`}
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
                      aria-label={editorTool === "mosaic" ? "范围" : "粗细"}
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
              data-tooltip="复制截图（⌘C / Enter）"
              disabled={
                activeAction !== null || (hasEditor && !annotationReady)
              }
              onClick={() => void completeSelection("copy")}
            >
              <Copy size={16} />
            </button>
            <button
              type="button"
              aria-label="贴到桌面"
              data-tooltip="贴到桌面"
              disabled={
                activeAction !== null || (hasEditor && !annotationReady)
              }
              onClick={() => void completeSelection("pin")}
            >
              <Pin size={16} />
            </button>
            <button
              type="button"
              aria-label="另存截图"
              data-tooltip="另存截图"
              disabled={
                activeAction !== null || (hasEditor && !annotationReady)
              }
              onClick={() => void completeSelection("save")}
            >
              <Save size={16} />
            </button>
            <button
              type="button"
              aria-label="识别截图文字"
              data-tooltip="识别截图文字"
              disabled={
                activeAction !== null || (hasEditor && !annotationReady)
              }
              onClick={() => void completeSelection("ocr")}
            >
              <ScanText size={16} />
            </button>
            <button
              type="button"
              aria-label="长截图"
              data-tooltip="长截图"
              disabled={
                activeAction !== null || (hasEditor && !annotationReady)
              }
              onClick={() => void completeSelection("long")}
            >
              <GalleryVerticalEnd size={16} />
            </button>
            <button
              type="button"
              aria-label="翻译截图"
              data-tooltip="翻译截图"
              disabled={
                activeAction !== null || (hasEditor && !annotationReady)
              }
              onClick={() => void completeSelection("translate")}
            >
              <Languages size={16} />
            </button>
            <button
              type="button"
              aria-label="关闭覆盖层"
              data-tooltip="关闭覆盖层（Esc）"
              disabled={activeAction !== null}
              onClick={() => void closeUnifiedCaptureOverlay(payload.id)}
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
