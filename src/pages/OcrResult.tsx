import { convertFileSrc } from "@tauri-apps/api/core";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ChevronDown,
  Check,
  Copy,
  Languages,
  Pin,
  RotateCcw,
  Square,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  cancelTranslation,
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
  ResultMode,
  TranslationDeltaEvent,
  TranslationDirection,
  TranslationStyle,
} from "../types";

const modeLabels: Array<{ id: Exclude<OcrMode, "translate">; label: string }> = [
  { id: "paragraph", label: "智能分段" },
  { id: "raw", label: "原始行" },
  { id: "code", label: "代码" },
];

function nextRequestId() {
  return `translation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function OcrResult() {
  const [payload, setPayload] = useState<OcrResultPayload | null>(null);
  const [resultMode, setResultMode] = useState<ResultMode>("ocr");
  const [text, setText] = useState("");
  const [mode, setMode] = useState<OcrMode>("raw");
  const [status, setStatus] = useState("正在读取 OCR 结果…");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [translationBusy, setTranslationBusy] = useState(false);
  const [translationError, setTranslationError] = useState("");
  const [translation, setTranslation] =
    useState<OcrTranslationPayload | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const [translationDirection, setTranslationDirection] =
    useState<TranslationDirection>("auto");
  const [translationStyle, setTranslationStyle] =
    useState<TranslationStyle>("general");
  const [translationEventsReady, setTranslationEventsReady] = useState(false);
  const [pinned, setPinned] = useState(false);
  const dirty = useRef(false);
  const retryInFlight = useRef(false);
  const translationInFlight = useRef(false);
  const translationRequestId = useRef("");
  const translationCancelled = useRef(false);
  const autoTranslateStarted = useRef("");

  const applyPayload = (next: OcrResultPayload) => {
    setPayload(next);
    setResultMode(next.resultMode);
    setText(next.text);
    setMode(next.mode);
    setTranslation(next.translation);
    setStreamingText("");
    setTranslationError("");
    setTranslationDirection("auto");
    setTranslationStyle("general");
    dirty.current = false;
    setOcrBusy(false);
    setStatus(
      next.copiedToClipboard
        ? "识别完成，原文已复制到剪贴板"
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
    let cleanup: Array<() => void> = [];
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const prepare = await listen<OcrResultPayload>(
        "ocr-result-prepare",
        (event) => {
          if (!disposed) {
            applyPayload(event.payload);
          }
        },
      );
      const delta = await listen<TranslationDeltaEvent>(
        "translation-delta",
        (event) => {
          if (
            !disposed &&
            event.payload.requestId === translationRequestId.current
          ) {
            setStreamingText(
              (current) => current + event.payload.delta,
            );
          }
        },
      );
      if (disposed) {
        prepare();
        delta();
      } else {
        cleanup = [prepare, delta];
        setTranslationEventsReady(true);
      }
    });
    return () => {
      disposed = true;
      cleanup.forEach((dispose) => dispose());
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
        void (resultMode === "translation"
          ? handleCopyTranslation()
          : handleCopySource());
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

  const switchResultMode = async (mode: ResultMode) => {
    setResultMode(mode);
    try {
      const window = getCurrentWindow();
      await window.setTitle(mode === "translation" ? "截图翻译" : "OCR 结果");
      await window.setSize(
        mode === "translation"
          ? new LogicalSize(1040, 700)
          : new LogicalSize(820, 620),
      );
    } catch {
      // Browser preview and older runtimes may not support window resizing.
    }
  };

  const handleTranslate = async (
    direction: TranslationDirection = translationDirection,
    style: TranslationStyle = translationStyle,
  ) => {
    if (!payload || translationInFlight.current) {
      return;
    }
    if (resultMode === "ocr") {
      await switchResultMode("translation");
    }
    translationInFlight.current = true;
    translationCancelled.current = false;
    const requestId = nextRequestId();
    translationRequestId.current = requestId;
    setTranslationBusy(true);
    setTranslationError("");
    setStreamingText("");
    setTranslation(null);
    setStatus("正在翻译…");
    try {
      await saveNow();
      const next = await translateOcrDocument(
        payload.documentId,
        direction,
        style,
        requestId,
      );
      if (
        translationRequestId.current === requestId &&
        !translationCancelled.current
      ) {
        setTranslation(next);
        setStreamingText("");
        setStatus("翻译完成");
      }
    } catch (error) {
      if (
        translationRequestId.current === requestId &&
        !translationCancelled.current
      ) {
        const message = String(error);
        setTranslationError(message);
        setStatus(`翻译失败：${message}`);
      }
    } finally {
      if (translationRequestId.current === requestId) {
        translationInFlight.current = false;
        setTranslationBusy(false);
      }
    }
  };

  const handleCancelTranslation = async () => {
    if (!translationBusy || !translationRequestId.current) {
      return;
    }
    translationCancelled.current = true;
    const requestId = translationRequestId.current;
    try {
      await cancelTranslation(requestId);
      setTranslationError("翻译已取消");
      setStatus("翻译已取消");
    } catch (error) {
      setStatus(`停止翻译失败：${String(error)}`);
    } finally {
      setTranslationBusy(false);
      translationInFlight.current = false;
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
    if (!translationEventsReady) {
      return;
    }
    autoTranslateStarted.current = payload.documentId;
    void handleTranslate("auto", "general");
  }, [
    payload?.autoTranslate,
    payload?.documentId,
    payload?.translation,
    translationEventsReady,
  ]);

  const handleCopyTranslation = async () => {
    if (!payload || !translation) {
      return;
    }
    try {
      await copyTranslationText(payload.documentId);
      setStatus("译文已复制到剪贴板");
    } catch (error) {
      setStatus(`复制译文失败：${String(error)}`);
    }
  };

  const handleCopySource = async () => {
    if (!payload) {
      return;
    }
    try {
      await saveNow();
      await copyOcrText(payload.documentId);
      setStatus("原文已复制到剪贴板");
    } catch (error) {
      setStatus(`复制原文失败：${String(error)}`);
    }
  };

  const handleRetry = async () => {
    if (!payload || retryInFlight.current) {
      return;
    }
    retryInFlight.current = true;
    setOcrBusy(true);
    setStatus("正在重新识别文字…");
    const keepTranslationMode = resultMode === "translation";
    try {
      await saveNow();
      const next = await ocrRecognizeCapture({
        captureId: payload.captureId,
        force: true,
        options: { mode },
      });
      applyPayload({
        ...next,
        resultMode: keepTranslationMode ? "translation" : "ocr",
        autoTranslate: keepTranslationMode,
      });
    } catch (error) {
      setOcrBusy(false);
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
  const translationText =
    translation?.translatedText ??
    (streamingText || translationError || (translationBusy ? "" : "尚未翻译"));
  const translationCharacters =
    translation?.translatedText.length ?? streamingText.length;
  const sourceEditor = (
    <>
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
    </>
  );
  const translationControls = (
    <div className="ocr-panel-tools">
      {translationBusy && (
        <span className="ocr-translation-state">
          <span className="editor-spinner" />
          流式翻译中
        </span>
      )}
      <label className="ocr-select">
        <select
          aria-label="翻译场景"
          value={translationStyle}
          disabled={translationBusy}
          onChange={(event) => {
            const style = event.target.value as TranslationStyle;
            setTranslationStyle(style);
            setStatus(
              style === "technical"
                ? "已选择技术文档场景"
                : style === "code"
                  ? "已选择代码编程场景"
                  : style === "academic"
                    ? "已选择学术论文场景"
                    : style === "ui"
                      ? "已选择产品界面场景"
                      : "已选择通用场景",
            );
          }}
        >
          <option value="general">通用</option>
          <option value="technical">技术文档</option>
          <option value="code">代码编程</option>
          <option value="academic">学术论文</option>
          <option value="ui">产品界面</option>
        </select>
        <ChevronDown size={13} aria-hidden="true" />
      </label>
      <label className="ocr-select">
        <select
          aria-label="翻译方向"
          value={translationDirection}
          disabled={translationBusy}
          onChange={(event) => {
            const direction = event.target.value as TranslationDirection;
            setTranslationDirection(direction);
            setStatus(
              direction === "zh-en"
                ? "已选择中文 → English"
                : direction === "en-zh"
                  ? "已选择 English → 中文"
                  : "已选择自动中英互译",
            );
          }}
        >
          <option value="auto">自动</option>
          <option value="zh-en">中文 → English</option>
          <option value="en-zh">English → 中文</option>
        </select>
        <ChevronDown size={13} aria-hidden="true" />
      </label>
    </div>
  );
  const translationEditor = (
    <>
      <textarea
        className="ocr-translation-text"
        value={translationText}
        readOnly
        aria-label="模型译文"
        placeholder="译文将在这里显示"
      />
      <div className="ocr-count">{translationCharacters} 字符</div>
    </>
  );

  return (
    <main className="ocr-window">
      <header className="ocr-titlebar" data-tauri-drag-region>
        <div>
          <strong>{resultMode === "ocr" ? "OCR 结果" : "截图翻译"}</strong>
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

      <section
        className={`ocr-workspace ${
          resultMode === "ocr" ? "ocr-only" : "translation-mode"
        }`}
      >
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
              <dt>OCR 耗时</dt>
              <dd>{payload.durationMs} ms</dd>
            </div>
            <div>
              <dt>排版</dt>
              <dd>{payload.mode === "code" ? "代码" : "段落"}</dd>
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

        <section
          className={
            resultMode === "ocr" ? "ocr-single-pane" : "ocr-bilingual"
          }
        >
          {resultMode === "ocr" ? (
            <article className="ocr-text-panel">
              <div className="ocr-panel-heading">
                <strong>OCR 原文</strong>
                <span>可编辑后重新翻译</span>
              </div>
              {sourceEditor}
            </article>
          ) : (
            <>
              <div className="ocr-panel-heading ocr-source-heading">
                <strong>原文</strong>
                <span>可编辑后重新翻译</span>
              </div>
              <div className="ocr-panel-heading ocr-translation-heading">
                <strong>译文</strong>
                {translationControls}
              </div>
              <article className="ocr-text-panel ocr-source-body">
                {sourceEditor}
              </article>
              <article className="ocr-text-panel ocr-translation-panel">
                {translationEditor}
              </article>
            </>
          )}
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
                setStatus("点击重新识别文字以应用排版模式");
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
            disabled={ocrBusy}
            onClick={() => void handleRetry()}
          >
            <RotateCcw size={16} />
            {ocrBusy ? "识别文字中…" : "重新识别文字"}
          </button>
          <button
            className="ocr-secondary-button"
            type="button"
            onClick={() => void handleCopySource()}
          >
            <Copy size={15} />
            复制原文
          </button>
          {resultMode === "ocr" ? (
            <button
              className="ocr-primary-button"
              type="button"
              disabled={ocrBusy}
              onClick={() => void handleTranslate()}
            >
              <Languages size={16} />
              翻译当前文字
            </button>
          ) : (
            <>
              <button
                className={`ocr-secondary-button ${translationBusy ? "ocr-cancel-button" : ""}`}
                type="button"
                onClick={() =>
                  translationBusy
                    ? void handleCancelTranslation()
                    : void handleTranslate()
                }
              >
                {translationBusy ? (
                  <Square size={14} />
                ) : (
                  <Languages size={16} />
                )}
                {translationBusy
                  ? "停止翻译"
                  : translation
                    ? "重新翻译"
                    : "翻译"}
              </button>
              <button
                className="ocr-primary-button"
                type="button"
                disabled={translationBusy || translation === null}
                onClick={() => void handleCopyTranslation()}
              >
                <Copy size={16} />
                复制译文
                <kbd>⌘↩</kbd>
              </button>
            </>
          )}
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
