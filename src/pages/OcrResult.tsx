import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, Copy, Pin, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  copyOcrText,
  getOcrResultSession,
  ocrRecognizeCapture,
  updateOcrText,
} from "../lib/tauri";
import type { OcrMode, OcrResultPayload } from "../types";

const modeLabels: Array<{ id: OcrMode; label: string }> = [
  { id: "paragraph", label: "智能分段" },
  { id: "raw", label: "原始行" },
  { id: "code", label: "代码" },
];

export function OcrResult() {
  const [payload, setPayload] = useState<OcrResultPayload | null>(null);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<OcrMode>("raw");
  const [status, setStatus] = useState("正在读取 OCR 结果…");
  const [busy, setBusy] = useState(false);
  const [pinned, setPinned] = useState(false);
  const dirty = useRef(false);
  const retryInFlight = useRef(false);

  const applyPayload = (next: OcrResultPayload) => {
    setPayload(next);
    setText(next.text);
    setMode(next.mode);
    dirty.current = false;
    setBusy(false);
    setStatus(
      next.copiedToClipboard
        ? "识别完成，文字已复制到剪贴板"
        : "识别完成",
    );
  };

  useEffect(() => {
    let disposed = false;
    void getOcrResultSession().then((next) => {
      if (next && !disposed) {
        applyPayload(next);
      }
    });
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const dispose = await listen<OcrResultPayload>(
        "ocr-result-prepare",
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
    };
  }, []);

  useEffect(() => {
    if (!payload || !dirty.current) {
      return;
    }
    const timeout = window.setTimeout(() => {
      void updateOcrText(payload.documentId, text)
        .then(() => {
          dirty.current = false;
          setStatus("修改已保存");
        })
        .catch((error) => setStatus(`保存失败：${String(error)}`));
    }, 450);
    return () => window.clearTimeout(timeout);
  }, [payload, text]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void closeWindow();
      }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void handleCopy();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  });

  const saveNow = async () => {
    if (!payload || !dirty.current) {
      return;
    }
    await updateOcrText(payload.documentId, text);
    dirty.current = false;
  };

  const handleCopy = async () => {
    if (!payload) {
      return;
    }
    try {
      await saveNow();
      await copyOcrText(payload.documentId);
      setStatus("文字已复制到剪贴板");
    } catch (error) {
      setStatus(`复制失败：${String(error)}`);
    }
  };

  const handleRetry = async () => {
    if (!payload || retryInFlight.current) {
      return;
    }
    retryInFlight.current = true;
    setBusy(true);
    setStatus("正在重新识别…");
    try {
      await saveNow();
      const next = await ocrRecognizeCapture({
        captureId: payload.captureId,
        force: true,
        options: { mode },
      });
      applyPayload(next);
    } catch (error) {
      setBusy(false);
      setStatus(`识别失败：${String(error)}`);
    } finally {
      retryInFlight.current = false;
    }
  };

  const closeWindow = async () => {
    try {
      await saveNow();
    } catch {
      // Closing should not be blocked by a save failure.
    }
    await getCurrentWindow().hide();
  };

  const togglePinned = async () => {
    const next = !pinned;
    try {
      await getCurrentWindow().setAlwaysOnTop(next);
      setPinned(next);
    } catch (error) {
      setStatus(`切换置顶失败：${String(error)}`);
    }
  };

  if (!payload) {
    return <main className="ocr-window ocr-window-loading">{status}</main>;
  }

  const confidence =
    payload.confidence === null
      ? "未知"
      : `${Math.round(payload.confidence * 100)}%`;
  const imageSource = convertFileSrc(payload.path);

  return (
    <main className="ocr-window">
      <header className="ocr-titlebar" data-tauri-drag-region>
        <div>
          <strong>OCR 结果</strong>
          <span>{status}</span>
        </div>
        <div className="ocr-window-actions">
          <button
            className={pinned ? "active" : ""}
            type="button"
            title={pinned ? "取消置顶" : "置顶窗口"}
            aria-label={pinned ? "取消置顶" : "置顶窗口"}
            onClick={() => void togglePinned()}
          >
            <Pin size={16} />
          </button>
          <button
            type="button"
            title="关闭"
            aria-label="关闭 OCR 窗口"
            onClick={() => void closeWindow()}
          >
            <X size={17} />
          </button>
        </div>
      </header>

      <section className="ocr-workspace">
        <aside className="ocr-preview">
          <img src={imageSource} alt="OCR 原始截图" />
          <dl>
            <div>
              <dt>语言</dt>
              <dd>{payload.language ?? "自动"}</dd>
            </div>
            <div>
              <dt>引擎</dt>
              <dd>{payload.engine}</dd>
            </div>
            <div>
              <dt>置信度</dt>
              <dd>{confidence}</dd>
            </div>
            <div>
              <dt>耗时</dt>
              <dd>{payload.durationMs} ms</dd>
            </div>
          </dl>
        </aside>

        <section className="ocr-text-panel">
          <textarea
            value={text}
            spellCheck={false}
            aria-label="OCR 识别文本"
            placeholder="没有识别到文字"
            onChange={(event) => {
              dirty.current = true;
              setText(event.target.value);
              setStatus("正在编辑…");
            }}
          />
          <div className="ocr-count">
            {text.length} 字符 · {text.split(/\s+/).filter(Boolean).length} 词
          </div>
        </section>
      </section>

      <footer className="ocr-footer">
        <div className="ocr-modes" aria-label="OCR 文本排版模式">
          {modeLabels.map((item) => (
            <button
              key={item.id}
              className={mode === item.id ? "active" : ""}
              type="button"
              onClick={() => {
                setMode(item.id);
                setStatus("点击重新识别以应用排版模式");
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="ocr-actions">
          <button
            className="ocr-secondary-button"
            type="button"
            disabled={busy}
            onClick={() => void handleRetry()}
          >
            <RotateCcw size={16} />
            {busy ? "识别中…" : "重新识别"}
          </button>
          <button
            className="ocr-primary-button"
            type="button"
            onClick={() => void handleCopy()}
          >
            <Copy size={16} />
            复制全文
            <kbd>⌘↩</kbd>
          </button>
        </div>
      </footer>

      {payload.copiedToClipboard && (
        <span className="ocr-copied-indicator" aria-hidden="true">
          <Check size={14} />
          自动复制
        </span>
      )}
    </main>
  );
}
