import { useSearchHighlight } from "../components/SearchHighlight";
import {
  ArrowUpToLine,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Crop,
  Eye,
  GalleryVerticalEnd,
  Heart,
  LayoutGrid,
  List,
  Ellipsis,
  ListChecks,
  Pencil,
  Pin,
  ScanText,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ClipboardPreviewDialog } from "../components/ClipboardPreviewDialog";
import { useAppEvent } from "../lib/useAppEvent";
import { Toast } from "../components/Toast";
import {
  confirmAction,
  copyActivity,
  deleteActivity,
  deleteActivities,
  getClipboardPreview,
  isTauri,
  listActivityPage,
  openCaptureEditor,
  openScreenCaptureSettings,
  ocrRecognizeCapture,
  pinCapture,
  requestScreenCapturePermission,
  showScreenCapturePermissionDialog,
  startScreenshotOcr,
  startUnifiedCapture,
  toggleActivityFavorite,
  toggleActivityPinned,
} from "../lib/tauri";
import type { ActivityRecord, CaptureMode, ClipboardPreview } from "../types";

interface ActivityViewProps {
  title?: string;
  kind?: "capture" | "clipboard";
  favoritesOnly?: boolean;
}

function dayGroup(item: ActivityRecord) {
  if (item.pinned) return "置顶";
  const date = new Date(item.createdAt);
  const today = new Date();
  if (dateInputValue(date) === dateInputValue(today)) return "今天";
  today.setDate(today.getDate() - 1);
  if (dateInputValue(date) === dateInputValue(today)) return "昨天";
  return date.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

type TimeRange = "all" | "today" | "last7" | "last30" | "custom";

const timeRangeOptions: Array<{ value: TimeRange; label: string }> = [
  { value: "all", label: "全部时间" },
  { value: "today", label: "今天" },
  { value: "last7", label: "近 7 天" },
  { value: "last30", label: "近 30 天" },
  { value: "custom", label: "自定义" },
];

function dateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function storageTimestamp(date: Date) {
  return date.toISOString().replace(/\.\d{3}Z$/, ".000000000+00:00");
}

function buildDateRange(
  range: TimeRange,
  customStart: string,
  customEnd: string,
) {
  if (range === "all") {
    return { startAt: undefined, endAt: undefined, invalid: false };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (range === "custom") {
    const start = new Date(`${customStart}T00:00:00`);
    const end = new Date(`${customEnd}T00:00:00`);
    if (
      !customStart ||
      !customEnd ||
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      start > end
    ) {
      return { startAt: undefined, endAt: undefined, invalid: true };
    }
    end.setDate(end.getDate() + 1);
    return {
      startAt: storageTimestamp(start),
      endAt: storageTimestamp(end),
      invalid: false,
    };
  }

  const start = new Date(today);
  if (range === "last7") {
    start.setDate(start.getDate() - 6);
  } else if (range === "last30") {
    start.setDate(start.getDate() - 29);
  }
  return {
    startAt: storageTimestamp(start),
    endAt: storageTimestamp(tomorrow),
    invalid: false,
  };
}

function statusTone(message: string): "info" | "success" | "error" {
  if (/失败|错误|需要|无法|拒绝/.test(message)) {
    return "error";
  }
  if (/已|完成|成功/.test(message)) {
    return "success";
  }
  return "info";
}

function shouldShowStatusToast(message: string, permissionDenied: boolean) {
  if (permissionDenied || message.includes("无法预览")) {
    return true;
  }
  return /(OCR|翻译)/i.test(message) && /(失败|异常|错误|超时)/.test(message);
}

function formatTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function previewSource(item: ActivityRecord): string {
  if (item.kind === "capture" && !item.path) return "";
  if (item.previewDataUrl) {
    return item.previewDataUrl;
  }
  if (item.previewPath && isTauri()) {
    return convertFileSrc(item.previewPath);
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
  if (item.kind === "capture" && item.path === null) {
    return "标注待渲染，打开编辑器并保存后可复制或识别";
  }
  const match = item.matchPreview?.trim();
  if (match && !item.text) return match;
  const detail =
    match || item.text || `${item.width ?? 0} × ${item.height ?? 0}`;
  return item.sourceAppName ? `${item.sourceAppName} · ${detail}` : detail;
}

function ActivityContent({
  item,
  grid,
  highlight,
}: {
  item: ActivityRecord;
  grid: boolean;
  highlight: ReturnType<typeof useSearchHighlight>;
}) {
  const image = previewSource(item);
  const text =
    grid &&
    item.kind === "clipboard" &&
    !item.path &&
    !image &&
    item.text != null
      ? (item.matchPreview || item.text).replace(/^(?:[ \t]*\r?\n)+/, "")
      : "";
  const hasText = Boolean(text.trim());
  const excerpt = !!item.matchPreview && item.matchPreview !== item.text;
  const short =
    hasText &&
    !excerpt &&
    !item.previewTruncated &&
    !/[\r\n\t]/.test(text) &&
    Array.from(text).length <= 18;

  return (
    <>
      {hasText ? (
        <span
          className={`activity-thumb text-thumbnail${short ? " short" : ""}`}
        >
          <span dir="auto">
            {highlight(text, !!item.matchPreview)}
            {item.previewTruncated && "…"}
          </span>
        </span>
      ) : (
        <span className="activity-thumb">
          {image ? (
            <img src={image} alt="" loading="lazy" decoding="async" />
          ) : (
            <Clipboard size={20} />
          )}
        </span>
      )}
      <span className="activity-copy">
        <strong>
          {highlight(item.title)}
          {item.pinned && <ArrowUpToLine size={12} />}
        </strong>
        <span>
          {highlight(
            hasText
              ? item.sourceAppName || "来源应用未知"
              : activitySummary(item),
          )}
        </span>
      </span>
    </>
  );
}

export function ActivityView({
  title = "全部记录",
  kind,
  favoritesOnly = false,
}: ActivityViewProps) {
  const [activities, setActivities] = useState<ActivityRecord[]>([]);
  const [busyMode, setBusyMode] = useState<CaptureMode | null>(null);
  const [status, setStatus] = useState("");
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [query, setQuery] = useState("");
  const viewKey = "layout-" + (kind ?? (favoritesOnly ? "favorites" : "all"));
  const [grid, setGrid] = useState(
    () =>
      (localStorage.getItem(viewKey) ??
        (kind === "capture" ? "grid" : "list")) === "grid",
  );
  const [filterOpen, setFilterOpen] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(
    null,
  );
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const showMenu = (id: string, x: number, y: number) =>
    setMenu({
      id,
      x: Math.max(4, Math.min(x, window.innerWidth - 180)),
      y: Math.max(4, Math.min(y, window.innerHeight - 250)),
    });
  useEffect(() => {
    const dismiss = (event: Event) => {
      if (
        !(
          event.target instanceof Element &&
          event.target.closest(".record-menu,.more-button")
        )
      )
        setMenu(null);
      if (
        !(
          event.target instanceof Element &&
          event.target.closest(".date-filter")
        )
      )
        setFilterOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('[role="dialog"]')) return;
      if (e.key === "Escape") {
        setMenu(null);
        setFilterOpen(false);
      }
      if (e.metaKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
      if (
        e.key === "ArrowDown" &&
        (e.target === search.current || e.target === document.body)
      ) {
        e.preventDefault();
        list.current
          ?.querySelector<HTMLButtonElement>(".activity-main")
          ?.focus();
      }
    };
    const hideMenu = () => setMenu(null);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("scroll", hideMenu, true);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", hideMenu);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("scroll", hideMenu, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", hideMenu);
    };
  }, []);
  const [timeRange, setTimeRange] = useState<TimeRange>("all");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => {
    const value = Number(localStorage.getItem("page-size"));
    return [20, 50, 100].includes(value) ? value : 20;
  });
  const [total, setTotal] = useState(0);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [previewItem, setPreviewItem] = useState<ActivityRecord | null>(null);
  const [clipboardPreview, setClipboardPreview] =
    useState<ClipboardPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const requestSequence = useRef(0);
  const previewRequestSequence = useRef(0);
  const dateRange = useMemo(
    () => buildDateRange(timeRange, customStart, customEnd),
    [customEnd, customStart, timeRange],
  );
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedQuery(query), 180);
    return () => window.clearTimeout(timeout);
  }, [query]);

  useEffect(() => {
    if (!status) {
      return;
    }
    const timeout = window.setTimeout(
      () => setStatus(""),
      permissionDenied ? 8_000 : 3_200,
    );
    return () => window.clearTimeout(timeout);
  }, [permissionDenied, status]);

  const loadActivities = useCallback(async () => {
    const requestId = ++requestSequence.current;
    if (dateRange.invalid) {
      setActivities([]);
      setTotal(0);
      setLoading(false);
      setStatus("开始日期不能晚于结束日期");
      return;
    }
    setLoading(true);
    try {
      const result = await listActivityPage({
        kind,
        favoriteOnly: favoritesOnly,
        query: debouncedQuery.trim() || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
        startAt: dateRange.startAt,
        endAt: dateRange.endAt,
      });
      if (requestId !== requestSequence.current) {
        return;
      }
      setTotal(result.total);
      if (result.items.length === 0 && page > 1) {
        if (result.total === 0) {
          setPage(1);
        } else {
          setPage((current) => Math.max(1, current - 1));
        }
        return;
      }
      setActivities(result.items);
    } catch (error) {
      if (requestId === requestSequence.current) {
        setStatus(`读取历史失败：${String(error)}`);
      }
    } finally {
      if (requestId === requestSequence.current) {
        setLoading(false);
      }
    }
  }, [
    debouncedQuery,
    dateRange.endAt,
    dateRange.invalid,
    dateRange.startAt,
    favoritesOnly,
    kind,
    page,
    pageSize,
  ]);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities]);

  useEffect(() => {
    setPage(1);
  }, [favoritesOnly, kind]);

  useEffect(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, [customEnd, customStart, debouncedQuery, favoritesOnly, kind, timeRange]);

  const refresh = () => {
    if (!document.hidden) void loadActivities();
  };
  useAppEvent("capture-completed", refresh);
  useAppEvent("clipboard-updated", refresh);
  useAppEvent<string>("capture-failed", (error) => {
    setBusyMode(null);
    setStatus("截图失败 · " + error);
  });
  useEffect(() => {
    if (!isTauri()) return;
    const refreshWhenVisible = refresh;
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);

    return () => {
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
    };
  }, [loadActivities]);

  const runCapture = async (mode: Exclude<CaptureMode, "window">) => {
    setBusyMode(mode);
    setPermissionDenied(false);
    setStatus("正在准备截图…");
    try {
      await startUnifiedCapture(mode);
      setStatus("单击选中窗口，或拖动框选区域…");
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

  const handleLongCapture = async () => {
    setBusyMode("long");
    setPermissionDenied(false);
    setStatus("请选择滚动区域，确认后向下滚动拼接…");
    try {
      await startUnifiedCapture("long");
    } catch (error) {
      const message = String(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus("需要屏幕录制权限。授权后请完全退出并重新打开柯基盒。");
        await showScreenCapturePermissionDialog();
      } else {
        setStatus(`长截图失败：${message}`);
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
      return true;
    } catch (error) {
      setStatus(`复制失败：${String(error)}`);
      return false;
    }
  };

  const closeClipboardPreview = useCallback(() => {
    previewRequestSequence.current += 1;
    setPreviewItem(null);
    setClipboardPreview(null);
    setPreviewLoading(false);
    setPreviewError("");
  }, []);

  const handleClipboardPreview = async (item: ActivityRecord) => {
    if (item.kind === "capture" && !item.path) {
      setStatus("截图正在处理，暂时无法预览");
      return;
    }
    const requestId = ++previewRequestSequence.current;
    setPreviewItem(item);
    setClipboardPreview(null);
    setPreviewError("");
    setPreviewLoading(true);
    try {
      const preview: ClipboardPreview =
        item.kind === "capture"
          ? {
              id: item.id,
              contentType: "image",
              text: null,
              imagePath: item.path,
              createdAt: item.createdAt,
              width: item.width,
              height: item.height,
              sourceAppName: item.sourceAppName,
            }
          : await getClipboardPreview(item.id);
      if (requestId !== previewRequestSequence.current) {
        return;
      }
      setClipboardPreview(preview);
    } catch (error) {
      if (requestId === previewRequestSequence.current) {
        setPreviewError(String(error));
      }
    } finally {
      if (requestId === previewRequestSequence.current) {
        setPreviewLoading(false);
      }
    }
  };

  useEffect(() => {
    if (
      previewItem &&
      !activities.some(
        (activity) =>
          activity.id === previewItem.id && activity.path === previewItem.path,
      )
    ) {
      closeClipboardPreview();
    }
  }, [activities, closeClipboardPreview, previewItem]);

  const handleOcr = async (item: ActivityRecord) => {
    setStatus("正在打开 OCR 结果…");
    try {
      await ocrRecognizeCapture({
        captureId: item.id,
        force: false,
        options: { mode: "raw" },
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
    if (!(await confirmAction("确认删除这条记录？", "删除记录"))) {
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

  const toggleSelectionMode = () => {
    setSelectionMode((current) => {
      if (current) {
        setSelectedIds(new Set());
      }
      return !current;
    });
  };

  const toggleActivitySelection = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleCurrentPageSelection = () => {
    setSelectedIds((current) => {
      const next = new Set(current);
      const allSelected = activities.every((item) => next.has(item.id));
      activities.forEach((item) => {
        if (allSelected) {
          next.delete(item.id);
        } else {
          next.add(item.id);
        }
      });
      return next;
    });
  };

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0 || batchDeleting) {
      return;
    }
    setBatchDeleting(true);
    try {
      if (
        !(await confirmAction(
          `确认删除选中的 ${selectedIds.size} 条记录？`,
          "批量删除记录",
        ))
      ) {
        return;
      }
      const deleted = await deleteActivities([...selectedIds]);
      setSelectedIds(new Set());
      setSelectionMode(false);
      setStatus(`已删除 ${deleted} 条记录`);
      await loadActivities();
    } catch (error) {
      setStatus(`批量删除失败：${String(error)}`);
    } finally {
      setBatchDeleting(false);
    }
  };

  const highlight = useSearchHighlight(debouncedQuery);
  const hasActiveFilters = query.trim() !== "" || timeRange !== "all";
  const allCurrentPageSelected =
    activities.length > 0 &&
    activities.every((item) => selectedIds.has(item.id));

  const selectTimeRange = (next: TimeRange) => {
    if (next === "custom" && (!customStart || !customEnd)) {
      const today = dateInputValue(new Date());
      setCustomStart(today);
      setCustomEnd(today);
    }
    setTimeRange(next);
    if (next !== "custom") setFilterOpen(false);
    setPage(1);
  };

  const clearFilters = () => {
    setQuery("");
    setTimeRange("all");
    setCustomStart("");
    setCustomEnd("");
    setPage(1);
  };

  return (
    <div className="page history-page">
      <header className="page-header">
        <div className="title-group">
          <h1>{title}</h1>
        </div>
        <div className="header-actions">
          <button
            className="secondary-button"
            disabled={busyMode !== null}
            onClick={() => void handleScreenshotOcr()}
          >
            <ScanText size={16} />
            截图 OCR
          </button>
          <button
            className="secondary-button"
            disabled={busyMode !== null}
            onClick={() => void handleLongCapture()}
          >
            <GalleryVerticalEnd size={16} />
            长截图
          </button>
          <button
            className="primary-button"
            disabled={busyMode !== null}
            onClick={() => void runCapture("region")}
          >
            <Crop size={16} />
            {busyMode ? "正在截图…" : "截图"}
          </button>
        </div>
      </header>

      <div className="filter-bar activity-filter-bar">
        <label className="search-field">
          <Search size={16} />
          <span className="sr-only">搜索活动</span>
          <input
            ref={search}
            type="search"
            placeholder="搜索标题、来源或文字"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
          />
          {!query && <kbd>⌘F</kbd>}
        </label>
        <div className="date-filter">
          <button
            className="icon-text-button"
            aria-label="时间筛选"
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen(!filterOpen)}
          >
            <CalendarDays size={15} />
            {timeRangeOptions.find((o) => o.value === timeRange)?.label}
          </button>
          {filterOpen && (
            <div className="time-filter-bar" aria-label="时间范围筛选">
              <span className="time-filter-label">
                <CalendarDays size={14} />
                时间
              </span>
              {timeRangeOptions.map((option) => (
                <button
                  key={option.value}
                  className={`filter-chip ${timeRange === option.value ? "active" : ""}`}
                  aria-pressed={timeRange === option.value}
                  onClick={() => selectTimeRange(option.value)}
                >
                  {option.label}
                </button>
              ))}
              {timeRange === "custom" && (
                <div className="custom-date-range">
                  <input
                    type="date"
                    aria-label="开始日期"
                    value={customStart}
                    onChange={(event) => {
                      setCustomStart(event.target.value);
                      setPage(1);
                    }}
                  />
                  <span>至</span>
                  <input
                    type="date"
                    aria-label="结束日期"
                    value={customEnd}
                    onChange={(event) => {
                      setCustomEnd(event.target.value);
                      setPage(1);
                    }}
                  />
                </div>
              )}
              {timeRange === "custom" && (
                <button
                  className="filter-chip"
                  onClick={() => setFilterOpen(false)}
                >
                  完成
                </button>
              )}
            </div>
          )}
        </div>
        {hasActiveFilters && (
          <button
            className="filter-chip"
            onClick={clearFilters}
            aria-label="清除筛选"
          >
            <X size={14} />
          </button>
        )}
        <div className="layout-switch">
          {(
            [
              [false, List, "列表视图"],
              [true, LayoutGrid, "网格视图"],
            ] as const
          ).map(([value, Icon, label]) => (
            <button
              key={label}
              aria-label={label}
              title={label}
              aria-pressed={value === grid}
              onClick={() => {
                setGrid(value);
                localStorage.setItem(viewKey, value ? "grid" : "list");
              }}
            >
              <Icon size={16} />
            </button>
          ))}
        </div>
      </div>

      <section className="activity-section" aria-label="历史记录">
        <div className="section-heading">
          <span>
            共 {total} 条{loading && " · 正在更新"}
          </span>
          <div className="section-heading-meta">
            {activities.length > 0 && (
              <button
                type="button"
                className="icon-text-button"
                onClick={toggleSelectionMode}
              >
                {selectionMode ? <X size={15} /> : <ListChecks size={15} />}
                {selectionMode ? "退出多选" : "批量选择"}
              </button>
            )}
          </div>
        </div>
        {selectionMode && activities.length > 0 && (
          <div className="batch-toolbar">
            <label className="batch-select-all">
              <input
                type="checkbox"
                checked={allCurrentPageSelected}
                onChange={toggleCurrentPageSelection}
              />
              全选本页
              <span>已选 {selectedIds.size} 条</span>
            </label>
            <button
              type="button"
              className="danger-button"
              disabled={selectedIds.size === 0 || batchDeleting}
              onClick={() => void handleBatchDelete()}
            >
              <Trash2 size={15} />
              {batchDeleting ? "正在删除…" : "删除选中"}
            </button>
          </div>
        )}
        {loading && activities.length === 0 ? (
          <div className="empty-state compact" aria-live="polite">
            <h2>正在读取历史</h2>
            <p>请稍候。</p>
          </div>
        ) : activities.length === 0 ? (
          <div className="empty-state compact">
            <div className="empty-illustration">
              <Crop size={28} />
              <Clipboard size={16} />
            </div>
            <h2>
              {hasActiveFilters ? "没有符合条件的记录" : "还没有活动记录"}
            </h2>
            <p>
              {hasActiveFilters
                ? "调整搜索关键词、类型或时间范围后再试。"
                : "从一次截图开始。之后的 OCR、翻译和剪贴板内容都会按时间归档。"}
            </p>
            <div className="empty-actions">
              {hasActiveFilters ? (
                <button className="secondary-button" onClick={clearFilters}>
                  <X size={16} />
                  清除筛选
                </button>
              ) : (
                <button
                  className="primary-button"
                  disabled={busyMode !== null}
                  onClick={() => void runCapture("region")}
                >
                  <Crop size={16} />
                  {busyMode ? "正在截图…" : "开始截图"}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div ref={list} className={"activity-list" + (grid ? " grid" : "")}>
              {activities.map((item, i) => (
                <Fragment key={item.id}>
                  {(i === 0 ||
                    dayGroup(item) !== dayGroup(activities[i - 1])) && (
                    <h3 className="day-group">{dayGroup(item)}</h3>
                  )}
                  <article
                    onContextMenu={(e) => {
                      if (selectionMode) return;
                      e.preventDefault();
                      showMenu(item.id, e.clientX, e.clientY);
                    }}
                    className={`activity-item ${
                      selectedIds.has(item.id) ? "selected" : ""
                    }`}
                  >
                    {selectionMode && (
                      <label className="activity-select">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(item.id)}
                          onChange={() => toggleActivitySelection(item.id)}
                          aria-label={`选择${item.title}`}
                        />
                      </label>
                    )}
                    <button
                      className="activity-main"
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                          e.preventDefault();
                          list.current
                            ?.querySelectorAll<HTMLButtonElement>(
                              ".activity-main",
                            )
                            [i + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
                        } else if (e.key === " " && !selectionMode) {
                          e.preventDefault();
                          void handleClipboardPreview(item);
                        } else if (e.metaKey && e.key.toLowerCase() === "c") {
                          e.preventDefault();
                          void handleCopy(item);
                        }
                      }}
                      onClick={() => {
                        if (selectionMode) {
                          toggleActivitySelection(item.id);
                        } else if (item.kind === "capture") {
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
                      <ActivityContent
                        item={item}
                        grid={grid}
                        highlight={highlight}
                      />
                      <time>{formatTime(item.createdAt)}</time>
                    </button>
                    {!selectionMode && (
                      <div className="activity-actions">
                        <button
                          aria-label={
                            item.kind === "capture"
                              ? "预览截图"
                              : "预览剪贴板内容"
                          }
                          title="预览 · 空格"
                          onClick={() => void handleClipboardPreview(item)}
                        >
                          <Eye size={15} />
                        </button>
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
                          className="more-button"
                          aria-label="更多操作"
                          title="更多操作"
                          aria-expanded={menu?.id === item.id}
                          onClick={(e) => {
                            const rect =
                              e.currentTarget.getBoundingClientRect();
                            if (menu?.id === item.id) setMenu(null);
                            else
                              showMenu(
                                item.id,
                                rect.right - 170,
                                rect.bottom + 4,
                              );
                          }}
                        >
                          <Ellipsis size={17} />
                        </button>
                      </div>
                    )}
                    {!selectionMode && menu?.id === item.id && (
                      <div
                        className="record-menu"
                        style={{ left: menu.x, top: menu.y }}
                        onClick={() => setMenu(null)}
                      >
                        <button onClick={() => void handleCopy(item)}>
                          <Copy size={15} />
                          复制
                        </button>
                        {item.kind === "capture" && (
                          <>
                            <button
                              onClick={() => void openCaptureEditor(item.id)}
                            >
                              <Pencil size={15} />
                              标注截图
                            </button>
                            <button onClick={() => void handleOcr(item)}>
                              <ScanText size={15} />
                              识别截图文字
                            </button>
                            <button
                              onClick={() => void handlePinToDesktop(item.id)}
                            >
                              <Pin size={15} />
                              固定到桌面
                            </button>
                          </>
                        )}
                        <button onClick={() => void handlePin(item)}>
                          <ArrowUpToLine size={15} />
                          {item.pinned ? "取消置顶记录" : "置顶记录"}
                        </button>
                        <button
                          className="remove-record"
                          onClick={() => void handleDelete(item)}
                        >
                          <Trash2 size={15} />
                          删除记录
                        </button>
                      </div>
                    )}
                  </article>
                </Fragment>
              ))}
            </div>
            <nav className="activity-pagination" aria-label="历史记录分页">
              <span>
                第 {page} / {totalPages} 页
              </span>
              <div>
                <label>
                  每页
                  <span className="page-size-select">
                    <select
                      className="icon-text-button"
                      aria-label="每页记录数"
                      value={pageSize}
                      onChange={(event) => {
                        localStorage.setItem("page-size", event.target.value);
                        setPageSize(Number(event.target.value));
                        setPage(1);
                      }}
                    >
                      <option value={20}>20 条</option>
                      <option value={50}>50 条</option>
                      <option value={100}>100 条</option>
                    </select>
                    <ChevronDown size={14} aria-hidden="true" />
                  </span>
                </label>
                <button
                  className="icon-text-button"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  <ChevronLeft size={15} />
                  上一页
                </button>
                <button
                  className="icon-text-button"
                  disabled={page >= totalPages}
                  onClick={() =>
                    setPage((current) => Math.min(totalPages, current + 1))
                  }
                >
                  下一页
                  <ChevronRight size={15} />
                </button>
              </div>
            </nav>
          </>
        )}
      </section>

      {status && shouldShowStatusToast(status, permissionDenied) && (
        <Toast
          message={status}
          tone={statusTone(status)}
          onClose={() => setStatus("")}
          action={
            permissionDenied ? (
              <button
                className="app-toast-action"
                onClick={() => {
                  void requestScreenCapturePermission();
                  void openScreenCaptureSettings();
                }}
              >
                打开屏幕录制设置
              </button>
            ) : undefined
          }
        />
      )}
      {previewItem && (
        <ClipboardPreviewDialog
          item={previewItem}
          preview={clipboardPreview}
          loading={previewLoading}
          error={previewError}
          onClose={closeClipboardPreview}
          onCopy={() => handleCopy(previewItem)}
        />
      )}
    </div>
  );
}
