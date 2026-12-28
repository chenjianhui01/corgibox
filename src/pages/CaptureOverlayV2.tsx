import { t, useInterfaceLanguage } from "../lib/i18n";
import {
  ChevronLeft,
  Copy,
  GalleryVerticalEnd,
  Languages,
  Pencil,
  Pin,
  Redo2,
  Save,
  ScanText,
  Undo2,
  Trash2,
  X,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CaptureAssist } from "../components/CaptureAssist";
import {
  AnnotationTools,
  useAnnotationStyle,
} from "../components/AnnotationTools";
import {
  AnnotationCanvas,
  type AnnotationCanvasHandle,
  type AnnotationCanvasSource,
} from "../components/AnnotationCanvas";
import {
  claimUnifiedCaptureOverlay,
  releaseUnifiedCaptureOverlay,
  closeUnifiedCaptureOverlay,
  completeUnifiedAnnotatedCapture,
  completeUnifiedCaptureSelection,
  getUnifiedCaptureOverlay,
  getUnifiedWindowCandidates,
  markUnifiedCaptureOverlayPainted,
  prepareOverlayImage,
  type OverlayImage,
  startUnifiedLongCapture,
  startUnifiedGifCapture,
  getAppSettings,
  type UnifiedCaptureAction,
  type UnifiedCaptureFrameReadyEvent,
  type UnifiedCaptureIntent,
  type UnifiedCaptureOverlayPayload,
  writeDiagnosticLog,
} from "../lib/tauri";
import type { EditorTool, WindowPickerWindow } from "../types";

