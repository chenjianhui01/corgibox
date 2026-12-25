import { errorText, t, useInterfaceLanguage } from "../lib/i18n";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { Menu } from "@tauri-apps/api/menu";
import {
  loadPinImage,
  readPinViewport,
  setPinFrame,
  setPinNotice,
  copyCaptureFile,
  captureSaveFileName,
  chooseCaptureSavePath,
  saveCaptureCopyFromFile,
  openCaptureEditor,
  ocrRecognizeCapture,
} from "../lib/tauri";
import { useAppEvent } from "../lib/useAppEvent";

type ResizeDirection = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

type PinAction = "copy" | "save" | "edit" | "ocr" | "translate";
const MIN_PIN_ZOOM = 0.1;
const MAX_PIN_ZOOM = 8;
const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v));

// 用物理像素计算 100% 和鼠标锚点，窗口留在当前显示器，超出窗口的图片可拖动查看。
export function pinGeometry(
  image: { width: number; height: number },
  area: {
    position: { x: number; y: number };
    size: { width: number; height: number };
  },
  scale: number,
  zoom: number,
  anchor: { x: number; y: number },
  ratio: { x: number; y: number },
) {
  const width = Math.max(1, Math.round(image.width * zoom)),
    height = Math.max(1, Math.round(image.height * zoom));
  const w = Math.min(width, area.size.width);
  const h = Math.min(height, area.size.height);
  const x = clamp(
    Math.round(anchor.x - width * ratio.x),
    area.position.x,
    area.position.x + area.size.width - w,
  );
  const y = clamp(
    Math.round(anchor.y - height * ratio.y),
    area.position.y,
    area.position.y + area.size.height - h,
  );
  return {
    x,
    y,
    w,
    h,
    zoom,
    fillsWindow: width === w && height === h,
    width: width / scale,
    height: height / scale,
    left: clamp(anchor.x - x - width * ratio.x, w - width, 0) / scale,
    top: clamp(anchor.y - y - height * ratio.y, h - height, 0) / scale,
  };
}

type ZoomSession = {
  lastInput: number;
  lastFrame: number;
  frame: number | null;
  running: boolean;
  level: number;
  target: number;
  pendingFactors: number[];
  reset: boolean;
  geometry?: (level: number) => ReturnType<typeof pinGeometry>;
  previous?: ReturnType<typeof pinGeometry>;
};

