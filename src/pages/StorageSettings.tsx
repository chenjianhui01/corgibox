import { errorText, t, locale } from "../lib/i18n";
import { Select } from "../components/Controls";
import {
  FolderOpen,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  cleanupHistoryBefore,
  cleanupStorageOrphans,
  confirmAction,
  getHistoryMaintenanceStatus,
  getStorageSummary,
  openDataFolder,
  previewHistoryCleanup,
  repairClipboardHistory,
  retryPendingDeletions,
  optimizeStorage,
  writeDiagnosticLog,
} from "../lib/tauri";
import type {
  AppSettings,
  HistoryMaintenanceStatus,
  StorageSummary,
} from "../types";
export function formatBytes(bytes: number) {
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
  return new Intl.DateTimeFormat(locale(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function StorageSettings({
  settings,
  updateHistorySettings,
  saved,
}: {
  settings: AppSettings;
  updateHistorySettings: (patch: Partial<AppSettings>) => void;
  saved: number;
}) {
  const [failure, setFailure] = useState("");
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
  const [storageStatus, setStorageStatus] = useState<{
    message: string;
    error: boolean;
  } | null>(null);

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
          setFailure(errorText(error));
          setStorageStatus({
            message: t("读取存储信息失败：{0}", errorText(error)),
            error: true,
          });
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => {
      void handleRefreshStorage();
    }, 1000);
    return () => clearTimeout(timer);
  }, [saved]);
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
        message: t("正在检查可清理的历史记录…"),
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
          message: t("{0} 天前没有可清理的历史记录", cleanupDays),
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
        t(
          "将永久删除 {0} 条历史记录，其中截图 {1} 条、剪贴板 {2} 条，预计释放 {3}。{4}{5}",
          preview.activityCount,
          preview.captureCount,
          preview.clipboardCount,
          formatBytes(preview.estimatedBytes),
          protectFavorites ? t("收藏记录会保留。") : "",
          protectPinned ? t("置顶记录会保留。") : "",
        ),
        t("清理历史记录"),
      );
      if (!confirmed) {
        setStorageStatus({
          message: t("已取消清理历史记录"),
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
        preview.confirmation,
      );
      await refreshStorageSummary();
      setStorageStatus({
        message:
          t(
            "已删除 {0} 条历史记录，预计释放 {1}",
            result.deletedActivities,
            formatBytes(result.releasedBytes),
          ) + (result.skipped ? t("，跳过 {0} 条", result.skipped) : ""),
        error: false,
      });
      void writeDiagnosticLog(
        "storage",
        `manual history cleanup completed deleted=${result.deletedActivities} bytes=${result.releasedBytes}`,
      );
    } catch (error) {
      setStorageStatus({
        message: t("清理历史记录失败：{0}", errorText(error)),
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
        t(
          "将先把历史数据库备份到应用数据目录的 backups 文件夹，再恢复 {0} 条剪贴板记录。内容将重新出现在历史和搜索中，记录时间为恢复时间。备份包含历史内容，请妥善保管。",
          storageSummary.orphanClipboardCount,
        ),
        t("恢复剪贴板记录"),
      );
      if (!confirmed) return;
      const count = await repairClipboardHistory();
      setStorageStatus({
        message: count
          ? t("已恢复 {0} 条剪贴板记录，数据库备份保存在 backups 文件夹", count)
          : t("没有需要恢复的剪贴板记录"),
        error: false,
      });
      await refreshStorageSummary();
    } catch (error) {
      setStorageStatus({
        message: t("恢复或刷新剪贴板记录失败：{0}", errorText(error)),
        error: true,
      });
    } finally {
      setStorageBusy(false);
    }
  };

  const handleOrphanCleanup = async () => {
    if (storageBusy) {
      return;
    }
    const confirmed = await confirmAction(
      t(
        "将扫描截图、剪贴板、预览和标注目录，删除数据库未引用的孤儿文件。正在使用的贴图、编辑器和截图临时文件不会被处理，历史记录本身不会删除。",
      ),
      t("清理孤儿文件"),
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
            ? t(
                "已清理 {0} 个孤儿文件，预计释放 {1}",
                result.removedFiles,
                formatBytes(result.releasedBytes),
              )
            : t("没有发现可清理的孤儿文件"),
        error: false,
      });
    } catch (error) {
      setStorageStatus({
        message: t("清理孤儿文件失败：{0}", errorText(error)),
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
        message: t(
          "存储统计已刷新，当前占用 {0}",
          formatBytes(summary.totalBytes),
        ),
        error: false,
      });
    } catch (error) {
      setStorageStatus({
        message: t("刷新存储统计失败：{0}", errorText(error)),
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
        message: t("打开数据目录失败：{0}", errorText(error)),
        error: true,
      });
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

  if (failure && !storageSummary)
    return (
      <div role="alert" className="settings-status is-error">
        {t("读取存储信息失败 ·")} {failure}
        <button
          className="icon-text-button"
          onClick={() => void handleRefreshStorage()}
        >
          {t("重试")}
        </button>
      </div>
    );
  return (
    <section className="settings-section" aria-labelledby="storage-settings">
      <div className="settings-section-heading">
        <span className="settings-section-icon">
          <HardDrive size={18} />
        </span>
        <div>
          <h2 id="storage-settings">{t("历史与存储")}</h2>
          <p>{t("查看本地数据占用，清理过期历史和数据库未引用的文件。")}</p>
        </div>
      </div>

      {!storageSummary ? (
        <div className="storage-loading">
          <span className="editor-spinner" />
          {t("正在统计本地数据…")}
        </div>
      ) : (
        <>
          {!!storageSummary.pendingDeletions && (
            <div className="failure-notice" role="alert">
              {storageSummary.pendingDeletions}{" "}
              {t("个文件待清理，启动时会自动重试")}
              <button
                className="icon-text-button"
                disabled={storageBusy}
                onClick={async () => {
                  setStorageBusy(true);
                  try {
                    const n = await retryPendingDeletions();
                    await refreshStorageSummary();
                    setStorageStatus({
                      message: n
                        ? t("仍有文件待清理，请检查文件权限")
                        : t("待清理文件已处理"),
                      error: !!n,
                    });
                  } catch (e) {
                    setStorageStatus({ message: errorText(e), error: true });
                  } finally {
                    setStorageBusy(false);
                  }
                }}
              >
                {t("立即重试")}
              </button>
            </div>
          )}
          <div className="storage-summary" data-setting="usage">
            <div className="storage-total">
              <span>{t("当前总占用")}</span>
              <strong>{formatBytes(storageSummary.totalBytes)}</strong>
              <small>
                {storageSummary.activityCount} {t("条历史 ·")}{" "}
                {storageSummary.captureCount} {t("张截图 ·")}{" "}
                {storageSummary.clipboardCount} {t("条剪贴板 ·")}{" "}
                {storageSummary.ocrCount} {t("份 OCR")}
              </small>
            </div>
            <div className="storage-breakdown">
              {[
                [t("截图原图"), storageSummary.captureBytes],
                [t("剪贴板图片"), storageSummary.clipboardBytes],
                [t("标注文件"), storageSummary.annotationBytes],
                [t("预览图"), storageSummary.previewBytes],
                [t("数据库"), storageSummary.databaseBytes],
                [t("数据库备份"), storageSummary.backupBytes ?? 0],
                [t("日志"), storageSummary.logBytes],
                [t("临时文件"), storageSummary.transientBytes],
                [t("其他"), storageSummary.otherBytes],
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
              <strong>{t("历史文件已超过容量预警线")}</strong>
              <span>
                {t("当前历史文件")} {formatBytes(managedHistoryBytes)}
                {t("，预警上限")} {formatBytes(storageWarningLimit)}
                {t("。可以先调整自动清理策略或手动清理旧记录。")}
              </span>
            </div>
          )}

          {storageSummary.orphanClipboardCount > 0 && (
            <div className="storage-warning" role="status">
              <strong>
                {t("发现")} {storageSummary.orphanClipboardCount}{" "}
                {t("条缺少历史记录的剪贴板明细")}
              </strong>
              <span>
                {t(
                  "恢复后可重新搜索和复制这些内容。若曾主动删除，请保留现状。",
                )}
              </span>
              <button
                type="button"
                className="storage-action-button"
                disabled={storageBusy}
                onClick={() => void handleClipboardRepair()}
              >
                <RotateCcw size={15} />
                {t("备份并恢复记录")}
              </button>
            </div>
          )}

          <div className="storage-controls">
            <div className="storage-cleanup-card" data-setting="maintenance">
              <div>
                <strong>{t("自动维护")}</strong>
                <span>
                  {t(
                    "保存时不会删除记录。新策略从下次启动开始执行，之后每 24 小时执行一次。关闭后停止后续自动清理。",
                  )}
                </span>
              </div>
              <div
                className={`storage-last-maintenance${maintenanceStatus?.success === false ? " is-error" : ""}`}
              >
                <strong>
                  {maintenanceStatus?.lastRunAt
                    ? t("最近一次自动清理")
                    : t("尚未执行自动清理")}
                </strong>
                <span>
                  {maintenanceStatus?.lastRunAt
                    ? maintenanceStatus.success
                      ? t(
                          "{0} · 删除 {1} 条 · 释放 {2}",
                          formatDateTime(maintenanceStatus.lastRunAt),
                          maintenanceStatus.deletedActivities,
                          formatBytes(maintenanceStatus.releasedBytes),
                        )
                      : `${formatDateTime(maintenanceStatus.lastRunAt)} · ${maintenanceStatus.message ?? t("执行失败")}`
                    : t("执行后将在这里显示清理时间、记录数和释放空间。")}
                </span>
              </div>
              <div className="storage-cleanup-options">
                <label data-setting="auto-clean">
                  {t("自动清理")}
                  <Select
                    aria-label={t("自动清理历史策略")}
                    value={settings.historyAutoCleanupDays}
                    onChange={(event) =>
                      updateHistorySettings({
                        historyAutoCleanupDays: Number(event.target.value),
                      })
                    }
                  >
                    <option value="0">{t("关闭")}</option>
                    <option value="30">{t("保留 30 天")}</option>
                    <option value="90">{t("保留 90 天")}</option>
                    <option value="180">{t("保留 180 天")}</option>
                    <option value="365">{t("保留 365 天")}</option>
                  </Select>
                </label>
                <label data-setting="warning">
                  {t("容量预警")}
                  <Select
                    aria-label={t("存储容量预警")}
                    value={settings.historyStorageWarningBytes}
                    onChange={(event) =>
                      updateHistorySettings({
                        historyStorageWarningBytes: Number(event.target.value),
                      })
                    }
                  >
                    <option value="0">{t("关闭")}</option>
                    <option value={1024 ** 3}>1 GB</option>
                    <option value={2 * 1024 ** 3}>2 GB</option>
                    <option value={5 * 1024 ** 3}>5 GB</option>
                  </Select>
                </label>
                <label
                  className="storage-checkbox"
                  data-setting="auto-favorites"
                >
                  <input
                    type="checkbox"
                    aria-label={t("自动清理保留收藏")}
                    checked={settings.historyPreserveFavorites}
                    onChange={(event) =>
                      updateHistorySettings({
                        historyPreserveFavorites: event.target.checked,
                      })
                    }
                  />
                  {t("保留收藏")}
                </label>
                <label className="storage-checkbox" data-setting="auto-pins">
                  <input
                    type="checkbox"
                    aria-label={t("自动清理保留置顶")}
                    checked={settings.historyPreservePinned}
                    onChange={(event) =>
                      updateHistorySettings({
                        historyPreservePinned: event.target.checked,
                      })
                    }
                  />
                  {t("保留置顶")}
                </label>
              </div>
            </div>

            <div className="storage-cleanup-card" data-setting="expired">
              <div>
                <strong>{t("清理过期历史")}</strong>
                <span>
                  {t(
                    "只删除早于指定天数且未被保护的记录，执行前会显示数量和预计空间。",
                  )}
                </span>
              </div>
              <div className="storage-cleanup-options">
                <label data-setting="scope">
                  {t("清理范围")}
                  <Select
                    aria-label={t("历史清理类型")}
                    value={cleanupKind}
                    onChange={(event) =>
                      setCleanupKind(
                        event.target.value as "all" | "capture" | "clipboard",
                      )
                    }
                  >
                    <option value="all">{t("全部历史")}</option>
                    <option value="capture">{t("仅截图")}</option>
                    <option value="clipboard">{t("仅剪贴板")}</option>
                  </Select>
                </label>
                <label data-setting="days">
                  {t("清理早于")}
                  <Select
                    aria-label={t("历史清理时间范围")}
                    value={cleanupDays}
                    onChange={(event) =>
                      setCleanupDays(Number(event.target.value))
                    }
                  >
                    <option value="30">{t("30 天")}</option>
                    <option value="90">{t("90 天")}</option>
                    <option value="180">{t("180 天")}</option>
                    <option value="365">{t("365 天")}</option>
                  </Select>
                </label>
                <label
                  className="storage-checkbox"
                  data-setting="manual-favorites"
                >
                  <input
                    type="checkbox"
                    aria-label={t("手动清理保留收藏")}
                    checked={manualPreserveFavorites}
                    onChange={(event) =>
                      setManualPreserveFavorites(event.target.checked)
                    }
                  />
                  {t("保留收藏")}
                </label>
                <label className="storage-checkbox" data-setting="manual-pins">
                  <input
                    type="checkbox"
                    aria-label={t("手动清理保留置顶")}
                    checked={manualPreservePinned}
                    onChange={(event) =>
                      setManualPreservePinned(event.target.checked)
                    }
                  />
                  {t("保留置顶")}
                </label>
                <button
                  type="button"
                  className="storage-action-button danger"
                  disabled={storageBusy}
                  data-setting="history-clean"
                  onClick={() => void handleHistoryCleanup()}
                >
                  <Trash2 size={15} />
                  {t("清理历史")}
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
                data-setting="database"
                className="icon-text-button"
                disabled={storageBusy}
                onClick={async () => {
                  setStorageBusy(true);
                  try {
                    setStorageStatus({
                      message: t("正在合并搜索索引并回收数据库日志空间…"),
                      error: false,
                    });
                    await optimizeStorage();
                    await refreshStorageSummary();
                    setStorageStatus({
                      message: t("已完成索引整理和数据库日志回收"),
                      error: false,
                    });
                  } catch (e) {
                    setStorageStatus({ message: errorText(e), error: true });
                  } finally {
                    setStorageBusy(false);
                  }
                }}
              >
                {t("整理数据库")}
              </button>
              <button
                type="button"
                className="icon-text-button"
                disabled={storageBusy}
                data-setting="statistics"
                onClick={() => void handleRefreshStorage()}
              >
                <RefreshCw size={15} />
                {t("刷新统计")}
              </button>
              <button
                type="button"
                className="icon-text-button"
                disabled={storageBusy}
                data-setting="orphans"
                onClick={() => void handleOrphanCleanup()}
              >
                <Trash2 size={15} />
                {t("清理孤儿文件")}
              </button>
              <button
                type="button"
                className="icon-text-button"
                data-setting="folder"
                onClick={() => void handleOpenDataFolder()}
              >
                <FolderOpen size={15} />
                {t("打开数据目录")}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