import {
  dragSelection,
  gifArea,
  validGifArea,
  handles,
  moveSelection,
  windowAt,
  type Drag,
  type Point,
  type Selection,
} from "../lib/captureSelection";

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
  useInterfaceLanguage();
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
  const areaKey =
    "gif-area-" +
    displayId +
    "-" +
    initial.logicalWidth +
    "x" +
    initial.logicalHeight +
    "-" +
    initial.scale;
  const [prior] = useState(() =>
    intent === "gif"
      ? validGifArea(localStorage.getItem(areaKey), initial)
      : null,
  );
  const [ratio, setRatio] = useState("free");
  const [dimensions, setDimensions] = useState({ width: 640, height: 360 });
  const [gifEdge, setGifEdge] = useState(960);
  const [gifStart, setGifStart] = useState<{ fps: number; cursor: boolean }>();
  useEffect(() => {
    if (intent !== "gif") return;
    let alive = true;
    void getAppSettings()
      .then(({ gif }) => {
        if (alive) {
          setGifEdge(gif?.maxEdge ?? 960);
          setGifStart({ fps: gif?.fps ?? 8, cursor: gif?.cursor ?? true });
        }
      })
      .catch(() => {
        if (alive) setGifStart({ fps: 8, cursor: true });
      });
    return () => {
      alive = false;
    };
  }, [intent]);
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
  const interactive = frameReady || (previewReady && intent !== "fullscreen");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [activeAction, setActiveAction] = useState<UnifiedCaptureAction | null>(
    null,
  );
  const [selectionLocked, setSelectionLocked] = useState(false);
  const [windowCandidates, setWindowCandidates] = useState<
    WindowPickerWindow[]
  >([]);
  const [hasAnnotations, setHasAnnotations] = useState(false);
  const [hasEditor, setHasEditor] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editorTool, setEditorTool] = useState<EditorTool>("rect");
  const annotationStyle = useAnnotationStyle(editorTool);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarSize, setToolbarSize] = useState({ width: 310, height: 44 });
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
        setActionError(t("无法载入无损选区，请重试或重新截图"));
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
    if (intent === "region" || intent === "gif") {
      void getUnifiedWindowCandidates(payload.id, displayId)
        .then(setWindowCandidates)
        .catch((error: unknown) => {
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
    void listen<{ id: string; displayId: number | null }>(
      "capture-overlay-v2-selected",
      (event) => {
        if (cancelled || event.payload.id !== initial.id) return;
        const locked =
          event.payload.displayId !== null &&
          event.payload.displayId !== displayId;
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

  // 工具栏可能随工具、属性和屏幕宽度换行，按实际尺寸避让选区。
  const toolbarVisible = claimed && !dragging && !!selection;
  useLayoutEffect(() => {
    const element = toolbarRef.current;
    if (!toolbarVisible || !element) return;
    const measure = () => {
      const { offsetWidth: width, offsetHeight: height } = element;
      if (width && height)
        setToolbarSize((current) =>
          current.width === width && current.height === height
            ? current
            : { width, height },
        );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [toolbarVisible, editing, editorTool]);
  const constrainGif = (next: Selection, gesture: Drag) =>
    intent === "gif" && ratio !== "free"
      ? gifArea(
          next,
          payload,
          ratio,
          gesture,
          ratio === "fixed"
            ? {
                width: dimensions.width / payload.scale,
                height: dimensions.height / payload.scale,
              }
            : undefined,
        )
      : next;
  const outputScale = selection
    ? Math.min(
        payload.scale,
        gifEdge / Math.max(selection.width, selection.height),
      )
    : 1;
  const toolbarLeft = Math.max(
    8,
    Math.min(selection?.x ?? 8, window.innerWidth - toolbarSize.width - 8),
  );
  const below = (selection?.y ?? 0) + (selection?.height ?? 0) + 8;
  const toolbarTop =
    below + toolbarSize.height <= window.innerHeight - 8
      ? below
      : Math.max(8, (selection?.y ?? 0) - toolbarSize.height - 8);

  const adjustable =
    (intent === "region" || intent === "gif") &&
    !hasEditor &&
    !activeAction &&
    !selectionLocked;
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
  const cancelLayer = async () => {
    if (activeAction && !pending.current) return;
    pending.current = null;
    setActiveAction(null);
    setActionError("");
    if (editing) {
      setEditing(false);
      return;
    }
    if (selectionLocked || claiming.current) return;
    if (
      (intent !== "region" && intent !== "gif") ||
      (!selection && !drag.current)
    ) {
      await closeUnifiedCaptureOverlay(payload.id);
      return;
    }
    drag.current = null;
    snapTarget.current = null;
    setDragging(false);
    if (claimed) {
      claiming.current = true;
      try {
        await releaseUnifiedCaptureOverlay(payload.id, displayId);
      } finally {
        claiming.current = false;
      }
    }
    setClaimed(false);
    setHasEditor(false);
    setEditorImage(null);
    setAnnotationReady(false);
    setHasAnnotations(false);
    setHasSelectedAnnotation(false);
    setEditorTool("rect");
    setUndoDepth(0);
    setRedoDepth(0);
    setSelection(null);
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
    if (
      (action === "long" || action === "gif") &&
      (hasAnnotations || annotationRef.current?.getShapes().length)
    ) {
      setActionError(
        action === "gif"
          ? t("请先撤销标注，录制不会保留遮挡")
          : t("请先撤销标注，完成长截图后再添加遮挡或标注"),
      );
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
      if (action === "gif") {
        try {
          localStorage.setItem(areaKey, JSON.stringify(selectionOverride));
        } catch {}
        if (intent === "gif")
          await startUnifiedGifCapture(
            id,
            displayId,
            selectionOverride,
            gifStart ?? { fps: 8, cursor: true },
          );
        else await startUnifiedGifCapture(id, displayId, selectionOverride);
        return;
      }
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
        copy: t("复制"),
        edit: t("编辑"),
        long: t("长截图"),
        gif: t("GIF 录制"),
        ocr: "OCR",
        pin: t("贴图"),
        save: t("保存"),
        "silent-ocr": t("静默 OCR"),
        translate: t("翻译"),
      };
      setActionError(
        String(error).includes("冻结原图已失效")
          ? t("冻结原图已失效，请按 Esc 后重新截图")
          : String(error).includes("截图历史保存失败")
            ? t(String(error))
            : t("{0}失败，请重试", labels[action]),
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
        if (!event.repeat)
          completeSelection(
            intent === "gif" && event.key === "Enter" ? "gif" : "copy",
          );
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
      onContextMenu={(event) => {
        event.preventDefault();
        void cancelLayer().catch(() =>
          setActionError(t("取消失败，请按 Esc 退出截图")),
        );
      }}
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
          setSelection(constrainGif(next, drag.current));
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
        setSelection(constrainGif(next, gesture));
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
      {intent === "gif" &&
        prior &&
        interactive &&
        !selection &&
        !selectionLocked &&
        !dragging && (
          <button
            type="button"
            className="gif-reuse"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              claimSelection();
              setSelection(prior);
            }}
          >
            {t("使用上次选区")} · {Math.round(prior.width * payload.scale)} ×{" "}
            {Math.round(prior.height * payload.scale)}
          </button>
        )}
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
      {selection && selection.width > 4 && selection.height > 4 && (
        <>
          <div
            className={`capture-overlay-v2-selection${adjustable ? " adjustable" : ""}`}
            onDoubleClick={(event) => {
              if (
                (adjustable || intent === "fullscreen") &&
                !hasEditor &&
                event.target === event.currentTarget
              )
                completeSelection(intent === "gif" ? "gif" : "copy");
            }}
            style={{
              pointerEvents:
                !hasEditor && intent === "fullscreen" ? "auto" : undefined,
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
                pointerEvents: annotationReady ? "auto" : "none",
              }}
            >
              <AnnotationCanvas
                ref={annotationRef}
                source={annotationSource}
                tool={editorTool}
                active={editing}
                onBlankDoubleClick={() => completeSelection("copy")}
                color={annotationStyle.color}
                lineWidth={annotationStyle.lineWidth}
                fontSize={annotationStyle.fontSize}
                onShapesChange={(shapes) =>
                  setHasAnnotations(shapes.length > 0)
                }
                onHistoryChange={(nextUndo, nextRedo) => {
                  setUndoDepth(nextUndo);
                  setRedoDepth(nextRedo);
                }}
                onLoadError={() => {
                  setEditorImage(null);
                  setActionError(t("标注画布加载失败，请重试"));
                  setHasEditor(false);
                  setEditing(false);
                }}
                onReady={() => setAnnotationReady(true)}
                onSelectionChange={setHasSelectedAnnotation}
              />
            </div>
          )}
          <div
            ref={toolbarRef}
            hidden={dragging || !claimed}
            className={`capture-overlay-v2-toolbar${editing ? " is-editing" : ""}${intent === "gif" ? " gif-controls" : ""}`}
            data-tooltip-placement={toolbarTop < 48 ? "bottom" : "top"}
            style={{
              left: toolbarLeft,
              top: toolbarTop,
            }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {intent === "gif" ? (
              <>
                <span
                  className="gif-resolution"
                  title={
                    t("当前选区") +
                    " " +
                    Math.round(selection.width * payload.scale) +
                    " × " +
                    Math.round(selection.height * payload.scale)
                  }
                >
                  {t("输出")} {Math.round(selection.width * outputScale)} ×{" "}
                  {Math.round(selection.height * outputScale)}
                </span>
                <select
                  aria-label={t("选区比例")}
                  value={ratio}
                  onChange={(e) => {
                    const value = e.target.value;
                    setRatio(value);
                    const size = {
                      width: Math.round(selection.width * payload.scale),
                      height: Math.round(selection.height * payload.scale),
                    };
                    setDimensions(size);
                    if (value !== "fixed")
                      setSelection(gifArea(selection, payload, value));
                  }}
                >
                  <option value="free">{t("自由")}</option>
                  {["16:9", "4:3", "1:1", "9:16"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                  <option value="fixed">{t("固定尺寸")}</option>
                </select>
                {ratio === "fixed" &&
                  (["width", "height"] as const).map((k) => (
                    <input
                      key={k}
                      type="number"
                      min={Math.ceil(5 * payload.scale)}
                      max={Math.round(
                        (k === "width"
                          ? payload.logicalWidth
                          : payload.logicalHeight) * payload.scale,
                      )}
                      aria-label={t(k === "width" ? "宽度" : "高度")}
                      value={dimensions[k] || ""}
                      onChange={(e) => {
                        const value = {
                          ...dimensions,
                          [k]: Math.round(
                            Math.min(
                              Number(e.target.max),
                              Math.max(0, Number(e.target.value)),
                            ),
                          ),
                        };
                        setDimensions(value);
                        if (
                          Math.min(value.width, value.height) >=
                          5 * payload.scale
                        )
                          setSelection(
                            gifArea(selection, payload, "fixed", undefined, {
                              width: value.width / payload.scale,
                              height: value.height / payload.scale,
                            }),
                          );
                      }}
                      onBlur={() =>
                        setDimensions({
                          width: Math.round(selection.width * payload.scale),
                          height: Math.round(selection.height * payload.scale),
                        })
                      }
                    />
                  ))}

                {gifStart && (
                  <>
                    <select
                      aria-label={t("录制帧率")}
                      style={{
                        background: "transparent",
                        color: "inherit",
                        border: 0,
                        fontSize: 12,
                      }}
                      value={gifStart.fps}
                      onChange={(e) =>
                        setGifStart({
                          ...gifStart,
                          fps: Number(e.target.value),
                        })
                      }
                    >
                      {[5, 8, 10].map((rate) => (
                        <option key={rate} value={rate}>
                          {rate} FPS
                        </option>
                      ))}
                    </select>
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        fontSize: 12,
                        gap: 3,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={gifStart.cursor}
                        onChange={(e) =>
                          setGifStart({ ...gifStart, cursor: e.target.checked })
                        }
                      />
                      {t("鼠标")}
                    </label>
                  </>
                )}
                <button
                  type="button"
                  disabled={activeAction !== null}
                  onClick={() => completeSelection("gif")}
                  style={{
                    width: "auto",
                    paddingInline: 12,
                    fontWeight: 600,
                    background: "#c6472e",
                    color: "white",
                  }}
                >
                  {t("开始录制")} ↵
                </button>
                <button
                  type="button"
                  aria-label={t("关闭覆盖层")}
                  disabled={activeAction !== null}
                  onClick={() => void closeUnifiedCaptureOverlay(payload.id)}
                >
                  <X size={16} />
                </button>
              </>
            ) : (
              <>
                {editing ? (
                  <>
                    <button
                      type="button"
                      aria-label={t("退出编辑")}
                      data-tooltip={t("退出编辑")}
                      disabled={activeAction !== null}
                      onClick={() => setEditing(false)}
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <span className="capture-overlay-v2-toolbar-divider" />
                    <AnnotationTools
                      tool={editorTool}
                      onSelect={setEditorTool}
                      style={annotationStyle}
                      overlay
                      disabled={activeAction !== null}
                    />
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-label={t("编辑截图")}
                      data-tooltip={t("编辑截图")}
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
                <div className="annotation-commands">
                  {editing && (
                    <>
                      <span className="capture-overlay-v2-toolbar-divider" />
                      <button
                        type="button"
                        aria-label={t("删除选中标注")}
                        data-tooltip={t("删除选中标注")}
                        disabled={
                          !hasSelectedAnnotation || activeAction !== null
                        }
                        onClick={() => annotationRef.current?.deleteSelected()}
                      >
                        <Trash2 size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label={t("撤销")}
                        data-tooltip={t("撤销")}
                        disabled={undoDepth === 0 || activeAction !== null}
                        onClick={() => annotationRef.current?.undo()}
                      >
                        <Undo2 size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label={t("重做")}
                        data-tooltip={t("重做")}
                        disabled={redoDepth === 0 || activeAction !== null}
                        onClick={() => annotationRef.current?.redo()}
                      >
                        <Redo2 size={16} />
                      </button>
                      <span className="capture-overlay-v2-toolbar-divider" />
                    </>
                  )}
                  <button
                    type="button"
                    aria-label={t("复制截图")}
                    data-tooltip={t("复制截图（⌘C / Enter）")}
                    disabled={
                      activeAction !== null || (hasEditor && !annotationReady)
                    }
                    onClick={() => void completeSelection("copy")}
                  >
                    <Copy size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("贴到桌面")}
                    data-tooltip={t("贴到桌面")}
                    disabled={
                      activeAction !== null || (hasEditor && !annotationReady)
                    }
                    onClick={() => void completeSelection("pin")}
                  >
                    <Pin size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("另存截图")}
                    data-tooltip={t("另存截图")}
                    disabled={
                      activeAction !== null || (hasEditor && !annotationReady)
                    }
                    onClick={() => void completeSelection("save")}
                  >
                    <Save size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("识别截图文字")}
                    data-tooltip={t("识别截图文字")}
                    disabled={
                      activeAction !== null || (hasEditor && !annotationReady)
                    }
                    onClick={() => void completeSelection("ocr")}
                  >
                    <ScanText size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("长截图")}
                    data-tooltip={
                      hasAnnotations
                        ? t("请先撤销标注，完成长截图后再标注")
                        : t("长截图")
                    }
                    disabled={
                      hasAnnotations ||
                      activeAction !== null ||
                      (hasEditor && !annotationReady)
                    }
                    onClick={() => void completeSelection("long")}
                  >
                    <GalleryVerticalEnd size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("GIF 录制")}
                    data-tooltip={
                      hasAnnotations
                        ? t("请先撤销标注，录制不会保留遮挡")
                        : t("GIF 录制")
                    }
                    disabled={
                      hasAnnotations ||
                      activeAction !== null ||
                      (hasEditor && !annotationReady)
                    }
                    onClick={() => completeSelection("gif")}
                    style={{ fontWeight: 700, fontSize: 11 }}
                  >
                    GIF
                  </button>
                  <button
                    type="button"
                    aria-label={t("翻译截图")}
                    data-tooltip={t("翻译截图")}
                    disabled={
                      activeAction !== null || (hasEditor && !annotationReady)
                    }
                    onClick={() => void completeSelection("translate")}
                  >
                    <Languages size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("关闭覆盖层")}
                    data-tooltip={t("关闭覆盖层（Esc）")}
                    disabled={activeAction !== null}
                    onClick={() => void closeUnifiedCaptureOverlay(payload.id)}
                  >
                    <X size={16} />
                  </button>
                </div>
              </>
            )}
          </div>
          {actionError && (
            <div
              className="capture-overlay-v2-error"
              role="alert"
              style={{
                left: toolbarLeft,
                top: Math.min(
                  window.innerHeight - 28,
                  toolbarTop + toolbarSize.height + 4,
                ),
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
