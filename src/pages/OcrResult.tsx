import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, Copy, Languages, Pin, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  copyOcrText,
  copyTranslationText,
  getOcrResultSession,
  ocrRecognizeCapture,
  translateOcrDocument,
  updateOcrText,
} from "../lib/tauri";
import type {
  OcrMode,
  OcrResultPayload,
  OcrTranslationPayload,
  TranslationDirection,
} from "../types";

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
  const [translationBusy, setTranslationBusy] = useState(false);
  const [translationError, setTranslationError] = useState("");
  const [translation, setTranslation] =
    useState<OcrTranslationPayload | null>(null);
  const [view, setView] = useState<"source" | "translation">("source");
  const [translationDirection, setTranslationDirection] =
    useState<TranslationDirection>("auto");
  const [pinned, setPinned] = useState(false);
  const dirty = useRef(false);
  const retryInFlight = useRef(false);
  const translationInFlight = useRef(false);
  const autoTranslateStarted = useRef("");

  const applyPayload = (next: OcrResultPayload) => {
    setPayload(next);
    setText(next.text);
    setMode(next.mode);
    setTranslation(next.translation);
    setTranslationError("");
    setView(next.autoTranslate ? "translation" : "source");
    setTranslationDirection("auto");
    dirty.current = false;
    setBusy(false);
    setStatus(
      next.copiedToClipboard
        ? "识别完成，文字已复制到剪贴板"
        : next.autoTranslate
          ? "识别完成，正在翻译…"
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

  const handleTranslate = async () => {
    if (!payload || translationInFlight.current) {
      return;
    }
    translationInFlight.current = true;
    setTranslationBusy(true);
    setTranslationError("");
    setView("translation");
    setStatus("正在翻译…");
    try {
      await saveNow();
      const next = await translateOcrDocument(
        payload.documentId,
        translationDirection,
      );
      setTranslation(next);
      setStatus("翻译完成");
    } catch (error) {
      const message = String(error);
      setTranslationError(message);
      setStatus(`翻译失败：${message}`);
    } finally {
      translationInFlight.current = false;
      setTranslationBusy(false);
    }
  };

  useEffect(() => {
    if (
      !payload?.autoTranslate ||
      payload.translation ||
      autoTranslateStarted.current === payload.documentId
    ) {
      return;
    }
    autoTranslateStarted.current = payload.documentId;
    void handleTranslate();
  }, [payload?.autoTranslate, payload?.documentId, payload?.translation]);

  const handleCopy = async () => {
    if (!payload) {
      return;
    }
    try {
      await saveNow();
      if (view === "translation") {
        await copyTranslationText(payload.documentId);
        setStatus("译文已复制到剪贴板");
      } else {
        await copyOcrText(payload.documentId);
        setStatus("文字已复制到剪贴板");
      }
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
    setStatus("正在重新识别文字…");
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
      setStatus(`文字识别失败：${String(error)}`);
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
          <strong>OCR 与翻译</strong>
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
            {translation && (
              <>
                <div>
                  <dt>翻译模型</dt>
                  <dd>{translation.model}</dd>
                </div>
                <div>
                  <dt>目标语言</dt>
                  <dd>{translation.targetLanguage}</dd>
                </div>
                <div>
                  <dt>翻译耗时</dt>
                  <dd>{translation.durationMs} ms</dd>
                </div>
              </>
            )}
          </dl>
        </aside>

        <section className="ocr-text-panel">
          <div className="ocr-text-tabs" role="tablist" aria-label="OCR 与译文">
            <button
              type="button"
              role="tab"
              aria-selected={view === "source"}
              className={view === "source" ? "active" : ""}
              onClick={() => setView("source")}
            >
              原文
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "translation"}
              className={view === "translation" ? "active" : ""}
              onClick={() => setView("translation")}
            >
              译文
            </button>
            {translationBusy && (
              <span className="ocr-translation-state">
                <span className="editor-spinner" />
                翻译中
              </span>
            )}
          </div>
          {view === "source" ? (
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
          ) : (
            <textarea
              className="ocr-translation-text"
              value={
                translation?.translatedText ??
                (translationError || (translationBusy ? "" : "尚未翻译"))
              }
              readOnly
              aria-label="模型译文"
              placeholder="译文将在这里显示"
            />
          )}
          <div className="ocr-count">
            {view === "source"
              ? `${text.length} 字符 · ${text.split(/\s+/).filter(Boolean).length} 词`
              : `${translation?.translatedText.length ?? 0} 字符`}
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
          <label className="ocr-direction">
            方向
            <select
              aria-label="翻译方向"
              value={translationDirection}
              disabled={translationBusy}
              onChange={(event) => {
                const direction = event.target
                  .value as TranslationDirection;
                setTranslationDirection(direction);
                setStatus(
                  direction === "zh-en"
                    ? "已选择中文 → English，点击重新翻译"
                    : direction === "en-zh"
                      ? "已选择 English → 中文，点击重新翻译"
                      : "已选择自动中英互译，点击重新翻译",
                );
              }}
            >
              <option value="auto">自动</option>
              <option value="zh-en">中文 → English</option>
              <option value="en-zh">English → 中文</option>
            </select>
          </label>
          <button
            className="ocr-secondary-button"
            type="button"
            disabled={translationBusy}
            onClick={() => void handleTranslate()}
          >
            <Languages size={16} />
            {translationBusy
              ? "翻译中…"
              : translation
                ? "重新翻译"
                : "翻译"}
          </button>
          <button
            className="ocr-secondary-button"
            type="button"
            disabled={busy}
            onClick={() => void handleRetry()}
          >
            <RotateCcw size={16} />
            {busy ? "识别文字中…" : "重新识别文字"}
          </button>
          <button
            className="ocr-primary-button"
            type="button"
            disabled={
              translationBusy ||
              (view === "translation" && translation === null)
            }
            onClick={() => void handleCopy()}
          >
            <Copy size={16} />
            复制{view === "translation" ? "译文" : "全文"}
            <kbd>⌘↩</kbd>
          </button>
        </div>
      </footer>

      {payload.copiedToClipboard && (
        <span className="ocr-copied-indicator" aria-hidden="true">
          <Check size={14} />
          OCR 原文已复制
        </span>
      )}
    </main>
  );
}
