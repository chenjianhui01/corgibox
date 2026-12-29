import { useDictionaryWindow } from "../lib/useDictionaryWindow";
import { DictionaryResult } from "../components/DictionaryResult";
import { errorText, t, useInterfaceLanguage } from "../lib/i18n";
import { missingTranslationSetting, setupHints } from "../lib/translationSetup";
import { LanguageOptions } from "../components/LanguageOptions";
import {
  languageCode,
  languageLabel,
  preferredTarget,
  defaultLanguages,
  type LanguageChoice,
  type LanguageCode,
  type LanguagePreferences,
} from "../lib/languages";
import { convertFileSrc } from "@tauri-apps/api/core";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeftRight,
  ChevronDown,
  Check,
  Copy,
  Languages,
  Settings2,
  CircleAlert,
  CircleCheck,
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
  getTranslationModelConfig,
  showWindow,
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
  DictionaryPart,
  DictionaryEntry,
  TranslationDirection,
  TranslationStyle,
  TranslationMode,
} from "../types";

const modeLabels: Array<{ id: Exclude<OcrMode, "translate">; label: string }> =
  [
    { id: "paragraph", label: "智能分段" },
    { id: "raw", label: "原始行" },
    { id: "code", label: "代码" },
  ];

function editedLanguage(text: string): LanguageCode | undefined {
  const sample = text.trim().slice(0, 512);
  if (/[ぁ-ヿｦ-ﾟ]/u.test(sample)) return "ja";
  if (/[가-힣ㄱ-ㆎ]/u.test(sample)) return "ko";
  if (/[Ѐ-ӿ]/u.test(sample)) return "ru";
  if (["大丈夫", "設定", "手紙", "勉強"].includes(sample)) return;
  const han = sample.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (han && han * 2 >= (sample.match(/[a-z]/gi)?.length ?? 0))
    return "zh-Hans";
  if (
    /^[a-zA-Z]{1,3}$/.test(sample) ||
    /\b(api|cpu|gpu|server|port|database|cache|balancer|http|https|sql|tcp|ssh)\b/i.test(
      sample,
    )
  )
    return "en";
}
function nextRequestId() {
  return `translation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function OcrResult() {
  useInterfaceLanguage();
  const [payload, setPayload] = useState<OcrResultPayload | null>(null);
  const [resultMode, setResultMode] = useState<ResultMode>("ocr");
  const [text, setText] = useState("");
  const [mode, setMode] = useState<OcrMode>("raw");
  const [status, setStatus] = useState(t("正在读取 OCR 结果…"));
  const [ocrBusy, setOcrBusy] = useState(false);
  const [translationBusy, setTranslationBusy] = useState(false);
  const [translationError, setTranslationError] = useState("");
  const [translation, setTranslation] = useState<OcrTranslationPayload | null>(
    null,
  );
  const [selected, setSelected] = useState<number>();
  const [editing, setEditing] = useState(false);
  const [full, setFull] = useState(
    () => localStorage.getItem("dictionary-layout") === "full",
  );
  const [preview, setPreview] = useState<DictionaryEntry>();
  const [streamingText, setStreamingText] = useState("");
  const [source, setSource] = useState<LanguageChoice>("auto");
  const [target, setTarget] = useState<LanguageChoice>("auto");
  const [recognition, setRecognition] = useState<LanguageChoice>("auto");
  const [preferences, setPreferences] =
    useState<LanguagePreferences>(defaultLanguages);
  const translationDirection: TranslationDirection =
    source === "auto" && target === "auto" ? "auto" : { source, target };
  const [missing, setMissing] =
    useState<ReturnType<typeof missingTranslationSetting>>(null);
  const [configured, setConfigured] = useState(false);
  const settingsTrip = useRef(false);
  const configVersion = useRef(0);
  const onSettingsChanged = useRef(() => {});
  const [defaultMode, setDefaultMode] = useState<TranslationMode>("smart");
  const [modeOverride, setModeOverride] = useState<TranslationMode>();
  const translationMode = modeOverride ?? defaultMode;
  const [translationStyle, setTranslationStyle] =
    useState<TranslationStyle>("general");
  const layout = resultMode === "translation" ? payload?.lookupLayout : null;
  // A provider can return only the primary translation even for a single word.
  // Keep the word view stable without manufacturing extra senses or retrying.
  const lookupMode =
    translationMode !== "direct" &&
    (translationStyle !== "code" || translationMode === "dictionary");
  const shortTerm =
    text.length <= 96 &&
    (translationMode === "dictionary" || text.trim().split(/\s+/u).length <= 2);
  const primaryOnly =
    !!layout &&
    lookupMode &&
    !!translation &&
    !translation.dictionary &&
    shortTerm;
  const canSwitchLayout =
    !!layout &&
    lookupMode &&
    (!translation ||
      !!translation.dictionary ||
      primaryOnly ||
      translation.truncated);
  const compact = canSwitchLayout && !full;
  useDictionaryWindow(payload?.documentId, layout, !compact);
  const [translationEventsReady, setTranslationEventsReady] = useState(false);
  const [pinned, setPinned] = useState(true);
  const dirty = useRef(false);
  const revision = useRef(0);
  const active = useRef("");
  const writes = useRef(Promise.resolve());
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState<OcrResultPayload | null>(null);
  const invalidate = () => {
    setSelected(undefined);
    if (translationInFlight.current && translationRequestId.current)
      void cancelTranslation(translationRequestId.current).catch(() => {});
    translationRequestId.current = "";
    translationInFlight.current = false;
    setTranslationBusy(false);
    setStreamingText("");
    setPreview(undefined);
    setTranslation(null);
    setTranslationError("");
  };
  const edit = (value: string) => {
    invalidate();
    revision.current++;
    dirty.current = true;
    setFailed(false);
    setText(value);
    setStatus(t("正在编辑…"));
  };
  const retryInFlight = useRef(false);
  const translationInFlight = useRef(false);
  const translationRequestId = useRef("");
  const translationCancelled = useRef(false);
  const autoTranslateStarted = useRef("");

  // 翻译前重新读取已保存的配置。新截图、保存通知和重试都可以使旧读取失效。
  const readConfig = async () => {
    const version = ++configVersion.current;
    const config = await getTranslationModelConfig().catch((error) => {
      if (version === configVersion.current && active.current) throw error;
    });
    if (!config) return;
    if (version !== configVersion.current || !active.current) return;
    const { targetLanguage, chineseTarget, foreignTarget } = config;
    setDefaultMode(config.translationMode ?? "smart");
    setPreferences({ targetLanguage, chineseTarget, foreignTarget });
    const required = missingTranslationSetting(config);
    setMissing(required);
    return required;
  };

  const restoreWindow = async (focus: boolean) => {
    if (!settingsTrip.current) return;
    settingsTrip.current = false;
    const win = getCurrentWindow();
    try {
      if (pinned) await win.setAlwaysOnTop(true);
      if (focus && active.current) await win.setFocus();
    } catch {
      setStatus(t("请返回截图翻译窗口，检查置顶状态"));
    }
  };
  const openSettings = async () => {
    if (settingsTrip.current) return;
    settingsTrip.current = true;
    try {
      if (pinned) await getCurrentWindow().setAlwaysOnTop(false);
      await showWindow("translation");
    } catch (error) {
      await restoreWindow(false);
      setStatus(t("无法打开翻译设置 · ") + errorText(error));
    }
  };

  onSettingsChanged.current = () => {
    if (!active.current || resultMode !== "translation") return;
    const shouldRetry = !!missing || !!translationError || settingsTrip.current;
    void readConfig()
      .then((required) => {
        if (required === undefined) return;
        if (!translationInFlight.current && !translation && !ocrBusy) {
          setTranslationError("");
          setConfigured(!required && shouldRetry);
          setStatus(
            required
              ? t("翻译服务待配置")
              : shouldRetry
                ? t("配置已保存，可重试翻译")
                : t("翻译设置已更新"),
          );
        }
        if (!required) void restoreWindow(true);
      })
      .catch(() => setStatus(t("读取设置失败，请重试翻译")));
  };
  useEffect(() => {
    const onFocus = () => {
      if (!settingsTrip.current) return;
      if (missing) onSettingsChanged.current();
      void restoreWindow(false);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [missing, pinned]);
  useEffect(() => {
    if (
      payload &&
      resultMode === "translation" &&
      (!payload.autoTranslate || payload.translation)
    ) {
      void readConfig().catch(() =>
        setStatus(t("读取翻译设置失败，请重试翻译")),
      );
    }
  }, [payload]);

  const applyPayload = (next: OcrResultPayload, retry = false) => {
    invalidate();
    revision.current++;
    active.current = next.documentId;
    configVersion.current++;
    setMissing(null);
    setConfigured(false);
    if (!retry) {
      settingsTrip.current = false;
      setPinned(true);
    }
    autoTranslateStarted.current = "";
    setWaiting(null);
    setFailed(false);
    setPayload(next);
    setResultMode(next.resultMode);
    setEditing(false);
    setSelected(undefined);
    setText(next.text);
    setMode(next.mode);
    setTranslation(next.translation);
    setStreamingText("");
    setPreview(undefined);
    setTranslationError("");
    if (!retry) {
      setSource("auto");
      setTarget("auto");
      setRecognition("auto");
      setTranslationStyle("general");
      setModeOverride(undefined);
    }
    dirty.current = false;
    setOcrBusy(false);
    setStatus(
      next.translation?.cached
        ? t("来自词典缓存")
        : next.translation?.truncated
          ? t("已保留部分释义")
          : next.translation
            ? t("翻译完成")
            : next.copiedToClipboard
              ? t("识别完成，原文已复制到剪贴板")
              : next.autoTranslate
                ? t("正在检查翻译设置…")
                : t("识别完成"),
    );
  };

  const incoming = useRef<(value: OcrResultPayload) => void>(() => {});
  incoming.current = (next) => {
    if (!dirty.current) {
      applyPayload(next);
      return;
    }
    invalidate();
    setWaiting(next);
  };
  useEffect(() => {
    let disposed = false;
    void getOcrResultSession().then((next) => {
      if (next && !disposed && !active.current) {
        applyPayload(next);
      }
    });
    let cleanup: Array<() => void> = [];
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const prepare = await listen<OcrResultPayload>(
        "ocr-result-prepare",
        (event) => {
          if (!disposed) {
            incoming.current(event.payload);
          }
        },
      );
      const delta = await listen<TranslationDeltaEvent>(
        "translation-delta",
        (event) => {
          if (
            !disposed &&
            event.payload.documentId === active.current &&
            translationInFlight.current &&
            !translationCancelled.current &&
            event.payload.requestId === translationRequestId.current
          ) {
            if (event.payload.dictionary) {
              setPreview(event.payload.dictionary);
              setStreamingText(event.payload.delta);
            } else setStreamingText((current) => current + event.payload.delta);
          }
        },
      );
      const configChanged = await listen("translation-config-changed", () => {
        if (!disposed) onSettingsChanged.current();
      });
      if (disposed) {
        configChanged();
        prepare();
        delta();
      } else {
        cleanup = [prepare, delta, configChanged];
        setTranslationEventsReady(true);
      }
    });
    return () => {
      disposed = true;
      cleanup.forEach((dispose) => dispose());
    };
  }, []);

  // 所有保存操作串行执行，旧请求只能确认自己的修订。
  const saveNow = async () => {
    if (!payload || !dirty.current) return;
    const rev = revision.current;
    const task = writes.current.then(async () => {
      if (rev !== revision.current || !dirty.current) return;
      await updateOcrText(payload.documentId, text);
      if (rev === revision.current) {
        dirty.current = false;
        setFailed(false);
        setStatus(t("修改已保存"));
      }
    });
    writes.current = task.catch(() => {});
    try {
      await task;
    } catch (e) {
      if (rev === revision.current) {
        setFailed(true);
        setStatus(t("保存失败：") + errorText(e));
      }
      throw e;
    }
    if (rev !== revision.current) throw Error(t("原文已变化，请重试"));
  };
  useEffect(() => {
    if (!payload || !dirty.current) return;
    const timer = setTimeout(
      () => void saveNow().catch(() => {}),
      waiting ? 0 : 450,
    );
    return () => clearTimeout(timer);
  }, [text, payload, waiting]);
  useEffect(() => {
    if (waiting && !dirty.current) {
      applyPayload(
        waiting.documentId === active.current
          ? { ...waiting, text, translation: null, copiedToClipboard: false }
          : waiting,
      );
    }
  }, [waiting, failed, status]);
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const count = translation?.dictionary?.meanings.length ?? 0;
      if (
        count &&
        ["ArrowUp", "ArrowDown"].includes(event.key) &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !(
          event.target instanceof Element &&
          event.target.closest("input,textarea,select,[contenteditable=true]")
        )
      ) {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setSelected((i) =>
          Math.min(
            count - 1,
            Math.max(0, (i ?? (step === 1 ? -1 : count)) + step),
          ),
        );
        return;
      }
      if (event.key === "Escape") {
        if (editing) {
          setEditing(false);
          return;
        }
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

  const switchResultMode = async (mode: ResultMode) => {
    setResultMode(mode);
    try {
      const window = getCurrentWindow();
      await window.setTitle(
        mode === "translation" ? t("截图翻译") : t("OCR 结果"),
      );
      if (mode !== "translation" || !payload?.lookupLayout)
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
    override = modeOverride,
  ) => {
    if (!payload || translationInFlight.current) {
      return;
    }

    translationInFlight.current = true;
    translationCancelled.current = false;
    const requestId = nextRequestId();
    translationRequestId.current = requestId;
    setTranslationBusy(true);
    setSelected(undefined);
    setEditing(false);
    setTranslationError("");
    setStreamingText("");
    setPreview(undefined);
    setTranslation(null);
    setConfigured(false);
    setStatus(t("正在检查翻译设置…"));
    try {
      await saveNow();
      if (resultMode === "ocr" && translationRequestId.current === requestId)
        await switchResultMode("translation");
      if (
        translationRequestId.current !== requestId ||
        translationCancelled.current
      )
        return;
      const required = await readConfig();
      if (
        translationRequestId.current !== requestId ||
        translationCancelled.current
      )
        return;
      if (required !== null) {
        setStatus(required ? t("翻译服务待配置") : t("配置已变更，请重试翻译"));
        return;
      }
      setStatus(t("正在翻译…"));
      const next = await translateOcrDocument(
        payload.documentId,
        direction,
        style,
        requestId,
        override,
        !!translation,
      );
      if (
        translationRequestId.current === requestId &&
        !translationCancelled.current
      ) {
        setTranslation(next);
        setStreamingText("");
        setPreview(undefined);
        setStatus(
          next.truncated
            ? t("已保留部分释义")
            : next.cached
              ? t("来自词典缓存")
              : (override ?? defaultMode) === "dictionary" && !next.dictionary
                ? t("当前内容按普通译文展示")
                : t("翻译完成"),
        );
      }
    } catch (error) {
      if (
        translationRequestId.current === requestId &&
        !translationCancelled.current
      ) {
        setPreview(undefined);
        const message = errorText(error);
        setTranslationError(message);
        setStatus(t("翻译未完成"));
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
      if (translationRequestId.current !== requestId) return;
      setStreamingText("");
      setPreview(undefined);
      setStatus(t("翻译已取消"));
    } catch (error) {
      if (translationRequestId.current === requestId)
        setStatus(t("停止翻译失败：{0}", errorText(error)));
    } finally {
      if (translationRequestId.current === requestId) {
        setTranslationBusy(false);
        translationInFlight.current = false;
      }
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
    void handleTranslate();
  }, [
    payload?.autoTranslate,
    payload?.documentId,
    payload?.translation,
    translationEventsReady,
  ]);

  const handleCopyTranslation = async (part?: DictionaryPart) => {
    if (
      !part &&
      selected !== undefined &&
      translation?.dictionary?.meanings[selected]
    )
      part = { meaning: selected };
    if (!payload || !translation) {
      return;
    }
    try {
      if (part)
        await copyTranslationText(
          payload.documentId,
          translation.translatedText,
          { translatedAt: translation.translatedAt, part },
        );
      else
        await copyTranslationText(
          payload.documentId,
          translation.translatedText,
        );
      setStatus(t("译文已复制到剪贴板"));
    } catch (error) {
      setStatus(t("复制译文失败：{0}", errorText(error)));
    }
  };

  const handleCopySource = async () => {
    if (!payload) {
      return;
    }
    try {
      await saveNow();
      await copyOcrText(payload.documentId);
      setStatus(t("原文已复制到剪贴板"));
    } catch (error) {
      setStatus(t("复制原文失败：{0}", errorText(error)));
    }
  };

  const handleRetry = async () => {
    if (!payload || retryInFlight.current) {
      return;
    }
    retryInFlight.current = true;
    invalidate();
    setOcrBusy(true);
    setStatus(t("正在重新识别文字…"));
    const keepTranslationMode = resultMode === "translation";
    try {
      await saveNow();
      const next = await ocrRecognizeCapture({
        captureId: payload.captureId,
        force: true,
        autoTranslate: keepTranslationMode,
        options: {
          mode,
          retryDocumentId: payload.documentId,
          languages: recognition === "auto" ? undefined : [recognition],
        },
      });
      if (active.current !== payload.documentId) return;
      applyPayload(
        {
          ...next,
          resultMode: keepTranslationMode ? "translation" : "ocr",
          autoTranslate: keepTranslationMode,
        },
        true,
      );
    } catch (error) {
      if (active.current !== payload.documentId) return;
      setOcrBusy(false);
      setStatus(t("文字识别失败：{0}", errorText(error)));
    } finally {
      retryInFlight.current = false;
    }
  };

  const closeWindow = async () => {
    try {
      await saveNow();
    } catch {
      return;
    }
    if (waiting || active.current !== payload?.documentId) return;
    invalidate();
    await getCurrentWindow().hide();
    if (active.current === payload?.documentId && !dirty.current) {
      active.current = "";
      settingsTrip.current = false;
      configVersion.current++;
      setText("");
      setPayload(null);
      setStreamingText("");
      setPreview(undefined);
    }
  };

  const closeRef = useRef(closeWindow);
  closeRef.current = closeWindow;
  useEffect(() => {
    const stop = getCurrentWindow().onCloseRequested?.((event) => {
      event.preventDefault();
      void closeRef.current();
    });
    return () => {
      void stop?.then((fn) => fn());
    };
  }, []);
  const togglePinned = async () => {
    const next = !pinned;
    try {
      await getCurrentWindow().setAlwaysOnTop(next);
      setPinned(next);
    } catch (error) {
      setStatus(t("切换置顶失败：{0}", errorText(error)));
    }
  };

  if (!payload) {
    return <main className="ocr-window ocr-window-loading">{status}</main>;
  }

  const detected =
    languageCode(translation?.dictionary?.language) ??
    (text === payload.text
      ? languageCode(payload.language)
      : editedLanguage(text));
  const actualSource = source === "auto" ? detected : source;
  const defaultTarget =
    (target === "auto" && languageCode(translation?.targetLanguage)) ||
    preferredTarget(actualSource, preferences);
  const actualTarget = target === "auto" ? defaultTarget : target;
  function changePair(nextSource: LanguageChoice, nextTarget: LanguageChoice) {
    invalidate();
    setSource(nextSource);
    setTarget(nextTarget);
    setStatus(t("翻译方向已更新，点击翻译以应用"));
  }
  const confidence =
    payload.confidence === null
      ? t("未知")
      : `${Math.round(payload.confidence * 100)}%`;
  const imageSource = convertFileSrc(payload.path);
  const translationText =
    translation?.translatedText ??
    (streamingText || (translationBusy ? "" : t("尚未翻译")));
  const translationCharacters =
    translation?.translatedText.length ?? streamingText.length;
  const sourceEditor = (
    <>
      <textarea
        value={text}
        spellCheck={false}
        aria-label={t("OCR 识别文本")}
        placeholder={t("没有识别到文字")}
        readOnly={ocrBusy}
        onChange={(event) => edit(event.target.value)}
      />
      <div className="ocr-count">
        {text !== payload.originalText && (
          <button
            className="text-button"
            onClick={() => edit(payload.originalText)}
          >
            {t("恢复识别原文")}
          </button>
        )}
        {text.length} {t("字符 ·")} {text.split(/\s+/).filter(Boolean).length}{" "}
        {t("词")}
      </div>
    </>
  );
  const translationControls = (
    <div className="ocr-panel-tools ocr-dictionary-tools">
      <label className="ocr-select">
        <select
          aria-label={t("翻译模式")}
          disabled={ocrBusy}
          value={translationMode}
          onChange={(e) => {
            invalidate();
            setModeOverride(e.target.value as TranslationMode);
            setStatus(t("翻译模式已更新，点击翻译以应用"));
          }}
        >
          <option value="smart">{t("智能翻译")}</option>
          <option value="direct">{t("直接翻译")}</option>
          <option value="dictionary">{t("词典释义")}</option>
        </select>
        <ChevronDown size={13} aria-hidden />
      </label>
      <label className="ocr-select">
        <select
          aria-label={t("目标语言")}
          disabled={ocrBusy}
          value={target}
          onChange={(e) => changePair(source, e.target.value as LanguageChoice)}
        >
          <option value="auto">
            {t("默认 ·")} {languageLabel(defaultTarget)}
          </option>
          <LanguageOptions />
        </select>
        <ChevronDown size={13} aria-hidden />
      </label>
      <label className="ocr-select">
        <select
          aria-label={t("翻译场景")}
          disabled={ocrBusy}
          value={translationStyle}
          onChange={(event) => {
            const style = event.target.value as TranslationStyle;
            invalidate();
            setTranslationStyle(style);
            setStatus(
              style === "technical"
                ? t("已选择技术文档场景")
                : style === "code"
                  ? t("已选择代码编程场景")
                  : style === "academic"
                    ? t("已选择学术论文场景")
                    : style === "ui"
                      ? t("已选择产品界面场景")
                      : t("已选择通用场景"),
            );
          }}
        >
          <option value="general">{t("通用")}</option>
          <option value="technical">{t("技术文档")}</option>
          <option value="code">{t("代码编程")}</option>
          <option value="academic">{t("学术论文")}</option>
          <option value="ui">{t("产品界面")}</option>
        </select>
        <ChevronDown size={13} aria-hidden="true" />
      </label>
    </div>
  );
  const needsSetup = !!missing && !translation && !translationBusy;
  const showRetry = !!translationError || configured;
  const showGuide =
    !translationBusy &&
    !translation &&
    !streamingText &&
    (needsSetup || showRetry);
  const translationEditor = showGuide ? (
    <div
      className="ocr-translation-guide"
      role={translationError ? "alert" : "status"}
    >
      <div>
        <span className="ocr-guide-icon">
          {missing ? (
            <Settings2 size={21} />
          ) : configured ? (
            <CircleCheck size={21} />
          ) : (
            <CircleAlert size={21} />
          )}
        </span>
        <strong>
          {missing
            ? t("尚未配置翻译服务")
            : configured
              ? t("翻译设置已更新")
              : t("翻译失败")}
        </strong>
        <p>
          {missing ? (
            <>
              {t(setupHints[missing])}
              <br />
              {t("保存后可继续翻译当前原文。")}
            </>
          ) : configured ? (
            t("已保留当前原文和翻译方向。点击「重试翻译」继续。")
          ) : (
            translationError
          )}
        </p>
        <div className="ocr-guide-actions">
          {translationError && !missing && translationMode !== "direct" && (
            <button
              className="ocr-secondary-button"
              onClick={() => {
                setModeOverride("direct");
                void handleTranslate(
                  translationDirection,
                  translationStyle,
                  "direct",
                );
              }}
            >
              {t("改用直接翻译")}
            </button>
          )}
          {(!!missing || !configured) && (
            <button
              className={
                missing ? "ocr-primary-button" : "ocr-secondary-button"
              }
              disabled={ocrBusy}
              onClick={() => void openSettings()}
            >
              {missing ? t("前往配置") : t("打开翻译设置")}
            </button>
          )}
        </div>
      </div>
    </div>
  ) : translationBusy && preview ? (
    <DictionaryResult
      word={text.trim().replace(/\s+/gu, " ")}
      language={
        source === "auto"
          ? (languageCode(preview.language) ?? actualSource)
          : actualSource
      }
      entry={preview}
      primary={streamingText}
    />
  ) : translation && (translation.dictionary || primaryOnly) ? (
    <DictionaryResult
      word={text.trim().replace(/\s+/gu, " ")}
      language={actualSource}
      entry={translation.dictionary ?? undefined}
      onRequestDetails={
        primaryOnly && !translation.truncated && translationMode === "smart"
          ? () => {
              setModeOverride("dictionary");
              void handleTranslate(
                translationDirection,
                translationStyle,
                "dictionary",
              );
            }
          : undefined
      }
      selected={selected}
      onSelect={setSelected}
      primary={translation.translatedText}
      onCopy={translation.dictionary ? handleCopyTranslation : undefined}
    />
  ) : (
    <>
      <textarea
        className="ocr-translation-text"
        value={translationText}
        readOnly
        aria-label={t("模型译文")}
        placeholder={t("译文将在这里显示")}
      />
      {translationError && streamingText ? (
        <div className="ocr-partial-warning" role="alert">
          <span>
            {t("译文不完整")} · {translationError}
          </span>
          <button className="text-button" onClick={() => void openSettings()}>
            {t("打开翻译设置")}
          </button>
        </div>
      ) : (
        <div className="ocr-count">
          {translationCharacters} {t("字符")}
        </div>
      )}
    </>
  );

  return (
    <main
      className={`ocr-window ${compact ? "compact-dictionary" : ""} ${editing || !(translation?.dictionary || primaryOnly || preview) ? "show-source" : ""}`}
    >
      <header className="ocr-titlebar" data-tauri-drag-region>
        <div>
          <strong>
            {resultMode === "ocr" ? t("OCR 结果") : t("截图翻译")}
          </strong>
          <span>{status}</span>
        </div>
        {failed && (
          <div className="ocr-recovery" role="alert">
            <button onClick={() => void saveNow().catch(() => {})}>
              {t("重试保存")}
            </button>
            <button
              onClick={() =>
                void import("../lib/tauri")
                  .then((m) => m.copyClipboardSelection(text))
                  .then(() => setStatus(t("已复制未保存的内容")))
                  .catch((e) => setStatus(errorText(e)))
              }
            >
              {t("复制草稿")}
            </button>
            <button
              onClick={() => {
                revision.current++;
                dirty.current = false;
                setFailed(false);
                if (waiting) applyPayload(waiting);
                else void getCurrentWindow().hide();
              }}
            >
              {t("放弃修改")}
            </button>
          </div>
        )}
        <div className="ocr-window-actions">
          {canSwitchLayout && (
            <>
              {compact && (
                <button
                  className="dictionary-action"
                  onClick={() => setEditing(!editing)}
                >
                  {editing ? t("收起原文") : t("编辑原文")}
                </button>
              )}
              <button
                className="dictionary-action"
                onClick={() => {
                  localStorage.setItem(
                    "dictionary-layout",
                    full ? "compact" : "full",
                  );
                  setFull(!full);
                  setEditing(false);
                }}
              >
                {full ? t("紧凑词典") : t("原图与详情")}
              </button>
            </>
          )}
          <button
            className={pinned ? "active" : ""}
            type="button"
            title={pinned ? t("取消置顶") : t("置顶窗口")}
            aria-label={pinned ? t("取消置顶") : t("置顶窗口")}
            onClick={() => void togglePinned()}
          >
            <Pin size={16} />
          </button>
          <button
            type="button"
            title={t("关闭")}
            aria-label={t("关闭 OCR 窗口")}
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
          <img src={imageSource} alt={t("OCR 原始截图")} />
          <label className="ocr-recognition">
            <span>{t("识别语言")}</span>
            <span className="ocr-select">
              <select
                aria-label={t("识别语言")}
                disabled={ocrBusy}
                value={recognition}
                onChange={(e) => {
                  setRecognition(e.currentTarget.value as LanguageChoice);
                  setStatus(t("点击重新识别文字以应用识别语言"));
                }}
              >
                <option value="auto">{t("自动检测")}</option>
                <LanguageOptions />
              </select>
              <ChevronDown size={13} aria-hidden />
            </span>
          </label>
          <dl>
            <div>
              <dt>{t("识别结果")}</dt>
              <dd>{languageLabel(detected)}</dd>
            </div>
            <div>
              <dt>{t("引擎")}</dt>
              <dd>{payload.engine}</dd>
            </div>
            <div>
              <dt>{t("文字识别置信度")}</dt>
              <dd>{confidence}</dd>
            </div>
            <div>
              <dt>{t("OCR 耗时")}</dt>
              <dd>{payload.durationMs} ms</dd>
            </div>
            <div>
              <dt>{t("排版")}</dt>
              <dd>
                {t(modeLabels.find((m) => m.id === payload.mode)?.label ?? "")}
              </dd>
            </div>
            {translation && (
              <>
                <div>
                  <dt>{t("翻译模型")}</dt>
                  <dd>{translation.model}</dd>
                </div>
                <div>
                  <dt>{t("目标语言")}</dt>
                  <dd>{languageLabel(translation.targetLanguage)}</dd>
                </div>
                <div>
                  <dt>{t("翻译耗时")}</dt>
                  <dd>
                    {translation.cached
                      ? t("来自词典缓存")
                      : translation.durationMs + " ms"}
                  </dd>
                </div>
                {translation.firstMs != null && (
                  <div>
                    <dt>{t("首条译文")}</dt>
                    <dd>{translation.firstMs} ms</dd>
                  </div>
                )}
                {translation.firstSenseMs != null && (
                  <div>
                    <dt>{t("首条释义")}</dt>
                    <dd>{translation.firstSenseMs} ms</dd>
                  </div>
                )}
              </>
            )}
          </dl>
        </aside>

        <section
          className={resultMode === "ocr" ? "ocr-single-pane" : "ocr-bilingual"}
        >
          {resultMode === "ocr" ? (
            <article className="ocr-text-panel">
              <div className="ocr-panel-heading">
                <strong>{t("OCR 原文")}</strong>
                <span>{t("可编辑后重新翻译")}</span>
              </div>
              {sourceEditor}
            </article>
          ) : (
            <>
              <div className="ocr-panel-heading ocr-source-heading">
                <strong>{t("原文")}</strong>
                <div className="ocr-panel-tools">
                  <label className="ocr-select">
                    <select
                      aria-label={t("原文语言")}
                      value={source}
                      disabled={ocrBusy}
                      onChange={(e) =>
                        changePair(e.target.value as LanguageChoice, target)
                      }
                    >
                      <option value="auto">
                        {t("自动 ·")} {languageLabel(detected)}
                      </option>
                      <LanguageOptions />
                    </select>
                    <ChevronDown size={13} aria-hidden />
                  </label>
                  <button
                    type="button"
                    className="ocr-swap"
                    aria-label={t("交换语言")}
                    title={
                      actualSource
                        ? t("交换语言，保留原文")
                        : t("请先选择原文语言")
                    }
                    disabled={
                      ocrBusy || !actualSource || actualSource === actualTarget
                    }
                    onClick={() =>
                      actualSource && changePair(actualTarget, actualSource)
                    }
                  >
                    <ArrowLeftRight size={15} />
                  </button>
                </div>
              </div>
              <div className="ocr-panel-heading ocr-translation-heading">
                {translationBusy ? (
                  <span
                    className="ocr-translation-state"
                    role="status"
                    aria-label={t("流式翻译中")}
                  >
                    <span className="editor-spinner" />
                    <span>{t("流式翻译中")}</span>
                  </span>
                ) : (
                  <strong>{t("译文")}</strong>
                )}
                {translationControls}
              </div>
              <article className="ocr-text-panel ocr-source-body">
                {sourceEditor}
              </article>
              <article className="ocr-text-panel ocr-translation-panel">
                {translationEditor}
                {translation?.truncated && (
                  <div className="ocr-partial-warning" role="status">
                    <span>{t("词典结果不完整，仅显示已验证的内容。")}</span>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setModeOverride("direct");
                        void handleTranslate(
                          translationDirection,
                          translationStyle,
                          "direct",
                        );
                      }}
                    >
                      {t("改用直接翻译")}
                    </button>
                  </div>
                )}
              </article>
            </>
          )}
        </section>
      </section>

      <footer className="ocr-footer">
        <div className="ocr-modes" aria-label={t("OCR 文本排版模式")}>
          {modeLabels.map((item) => (
            <button
              key={item.id}
              disabled={ocrBusy}
              className={mode === item.id ? "active" : ""}
              type="button"
              onClick={() => {
                setMode(item.id);
                setStatus(t("点击重新识别文字以应用排版模式"));
              }}
            >
              {t(item.label)}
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
            {ocrBusy ? t("识别文字中…") : t("重新识别文字")}
          </button>
          <button
            className="ocr-secondary-button"
            type="button"
            disabled={ocrBusy}
            onClick={() => void handleCopySource()}
          >
            <Copy size={15} />
            {t("复制原文")}
          </button>
          {resultMode === "ocr" ? (
            <button
              className="ocr-primary-button"
              type="button"
              disabled={ocrBusy}
              onClick={() => void handleTranslate()}
            >
              <Languages size={16} />
              {t("翻译当前文字")}
            </button>
          ) : needsSetup ? null : (
            <>
              <button
                disabled={ocrBusy}
                className={
                  showRetry
                    ? "ocr-primary-button"
                    : `ocr-secondary-button ${translationBusy ? "ocr-cancel-button" : ""}`
                }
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
                  ? t("停止翻译")
                  : showRetry
                    ? t("重试翻译")
                    : translation
                      ? t("重新翻译")
                      : t("翻译")}
              </button>
              {!showRetry && (
                <button
                  className="ocr-primary-button"
                  type="button"
                  disabled={translationBusy || translation === null}
                  onClick={() => void handleCopyTranslation()}
                >
                  <Copy size={16} />
                  {selected !== undefined &&
                  translation?.dictionary?.meanings[selected] ? (
                    <span className="selected-copy">
                      {t(
                        "复制「{0}」",
                        translation.dictionary.meanings[selected].meaning,
                      )}
                    </span>
                  ) : (
                    t("复制译文")
                  )}
                  <kbd>⌘↩</kbd>
                </button>
              )}
            </>
          )}
        </div>
      </footer>

      {payload.copiedToClipboard && (
        <span className="ocr-copied-indicator" aria-hidden="true">
          <Check size={14} />
          {t("OCR 原文已复制")}
        </span>
      )}
    </main>
  );
}
