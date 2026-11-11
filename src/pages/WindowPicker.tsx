import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import {
  cancelWindowPicker,
  captureSelectedWindow,
  getWindowPickerSession,
} from "../lib/tauri";
import type { WindowPickerPayload, WindowPickerWindow } from "../types";

function contains(window: WindowPickerWindow, x: number, y: number) {
  return (
    x >= window.x &&
    x <= window.x + window.width &&
    y >= window.y &&
    y <= window.y + window.height
  );
}

export function WindowPicker() {
  const [payload, setPayload] = useState<WindowPickerPayload | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    const applyPayload = (next: WindowPickerPayload) => {
      setPayload(next);
      setActiveId(next.initialWindowId);
      setSelecting(false);
      setErrorMessage(null);
    };

    void getWindowPickerSession().then((next) => {
      if (next && !disposed) {
        applyPayload(next);
      }
    });
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const dispose = await listen<WindowPickerPayload>(
        "window-picker-prepare",
        (event) => applyPayload(event.payload),
      );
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
  }, []);

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !selecting) {
        event.preventDefault();
        void cancelWindowPicker();
      }
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [selecting]);

  const active = useMemo(
    () => payload?.windows.find((item) => item.id === activeId) ?? null,
    [activeId, payload],
  );

  const selectActive = async () => {
    if (!active || selecting) {
      return;
    }
    setSelecting(true);
    setErrorMessage(null);
    try {
      await captureSelectedWindow(active.id);
    } catch (error) {
      setSelecting(false);
      setErrorMessage(`窗口截图失败：${String(error)}`);
    }
  };

  useEffect(() => {
    const selectWithKeyboard = (event: KeyboardEvent) => {
      if (
        !selecting &&
        active &&
        (event.key === "Enter" || event.key === " ")
      ) {
        event.preventDefault();
        void selectActive();
      }
    };
    window.addEventListener("keydown", selectWithKeyboard);
    return () => window.removeEventListener("keydown", selectWithKeyboard);
  }, [active, selecting]);

  if (!payload) {
    return <main className="window-picker" />;
  }

  const masks = active
    ? [
        { left: 0, top: 0, width: payload.width, height: active.y },
        {
          left: 0,
          top: active.y + active.height,
          width: payload.width,
          height: Math.max(0, payload.height - active.y - active.height),
        },
        {
          left: 0,
          top: active.y,
          width: active.x,
          height: active.height,
        },
        {
          left: active.x + active.width,
          top: active.y,
          width: Math.max(0, payload.width - active.x - active.width),
          height: active.height,
        },
      ]
    : [{ left: 0, top: 0, width: payload.width, height: payload.height }];

  return (
    <main
      className="window-picker"
      onPointerMove={(event) => {
        if (selecting) {
          return;
        }
        setErrorMessage(null);
        const hit = payload.windows.find((item) =>
          contains(item, event.clientX, event.clientY),
        );
        setActiveId(hit?.id ?? null);
      }}
      onClick={() => {
        void selectActive();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (selecting) {
          return;
        }
        void cancelWindowPicker();
      }}
    >
      {masks.map((mask, index) => (
        <div
          key={index}
          className="window-picker-mask"
          style={mask}
        />
      ))}
      {active && (
        <div
          className="window-picker-highlight"
          style={{
            left: active.x,
            top: active.y,
            width: active.width,
            height: active.height,
          }}
        >
          <span
            className="window-picker-label"
            style={{ top: active.y < 34 ? 6 : -30 }}
          >
            <strong>{active.ownerName}</strong>
            {active.title && <span>{active.title}</span>}
          </span>
        </div>
      )}
      <button
        className="window-picker-cancel"
        type="button"
        aria-label="取消窗口截图"
        title="取消窗口截图"
        onClick={(event) => {
          event.stopPropagation();
          if (!selecting) {
            void cancelWindowPicker();
          }
        }}
      >
        <X size={18} strokeWidth={2} />
      </button>
      <div className="window-picker-hint">
        {errorMessage ??
          (selecting
            ? "正在截取窗口…"
            : "移动鼠标选择窗口，单击或 Enter 截图，右键或 Esc 取消")}
      </div>
    </main>
  );
}
