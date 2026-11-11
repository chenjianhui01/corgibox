import {
  Copy,
  Crop,
  Maximize,
  Monitor,
  Search,
  Settings,
  Square,
  X,
} from "lucide-react";
import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  captureScreenshot,
  showWindow,
  writeDiagnosticLog,
} from "../lib/tauri";
import type { CaptureMode } from "../types";

const captureActions: Array<{
  icon: typeof Crop;
  label: string;
  shortcut: string;
  mode: CaptureMode;
}> = [
  { icon: Crop, label: "区域截图", shortcut: "⌃⌥A", mode: "region" },
  { icon: Square, label: "窗口截图", shortcut: "⌃⌥W", mode: "window" },
  { icon: Monitor, label: "全屏截图", shortcut: "⌃⌥F", mode: "fullscreen" },
  { icon: Maximize, label: "重复上次区域", shortcut: "⌃⌥R", mode: "repeat" },
];

export function QuickPanel() {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const handleCapture = async (label: string, mode: CaptureMode) => {
    setBusy(true);
    setStatus(`${label}已启动，请拖动选择区域…`);
    try {
      await writeDiagnosticLog("capture", `quick action requested: ${label}`);
      const capture = await captureScreenshot(mode);
      setStatus(
        capture.copiedToClipboard === true
          ? "截图已保存并复制到剪贴板"
          : capture.copiedToClipboard === false
            ? "截图已保存，但复制失败"
            : "截图已保存",
      );
    } catch (error) {
      setStatus(`截图失败：${String(error)}`);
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

  return (
    <main className="quick-panel">
      <header className="quick-header" data-tauri-drag-region>
        <div>
          <span className="brand-mark small">C</span>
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
      </section>

      <label className="search-field quick-search">
        <Search size={16} />
        <span className="sr-only">搜索历史</span>
        <input type="search" aria-label="搜索历史" placeholder="搜索最近内容" />
      </label>

      <section className="quick-empty">
        <Copy size={22} />
        <strong>历史还是空的</strong>
        <span>截图和复制内容会自动出现在这里。</span>
      </section>

      {status && (
        <div className="inline-status" role="status" aria-live="polite">
          {status}
        </div>
      )}

      <footer className="quick-footer">
        <button className="text-button" onClick={() => void showWindow("main")}>
          打开管理窗口
        </button>
        <button className="icon-button" aria-label="打开设置">
          <Settings size={16} />
        </button>
      </footer>
    </main>
  );
}
