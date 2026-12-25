import { errorText, t, useInterfaceLanguage } from "../lib/i18n";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { Toast } from "../components/Toast";
import {
  getCaptureToast,
  openDataFolder,
  openScreenCaptureSettings,
  showWindow,
} from "../lib/tauri";
import type { CaptureToastPayload } from "../lib/tauri";

export function CaptureToast() {
  useInterfaceLanguage();
  const [payload, setPayload] = useState<CaptureToastPayload | null>(null);
  const hideTimer = useRef<number | null>(null);

  const hideWindow = async () => {
    try {
      await getCurrentWindow().hide();
    } catch {
      // Browser preview does not expose a native window.
    }
  };

  const applyPayload = (next: CaptureToastPayload) => {
    setPayload(next);
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
    }
    if (next.durationMs > 0) {
      hideTimer.current = window.setTimeout(() => {
        void hideWindow();
      }, next.durationMs);
    }
  };

  const runAction = async () => {
    if (!payload?.action) {
      return;
    }
    if (payload.action === "openHistory") {
      await showWindow("main");
      const { emit } = await import("@tauri-apps/api/event");
      await emit("navigate", "activity");
    } else if (payload.action === "openDataFolder") {
      await openDataFolder();
    } else if (payload.action === "openScreenCaptureSettings") {
      await openScreenCaptureSettings();
    }
    await hideWindow();
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCaptureToast().then((next) => {
      if (!disposed && next) {
        applyPayload(next);
      }
    });
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const dispose = await listen<CaptureToastPayload>(
        "capture-toast",
        (event) => {
          if (!disposed) {
            applyPayload(event.payload);
          }
        },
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
      if (hideTimer.current !== null) {
        window.clearTimeout(hideTimer.current);
      }
    };
  }, []);

  if (!payload) {
    return <main className="capture-toast-window" />;
  }

  return (
    <main className="capture-toast-window">
      <Toast
        message={errorText(payload.message)}
        tone={payload.tone}
        action={
          payload.actionLabel && payload.action ? (
            <button
              type="button"
              className="app-toast-action"
              onClick={() => void runAction()}
            >
              {t(payload.actionLabel)}
            </button>
          ) : undefined
        }
        onClose={() => void hideWindow()}
      />
    </main>
  );
}
