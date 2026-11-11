import { getCurrentWindow } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import { convertFileSrc } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { getCaptureImage } from "../lib/tauri";
import type { CaptureImage } from "../types";

type ResizeDirection = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export function PinnedCapture() {
  const id = new URLSearchParams(window.location.search).get("id") ?? "";
  const params = new URLSearchParams(window.location.search);
  const path = params.get("path") ?? "";
  const width = Number(params.get("width") ?? 0);
  const height = Number(params.get("height") ?? 0);
  const [image, setImage] = useState<CaptureImage | null>(null);
  const [error, setError] = useState("");
  const dragState = useRef<{
    startX: number;
    startY: number;
    windowX: number;
    windowY: number;
    scale: number;
    pointerId: number;
  } | null>(null);
  const pendingPosition = useRef<PhysicalPosition | null>(null);
  const animationFrame = useRef<number | null>(null);
  const resizeState = useRef<{
    direction: ResizeDirection;
    startX: number;
    startY: number;
    windowX: number;
    windowY: number;
    width: number;
    height: number;
    scale: number;
    pointerId: number;
  } | null>(null);
  const pendingResize = useRef<{
    position: PhysicalPosition;
    size: PhysicalSize;
  } | null>(null);
  const resizeFrame = useRef<number | null>(null);

  useEffect(() => {
    if (!id) {
      setError("缺少截图 ID");
      return;
    }
    if (path) {
      setImage({
        id,
        path,
        width,
        height,
        dataUrl: convertFileSrc(path),
      });
      return;
    }
    void getCaptureImage(id)
      .then(setImage)
      .catch((reason) => setError(String(reason)));
  }, [height, id, path, width]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        void getCurrentWindow().close();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, []);

  const startWindowDrag = async (event: ReactPointerEvent) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    try {
      const window = getCurrentWindow();
      const [position, scale] = await Promise.all([
        window.outerPosition(),
        window.scaleFactor(),
      ]);
      dragState.current = {
        startX: event.screenX,
        startY: event.screenY,
        windowX: position.x,
        windowY: position.y,
        scale,
        pointerId: event.pointerId,
      };
    } catch (reason) {
      setError(String(reason));
    }
  };

  const moveWindow = (event: ReactPointerEvent) => {
    const state = dragState.current;
    if (!state || state.pointerId !== event.pointerId) {
      return;
    }
    event.preventDefault();
    pendingPosition.current = new PhysicalPosition(
      Math.round(state.windowX + (event.screenX - state.startX) * state.scale),
      Math.round(state.windowY + (event.screenY - state.startY) * state.scale),
    );

    if (animationFrame.current === null) {
      animationFrame.current = requestAnimationFrame(() => {
        animationFrame.current = null;
        const position = pendingPosition.current;
        if (position) {
          pendingPosition.current = null;
          void getCurrentWindow()
            .setPosition(position)
            .catch((reason) => setError(String(reason)));
        }
      });
    }
  };

  const stopWindowDrag = (event: ReactPointerEvent) => {
    if (dragState.current?.pointerId === event.pointerId) {
      dragState.current = null;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (animationFrame.current !== null) {
      cancelAnimationFrame(animationFrame.current);
      animationFrame.current = null;
    }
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
    event.currentTarget.setPointerCapture(event.pointerId);
    try {
      const window = getCurrentWindow();
      const [position, size, scale] = await Promise.all([
        window.outerPosition(),
        window.outerSize(),
        window.scaleFactor(),
      ]);
      resizeState.current = {
        direction,
        startX: event.screenX,
        startY: event.screenY,
        windowX: position.x,
        windowY: position.y,
        width: size.width,
        height: size.height,
        scale,
        pointerId: event.pointerId,
      };
    } catch (reason) {
      setError(String(reason));
    }
  };

  const resizeWindow = (event: ReactPointerEvent) => {
    const state = resizeState.current;
    if (!state || state.pointerId !== event.pointerId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const dx = (event.screenX - state.startX) * state.scale;
    const dy = (event.screenY - state.startY) * state.scale;
    const minWidth = 180 * state.scale;
    const minHeight = 120 * state.scale;
    let x = state.windowX;
    let y = state.windowY;
    let width = state.width;
    let height = state.height;

    if (state.direction.includes("e")) {
      width = Math.max(minWidth, state.width + dx);
    }
    if (state.direction.includes("s")) {
      height = Math.max(minHeight, state.height + dy);
    }
    if (state.direction.includes("w")) {
      width = Math.max(minWidth, state.width - dx);
      x = state.windowX + (state.width - width);
    }
    if (state.direction.includes("n")) {
      height = Math.max(minHeight, state.height - dy);
      y = state.windowY + (state.height - height);
    }

    pendingResize.current = {
      position: new PhysicalPosition(Math.round(x), Math.round(y)),
      size: new PhysicalSize(Math.round(width), Math.round(height)),
    };
    if (resizeFrame.current === null) {
      resizeFrame.current = requestAnimationFrame(() => {
        resizeFrame.current = null;
        const next = pendingResize.current;
        if (!next) {
          return;
        }
        pendingResize.current = null;
        const window = getCurrentWindow();
        void Promise.all([
          window.setSize(next.size),
          window.setPosition(next.position),
        ]).catch((reason) => setError(String(reason)));
      });
    }
  };

  const stopResize = (event: ReactPointerEvent) => {
    if (resizeState.current?.pointerId === event.pointerId) {
      resizeState.current = null;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (resizeFrame.current !== null) {
      cancelAnimationFrame(resizeFrame.current);
      resizeFrame.current = null;
    }
  };

  return (
    <main
      className="pin-window"
      onPointerDown={(event) => void startWindowDrag(event)}
      onPointerMove={moveWindow}
      onPointerUp={stopWindowDrag}
      onPointerCancel={stopWindowDrag}
    >
      <button
        className="pin-close"
        aria-label="关闭贴图"
        data-tooltip="关闭（Esc）"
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
      {image ? (
        <img
          src={image.dataUrl}
          alt="桌面贴图"
          draggable={false}
        />
      ) : (
        <span className="pin-status">{error || "正在加载贴图…"}</span>
      )}
      {image && error && <span className="pin-status pin-error">{error}</span>}
    </main>
  );
}
