import {
  Clipboard,
  Copy,
  Crop,
  Monitor,
  Pause,
  Play,
  ScanText,
  Search,
  Settings,
  Square,
  StretchVertical,
  X,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BrandLogo } from "../components/BrandLogo";
import { Toast, type ToastTone } from "../components/Toast";
import {
  captureScreenshot,
  copyActivity,
  isTauri,
  listActivities,
  openCaptureEditor,
  openScreenCaptureSettings,
  openWindowPicker,
  requestScreenCapturePermission,
  showScreenCapturePermissionDialog,
  setClipboardPaused,
  showWindow,
  startLongCapture,
  startNativeSelection,
  startScreenshotOcr,
  writeDiagnosticLog,
} from "../lib/tauri";
import type { ActivityRecord, CaptureMode } from "../types";

const captureActions: Array<{
  icon: typeof Crop;
  label: string;
  shortcut: string;
  mode: CaptureMode;
}> = [
  { icon: Crop, label: "区域截图", shortcut: "Fn+F1", mode: "region" },
  { icon: Square, label: "窗口截图", shortcut: "Fn+F2", mode: "window" },
  { icon: Monitor, label: "全屏截图", shortcut: "⌃⌥F", mode: "fullscreen" },
];

function previewSource(item: ActivityRecord): string {
  if (item.previewDataUrl) {
    return item.previewDataUrl;
  }
  if (item.previewPath && isTauri()) {
    return convertFileSrc(item.previewPath);
  }
  if (item.path && isTauri()) {
    return convertFileSrc(item.path);
  }
  return "";
}

function sourceIconSource(item: ActivityRecord): string {
  if (item.sourceAppIconPath && isTauri()) {
    return convertFileSrc(item.sourceAppIconPath);
  }
  return "";
}

function sourceInitial(item: ActivityRecord): string {
  return item.sourceAppName?.trim().slice(0, 1).toUpperCase() || "?";
}

function quickSummary(item: ActivityRecord): string {
  const detail = item.text?.slice(0, 70) ?? `${item.width} × ${item.height}`;
  return item.sourceAppName ? `${item.sourceAppName} · ${detail}` : detail;
}

function statusTone(message: string): ToastTone {
  if (/失败|错误|无法|需要|拒绝/.test(message)) {
    return "error";
  }
  if (/已|完成|成功/.test(message)) {
    return "success";
  }
  return "info";
}

