import { LanguageOptions } from "../components/LanguageOptions";
import type { LanguageCode, LanguageChoice } from "../lib/languages";
import {
  tabs,
  type SettingsTab,
  choices,
  intervalOptions,
  trayClickItems,
  shortcutRows,
  visibleShortcut,
} from "../lib/settingsSearch";
export type { SettingsTab } from "../lib/settingsSearch";
import { SettingsSearch } from "../components/SettingsSearch";
import { useSettingsNavigation } from "../lib/useSettingsNavigation";
import {
  CheckButton,
  CheckResult,
  ShortcutStatus,
  SystemPermissions,
  useRuntimeStatus,
} from "../components/RuntimeStatus";
import { Select, FailureNotice } from "../components/Controls";
import { AboutSettings } from "./AboutSettings";
import { LogsView } from "./LogsView";
import { AwakeSettings } from "./AwakeSettings";
import { TrayMenuSettings } from "./TrayMenuSettings";
import { StorageSettings, formatBytes } from "./StorageSettings";
import { useAppEvent } from "../lib/useAppEvent";

import {
  Settings2,
  Check,
  Clipboard,
  KeyRound,
  Keyboard,
  Languages,
  Pause,
  Play,
  Power,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { missingTranslationSetting } from "../lib/translationSetup";
import { useEffect, useMemo, useState, useRef } from "react";
import {
  appInfo,
  confirmAction,
  previewHistoryCleanup,
  isTauri,
  defaultAppSettings,
  defaultTranslationModelConfig,
  getAppSettings,
  getAutostartEnabled,
  getTranslationModelConfig,
  setAutostartEnabled,
  toggleClipboardMonitor,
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

function formatShortcut(value: string) {
  if (!value) {
    return "未设置";
  }
  return value
    .replace(/\bControl\b/g, "⌃")
    .replace(/\bAlt\b/g, "⌥")
    .replace(/\bShift\b/g, "⇧")
    .replace(/\bCommand\b/g, "⌘")
    .replace("Space", "空格")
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

const groups: Record<SettingsTab, (keyof AppSettings)[]> = {
  general: ["trayClick", "trayHiddenItems"],
  awake: ["keepAwake"],
  capture: ["capturePrewarm", "windowSnap", "captureCopy", "ocrCopy"],
  clipboard: [
    "monitorText",
    "monitorImages",
    "recordOcrCopies",
    "clipboardIntervalMs",
    "clipboardExcludedApps",
  ],
  shortcuts: ["shortcuts"],
  storage: [
    "historyAutoCleanupDays",
    "historyStorageWarningBytes",
    "historyPreserveFavorites",
    "historyPreservePinned",
  ],
  translation: [],
  logs: [],
  about: [],
};

function mergeGroup(
  base: AppSettings,
  source: AppSettings,
  group: SettingsTab,
) {
  return {
    ...base,
    ...Object.fromEntries(groups[group].map((key) => [key, source[key]])),
  };
}

export function SettingsView({
  awakeVisit,
  translationVisit = 0,
  tab: controlled,
  onTabChange,
  active = true,
}: {
  awakeVisit?: { kind: "custom" | "until" };
  translationVisit?: number;
  tab?: SettingsTab;
  onTabChange?: (next: SettingsTab) => void;
  active?: boolean;
} = {}) {
  const [localTab, setTab] = useState<SettingsTab>("general");
  const tab = controlled ?? localTab;
  const { root, navigate } = useSettingsNavigation(
    tab,
    active,
    onTabChange ?? setTab,
  );
  const [storageSaved, setStorageSaved] = useState(0);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [translationError, setTranslationError] = useState("");
  const [retry, setRetry] = useState(0);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [persisted, setPersisted] = useState<AppSettings | null>(null);
  const [recording, setRecording] = useState<ShortcutKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [translationConfig, setTranslationConfig] =
    useState<TranslationModelConfig | null>(null);
  const [persistedTranslationConfig, setPersistedTranslationConfig] =
    useState<TranslationModelConfig | null>(null);
  const [awakeEditor, setAwakeEditor] = useState<{
    kind: "custom" | "until";
  }>();
  const lastAwakeVisit = useRef<typeof awakeVisit>(undefined);
  useEffect(() => {
    if (
      !active ||
      tab !== "awake" ||
      !settings ||
      !awakeVisit ||
      lastAwakeVisit.current === awakeVisit
    )
      return;
    lastAwakeVisit.current = awakeVisit;
    setAwakeEditor(awakeVisit);
    navigate({ tab: "awake", id: "awake" });
  }, [awakeVisit, active, tab, settings, navigate]);
  const locatedVisit = useRef(0);
  useEffect(() => {
    if (
      !translationVisit ||
      locatedVisit.current === translationVisit ||
      tab !== "translation" ||
      !active ||
      !translationConfig
    )
      return;
    locatedVisit.current = translationVisit;
    const id = missingTranslationSetting(translationConfig) ?? "apiKey";
    navigate({ tab: "translation", id });
    root.current
      ?.querySelector<HTMLInputElement>('[data-setting="' + id + '"] input')
      ?.focus({ preventScroll: true });
  }, [translationVisit, tab, active, translationConfig, navigate, root]);
  const [translationBusy, setTranslationBusy] = useState(false);
  const [currentVersion, setCurrentVersion] = useState("");
  const [autostartEnabled, setAutostartEnabledState] = useState<boolean | null>(
    null,
  );
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [status, setStatus] = useState<{
    message: string;
    error: boolean;
  } | null>(null);
  const translationDirty = useMemo(
    () =>
      clearKey ||
      apiKey.trim().length > 0 ||
      (translationConfig !== null &&
        JSON.stringify(translationConfig) !==
          JSON.stringify(persistedTranslationConfig)),
    [clearKey, apiKey, persistedTranslationConfig, translationConfig],
  );

  const endpoint = (url: string) =>
    url
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/v1\/messages$/, "");
  const changedService =
    !!persistedTranslationConfig?.apiKeyConfigured &&
    endpoint(translationConfig?.baseUrl ?? "") !==
      endpoint(persistedTranslationConfig.baseUrl);
  const changed = (group: SettingsTab) =>
    group === "translation"
      ? translationDirty
      : !!settings &&
        !!persisted &&
        groups[group].some(
          (key) =>
            JSON.stringify(settings[key]) !== JSON.stringify(persisted[key]),
        );
  const dirty = changed(tab);
  const showDiagnostics = active && isTauri();
  const shortcuts = useRuntimeStatus(
    showDiagnostics && tab === "shortcuts" && !!persisted && !saving,
  );
  const failedShortcuts =
    shortcuts.value?.shortcuts.filter((item) => !item.registered) ?? [];
  useEffect(() => {
    setRecording(null);
    setStatus(null);
  }, [tab, active]);
  const syncPaused = (clipboardPaused: boolean) => {
    const apply = (prev: AppSettings | null) =>
      prev && { ...prev, clipboardPaused };
    setSettings(apply);
    setPersisted(apply);
  };
  useAppEvent<boolean>("clipboard-paused", syncPaused);
  const togglePause = async () => {
    setPauseBusy(true);
    try {
      syncPaused(await toggleClipboardMonitor());
    } catch (error) {
      setStatus({ message: String(error), error: true });
    } finally {
      setPauseBusy(false);
    }
  };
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
    void getAutostartEnabled()
      .then((enabled) => {
        if (!disposed) {
          setAutostartEnabledState(enabled);
        }
      })
      .catch((error) => {
        if (!disposed) {
          setAutostartEnabledState(false);
          setStatus({
            message: `读取开机自启状态失败：${String(error)}`,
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
    if (tab !== "translation" || translationConfig || !active) return;
    setTranslationError("");
    void getTranslationModelConfig()
      .then((config) => {
        if (!disposed) {
          setTranslationConfig(config);
          setPersistedTranslationConfig(config);
        }
      })
      .catch((error) => {
        if (!disposed) {
          setTranslationError("读取翻译模型配置失败 · " + String(error));
        }
      });
    return () => {
      disposed = true;
    };
  }, [tab, active, retry, translationConfig]);

  useEffect(() => {
    let disposed = false;
    if (persisted) return;
    setLoadError("");
    void getAppSettings()
      .then((next) => {
        if (!disposed) {
          setSettings(next);
          setPersisted(next);
        }
      })
      .catch((error) => {
        if (!disposed) {
          setLoadError("读取设置失败 · " + String(error));
        }
      });
    return () => {
      disposed = true;
    };
  }, [retry, persisted]);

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
      const canonical = (value: string) =>
        value.toLowerCase().split("+").sort().join("+");
      const conflict = shortcutRows.find(
        (row) =>
          row.key !== recording &&
          canonical(settings?.shortcuts[row.key] ?? "") ===
            canonical(accelerator),
      );
      if (
        conflict ||
        (!accelerator.includes("+") &&
          !/^F([1-9]|1[0-9]|2[0-4])$/.test(accelerator))
      ) {
        setStatus({
          message: conflict
            ? "该快捷键已用于" + conflict.label
            : "请添加修饰键，或单独使用 F1–F24",
          error: true,
        });
        return;
      }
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
  }, [recording, settings]);

  const updateInterval = (clipboardIntervalMs: ClipboardIntervalMs) => {
    setSettings((current) =>
      current ? { ...current, clipboardIntervalMs } : current,
    );
    setStatus({
      message: "监控频率已修改，点击保存后生效",
      error: false,
    });
  };

  const updateHistorySettings = (
    patch: Partial<
      Pick<
        AppSettings,
        | "historyAutoCleanupDays"
        | "historyStorageWarningBytes"
        | "historyPreserveFavorites"
        | "historyPreservePinned"
      >
    >,
  ) => {
    setSettings((current) => (current ? { ...current, ...patch } : current));
    setStatus({
      message: "历史自动维护设置已修改，点击保存后生效",
      error: false,
    });
  };

  const updateAutostart = async (enabled: boolean) => {
    if (autostartBusy) {
      return;
    }
    setAutostartBusy(true);
    try {
      const applied = await setAutostartEnabled(enabled);
      setAutostartEnabledState(applied);
      setStatus({
        message: applied
          ? "开机自启已开启，下次登录 macOS 时生效"
          : "开机自启已关闭",
        error: false,
      });
    } catch (error) {
      setStatus({
        message: `更新开机自启失败：${String(error)}`,
        error: true,
      });
    } finally {
      setAutostartBusy(false);
    }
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
        | "baseUrl"
        | "model"
        | "targetLanguage"
        | "chineseTarget"
        | "foreignTarget"
        | "glossary"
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
    if (!dirty || saving) return;
    setSaving(true);
    try {
      if (tab === "translation" && translationConfig) {
        const {
          baseUrl,
          model,
          targetLanguage,
          chineseTarget,
          foreignTarget,
          glossary,
        } = translationConfig;
        const saved = await updateTranslationModelConfig(
          {
            baseUrl,
            model,
            targetLanguage,
            chineseTarget,
            foreignTarget,
            glossary,
          },
          clearKey ? null : apiKey,
        );
        setClearKey(false);
        setPersistedTranslationConfig(saved);
        setTranslationConfig(saved);
        setApiKey("");
      } else if (persisted && settings) {
        if (
          tab === "storage" &&
          settings.historyAutoCleanupDays > 0 &&
          (settings.historyAutoCleanupDays !==
            persisted.historyAutoCleanupDays ||
            settings.historyPreserveFavorites !==
              persisted.historyPreserveFavorites ||
            settings.historyPreservePinned !== persisted.historyPreservePinned)
        ) {
          const days = settings.historyAutoCleanupDays;
          const preview = await previewHistoryCleanup(
            days,
            settings.historyPreserveFavorites,
            settings.historyPreservePinned,
          );
          const rules = [
            settings.historyPreserveFavorites ? "保留收藏" : "不保护收藏",
            settings.historyPreservePinned ? "保留置顶" : "不保护置顶",
          ].join("，");
          if (
            !(await confirmAction(
              `清理早于 ${days} 天的全部历史，${rules}。按当前数据预计删除 ${preview.activityCount} 条，释放 ${formatBytes(preview.estimatedBytes)}。保存时不会删除记录，下一次启动时将按当时的记录执行，之后每 24 小时执行一次。删除后无法撤销。`,
              "确认自动清理策略",
            ))
          )
            return;
        }
        const saved = await updateAppSettings(
          mergeGroup(persisted, settings, tab),
        );
        setPersisted(saved);
        setSettings((current) => current && mergeGroup(current, saved, tab));
        if (tab === "storage") setStorageSaved((n) => n + 1);
      }
      setStatus({
        message: "已保存" + tabs.find(([id]) => id === tab)?.[1] + "设置",
        error: false,
      });
    } catch (error) {
      setStatus({ message: "保存失败 · " + String(error), error: true });
    } finally {
      setSaving(false);
    }
  };
  const restoreDefaults = () => {
    if (tab === "translation") {
      setTranslationConfig({
        ...defaultTranslationModelConfig,
        apiKeyConfigured: !!persistedTranslationConfig?.apiKeyConfigured,
      });
      setApiKey("");
      setClearKey(false);
    } else {
      setSettings(
        (current) => current && mergeGroup(current, defaultAppSettings, tab),
      );
    }
    setRecording(null);
    setStatus({ message: "已载入本页默认值，保存后生效", error: false });
  };
  const testTranslation = async () => {
    if (translationBusy || dirty || !translationConfig?.apiKeyConfigured) {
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

  const failure = tab === "translation" ? translationError : loadError;
  const ready = tab === "translation" ? !!translationConfig : !!settings;
  return (
    <div className="page settings-page" ref={root}>
      <header className="page-header">
        <div className="title-group">
          <h1>设置</h1>
        </div>
        <SettingsSearch
          active={active}
          disabled={saving || !!recording}
          shortcuts={settings?.shortcuts}
          diagnostics={showDiagnostics}
          canRetry={
            showDiagnostics &&
            failedShortcuts.length > 0 &&
            !dirty &&
            !shortcuts.busy
          }
          canClearKey={
            !!persistedTranslationConfig?.apiKeyConfigured && !clearKey
          }
          onSelect={navigate}
        />
      </header>
      <nav className="settings-tabs" aria-label="设置分类">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            disabled={saving}
            aria-pressed={id === tab}
            onClick={() => (onTabChange ?? setTab)(id)}
          >
            {label}
            {changed(id) && <i aria-label="未保存" />}
          </button>
        ))}
      </nav>
      {status && (
        <div
          role="status"
          className={"settings-status" + (status.error ? " is-error" : "")}
        >
          {status.message}
        </div>
      )}
      {tab === "logs" ? (
        active && <LogsView />
      ) : tab === "about" ? (
        <AboutSettings currentVersion={currentVersion} />
      ) : !ready ? (
        failure ? (
          <div role="alert" className="settings-status is-error">
            {failure}
            <button
              className="icon-text-button"
              onClick={() => setRetry((n) => n + 1)}
            >
              重试
            </button>
          </div>
        ) : (
          <div className="settings-loading">正在读取设置…</div>
        )
      ) : (
        <>
          <div className="settings-body" data-tab={tab} inert={saving}>
            {tab === "general" && settings && (
              <>
                <section
                  className="settings-section"
                  aria-labelledby="startup-settings"
                  data-setting="startup"
                >
                  <div className="settings-section-heading">
                    <span className="settings-section-icon">
                      <Power size={18} />
                    </span>
                    <div>
                      <h2 id="startup-settings">启动与运行</h2>
                      <p>控制柯基盒是否在登录 macOS 后自动启动。</p>
                    </div>
                  </div>
                  <div className="clipboard-pause-setting">
                    <div>
                      <strong>
                        {autostartEnabled === null
                          ? "正在读取开机自启状态"
                          : autostartEnabled
                            ? "登录时自动启动"
                            : "当前不会自动启动"}
                      </strong>
                      <span>
                        开关立即生效。开启后，登录 macOS 时在菜单栏后台运行。
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autostartEnabled ?? false}
                      aria-label={
                        autostartEnabled ? "关闭开机自启" : "开启开机自启"
                      }
                      className={autostartEnabled ? "active" : ""}
                      disabled={autostartEnabled === null || autostartBusy}
                      onClick={() =>
                        void updateAutostart(!(autostartEnabled ?? false))
                      }
                    >
                      <Power size={15} />
                      {autostartBusy
                        ? "正在更新…"
                        : autostartEnabled
                          ? "已开启"
                          : "开启自启"}
                    </button>
                  </div>
                </section>
                {showDiagnostics && <SystemPermissions />}

                <section className="settings-section">
                  <div className="settings-section-heading">
                    <span className="settings-section-icon">
                      <Settings2 size={18} />
                    </span>
                    <div>
                      <h2>菜单栏</h2>
                      <p>选择左键单击柯基盒图标时的操作。</p>
                    </div>
                  </div>
                  <div
                    className="tray-options"
                    data-setting="tray-left"
                    role="radiogroup"
                    aria-label="菜单栏左键操作"
                  >
                    {trayClickItems.map(([key, label]) => (
                      <button
                        role="radio"
                        data-setting={`left-${key}`}
                        aria-checked={settings.trayClick === key}
                        key={key}
                        onClick={() =>
                          setSettings({ ...settings, trayClick: key })
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <TrayMenuSettings
                    hidden={settings.trayHiddenItems}
                    onChange={(trayHiddenItems) => {
                      setStatus(null);
                      setSettings({ ...settings, trayHiddenItems });
                    }}
                  />
                </section>
              </>
            )}
            {tab === "awake" && settings && (
              <AwakeSettings
                prefs={settings.keepAwake}
                saved={persisted?.keepAwake ?? settings.keepAwake}
                editor={awakeEditor}
                closeEditor={() => setAwakeEditor(undefined)}
                change={(keepAwake) => {
                  setStatus(null);
                  setSettings({ ...settings, keepAwake });
                }}
              />
            )}
            {(tab === "capture" || tab === "clipboard") && settings && (
              <section className="settings-section">
                <h2>{tab === "capture" ? "截图与识别" : "记录内容"}</h2>
                {choices[tab].map(([key, label, detail]) => (
                  <label
                    data-setting={key}
                    className="setting-choice"
                    key={key}
                  >
                    <span>
                      {label}
                      <small>{detail}</small>
                    </span>
                    <input
                      aria-label={label}
                      type="checkbox"
                      checked={settings[key] ?? key !== "recordOcrCopies"}
                      onChange={(e) =>
                        setSettings({ ...settings, [key]: e.target.checked })
                      }
                    />
                  </label>
                ))}
              </section>
            )}
            {tab === "clipboard" && settings && (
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
                  data-setting="interval"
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
                <div className="clipboard-pause-setting" data-setting="monitor">
                  <div>
                    <strong>
                      {settings.clipboardPaused
                        ? "监听已暂停"
                        : "正在监听剪贴板"}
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
                    disabled={pauseBusy}
                    onClick={() => void togglePause()}
                  >
                    {settings.clipboardPaused ? (
                      <Play size={15} />
                    ) : (
                      <Pause size={15} />
                    )}
                    {settings.clipboardPaused ? "恢复监听" : "暂停监听"}
                  </button>
                </div>
                <label
                  className="clipboard-exclusions"
                  data-setting="exclusions"
                >
                  <strong>来源应用黑名单</strong>
                  <span>
                    每行填写一个应用名称或 Bundle
                    ID，保存后不再记录来自这些应用的新内容。未声明来源时按复制时检测到的前台应用判断。
                  </span>
                  <textarea
                    aria-label="来源应用黑名单"
                    spellCheck={false}
                    rows={3}
                    placeholder={"例如：1Password\ncom.apple.Passwords"}
                    value={(settings.clipboardExcludedApps ?? []).join("\n")}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        clipboardExcludedApps:
                          event.currentTarget.value.split("\n"),
                      })
                    }
                  />
                  <span>
                    自动跳过带有隐藏、临时或自动生成标记的剪贴板内容。已有历史记录不受影响。
                  </span>
                </label>
              </section>
            )}
            {tab === "translation" && translationConfig && (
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
                      OCR
                      在本机进行。翻译时会向所选服务发送原文、术语表和翻译指令，不发送截图。API
                      Key 加密保存在本机。
                    </p>
                  </div>
                </div>
                <div className="translation-settings-grid">
                  <label data-setting="baseUrl">
                    <span>Base URL</span>
                    <input
                      type="url"
                      value={translationConfig.baseUrl}
                      onChange={(event) => {
                        setApiKey("");
                        setClearKey(false);
                        updateTranslationConfig({
                          baseUrl: event.target.value,
                        });
                      }}
                    />
                  </label>
                  <label data-setting="model">
                    <span>模型</span>
                    <input
                      type="text"
                      value={translationConfig.model}
                      onChange={(event) =>
                        updateTranslationConfig({ model: event.target.value })
                      }
                    />
                  </label>
                  <div className="translation-languages">
                    <label data-setting="language">
                      <span>默认目标语言</span>
                      <Select
                        aria-label="默认目标语言"
                        value={translationConfig.targetLanguage}
                        onChange={(e) =>
                          updateTranslationConfig({
                            targetLanguage: e.target.value as LanguageChoice,
                          })
                        }
                      >
                        <option value="auto">智能翻译</option>
                        <LanguageOptions native />
                      </Select>
                    </label>
                    {(
                      [
                        ["chineseTarget", "中文原文译为"],
                        ["foreignTarget", "外文原文译为"],
                      ] as const
                    ).map(([key, title]) => (
                      <label data-setting={key} key={key}>
                        <span>{title}</span>
                        <Select
                          aria-label={title}
                          value={translationConfig[key]}
                          disabled={translationConfig.targetLanguage !== "auto"}
                          onChange={(e) =>
                            updateTranslationConfig({
                              [key]: e.target.value as LanguageCode,
                            })
                          }
                        >
                          <LanguageOptions native />
                        </Select>
                      </label>
                    ))}
                    <p>
                      {translationConfig.targetLanguage === "auto"
                        ? "智能翻译会根据原文选择目标语言。无法确定原文语言时使用外文规则。"
                        : "已固定目标语言。选择“智能翻译”可分别设置中文和外文的翻译偏好。"}
                    </p>
                  </div>
                  <label
                    className="translation-glossary"
                    data-setting="glossary"
                  >
                    <span>术语表</span>
                    <textarea
                      rows={4}
                      value={translationConfig.glossary}
                      placeholder={
                        "每行一个映射，例如：\nCorgiBox=柯基盒\nOCR=文字识别"
                      }
                      onChange={(event) =>
                        updateTranslationConfig({
                          glossary: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="translation-api-key" data-setting="apiKey">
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
                      onChange={(event) => {
                        setClearKey(false);
                        setApiKey(event.target.value);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void save();
                        }
                      }}
                    />
                  </label>
                </div>
                <p className="service-endpoint">
                  {/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(
                    translationConfig.baseUrl,
                  )
                    ? "本地服务"
                    : "在线服务"}{" "}
                  ·{" "}
                  {translationConfig.baseUrl
                    .split(/[?#]/)[0]
                    .replace(/\/\/.*@/, "//")}
                  {changedService && !apiKey.trim() && (
                    <strong>
                      {" "}
                      ·
                      更换服务后不会沿用旧密钥，请重新填写。留空保存会清除原密钥。
                    </strong>
                  )}
                </p>
                <div className="translation-settings-actions">
                  {persistedTranslationConfig?.apiKeyConfigured && (
                    <button
                      className="icon-text-button"
                      disabled={saving}
                      data-setting="clear-key"
                      onClick={() => {
                        setApiKey("");
                        setClearKey(!clearKey);
                      }}
                    >
                      {clearKey ? "撤销清除" : "清除密钥"}
                    </button>
                  )}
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
                    data-setting="connection"
                    onClick={() => void testTranslation()}
                  >
                    <Languages size={15} />
                    {translationBusy ? "请稍候…" : "测试连接"}
                  </button>
                  <span className="translation-key-status">
                    {clearKey
                      ? "保存后清除"
                      : changedService && !apiKey
                        ? "新服务未配置"
                        : translationConfig.apiKeyConfigured
                          ? "API Key 已配置"
                          : "API Key 未配置"}
                  </span>
                </div>
              </section>
            )}
            {tab === "shortcuts" && settings && (
              <section
                className="settings-section"
                aria-labelledby="shortcut-settings"
              >
                <div
                  className="settings-section-heading"
                  data-setting="shortcut-status"
                >
                  <span className="settings-section-icon">
                    <Keyboard size={18} />
                  </span>
                  <div>
                    <div className="setting-name">
                      <h2 id="shortcut-settings">全局快捷键</h2>
                      {showDiagnostics && (
                        <CheckResult
                          state={shortcuts}
                          summary={
                            failedShortcuts.length
                              ? `${failedShortcuts.length} 项未注册`
                              : `已注册 ${shortcuts.value?.shortcuts.length ?? 0} 项`
                          }
                        />
                      )}
                    </div>
                    <p>点击快捷键后直接按下新的组合键。按 Esc 取消录入。</p>
                  </div>
                  {showDiagnostics && <CheckButton state={shortcuts} />}
                </div>
                {showDiagnostics && shortcuts.error && (
                  <FailureNotice message={shortcuts.error} />
                )}
                {showDiagnostics && failedShortcuts.length > 0 && (
                  <div className="shortcut-issues">
                    <div>
                      <strong>
                        {failedShortcuts.length} 个已保存的快捷键未注册
                      </strong>
                      <small>
                        {dirty
                          ? "请先保存修改，再检查注册状态。"
                          : "请检查组合键是否被其他应用占用，或录入新的组合键。"}
                      </small>
                      {failedShortcuts.map(
                        (item) =>
                          item.error && (
                            <small key={item.accelerator}>{item.error}</small>
                          ),
                      )}
                    </div>
                    <button
                      className="icon-text-button"
                      disabled={dirty || shortcuts.busy || !!recording}
                      data-setting="retry-shortcuts"
                      onClick={() => void shortcuts.check("retry")}
                    >
                      重试未注册项
                    </button>
                  </div>
                )}
                <div className="shortcut-list">
                  {shortcutRows.map((row) => {
                    const value = settings.shortcuts[row.key];
                    if (!visibleShortcut(row.key, settings.shortcuts))
                      return null;
                    const isRecording = recording === row.key;
                    return (
                      <div
                        className="shortcut-row"
                        data-setting={`key-${row.key}`}
                        key={row.key}
                      >
                        <div className="shortcut-copy">
                          <div className="setting-name">
                            <strong>{row.label}</strong>
                            {showDiagnostics && persisted && (
                              <ShortcutStatus
                                state={shortcuts}
                                value={value}
                                saved={persisted.shortcuts[row.key]}
                              />
                            )}
                          </div>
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
                  普通按键必须搭配 Control、Alt、Shift 或 Command。F1–F24
                  可以单独使用。
                </p>
              </section>
            )}
            {tab === "storage" && settings && (
              <StorageSettings
                settings={settings}
                updateHistorySettings={updateHistorySettings}
                saved={storageSaved}
              />
            )}
          </div>
          <footer className="settings-actions">
            <button
              type="button"
              className="icon-text-button"
              disabled={saving}
              onClick={restoreDefaults}
            >
              <RotateCcw size={16} />
              恢复本页默认
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={!dirty || saving || !!recording}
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
