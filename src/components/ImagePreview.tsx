import { t } from "../lib/i18n";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Copy, Minus, Plus } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import type { GifSource } from "../lib/gif";
const GifPlayback = lazy(() => import("./GifPlayback"));
type View = { scale: number; x: number; y: number };
type Bounds = {
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
};
const center = (scale: number) => ({ scale, x: 0, y: 0 });
const clamp = (value: number, max: number) =>
  Math.max(-max, Math.min(max, value));
const fit = (b: Bounds) =>
  Math.min(1, b.viewportWidth / b.width, b.viewportHeight / b.height);

function constrain(view: View, b: Bounds) {
  const dx = Math.max(0, (b.width * view.scale - b.viewportWidth) / 2);
  const dy = Math.max(0, (b.height * view.scale - b.viewportHeight) / 2);
  return { ...view, x: clamp(view.x, dx), y: clamp(view.y, dy) };
}

function zoom(view: View, b: Bounds, factor: number, x = 0, y = 0) {
  const scale = Math.max(
    Math.min(0.1, fit(b)),
    Math.min(8, view.scale * factor),
  );
  const ratio = scale / view.scale;
  // 以鼠标所在的图像像素为缩放中心，并限制平移范围。
  return constrain(
    { scale, x: x + (view.x - x) * ratio, y: y + (view.y - y) * ratio },
    b,
  );
}

export function ImagePreview({
  path,
  onCopy,
  copyLabel = t("复制图片"),
  disabled = false,
  shortcut = true,
  gif,
  standalone = false,
  panel = false,
}: {
  path: string;
  copyLabel?: string;
  disabled?: boolean;
  shortcut?: boolean;
  gif?: GifSource;
  standalone?: boolean;
  panel?: boolean;
  onCopy: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [view, setView] = useState(center(1));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!gif || !viewport.current) return;
    const node = viewport.current;
    const size = {
      width: gif.width,
      height: gif.height,
      viewportWidth: node.clientWidth,
      viewportHeight: node.clientHeight,
    };
    setBounds(size);
    setView(center(fit(size)));
  }, [gif?.id]);
  useEffect(() => {
    if (!gif || !bounds || panel) return;
    const key = (e: KeyboardEvent) => {
      if (e.metaKey && (e.key === "0" || e.key === "1")) {
        e.preventDefault();
        e.stopPropagation();
        setView(center(e.key === "0" ? fit(bounds) : 1));
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [gif?.id, bounds, panel]);
  const pannable =
    bounds &&
    (bounds.width * view.scale > bounds.viewportWidth ||
      bounds.height * view.scale > bounds.viewportHeight);
  useEffect(() => {
    const node = viewport.current;
    if (!node || !bounds) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const delta =
        event.deltaY *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      const factor = Math.exp(-clamp(delta, 120) * 0.003);
      setView((prev) =>
        zoom(
          prev,
          bounds,
          factor,
          event.clientX - rect.left - rect.width / 2,
          event.clientY - rect.top - rect.height / 2,
        ),
      );
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [bounds]);

  useEffect(() => {
    const el = viewport.current;
    if (!el || !bounds || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (
        el.clientWidth === bounds.viewportWidth &&
        el.clientHeight === bounds.viewportHeight
      )
        return;
      const next = {
        ...bounds,
        viewportWidth: el.clientWidth,
        viewportHeight: el.clientHeight,
      };
      setView((v) =>
        v.scale === fit(bounds) ? center(fit(next)) : constrain(v, next),
      );
      setBounds(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [bounds]);

  return (
    <>
      <div
        className="quick-image"
        ref={viewport}
        data-pan={!!pannable}
        onDoubleClick={() => {
          if (bounds) setView(center(fit(bounds)));
        }}
        onPointerDown={(event) => {
          if (!pannable || event.button !== 0 || drag.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            pointer: event.pointerId,
            x: event.clientX,
            y: event.clientY,
          };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!bounds || !start || event.pointerId !== start.pointer) return;
          const dx = event.clientX - start.x,
            dy = event.clientY - start.y;
          start.x = event.clientX;
          start.y = event.clientY;
          setView((prev) =>
            constrain({ ...prev, x: prev.x + dx, y: prev.y + dy }, bounds),
          );
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        {gif ? (
          <Suspense fallback={null}>
            <GifPlayback
              key={gif.id}
              panel={panel}
              source={gif}
              path={path}
              transform={
                "translate(-50%,-50%) translate(" +
                view.x +
                "px," +
                view.y +
                "px) scale(" +
                view.scale +
                ")"
              }
            />
          </Suspense>
        ) : failed ? (
          <p role="alert">{t("图片加载失败，请确认文件仍在本机。")}</p>
        ) : (
          <img
            src={convertFileSrc(path)}
            alt={t("剪贴板图片")}
            draggable={false}
            onError={() => setFailed(true)}
            onLoad={({ currentTarget: img }) => {
              const node = viewport.current;
              if (!node || !img.naturalWidth || !img.naturalHeight) return;
              const size = {
                width: img.naturalWidth,
                height: img.naturalHeight,
                viewportWidth: node.clientWidth,
                viewportHeight: node.clientHeight,
              };
              setBounds(size);
              setView(center(fit(size)));
            }}
            style={{
              visibility: bounds ? "visible" : "hidden",
              transform:
                "translate(-50%, -50%) translate(" +
                view.x +
                "px, " +
                view.y +
                "px) scale(" +
                view.scale +
                ")",
            }}
          />
        )}
      </div>
      <footer>
        {bounds && (
          <>
            {!standalone && (
              <span>
                {bounds.width} × {bounds.height}
              </span>
            )}
            <div className="quick-zoom">
              <button
                title={t("缩小")}
                aria-label={t("缩小")}
                disabled={view.scale <= Math.min(0.1, fit(bounds))}
                onClick={() => setView((prev) => zoom(prev, bounds, 0.8))}
              >
                <Minus size={14} />
              </button>
              <span>
                {Number((view.scale * 100).toFixed(view.scale < 0.1 ? 1 : 0))}%
              </span>
              <button
                title={t("放大")}
                aria-label={t("放大")}
                disabled={view.scale >= 8}
                onClick={() => setView((prev) => zoom(prev, bounds, 1.25))}
              >
                <Plus size={14} />
              </button>
            </div>
            <button onClick={() => setView(center(fit(bounds)))}>
              {t("适应窗口")}
            </button>
            <button onClick={() => setView(center(1))}>{t("原始尺寸")}</button>
          </>
        )}
        {!standalone && (
          <button
            className="quick-copy"
            disabled={disabled || failed}
            onClick={onCopy}
          >
            <Copy size={14} />
            {copyLabel}
            {shortcut && <kbd>↵</kbd>}
          </button>
        )}
      </footer>
    </>
  );
}
