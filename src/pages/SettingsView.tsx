import {
  BadgeCheck,
  Check,
  ChevronDown,
  Clipboard,
  KeyRound,
  Keyboard,
  Languages,
  Pause,
  Play,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  appInfo,
  defaultAppSettings,
  defaultTranslationModelConfig,
  getAppSettings,
  getTranslationModelConfig,
  translateTestConnection,
  updateAppSettings,
  updateTranslationModelConfig,
} from "../lib/tauri";
import type {
  AppSettings,
  ClipboardIntervalMs,
  ShortcutSettings,
  TranslationModelConfig,
} from "../types";

type ShortcutKey = keyof ShortcutSettings;

const shortcutRows: Array<{
  key: ShortcutKey;
  label: string;
  detail: string;
}> = [
  {
    key: "regionCapture",
    label: "区域截图",
    detail: "拖动选择屏幕区域",
  },
  {
    key: "regionCaptureAlt",
    label: "区域截图（备用）",
    detail: "可留空或设置为另一组组合键",
  },
  {
    key: "windowCapture",
    label: "窗口截图",
    detail: "打开窗口选择器",
  },
  {
    key: "windowCaptureAlt",
    label: "窗口截图（备用）",
    detail: "可留空或设置为另一组组合键",
  },
  {
    key: "fullscreenCapture",
    label: "全屏截图",
    detail: "截取当前主显示器",
  },
  {
    key: "longCapture",
    label: "长截图",
    detail: "选择区域后向下滚动，拼接为一张长图",
  },
  {
    key: "screenshotOcr",
    label: "截图 OCR",
    detail: "截图识别后打开结果窗口",
  },
  {
    key: "silentScreenshotOcr",
    label: "静默截图 OCR",
    detail: "识别完成后直接复制文字",
  },
];

const intervalOptions: Array<{
  value: ClipboardIntervalMs;
  label: string;
  detail: string;
}> = [
  {
    value: 1000,
    label: "1 秒",
    detail: "正常",
  },
  {
    value: 500,
    label: "0.5 秒",
    detail: "频繁",
  },
];

function formatShortcut(value: string) {
  if (!value) {
    return "未设置";
  }
  return value
    .replace(/\bControl\b/g, "⌃")
    .replace(/\bAlt\b/g, "⌥")
    .replace(/\bShift\b/g, "⇧")
    .replace(/\bCommand\b/g, "⌘")
    .replaceAll("+", " + ");
}

function acceleratorFromEvent(event: KeyboardEvent): string | null {
  if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) {
    return null;
  }

  const parts: string[] = [];
  if (event.metaKey) {
    parts.push("Command");
  }
  if (event.ctrlKey) {
    parts.push("Control");
  }
  if (event.altKey) {
    parts.push("Alt");
  }
  if (event.shiftKey) {
    parts.push("Shift");
  }

  const code = event.code;
  let key = code;
  if (/^Key[A-Z]$/.test(code)) {
    key = code.slice(3);
  } else if (/^Digit[0-9]$/.test(code)) {
    key = code.slice(5);
  } else if (!code) {
    key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  }
  if (!key) {
    return null;
  }

  parts.push(key);
  return parts.join("+");
}