export function QuickPanel() {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [activities, setActivities] = useState<ActivityRecord[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [clipboardPaused, setClipboardPausedState] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const queryRef = useRef("");
  const requestSequence = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadActivities = useCallback(async (requestedQuery = queryRef.current) => {
    if (!isTauri() || document.hidden) {
      setLoading(false);
      return;
    }
    const requestId = ++requestSequence.current;
    try {
      const items = await listActivities({
        query: requestedQuery.trim() || undefined,
        limit: 8,
      });
      if (requestId === requestSequence.current) {
        setActivities(items);
      }
    } catch (error) {
      if (requestId === requestSequence.current) {
        setStatus(`读取历史失败：${String(error)}`);
      }
    } finally {
      if (requestId === requestSequence.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    queryRef.current = query;
    const timeout = window.setTimeout(() => {
      void loadActivities(query);
    }, 180);
    return () => window.clearTimeout(timeout);
  }, [loadActivities, query]);

  useEffect(() => {
    setActiveIndex(activities.length > 0 ? 0 : -1);
  }, [activities]);

  useEffect(() => {
    const focusSearch = () => {
      if (!document.hidden) {
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
    };
    focusSearch();
    window.addEventListener("focus", focusSearch);
    return () => window.removeEventListener("focus", focusSearch);
  }, []);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }
    let unlisten: Array<() => void> = [];
    let disposed = false;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const refresh = () => {
        if (!document.hidden) {
          void loadActivities();
        }
      };
      const listeners = await Promise.all([
        listen("capture-completed", refresh),
        listen("clipboard-updated", refresh),
        listen<string>("capture-failed", (event) => {
          setBusy(false);
          setStatus(`截图失败：${event.payload}`);
        }),
      ]);
      if (disposed) {
        listeners.forEach((dispose) => dispose());
      } else {
        unlisten = listeners;
      }
    });
    const refreshWhenVisible = () => {
      if (!document.hidden) {
        void loadActivities();
      }
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
      unlisten.forEach((dispose) => dispose());
    };
  }, [loadActivities]);

  useEffect(() => {
    if (!status) {
      return;
    }
    const timeout = window.setTimeout(
      () => setStatus(""),
      permissionDenied ? 8_000 : 3_200,
    );
    return () => window.clearTimeout(timeout);
  }, [permissionDenied, status]);

  const handleCapture = async (label: string, mode: CaptureMode) => {
    setBusy(true);
    setPermissionDenied(false);
    setStatus(`${label}已启动，请拖动选择区域…`);
    try {
      await writeDiagnosticLog("capture", `quick action requested: ${label}`);
      if (mode === "window") {
        await openWindowPicker();
        return;
      }
      if (mode !== "fullscreen") {
        await startNativeSelection(mode);
        setStatus("请拖动框选截图区域…");
        return;
      }
      const capture = await captureScreenshot(mode);
      setStatus(
        capture.copiedToClipboard === true
          ? "截图已保存并复制到剪贴板"
          : capture.copiedToClipboard === false
            ? "截图已保存，但复制失败"
            : "截图已保存",
      );
    } catch (error) {
      const message = String(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus("需要屏幕录制权限，授权后请重新打开柯基盒。");
        await showScreenCapturePermissionDialog();
      } else {
        setStatus(`截图失败：${message}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const closePanel = async () => {
    try {
      await getCurrentWindow().hide();
    } catch {
      setStatus("当前为浏览器预览模式");
    }
  };

  const openSettings = async () => {
    try {
      await showWindow("settings");
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`打开设置失败：${String(error)}`);
    }
  };

  const openManagement = async () => {
    try {
      await showWindow("main");
      await getCurrentWindow().hide();
    } catch (error) {
      setStatus(`打开管理窗口失败：${String(error)}`);
    }
  };

  const toggleClipboard = async () => {
    try {
      const paused = await setClipboardPaused(!clipboardPaused);
      setClipboardPausedState(paused);
      setStatus(paused ? "剪贴板监听已暂停" : "剪贴板监听已恢复");
    } catch (error) {
      setStatus(`切换剪贴板监听失败：${String(error)}`);
    }
  };

  const handleScreenshotOcr = async () => {
    setStatus("请选择要识别的屏幕区域…");
    try {
      await startScreenshotOcr();
    } catch (error) {
      setStatus(`截图 OCR 失败：${String(error)}`);
    }
  };

  const handleLongCapture = async () => {
    setBusy(true);
    setPermissionDenied(false);
    setStatus("请选择要拼接的滚动区域，确认后向下滚动…");
    try {
      await writeDiagnosticLog("capture", "quick action requested: 长截图");
      await startLongCapture();
    } catch (error) {
      const message = String(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus("需要屏幕录制权限，授权后请重新打开柯基盒。");
        await showScreenCapturePermissionDialog();
      } else {
        setStatus(`长截图失败：${message}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const activateActivity = (item: ActivityRecord) => {
    if (item.kind === "capture") {
      void openCaptureEditor(item.id);
    } else {
      void copyActivity(item.id);
    }
  };

  return (
    <main className="quick-panel">
      <header className="quick-header" data-tauri-drag-region>
        <div>
          <BrandLogo small />
          <div>
            <strong>柯基盒</strong>
            <span>快速面板</span>
          </div>
        </div>
        <button className="icon-button" aria-label="关闭快速面板" onClick={() => void closePanel()}>
          <X size={17} />
        </button>
      </header>

      <section className="capture-grid" aria-label="截图操作">
        {captureActions.map(({ icon: Icon, label, shortcut, mode }) => (
          <button
            key={label}
            className="capture-action"
            aria-label={label}
            disabled={busy}
            onClick={() => void handleCapture(label, mode)}
          >
            <Icon size={20} />
            <span>{label}</span>
            <kbd>{shortcut}</kbd>
          </button>
        ))}
        <button
          className="capture-action"
          aria-label="截图 OCR"
          disabled={busy}
          onClick={() => void handleScreenshotOcr()}
        >
          <ScanText size={20} />
          <span>截图 OCR</span>
          <kbd>⌃⌥O</kbd>
        </button>
        <button
          className="capture-action"
          aria-label="长截图"
          disabled={busy}
          onClick={() => void handleLongCapture()}
        >
          <StretchVertical size={20} />
          <span>长截图</span>
          <kbd>⌃⌥L</kbd>
        </button>
      </section>

      <label className="search-field quick-search">
        <Search size={16} />
        <span className="sr-only">搜索历史</span>
        <input
          ref={searchInputRef}
          type="search"
          autoFocus
          aria-label="搜索历史"
          placeholder="搜索标题、来源或文字"
          value={query}
          onChange={(event) => {
            queryRef.current = event.target.value;
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              void closePanel();
              return;
            }
            if (event.key === "ArrowDown" && activities.length > 0) {
              event.preventDefault();
              setActiveIndex((current) =>
                current < 0 ? 0 : Math.min(activities.length - 1, current + 1),
              );
              return;
            }
            if (event.key === "ArrowUp" && activities.length > 0) {
              event.preventDefault();
              setActiveIndex((current) =>
                current <= 0 ? activities.length - 1 : current - 1,
              );
              return;
            }
            if (event.key === "Enter" && activeIndex >= 0) {
              const item = activities[activeIndex];
              if (item) {
                event.preventDefault();
                activateActivity(item);
              }
            }
          }}
        />
      </label>

      {loading ? (
        <section className="quick-empty" aria-live="polite">
          <strong>正在读取历史</strong>
          <span>马上就好。</span>
        </section>
      ) : activities.length > 0 ? (
        <section className="quick-history" aria-label="最近历史">
          {activities.map((item) => (
            <button
              key={item.id}
              className={`quick-history-item ${
                activities[activeIndex]?.id === item.id ? "keyboard-active" : ""
              }`}
              onClick={() => activateActivity(item)}
              onMouseEnter={() => setActiveIndex(activities.indexOf(item))}
            >
              <span
                className="quick-history-source"
                title={item.sourceAppName ?? "来源应用未知"}
              >
                {sourceIconSource(item) ? (
                  <img
                    src={sourceIconSource(item)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  sourceInitial(item)
                )}
              </span>
              <span className="quick-history-thumb">
                {previewSource(item) ? (
                  <img
                    src={previewSource(item)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <Clipboard size={16} />
                )}
              </span>
              <span>
                <strong>{item.title}</strong>
                <small>{quickSummary(item)}</small>
              </span>
            </button>
          ))}
        </section>
      ) : (
        <section className="quick-empty">
          <Copy size={22} />
          <strong>历史还是空的</strong>
          <span>截图和复制内容会自动出现在这里。</span>
        </section>
      )}

      <footer className="quick-footer">
        <div className="empty-actions">
          <button className="text-button" onClick={() => void openManagement()}>
            打开管理窗口
          </button>
          <button
            className="icon-button"
            aria-label={clipboardPaused ? "恢复剪贴板监听" : "暂停剪贴板监听"}
            title={clipboardPaused ? "恢复剪贴板监听" : "暂停剪贴板监听"}
            onClick={() => void toggleClipboard()}
          >
            {clipboardPaused ? <Play size={16} /> : <Pause size={16} />}
          </button>
        </div>
        <button
          className="icon-button"
          aria-label="打开设置"
          title="打开设置"
          onClick={() => void openSettings()}
        >
          <Settings size={16} />
        </button>
      </footer>
      {status && (
        <Toast
          message={status}
          tone={statusTone(status)}
          onClose={() => setStatus("")}
          action={
            permissionDenied ? (
              <button
                className="app-toast-action"
                onClick={() => {
                  void requestScreenCapturePermission();
                  void openScreenCaptureSettings();
                }}
              >
                打开屏幕录制设置
              </button>
            ) : undefined
          }
        />
      )}
    </main>
  );
}