export function PinnedCapture() {
  const language = useInterfaceLanguage();
  const params = new URLSearchParams(window.location.search);
  const id = params.get("id") ?? "";
  const [image, setImage] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<number | undefined>(undefined);
  const busy = useRef(false);
  const menu = useRef<Promise<Menu> | null>(null);
  const [view, setView] = useState<
    (ReturnType<typeof pinGeometry> & { autoFit?: boolean }) | null
  >(null);
  const gesture = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const zoomSession = useRef<ZoomSession | null>(null);
  const stopZoom = () => {
    const active = zoomSession.current;
    if (active && active.frame !== null) cancelAnimationFrame(active.frame);
    zoomSession.current = null;
  };
  const revision = useRef(0);
  const resizeState = useRef<{
    pointerId: number;
    resize?: (x: number, y: number) => ReturnType<typeof pinGeometry>;
  } | null>(null);
  const pendingResize = useRef<ReturnType<typeof pinGeometry> | null>(null);
  const resizeFrame = useRef<number | null>(null);

  const [compact, setCompact] = useState(
    () => innerWidth < 150 || innerHeight < 90,
  );
  useEffect(() => {
    const update = () => setCompact(innerWidth < 150 || innerHeight < 90);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const outsideNotice = compact ? error || notice : "";
  const previousNotice = useRef("");
  useEffect(() => {
    if (outsideNotice === previousNotice.current) return;
    previousNotice.current = outsideNotice;
    void setPinNotice(outsideNotice).catch(() => setCompact(false));
  }, [outsideNotice]);

  const flash = (message: string) => {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 1300);
  };
  const refresh = async (reload = true) => {
    const token = ++revision.current;
    try {
      const next = await loadPinImage(id, reload);
      if (revision.current === token) {
        if (reload || !image) setImage(next);
        setError("");
      }
      return next.path;
    } catch (e) {
      if (revision.current === token) {
        stopZoom();
        setImage(null);
        setError(errorText(e));
      }
      throw e;
    }
  };
  useAppEvent<string>("capture-completed", (updated) => {
    if (updated === id) void refresh().catch(() => {});
  });

  const perform = async (action: PinAction) => {
    if (busy.current) return;
    busy.current = true;
    setError("");
    try {
      if (action === "edit") {
        await openCaptureEditor(id);
        return;
      }
      const dest =
        action === "save"
          ? await chooseCaptureSavePath(captureSaveFileName())
          : null;
      if (action === "save" && !dest) return;
      const source = await refresh(false);
      if (action === "copy") {
        await copyCaptureFile(source);
        flash(t("图片已复制"));
      } else if (dest) {
        await saveCaptureCopyFromFile(source, dest);
        flash(t("图片已保存"));
      } else {
        flash(t("正在识别文字…"));
        await ocrRecognizeCapture({
          captureId: id,
          force: false,
          options: { mode: action === "translate" ? "raw" : "translate" },
          autoTranslate: action === "translate",
        });
      }
    } catch (e) {
      setNotice("");
      setError(errorText(e));
    } finally {
      busy.current = false;
    }
  };

  const popup = async () => {
    try {
      menu.current ??= Menu.new({
        items: [
          {
            text: t("复制图片"),
            accelerator: "CmdOrCtrl+C",
            action: () => void perform("copy"),
          },
          {
            text: t("另存为"),
            accelerator: "CmdOrCtrl+S",
            action: () => void perform("save"),
          },
          { item: "Separator" },
          { text: t("编辑标注"), action: () => void perform("edit") },
          { text: t("识别文字"), action: () => void perform("ocr") },
          { text: t("翻译文字"), action: () => void perform("translate") },
        ],
      });
      await (await menu.current).popup();
    } catch (e) {
      menu.current = null;
      setError(t("打开菜单失败：") + errorText(e));
    }
  };

  useEffect(() => {
    if (!id) setError(t("缺少截图 ID"));
    else void refresh().catch(() => {});
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") void getCurrentWindow().close();
      if (!event.metaKey || event.altKey || event.shiftKey || event.isComposing)
        return;
      const key = event.key.toLowerCase();
      if (key !== "s" && key !== "c") return;
      event.preventDefault();
      if (!event.repeat) void perform(key === "s" ? "save" : "copy");
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(noticeTimer.current);
      stopZoom();
      if (resizeFrame.current !== null)
        cancelAnimationFrame(resizeFrame.current);
    };
  }, [id]);

  useEffect(
    () => () => {
      void menu.current?.then((m) => m.close()).catch(() => {});
      menu.current = null;
    },
    [id, language],
  );

  // 首次打开和拖动窗口边缘时，超长图按最小比例从顶部显示，保留拖动查看。
  const autoFit = !view || !!view.autoFit;
  useEffect(() => {
    if (!image || !autoFit) return;
    let limited = false;
    const fitWindow = () => {
      if (zoomSession.current || !innerWidth || !innerHeight) return;
      const scale = window.devicePixelRatio;
      const width = Math.round(image.width * MIN_PIN_ZOOM) / scale;
      const height = Math.round(image.height * MIN_PIN_ZOOM) / scale;
      const clip = width > innerWidth || height > innerHeight;
      if (!clip && !limited) return;
      limited = clip;
      const next = clip
        ? {
            x: 0,
            y: 0,
            w: innerWidth * scale,
            h: innerHeight * scale,
            width,
            height,
            zoom: MIN_PIN_ZOOM,
            fillsWindow: false,
            autoFit: true,
            left: Math.max(0, (innerWidth - width) / 2),
            top: Math.max(0, (innerHeight - height) / 2),
          }
        : null;
      setView(next);
      void setPinFrame(next, true).catch((e) => setError(errorText(e)));
    };
    fitWindow();
    window.addEventListener("resize", fitWindow);
    return () => window.removeEventListener("resize", fitWindow);
  }, [image, autoFit]);

  // 滚轮事件只修改目标倍率。每帧最多提交一次，并等待原生窗口完成上一帧。
  const scheduleZoom = (session: ZoomSession) => {
    if (session.frame !== null || session.running || !session.geometry) return;
    session.frame = requestAnimationFrame(async (now) => {
      session.frame = null;
      if (zoomSession.current !== session || !session.geometry) return;
      const dt = session.lastFrame ? clamp(now - session.lastFrame, 1, 34) : 16;
      session.lastFrame = now;
      const delta = Math.log(session.target / session.level);
      session.level =
        session.reset || Math.abs(delta) < 0.001
          ? session.target
          : session.level * Math.exp(delta * (1 - Math.exp(-dt / 38)));
      session.reset = false;
      const bounds = session.geometry(session.level);
      const prev = session.previous;
      session.running = true;
      try {
        if (
          !prev ||
          prev.w !== bounds.w ||
          prev.h !== bounds.h ||
          prev.x !== bounds.x ||
          prev.y !== bounds.y ||
          prev.width !== bounds.width ||
          prev.height !== bounds.height ||
          prev.left !== bounds.left ||
          prev.top !== bounds.top
        ) {
          await setPinFrame(bounds);
        }
        if (zoomSession.current !== session) return;
        session.previous = bounds;
        setView(bounds);
        flash(Math.round(bounds.zoom * 100) + "%");
      } catch (e) {
        if (zoomSession.current === session) {
          stopZoom();
          setError(t("缩放失败：") + errorText(e));
        }
      } finally {
        session.running = false;
      }
      if (zoomSession.current === session && session.target !== session.level) {
        scheduleZoom(session);
      }
    });
  };

  const zoom = async (x: number, y: number, factor: number, reset = false) => {
    if (resizeState.current || !image?.width || !image.height) return;
    const now = performance.now();
    const active = zoomSession.current;
    if (active && !reset && !active.reset && now - active.lastInput < 180) {
      active.lastInput = now;
      if (!active.geometry) {
        active.pendingFactors.push(factor);
        return;
      }
      active.target = clamp(active.target * factor, MIN_PIN_ZOOM, MAX_PIN_ZOOM);
      scheduleZoom(active);
      return;
    }
    stopZoom();
    // 锁定起始画面上的锚点，避免窗口移动后读取到旧 clientX 和新窗口坐标。
    const rect =
      view && !view.fillsWindow
        ? view
        : {
            width: innerWidth,
            height: innerHeight,
            left: 0,
            top: 0,
          };
    const fit = Math.min(rect.width / image.width, rect.height / image.height);
    if (fit <= 0) return;
    const ratio = {
      x: clamp(
        0.5 + (x - rect.left - rect.width / 2) / (image.width * fit),
        0,
        1,
      ),
      y: clamp(
        0.5 + (y - rect.top - rect.height / 2) / (image.height * fit),
        0,
        1,
      ),
    };
    const session: ZoomSession = {
      lastInput: now,
      lastFrame: 0,
      frame: null,
      running: false,
      level: 1,
      target: 1,
      pendingFactors: [factor],
      reset,
    };
    zoomSession.current = session;
    try {
      const viewport = await readPinViewport();
      if (zoomSession.current !== session) return;
      const scale = viewport.scale;
      const anchor = { x: viewport.x + x * scale, y: viewport.y + y * scale };
      const area = { position: { x: 0, y: 0 }, size: viewport };
      session.level = view?.zoom ?? Math.max(MIN_PIN_ZOOM, fit * scale);
      session.target = reset
        ? 1
        : session.pendingFactors.reduce(
            (level, step) => clamp(level * step, MIN_PIN_ZOOM, MAX_PIN_ZOOM),
            session.level,
          );
      session.pendingFactors.length = 0;
      if (
        !reset &&
        session.level === MIN_PIN_ZOOM &&
        session.target === MIN_PIN_ZOOM
      ) {
        stopZoom();
        flash(Math.round(MIN_PIN_ZOOM * 100) + "%");
        return;
      }
      session.geometry = (level) =>
        pinGeometry(image, area, scale, level, anchor, ratio);
      scheduleZoom(session);
    } catch (e) {
      if (zoomSession.current === session) {
        stopZoom();
        setError(t("缩放失败：") + errorText(e));
      }
    }
  };

  const startWindowDrag = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    stopZoom();
    gesture.current = {
      x: event.screenX,
      y: event.screenY,
      left: view?.left ?? 0,
      top: view?.top ?? 0,
    };
  };
  const move = (event: ReactPointerEvent) => {
    const start = gesture.current;
    if (!start || !(event.buttons & 1)) return;
    const dx = event.screenX - start.x,
      dy = event.screenY - start.y;
    if (Math.hypot(dx, dy) < 3) return;
    if (
      view &&
      !view.fillsWindow &&
      !event.altKey &&
      (view.width > innerWidth || view.height > innerHeight)
    ) {
      event.currentTarget.setPointerCapture(event.pointerId);
      const next = {
        ...view,
        left:
          view.width > innerWidth
            ? clamp(start.left + dx, innerWidth - view.width, 0)
            : view.left,
        top:
          view.height > innerHeight
            ? clamp(start.top + dy, innerHeight - view.height, 0)
            : view.top,
      };
      setView(next);
      void setPinFrame(next, true).catch((e) => setError(errorText(e)));
      return;
    }
    gesture.current = null;
    void getCurrentWindow()
      .startDragging()
      .catch((e) => setError(errorText(e)));
  };

  const startResize = async (
    event: ReactPointerEvent,
    direction: ResizeDirection,
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    stopZoom();
    if (!image) return;
    const { screenX, screenY, pointerId } = event;
    event.currentTarget.setPointerCapture(pointerId);
    const state: NonNullable<typeof resizeState.current> = { pointerId };
    resizeState.current = state;
    try {
      const viewport = await readPinViewport();
      if (resizeState.current !== state) return;
      const { scale } = viewport;
      const w = innerWidth * scale,
        h = innerHeight * scale;
      const sx = direction.includes("w") ? -1 : direction.includes("e") ? 1 : 0;
      const sy = direction.includes("n") ? -1 : direction.includes("s") ? 1 : 0;
      // 边缘以对边中点为锚点，四角以对角为锚点。
      const ratio = { x: (1 - sx) / 2, y: (1 - sy) / 2 };
      const anchor = {
        x: viewport.x + w * ratio.x,
        y: viewport.y + h * ratio.y,
      };
      const area = { position: { x: 0, y: 0 }, size: viewport };
      const level = view?.zoom ?? Math.min(w / image.width, h / image.height);
      state.resize = (x, y) => {
        const dx = ((x - screenX) * scale * sx) / image.width;
        const dy = ((y - screenY) * scale * sy) / image.height;
        const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
        return pinGeometry(
          image,
          area,
          scale,
          clamp(level + delta, MIN_PIN_ZOOM, MAX_PIN_ZOOM),
          anchor,
          ratio,
        );
      };
    } catch (reason) {
      if (resizeState.current === state) resizeState.current = null;
      setError(errorText(reason));
    }
  };

  const resizeWindow = (event: ReactPointerEvent) => {
    const state = resizeState.current;
    if (!state?.resize || state.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    pendingResize.current = state.resize(event.screenX, event.screenY);
    if (resizeFrame.current !== null) return;
    resizeFrame.current = requestAnimationFrame(() => {
      resizeFrame.current = null;
      const next = pendingResize.current;
      pendingResize.current = null;
      if (!next) return;
      setView(next);
      void setPinFrame(next).catch((e) => setError(errorText(e)));
    });
  };

  const stopResize = (event: ReactPointerEvent) => {
    if (resizeState.current?.pointerId === event.pointerId) {
      resizeState.current = null;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <main
      className="pin-window"
      aria-label={image ? t("桌面贴图") : t("正在加载贴图")}
      onPointerDown={startWindowDrag}
      onPointerMove={move}
      onPointerUp={() => {
        gesture.current = null;
      }}
      onPointerCancel={() => {
        gesture.current = null;
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void popup();
      }}
      onWheel={(e) => {
        if (e.deltaY)
          void zoom(
            e.clientX,
            e.clientY,
            Math.exp(
              clamp(-e.deltaY * (e.deltaMode ? 0.05 : 0.003), -0.35, 0.35),
            ),
          );
      }}
      onDoubleClick={(e) => {
        if (
          e.button === 0 &&
          !(e.target as Element).closest("button,.pin-resize-handle")
        ) {
          void zoom(e.clientX, e.clientY, 1, true);
        }
      }}
    >
      <button
        className="pin-close"
        aria-label={t("关闭贴图")}
        data-tooltip={t("关闭（Esc）")}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => void getCurrentWindow().close()}
      >
        <X size={16} />
      </button>
      {(["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const).map(
        (direction) => (
          <div
            key={direction}
            className={`pin-resize-handle ${direction}`}
            onPointerDown={(event) => void startResize(event, direction)}
            onPointerMove={resizeWindow}
            onPointerUp={stopResize}
            onPointerCancel={stopResize}
          />
        ),
      )}
      {!image && (!error || !compact) && (
        <span className="pin-status">{error || t("正在加载贴图…")}</span>
      )}
      {image && !compact && (error || notice) && (
        <span
          key={error || notice}
          role="status"
          className={"pin-status " + (error ? "pin-error" : "pin-notice")}
        >
          {error || notice}
        </span>
      )}
    </main>
  );
}