function sameSettings(left: AppSettings | null, right: AppSettings | null) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function SettingsView() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [persisted, setPersisted] = useState<AppSettings | null>(null);
  const [recording, setRecording] = useState<ShortcutKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [translationConfig, setTranslationConfig] =
    useState<TranslationModelConfig | null>(null);
  const [persistedTranslationConfig, setPersistedTranslationConfig] =
    useState<TranslationModelConfig | null>(null);
  const [translationBusy, setTranslationBusy] = useState(false);
  const [currentVersion, setCurrentVersion] = useState("");
  const [status, setStatus] = useState<{
    message: string;
    error: boolean;
  } | null>(null);

  const settingsDirty = useMemo(
    () => settings !== null && !sameSettings(settings, persisted),
    [persisted, settings],
  );
  const translationDirty = useMemo(
    () =>
      apiKey.trim().length > 0 ||
      (translationConfig !== null &&
        JSON.stringify(translationConfig) !==
          JSON.stringify(persistedTranslationConfig)),
    [apiKey, persistedTranslationConfig, translationConfig],
  );
  const dirty = settingsDirty || translationDirty;

  useEffect(() => {
    let disposed = false;
    void appInfo()
      .then((info) => {
        if (!disposed) {
          setCurrentVersion(info.version);
        }
      })
      .catch(() => {
        if (!disposed) {
          setCurrentVersion("未知");
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    void getTranslationModelConfig()
      .then((config) => {
        if (!disposed) {
          setTranslationConfig(config);
          setPersistedTranslationConfig(config);
        }
      })
      .catch((error) => {
        if (!disposed) {
          setStatus({
            message: `读取翻译模型配置失败：${String(error)}`,
            error: true,
          });
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    void getAppSettings()
      .then((next) => {
        if (!disposed) {
          setSettings(next);
          setPersisted(next);
        }
      })
      .catch((error) => {
        if (!disposed) {
          setStatus({
            message: `读取设置失败：${String(error)}`,
            error: true,
          });
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!status || saving) {
      return;
    }
    const timeout = window.setTimeout(
      () => setStatus(null),
      status.error ? 5_000 : 3_200,
    );
    return () => window.clearTimeout(timeout);
  }, [saving, status]);

  useEffect(() => {
    if (!recording) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setRecording(null);
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (!accelerator) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setSettings((current) =>
        current
          ? {
              ...current,
              shortcuts: {
                ...current.shortcuts,
                [recording]: accelerator,
              },
            }
          : current,
      );
      setRecording(null);
      setStatus({
        message: "快捷键已录入，点击保存后生效",
        error: false,
      });
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [recording]);

  const updateInterval = (clipboardIntervalMs: ClipboardIntervalMs) => {
    setSettings((current) =>
      current ? { ...current, clipboardIntervalMs } : current,
    );
    setStatus({
      message: "监控频率已修改，点击保存后生效",
      error: false,
    });
  };

  const updateClipboardPaused = (clipboardPaused: boolean) => {
    setSettings((current) =>
      current ? { ...current, clipboardPaused } : current,
    );
    setStatus({
      message: clipboardPaused
        ? "剪贴板监听将暂停，保存后生效"
        : "剪贴板监听将恢复，保存后生效",
      error: false,
    });
  };

  const updateShortcut = (key: ShortcutKey, value: string) => {
    setSettings((current) =>
      current
        ? {
            ...current,
            shortcuts: {
              ...current.shortcuts,
              [key]: value,
            },
          }
        : current,
    );
  };

  const updateTranslationConfig = (
    patch: Partial<
      Pick<
        TranslationModelConfig,
        "baseUrl" | "model" | "targetLanguage" | "glossary"
      >
    >,
  ) => {
    setTranslationConfig((current) =>
      current ? { ...current, ...patch } : current,
    );
    setStatus({
      message: "翻译配置已修改，点击保存后生效",
      error: false,
    });
  };

  const save = async () => {
    if (!settings || !translationConfig || saving) {
      return;
    }
    setSaving(true);
    setStatus({
      message: "正在保存设置…",
      error: false,
    });
    try {
      const [savedSettings, savedTranslation] = await Promise.all([
        settingsDirty ? updateAppSettings(settings) : Promise.resolve(settings),
        translationDirty
          ? updateTranslationModelConfig(
              {
                baseUrl: translationConfig.baseUrl,
                model: translationConfig.model,
                targetLanguage: translationConfig.targetLanguage,
                glossary: translationConfig.glossary,
              },
              apiKey,
            )
          : Promise.resolve(translationConfig),
      ]);
      setSettings(savedSettings);
      setPersisted(savedSettings);
      setTranslationConfig(savedTranslation);
      setPersistedTranslationConfig(savedTranslation);
      setApiKey("");
      setStatus({
        message: "设置已保存，模型配置已写入本地数据库",
        error: false,
      });
    } catch (error) {
      setStatus({
        message: `保存失败：${String(error)}`,
        error: true,
      });
    } finally {
      setSaving(false);
    }
  };

  const restoreDefaults = () => {
    setSettings(defaultAppSettings);
    setTranslationConfig(defaultTranslationModelConfig);
    setApiKey("");
    setRecording(null);
    setStatus({
      message: "已载入默认设置，点击保存后生效",
      error: false,
    });
  };

  const testTranslation = async () => {
    if (
      translationBusy ||
      dirty ||
      !translationConfig?.apiKeyConfigured
    ) {
      return;
    }
    setTranslationBusy(true);
    try {
      const result = await translateTestConnection();
      setStatus({
        message: `模型连接成功：${result}`,
        error: false,
      });
    } catch (error) {
      setStatus({
        message: `模型连接失败：${String(error)}`,
        error: true,
      });
    } finally {
      setTranslationBusy(false);
    }
  };

  return (
    <div className="page settings-page">
      <header className="page-header">
        <div className="title-group">
          <p className="eyebrow">PREFERENCES</p>
          <h1>设置</h1>
          <p>配置截图翻译、剪贴板监控频率和全局快捷键。</p>
        </div>
      </header>

      {!settings || !translationConfig ? (
        <div className="settings-loading">
          <span className="editor-spinner" />
          正在读取设置…
        </div>
      ) : (
        <>
          <section
            className="settings-section"
            aria-labelledby="clipboard-settings"
          >
            <div className="settings-section-heading">
              <span className="settings-section-icon">
                <Clipboard size={18} />
              </span>
              <div>
                <h2 id="clipboard-settings">剪贴板监控</h2>
                <p>
                  频率越高，复制内容进入历史的速度越快，资源占用也会略有增加。
                </p>
              </div>
            </div>
            <div
              className="interval-options"
              role="radiogroup"
              aria-label="剪贴板监控间隔"
            >
              {intervalOptions.map((option) => {
                const selected =
                  settings.clipboardIntervalMs === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={selected ? "active" : ""}
                    onClick={() => updateInterval(option.value)}
                  >
                    <span>
                      <strong>{option.label}</strong>
                      <small>{option.detail}</small>
                    </span>
                    {selected && <Check size={16} />}
                  </button>
                );
              })}
            </div>
            <div className="clipboard-pause-setting">
              <div>
                <strong>
                  {settings.clipboardPaused ? "监听已暂停" : "正在监听剪贴板"}
                </strong>
                <span>
                  暂停后不会采集新的文本或图片，已有历史记录不受影响。
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.clipboardPaused}
                aria-label={
                  settings.clipboardPaused
                    ? "恢复剪贴板监听"
                    : "暂停剪贴板监听"
                }
                className={settings.clipboardPaused ? "active" : ""}
                onClick={() =>
                  updateClipboardPaused(!settings.clipboardPaused)
                }
              >
                {settings.clipboardPaused ? (
                  <Play size={15} />
                ) : (
                  <Pause size={15} />
                )}
                {settings.clipboardPaused ? "恢复监听" : "暂停监听"}
              </button>
            </div>
          </section>

          <section
            className="settings-section"
            aria-labelledby="translation-settings"
          >
            <div className="settings-section-heading">
              <span className="settings-section-icon">
                <Languages size={18} />
              </span>
              <div>
                <h2 id="translation-settings">截图翻译</h2>
                <p>
                  截图只在本机使用 Apple Vision 识别，在线模型只会收到 OCR
                  文字。模型配置和 API Key 保存在柯基盒自己的本地数据库。
                </p>
              </div>
            </div>
            <div className="translation-settings-grid">
              <label>
                <span>Base URL</span>
                <input
                  type="url"
                  value={translationConfig.baseUrl}
                  onChange={(event) =>
                    updateTranslationConfig({ baseUrl: event.target.value })
                  }
                />
              </label>
              <label>
                <span>模型</span>
                <input
                  type="text"
                  value={translationConfig.model}
                  onChange={(event) =>
                    updateTranslationConfig({ model: event.target.value })
                  }
                />
              </label>
              <label>
                <span>目标语言</span>
                <div className="settings-select">
                  <select
                    value={translationConfig.targetLanguage}
                    onChange={(event) =>
                      updateTranslationConfig({
                        targetLanguage: event.target
                          .value as TranslationModelConfig["targetLanguage"],
                      })
                    }
                  >
                    <option value="auto">自动中英互译</option>
                    <option value="zh-Hans">简体中文</option>
                    <option value="en">English</option>
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </div>
              </label>
              <label className="translation-glossary">
                <span>术语表</span>
                <textarea
                  rows={4}
                  value={translationConfig.glossary}
                  placeholder={"每行一个映射，例如：\nCorgiBox=柯基盒\nOCR=文字识别"}
                  onChange={(event) =>
                    updateTranslationConfig({ glossary: event.target.value })
                  }
                />
              </label>
              <label className="translation-api-key">
                <span>
                  <KeyRound size={14} />
                  API Key
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  placeholder={
                    translationConfig.apiKeyConfigured
                      ? "已保存，输入新值可覆盖"
                      : "尚未配置"
                  }
                  onChange={(event) => setApiKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void save();
                    }
                  }}
                />
              </label>
            </div>
            <div className="translation-settings-actions">
              <button
                type="button"
                className="icon-text-button"
                disabled={
                  !translationConfig.apiKeyConfigured ||
                  dirty ||
                  translationBusy ||
                  saving
                }
                title={dirty ? "请先保存模型设置" : "发送一次测试翻译"}
                onClick={() => void testTranslation()}
              >
                <Languages size={15} />
                {translationBusy ? "请稍候…" : "测试连接"}
              </button>
              <span className="translation-key-status">
                {translationConfig.apiKeyConfigured
                  ? "API Key 已配置"
                  : "API Key 未配置"}
              </span>
            </div>
          </section>

          <section
            className="settings-section"
            aria-labelledby="shortcut-settings"
          >
            <div className="settings-section-heading">
              <span className="settings-section-icon">
                <Keyboard size={18} />
              </span>
              <div>
                <h2 id="shortcut-settings">全局快捷键</h2>
                <p>点击快捷键后直接按下新的组合键。按 Esc 取消录入。</p>
              </div>
            </div>
            <div className="shortcut-list">
              {shortcutRows.map((row) => {
                const value = settings.shortcuts[row.key];
                const isRecording = recording === row.key;
                return (
                  <div className="shortcut-row" key={row.key}>
                    <div className="shortcut-copy">
                      <strong>{row.label}</strong>
                      <small>{row.detail}</small>
                    </div>
                    <div className="shortcut-control">
                      <button
                        type="button"
                        className={`shortcut-recorder ${isRecording ? "recording" : ""}`}
                        aria-label={`修改${row.label}快捷键，当前${formatShortcut(value)}`}
                        onClick={() =>
                          setRecording((current) =>
                            current === row.key ? null : row.key,
                          )
                        }
                      >
                        {isRecording
                          ? "请按下新的快捷键…"
                          : formatShortcut(value)}
                      </button>
                      {value && (
                        <button
                          type="button"
                          className="shortcut-clear"
                          aria-label={`清除${row.label}快捷键`}
                          title="清除快捷键"
                          onClick={() => updateShortcut(row.key, "")}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="shortcut-note">
              普通按键必须搭配 Control、Alt、Shift 或 Command；F1-F24
              可以单独使用。
            </p>
          </section>

          <section
            className="settings-section"
            aria-labelledby="version-settings"
          >
            <div className="settings-section-heading">
              <span className="settings-section-icon">
                <BadgeCheck size={18} />
              </span>
              <div>
                <h2 id="version-settings">应用版本</h2>
                <p>当前运行的 CorgiBox 构建版本。</p>
              </div>
            </div>
            <div className="version-summary">
              <div className="version-current">
                <span>当前版本</span>
                <strong>
                  {currentVersion ? `v${currentVersion}` : "正在读取…"}
                </strong>
              </div>
            </div>
          </section>

          <footer className="settings-actions">
            <button
              type="button"
              className="icon-text-button"
              onClick={restoreDefaults}
            >
              <RotateCcw size={16} />
              恢复默认
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={!dirty || saving}
              onClick={() => void save()}
            >
              <Save size={16} />
              {saving ? "正在保存…" : "保存设置"}
            </button>
          </footer>
        </>
      )}
    </div>
  );
}
