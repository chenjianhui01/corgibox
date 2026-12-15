import {
  BadgeCheck,
  Check,
  ChevronDown,
  Clipboard,
  FolderOpen,
  HardDrive,
  KeyRound,
  Keyboard,
  Languages,
  Pause,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  appInfo,
  cleanupHistoryBefore,
  cleanupStorageOrphans,
  confirmAction,
  defaultAppSettings,
  defaultTranslationModelConfig,
  getAppSettings,
  getAutostartEnabled,
  getHistoryMaintenanceStatus,
  getStorageSummary,
  getTranslationModelConfig,
  openDataFolder,
  previewHistoryCleanup,
  repairClipboardHistory,
  setAutostartEnabled,
  translateTestConnection,
  updateAppSettings,
  updateTranslationModelConfig,
  writeDiagnosticLog,
} from "../lib/tauri";
import type {
  AppSettings,
  ClipboardIntervalMs,
  HistoryMaintenanceStatus,
  ShortcutSettings,
  StorageSummary,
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
    label: "截图",
    detail: "单击选中窗口，拖动自由框选",
  },
  {
    key: "regionCaptureAlt",
    label: "截图（备用）",
    detail: "可留空或设置为另一组组合键",
  },
  {
    key: "windowCapture",
    label: "截图（旧快捷键）",
    detail: "沿用旧版自定义快捷键，清空后移除此项",
  },
  {
    key: "windowCaptureAlt",
    label: "截图（旧备用键）",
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

function formatBytes(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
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
  const [autostartEnabled, setAutostartEnabledState] = useState<boolean | null>(
    null,
  );
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(
    null,
  );
  const [maintenanceStatus, setMaintenanceStatus] =
    useState<HistoryMaintenanceStatus | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [cleanupDays, setCleanupDays] = useState(90);
  const [cleanupKind, setCleanupKind] = useState<
    "all" | "capture" | "clipboard"
  >("all");
  const [manualPreserveFavorites, setManualPreserveFavorites] = useState(true);
  const [manualPreservePinned, setManualPreservePinned] = useState(true);
  const [status, setStatus] = useState<{
    message: string;
    error: boolean;
  } | null>(null);
  const [storageStatus, setStorageStatus] = useState<{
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
    void Promise.all([getStorageSummary(), getHistoryMaintenanceStatus()])
      .then(([summary, maintenance]) => {
        if (!disposed) {
          setStorageSummary(summary);
          setMaintenanceStatus(maintenance);
        }
      })
      .catch((error) => {
        if (!disposed) {
          setStatus({
            message: `读取存储信息失败：${String(error)}`,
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

  const refreshStorageSummary = async () => {
    const summary = await getStorageSummary();
    setStorageSummary(summary);
    return summary;
  };

  const refreshHistoryMaintenanceStatus = async () => {
    const status = await getHistoryMaintenanceStatus();
    setMaintenanceStatus(status);
    return status;
  };

  const handleHistoryCleanup = async () => {
    if (storageBusy) {
      return;
    }
    setStorageBusy(true);
    try {
      setStorageStatus({
        message: "正在检查可清理的历史记录…",
        error: false,
      });
      void writeDiagnosticLog("storage", "manual history cleanup requested");
      const protectFavorites = manualPreserveFavorites;
      const protectPinned = manualPreservePinned;
      const kind = cleanupKind === "all" ? null : cleanupKind;
      const preview = await previewHistoryCleanup(
        cleanupDays,
        protectFavorites,
        protectPinned,
        kind,
      );
      if (preview.activityCount === 0) {
        setStorageStatus({
          message: `${cleanupDays} 天前没有可清理的历史记录`,
          error: false,
        });
        void writeDiagnosticLog(
          "storage",
          `manual history cleanup found no records days=${cleanupDays} kind=${cleanupKind}`,
        );
        return;
      }
      void writeDiagnosticLog(
        "storage",
        `manual history cleanup preview count=${preview.activityCount} bytes=${preview.estimatedBytes} kind=${cleanupKind}`,
      );
      const confirmed = await confirmAction(
        `将永久删除 ${preview.activityCount} 条历史记录，其中截图 ${preview.captureCount} 条、剪贴板 ${preview.clipboardCount} 条，预计释放 ${formatBytes(preview.estimatedBytes)}。${protectFavorites ? "收藏记录会保留。" : ""}${protectPinned ? "置顶记录会保留。" : ""}`,
        "清理历史记录",
      );
      if (!confirmed) {
        setStorageStatus({
          message: "已取消清理历史记录",
          error: false,
        });
        void writeDiagnosticLog("storage", "manual history cleanup cancelled");
        return;
      }
      const result = await cleanupHistoryBefore(
        cleanupDays,
        protectFavorites,
        protectPinned,
        kind,
      );
      await refreshStorageSummary();
      setStorageStatus({
        message: `已删除 ${result.deletedActivities} 条历史记录，预计释放 ${formatBytes(result.releasedBytes)}`,
        error: false,
      });
      void writeDiagnosticLog(
        "storage",
        `manual history cleanup completed deleted=${result.deletedActivities} bytes=${result.releasedBytes}`,
      );
    } catch (error) {
      setStorageStatus({
        message: `清理历史记录失败：${String(error)}`,
        error: true,
      });
      void writeDiagnosticLog(
        "storage",
        `manual history cleanup failed: ${String(error)}`,
        "error",
      );
    } finally {
      setStorageBusy(false);
    }
  };

  const handleClipboardRepair = async () => {
    if (storageBusy || !storageSummary?.orphanClipboardCount) return;
    setStorageBusy(true);
    try {
      const confirmed = await confirmAction(
        `将先把历史数据库备份到应用数据目录的 backups 文件夹，再恢复 ${storageSummary.orphanClipboardCount} 条剪贴板记录。内容将重新出现在历史和搜索中，记录时间为恢复时间。备份包含历史内容，请妥善保管。`,
        "恢复剪贴板记录",
      );
      if (!confirmed) return;
      const count = await repairClipboardHistory();
      setStorageStatus({
        message: count ? `已恢复 ${count} 条剪贴板记录，数据库备份保存在 backups 文件夹` : "没有需要恢复的剪贴板记录",
        error: false,
      });
      await refreshStorageSummary();
    } catch (error) {
      setStorageStatus({ message: `恢复或刷新剪贴板记录失败：${String(error)}`, error: true });
    } finally {
      setStorageBusy(false);
    }
  };

  const handleOrphanCleanup = async () => {
    if (storageBusy) {
      return;
    }
    const confirmed = await confirmAction(
      "将扫描截图、剪贴板、预览和标注目录，删除数据库未引用的孤儿文件。正在使用的贴图、编辑器和截图临时文件不会被处理，历史记录本身不会删除。",
      "清理孤儿文件",
    );
    if (!confirmed) {
      return;
    }
    setStorageBusy(true);
    try {
      const result = await cleanupStorageOrphans();
      await refreshStorageSummary();
      setStorageStatus({
        message:
          result.removedFiles > 0
            ? `已清理 ${result.removedFiles} 个孤儿文件，预计释放 ${formatBytes(result.releasedBytes)}`
            : "没有发现可清理的孤儿文件",
        error: false,
      });
    } catch (error) {
      setStorageStatus({
        message: `清理孤儿文件失败：${String(error)}`,
        error: true,
      });
    } finally {
      setStorageBusy(false);
    }
  };

  const handleRefreshStorage = async () => {
    if (storageBusy) {
      return;
    }
    setStorageBusy(true);
    try {
      const [summary] = await Promise.all([
        refreshStorageSummary(),
        refreshHistoryMaintenanceStatus(),
      ]);
      setStorageStatus({
        message: `存储统计已刷新，当前占用 ${formatBytes(summary.totalBytes)}`,
        error: false,
      });
    } catch (error) {
      setStorageStatus({
        message: `刷新存储统计失败：${String(error)}`,
        error: true,
      });
    } finally {
      setStorageBusy(false);
    }
  };

  const handleOpenDataFolder = async () => {
    try {
      await openDataFolder();
    } catch (error) {
      setStorageStatus({
        message: `打开数据目录失败：${String(error)}`,
        error: true,
      });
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
      window.setTimeout(() => {
        void refreshHistoryMaintenanceStatus().catch(() => {});
        void refreshStorageSummary().catch(() => {});
      }, 1_000);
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

  const managedHistoryBytes = storageSummary
    ? storageSummary.captureBytes +
      storageSummary.clipboardBytes +
      storageSummary.annotationBytes +
      storageSummary.previewBytes
    : 0;
  const storageWarningLimit = settings?.historyStorageWarningBytes ?? 0;
  const storageWarning =
    storageWarningLimit > 0 && managedHistoryBytes > storageWarningLimit;

  return (
    <div className="page settings-page">
      <header className="page-header">
        <div className="title-group">
          <p className="eyebrow">PREFERENCES</p>
          <h1>设置</h1>
          <p>配置启动、截图翻译、剪贴板监控频率和全局快捷键。</p>
        </div>
      </header>

      {status && (
        <div
          className={`settings-status${status.error ? " is-error" : ""}`}
          role="status"
        >
          {status.message}
        </div>
      )}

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
                if (row.key.startsWith("windowCapture") && !value) return null;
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
            aria-labelledby="storage-settings"
          >
            <div className="settings-section-heading">
              <span className="settings-section-icon">
                <HardDrive size={18} />
              </span>
              <div>
                <h2 id="storage-settings">历史与存储</h2>
                <p>
                  查看本地数据占用，清理过期历史和数据库未引用的文件。
                </p>
              </div>
            </div>

            {!storageSummary ? (
              <div className="storage-loading">
                <span className="editor-spinner" />
                正在统计本地数据…
              </div>
            ) : (
              <>
                <div className="storage-summary">
                  <div className="storage-total">
                    <span>当前总占用</span>
                    <strong>{formatBytes(storageSummary.totalBytes)}</strong>
                    <small>
                      {storageSummary.activityCount} 条历史 ·{" "}
                      {storageSummary.captureCount} 张截图 ·{" "}
                      {storageSummary.clipboardCount} 条剪贴板 ·{" "}
                      {storageSummary.ocrCount} 份 OCR
                    </small>
                  </div>
                  <div className="storage-breakdown">
                    {[
                      ["截图原图", storageSummary.captureBytes],
                      ["剪贴板图片", storageSummary.clipboardBytes],
                      ["标注文件", storageSummary.annotationBytes],
                      ["预览图", storageSummary.previewBytes],
                      ["数据库", storageSummary.databaseBytes],
                      ["日志", storageSummary.logBytes],
                      ["临时文件", storageSummary.transientBytes],
                      ["其他", storageSummary.otherBytes],
                    ].map(([label, bytes]) => (
                      <div className="storage-breakdown-item" key={label}>
                        <span>{label}</span>
                        <strong>{formatBytes(Number(bytes))}</strong>
                      </div>
                    ))}
                  </div>
                </div>

                {storageWarning && (
                  <div className="storage-warning" role="status">
                    <strong>历史文件已超过容量预警线</strong>
                    <span>
                      当前历史文件 {formatBytes(managedHistoryBytes)}，预警上限{" "}
                      {formatBytes(storageWarningLimit)}。可以先调整自动清理策略或手动清理旧记录。
                    </span>
                  </div>
                )}

                {storageSummary.orphanClipboardCount > 0 && (
                  <div className="storage-warning" role="status">
                    <strong>发现 {storageSummary.orphanClipboardCount} 条缺少历史记录的剪贴板明细</strong>
                    <span>恢复后可重新搜索和复制这些内容。若曾主动删除，请保留现状。</span>
                    <button
                      type="button"
                      className="storage-action-button"
                      disabled={storageBusy}
                      onClick={() => void handleClipboardRepair()}
                    >
                      <RotateCcw size={15} />
                      备份并恢复记录
                    </button>
                  </div>
                )}

                <div className="storage-controls">
                  <div className="storage-cleanup-card">
                    <div>
                      <strong>自动维护</strong>
                      <span>
                        默认关闭。开启后应用启动时会清理超过保留期限的历史记录，收藏和置顶可按下方规则保护。
                      </span>
                    </div>
                    <div
                      className={`storage-last-maintenance${maintenanceStatus?.success === false ? " is-error" : ""}`}
                    >
                      <strong>
                        {maintenanceStatus?.lastRunAt
                          ? "最近一次自动清理"
                          : "尚未执行自动清理"}
                      </strong>
                      <span>
                        {maintenanceStatus?.lastRunAt
                          ? maintenanceStatus.success
                            ? `${formatDateTime(maintenanceStatus.lastRunAt)} · 删除 ${maintenanceStatus.deletedActivities} 条 · 释放 ${formatBytes(maintenanceStatus.releasedBytes)}`
                            : `${formatDateTime(maintenanceStatus.lastRunAt)} · ${maintenanceStatus.message ?? "执行失败"}`
                          : "开启自动维护并保存设置后，应用会在下次启动时执行。"}
                      </span>
                    </div>
                    <div className="storage-cleanup-options">
                      <label>
                        自动清理
                        <div className="settings-select">
                          <select
                            aria-label="自动清理历史策略"
                            value={settings.historyAutoCleanupDays}
                            onChange={(event) =>
                              updateHistorySettings({
                                historyAutoCleanupDays: Number(
                                  event.target.value,
                                ),
                              })
                            }
                          >
                            <option value="0">关闭</option>
                            <option value="30">保留 30 天</option>
                            <option value="90">保留 90 天</option>
                            <option value="180">保留 180 天</option>
                            <option value="365">保留 365 天</option>
                          </select>
                          <ChevronDown size={14} aria-hidden="true" />
                        </div>
                      </label>
                      <label>
                        容量预警
                        <div className="settings-select">
                          <select
                            aria-label="存储容量预警"
                            value={settings.historyStorageWarningBytes}
                            onChange={(event) =>
                              updateHistorySettings({
                                historyStorageWarningBytes: Number(
                                  event.target.value,
                                ),
                              })
                            }
                          >
                            <option value="0">关闭</option>
                            <option value={1024 ** 3}>1 GB</option>
                            <option value={2 * 1024 ** 3}>2 GB</option>
                            <option value={5 * 1024 ** 3}>5 GB</option>
                          </select>
                          <ChevronDown size={14} aria-hidden="true" />
                        </div>
                      </label>
                      <label className="storage-checkbox">
                        <input
                          type="checkbox"
                          aria-label="自动清理保留收藏"
                          checked={settings.historyPreserveFavorites}
                          onChange={(event) =>
                            updateHistorySettings({
                              historyPreserveFavorites:
                                event.target.checked,
                            })
                          }
                        />
                        保留收藏
                      </label>
                      <label className="storage-checkbox">
                        <input
                          type="checkbox"
                          aria-label="自动清理保留置顶"
                          checked={settings.historyPreservePinned}
                          onChange={(event) =>
                            updateHistorySettings({
                              historyPreservePinned:
                                event.target.checked,
                            })
                          }
                        />
                        保留置顶
                      </label>
                    </div>
                  </div>

                  <div className="storage-cleanup-card">
                    <div>
                      <strong>清理过期历史</strong>
                      <span>
                        只删除早于指定天数且未被保护的记录，执行前会显示数量和预计空间。
                      </span>
                    </div>
                    <div className="storage-cleanup-options">
                      <label>
                        清理范围
                        <div className="settings-select">
                          <select
                            aria-label="历史清理类型"
                            value={cleanupKind}
                            onChange={(event) =>
                              setCleanupKind(
                                event.target.value as
                                  | "all"
                                  | "capture"
                                  | "clipboard",
                              )
                            }
                          >
                            <option value="all">全部历史</option>
                            <option value="capture">仅截图</option>
                            <option value="clipboard">仅剪贴板</option>
                          </select>
                          <ChevronDown size={14} aria-hidden="true" />
                        </div>
                      </label>
                      <label>
                        清理早于
                        <div className="settings-select">
                          <select
                            aria-label="历史清理时间范围"
                            value={cleanupDays}
                            onChange={(event) =>
                              setCleanupDays(Number(event.target.value))
                            }
                          >
                            <option value="30">30 天</option>
                            <option value="90">90 天</option>
                            <option value="180">180 天</option>
                            <option value="365">365 天</option>
                          </select>
                          <ChevronDown size={14} aria-hidden="true" />
                        </div>
                      </label>
                      <label className="storage-checkbox">
                        <input
                          type="checkbox"
                          aria-label="手动清理保留收藏"
                          checked={manualPreserveFavorites}
                          onChange={(event) =>
                            setManualPreserveFavorites(event.target.checked)
                          }
                        />
                        保留收藏
                      </label>
                      <label className="storage-checkbox">
                        <input
                          type="checkbox"
                          aria-label="手动清理保留置顶"
                          checked={manualPreservePinned}
                          onChange={(event) =>
                            setManualPreservePinned(event.target.checked)
                          }
                        />
                        保留置顶
                      </label>
                      <button
                        type="button"
                        className="storage-action-button danger"
                        disabled={storageBusy}
                        onClick={() => void handleHistoryCleanup()}
                      >
                        <Trash2 size={15} />
                        清理历史
                      </button>
                    </div>
                  </div>

                  {storageStatus && (
                    <div
                      className={`settings-status storage-status${storageStatus.error ? " is-error" : ""}`}
                      role="status"
                      aria-live="polite"
                    >
                      {storageStatus.message}
                    </div>
                  )}

                  <div className="storage-maintenance-actions">
                    <button
                      type="button"
                      className="icon-text-button"
                      disabled={storageBusy}
                      onClick={() => void handleRefreshStorage()}
                    >
                      <RefreshCw size={15} />
                      刷新统计
                    </button>
                    <button
                      type="button"
                      className="icon-text-button"
                      disabled={storageBusy}
                      onClick={() => void handleOrphanCleanup()}
                    >
                      <Trash2 size={15} />
                      清理孤儿文件
                    </button>
                    <button
                      type="button"
                      className="icon-text-button"
                      onClick={() => void handleOpenDataFolder()}
                    >
                      <FolderOpen size={15} />
                      打开数据目录
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>

          <section
            className="settings-section"
            aria-labelledby="startup-settings"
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
                  开关更改后立即生效，不需要点击下方保存设置。退出应用后仍可在下次登录时自动运行。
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
