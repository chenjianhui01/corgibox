import { getCurrentWindow } from "@tauri-apps/api/window";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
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
