import {
  ArrowUpToLine,
  Clipboard,
  Copy,
  Crop,
  Heart,
  Pencil,
  Pin,
  ScanText,
  Search,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useDeferredValue, useEffect, useState } from "react";
import {
  captureScreenshot,
  copyActivity,
  deleteActivity,
  isTauri,
  listActivities,
  openCaptureEditor,
  openScreenCaptureSettings,
  openWindowPicker,
  ocrRecognizeCapture,
  pinCapture,
  requestScreenCapturePermission,
  showScreenCapturePermissionDialog,
  showWindow,
  startScreenshotOcr,
  toggleActivityFavorite,
  toggleActivityPinned,
} from "../lib/tauri";
import type { ActivityRecord, CaptureMode } from "../types";

interface ActivityViewProps {
  title?: string;
  kind?: "capture" | "clipboard";
  favoritesOnly?: boolean;
}

type QuickFilter = "all" | "capture" | "clipboard" | "favorites";

const captureModeLabels: Record<CaptureMode, string> = {
  region: "区域截图",
  window: "窗口截图",
  fullscreen: "全屏截图",
  repeat: "重复上次区域",
};

function formatTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function previewSource(item: ActivityRecord): string {
  if (item.previewDataUrl) {
    return item.previewDataUrl;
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

function activitySummary(item: ActivityRecord): string {
  const detail = item.text
    ? item.text.slice(0, 120)
    : `${item.width ?? 0} × ${item.height ?? 0}`;
  return item.sourceAppName ? `${item.sourceAppName} · ${detail}` : detail;
}

export function ActivityView({
  title = "全部活动",
  kind,
  favoritesOnly = false,
}: ActivityViewProps) {
  const [activities, setActivities] = useState<ActivityRecord[]>([]);
  const [busyMode, setBusyMode] = useState<CaptureMode | null>(null);
  const [status, setStatus] = useState("");
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [query, setQuery] = useState("");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const deferredQuery = useDeferredValue(query);

  const effectiveKind =
    kind ??
    (quickFilter === "capture" || quickFilter === "clipboard"
      ? quickFilter
      : undefined);
  const effectiveFavorites = favoritesOnly || quickFilter === "favorites";

  const loadActivities = useCallback(async () => {
    try {
      const items = await listActivities({
        kind: effectiveKind,
        favoriteOnly: effectiveFavorites,
        query: deferredQuery.trim() || undefined,
        limit: 100,
      });
      setActivities(items);
    } catch (error) {
      setStatus(`读取历史失败：${String(error)}`);
    }
  }, [deferredQuery, effectiveFavorites, effectiveKind]);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities]);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let unlisten: Array<() => void> = [];
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const refresh = () => {
        if (!document.hidden) {
          void loadActivities();
        }
      };
      unlisten = await Promise.all([
        listen("capture-completed", refresh),
        listen("clipboard-updated", refresh),
        listen<string>("capture-failed", (event) => {
          setBusyMode(null);
          setStatus(`截图失败：${event.payload}`);
        }),
      ]);
    });
    const refreshWhenVisible = () => {
      if (!document.hidden) {
        void loadActivities();
      }
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);

    return () => {
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
      unlisten.forEach((dispose) => dispose());
    };
  }, [loadActivities]);

  const runCapture = async (mode: CaptureMode) => {
    setBusyMode(mode);
    setPermissionDenied(false);
    setStatus(
      mode === "window"
        ? "请选择要截取的窗口…"
        : "正在截图，请拖动选择区域…",
    );
    try {
      if (mode === "window") {
        await openWindowPicker();
        return;
      }
      const capture = await captureScreenshot(mode);
      setStatus(
        capture.copiedToClipboard === true
          ? "截图已保存并复制到剪贴板"
          : capture.copiedToClipboard === false
            ? "截图已保存，但复制到剪贴板失败"
            : "截图已保存",
      );
      if (!document.hidden) {
        await loadActivities();
      }
    } catch (error) {
      const message = String(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus("需要屏幕录制权限。授权后请完全退出并重新打开柯基盒。");
        await showScreenCapturePermissionDialog();
      } else {
        setStatus(`截图失败：${message}`);
      }
    } finally {
      setBusyMode(null);
    }
  };

  const handleFavorite = async (item: ActivityRecord) => {
    try {
      await toggleActivityFavorite(item.id);
      await loadActivities();
    } catch (error) {
      setStatus(`收藏失败：${String(error)}`);
    }
  };

  const handlePin = async (item: ActivityRecord) => {
    try {
      await toggleActivityPinned(item.id);
      await loadActivities();
    } catch (error) {
      setStatus(`置顶失败：${String(error)}`);
    }
  };

  const handlePinToDesktop = async (id: string) => {
    try {
      await pinCapture(id);
      setStatus("截图已固定到桌面");
    } catch (error) {
      setStatus(`固定到桌面失败：${String(error)}`);
    }
  };

  const handleCopy = async (item: ActivityRecord) => {
    try {
      await copyActivity(item.id);
      setStatus("内容已复制到剪贴板");
    } catch (error) {
      setStatus(`复制失败：${String(error)}`);
    }
  };

  const handleOcr = async (item: ActivityRecord) => {
    setStatus("正在打开 OCR 结果…");
    try {
      await ocrRecognizeCapture({
        captureId: item.id,
        force: false,
        options: { mode: "paragraph" },
      });
      setStatus("OCR 结果已打开");
    } catch (error) {
      setStatus(`OCR 失败：${String(error)}`);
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

  const handleDelete = async (item: ActivityRecord) => {
    if (!window.confirm("确认删除这条记录？")) {
      return;
    }
    try {
      await deleteActivity(item.id);
      setStatus("记录已删除");
      await loadActivities();
    } catch (error) {
      setStatus(`删除失败：${String(error)}`);
    }
  };

  const latestCapture = activities.find((item) => item.kind === "capture");
  const showQuickFilters = !kind && !favoritesOnly;

  return (
    <div className="page">
      <header className="page-header">
        <div className="title-group">
          <p className="eyebrow">ACTIVITY</p>
          <h1>{title}</h1>
          <p>截图、文字和剪贴板内容会汇合在这里。</p>
        </div>
        <div className="header-actions">
          <button className="secondary-button" onClick={() => void showWindow("quick")}>
            <Sparkles size={16} />
            打开快速面板
          </button>
          <button
            className="secondary-button"
            disabled={busyMode !== null}
            onClick={() => void runCapture("window")}
          >
            <Square size={16} />
            窗口截图
          </button>
          <button
            className="secondary-button"
            disabled={busyMode !== null}
            onClick={() => void handleScreenshotOcr()}
          >
            <ScanText size={16} />
            截图 OCR
          </button>
          <button
            className="primary-button"
            disabled={busyMode !== null}
            onClick={() => void runCapture("region")}
          >
            <Crop size={16} />
            {busyMode ? "正在截图…" : "区域截图"}
          </button>
        </div>
      </header>

      <div className="filter-bar">
        <label className="search-field">
          <Search size={16} />
          <span className="sr-only">搜索活动</span>
          <input
            type="search"
            placeholder="搜索截图、文字或剪贴板内容"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {showQuickFilters && (
          <>
            {([
              ["all", "全部"],
              ["capture", "截图"],
              ["clipboard", "剪贴板"],
              ["favorites", "收藏"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                className={`filter-chip ${quickFilter === value ? "active" : ""}`}
                onClick={() => setQuickFilter(value)}
              >
                {label}
              </button>
            ))}
          </>
        )}
      </div>

      {status && (
        <div className="inline-status" role="status" aria-live="polite">
          {status}
          {permissionDenied && (
            <button
              className="text-button permission-action"
              onClick={() => {
                void requestScreenCapturePermission();
                void openScreenCaptureSettings();
              }}
            >
              打开屏幕录制设置
            </button>
          )}
        </div>
      )}

      {latestCapture && kind !== "clipboard" && (
        <section className="capture-preview" aria-label="最近截图">
          <div className="capture-image-frame">
            <img
              src={previewSource(latestCapture)}
              alt="最近一次截图预览"
              decoding="async"
            />
          </div>
          <div className="capture-meta">
            <p className="eyebrow">LATEST CAPTURE</p>
            <h2>截图已就绪</h2>
            <dl>
              <div>
                <dt>尺寸</dt>
                <dd>
                  {latestCapture.width ?? 0} × {latestCapture.height ?? 0}
                </dd>
              </div>
              <div>
                <dt>方式</dt>
                <dd>
                  {latestCapture.mode
                    ? captureModeLabels[latestCapture.mode] ?? latestCapture.mode
                    : "截图"}
                </dd>
              </div>
              <div>
                <dt>时间</dt>
                <dd>{formatTime(latestCapture.createdAt)}</dd>
              </div>
              {latestCapture.sourceAppName && (
                <div>
                  <dt>来源</dt>
                  <dd>{latestCapture.sourceAppName}</dd>
                </div>
              )}
            </dl>
            <div className="empty-actions">
              <button
                className="secondary-button"
                onClick={() => void openCaptureEditor(latestCapture.id)}
              >
                <Pencil size={16} />
                标注
              </button>
              <button
                className="secondary-button"
                onClick={() => void handlePinToDesktop(latestCapture.id)}
              >
                <Pin size={16} />
                贴图
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="activity-section" aria-label="历史记录">
        <div className="section-heading">
          <h2>历史记录</h2>
          <span>{activities.length} 条</span>
        </div>
        {activities.length === 0 ? (
          <div className="empty-state compact">
            <div className="empty-illustration">
              <Crop size={28} />
              <Clipboard size={16} />
            </div>
            <h2>还没有活动记录</h2>
            <p>从一次截图开始。之后的 OCR、翻译和剪贴板内容都会按时间归档。</p>
            <div className="empty-actions">
              <button
                className="primary-button"
                disabled={busyMode !== null}
                onClick={() => void runCapture("region")}
              >
                <Crop size={16} />
                {busyMode ? "正在截图…" : "开始截图"}
              </button>
            </div>
          </div>
        ) : (
          <div className="activity-list">
            {activities.map((item) => (
              <article key={item.id} className="activity-item">
                <button
                  className="activity-main"
                  onClick={() => {
                    if (item.kind === "capture") {
                      void openCaptureEditor(item.id);
                    } else {
                      void handleCopy(item);
                    }
                  }}
                >
                  <span
                    className="activity-source"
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
                  <span className="activity-thumb">
                    {previewSource(item) ? (
                      <img
                        src={previewSource(item)}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <Clipboard size={20} />
                    )}
                  </span>
                  <span className="activity-copy">
                    <strong>
                      {item.title}
                      {item.pinned && <ArrowUpToLine size={12} />}
                    </strong>
                    <span>{activitySummary(item)}</span>
                  </span>
                  <time>{formatTime(item.createdAt)}</time>
                </button>
                <div className="activity-actions">
                  {item.kind === "capture" && (
                    <>
                      <button
                        aria-label="标注截图"
                        title="标注"
                        onClick={() => void openCaptureEditor(item.id)}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        aria-label="识别截图文字"
                        title="识别文字"
                        onClick={() => void handleOcr(item)}
                      >
                        <ScanText size={15} />
                      </button>
                      <button
                        aria-label="固定到桌面"
                        title="固定到桌面"
                        onClick={() => void handlePinToDesktop(item.id)}
                      >
                        <Pin size={15} />
                      </button>
                    </>
                  )}
                  <button
                    aria-label="复制内容"
                    title="复制"
                    onClick={() => void handleCopy(item)}
                  >
                    <Copy size={15} />
                  </button>
                  <button
                    aria-label={item.favorite ? "取消收藏" : "收藏"}
                    title={item.favorite ? "取消收藏" : "收藏"}
                    className={item.favorite ? "active" : ""}
                    onClick={() => void handleFavorite(item)}
                  >
                    <Heart size={15} />
                  </button>
                  <button
                    aria-label={item.pinned ? "取消置顶记录" : "置顶记录"}
                    title={item.pinned ? "取消置顶记录" : "置顶记录"}
                    className={item.pinned ? "active" : ""}
                    onClick={() => void handlePin(item)}
                  >
                    <ArrowUpToLine size={15} />
                  </button>
                  <button
                    aria-label="删除记录"
                    title="删除"
                    onClick={() => void handleDelete(item)}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
