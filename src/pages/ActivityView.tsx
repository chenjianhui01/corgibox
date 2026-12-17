import { useHistoryPage } from "../lib/useHistoryPage";
import { Select, FailureNotice } from "../components/Controls";
import { useSearchHighlight } from "../components/SearchHighlight";
import {
  ArrowUpToLine,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Crop,
  Eye,
  GalleryVerticalEnd,
  Heart,
  History,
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
import type {
  ActivityRecord,
  ActivityQuery,
  CaptureMode,
  ClipboardPreview,
} from "../types";

interface ActivityViewProps {
  title?: string;
  kind?: "capture" | "clipboard";
  favoritesOnly?: boolean;
  onBrowseAll?: () => void;
}

const emptyStates = {
  all: {
    icon: Crop,
    title: "还没有活动记录",
    description: "截图和剪贴板内容会自动保存在这里。",
  },
  capture: {
    icon: Crop,
    title: "还没有截图",
    description: "开始截图后，可在这里查看和管理截图。",
  },
  clipboard: {
    icon: Clipboard,
    title: "还没有剪贴板记录",
    description: "复制文本或图片后，内容会显示在这里。",
  },
  favorites: {
    icon: Heart,
    title: "还没有收藏",
    description: "点击记录上的爱心图标，将常用内容收藏到这里。",
  },
  filtered: {
    icon: Search,
    title: "没有符合条件的记录",
    description: "请调整搜索关键词或筛选条件。",
  },
};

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
  onBrowseAll,
}: ActivityViewProps) {
  const [source, setSource] = useState("");
  const [contentType, setContentType] =
    useState<ActivityQuery["contentType"]>();
  const [composing, setComposing] = useState(false);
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
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [previewItem, setPreviewItem] = useState<ActivityRecord | null>(null);
  const [clipboardPreview, setClipboardPreview] =
    useState<ClipboardPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const previewRequestSequence = useRef(0);
  const dateRange = useMemo(
    () => buildDateRange(timeRange, customStart, customEnd),
    [customEnd, customStart, timeRange],
  );
  const params = useMemo<ActivityQuery>(
    () => ({
      kind,
      favoriteOnly: favoritesOnly,
      contentType,
      sourceApp: source ? source.slice(1) : undefined,
      query: debouncedQuery.trim() || undefined,
      limit: pageSize,
      offset: (page - 1) * pageSize,
      startAt: dateRange.startAt,
      endAt: dateRange.endAt,
    }),
    [
      kind,
      favoritesOnly,
      source,
      contentType,
      debouncedQuery,
      pageSize,
      page,
      dateRange,
    ],
  );
  const {
    activities,
    total,
    loading,
    loadError,
    loadActivities,
    sources,
    sourceError,
    loadSources,
  } = useHistoryPage(params, dateRange.invalid, setPage);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    if (source && !sources.includes(source.slice(1))) {
      setSource("");
      setPage(1);
    }
  }, [source, sources]);

  useEffect(() => {
    if (composing || query === debouncedQuery) return;
    const timeout = window.setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 180);
    return () => window.clearTimeout(timeout);
  }, [query, composing, debouncedQuery]);

  useEffect(() => {
    if (!status) {
      return;
    }
    const timeout = window.setTimeout(
      () => {
        setStatus("");
        setPermissionDenied(false);
      },
      permissionDenied ? 8_000 : 3_200,
    );
    return () => window.clearTimeout(timeout);
  }, [permissionDenied, status]);

  useEffect(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, [
    customEnd,
    customStart,
    debouncedQuery,
    favoritesOnly,
    kind,
    timeRange,
    source,
    contentType,
  ]);

  useAppEvent<string>("capture-failed", (error) => {
    setBusyMode(null);
    setStatus("截图失败 · " + error);
  });
  const editCapture = (id: string) =>
    openCaptureEditor(id).catch((e) =>
      setStatus("打开编辑器失败：" + String(e)),
    );
  const openPermissions = async () => {
    try {
      if (!(await requestScreenCapturePermission()))
        await openScreenCaptureSettings();
    } catch (e) {
      setStatus("打开录屏权限设置失败：" + String(e));
    }
  };
  const runCapture = async (mode: Exclude<CaptureMode, "window">) => {
    setBusyMode(mode);
    setPermissionDenied(false);
    setStatus("");
    try {
      await startUnifiedCapture(mode);
      setStatus("");
    } catch (error) {
      const message = String(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus("需要屏幕录制权限。授权后请完全退出并重新打开柯基盒。");
        await showScreenCapturePermissionDialog().catch((e) =>
          setStatus("权限提示失败：" + String(e)),
        );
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
    setStatus("");
    try {
      await startUnifiedCapture("long");
    } catch (error) {
      const message = String(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus("需要屏幕录制权限。授权后请完全退出并重新打开柯基盒。");
        await showScreenCapturePermissionDialog().catch((e) =>
          setStatus("权限提示失败：" + String(e)),
        );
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
      await loadActivities([item.id]);
    } catch (error) {
      setStatus(`收藏失败：${String(error)}`);
    }
  };

  const handlePin = async (item: ActivityRecord) => {
    try {
      await toggleActivityPinned(item.id);
      await loadActivities([item.id]);
    } catch (error) {
      setStatus(`置顶失败：${String(error)}`);
    }
  };

  const handlePinToDesktop = async (id: string) => {
    try {
      await pinCapture(id);
      setStatus("");
    } catch (error) {
      setStatus(`固定到桌面失败：${String(error)}`);
    }
  };

  const handleCopy = async (item: ActivityRecord) => {
    try {
      await copyActivity(item.id);
      setStatus("");
    } catch (error) {
      setStatus(`复制失败：${String(error)}`);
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
      if (previewItem) {
        previewRequestSequence.current++;
        setPreviewItem(item);
        setClipboardPreview(null);
        setPreviewLoading(false);
        setPreviewError("截图正在处理，请稍后重试");
      } else setStatus("截图正在处理，暂时无法预览");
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
    setStatus("");
    try {
      await ocrRecognizeCapture({
        captureId: item.id,
        force: false,
        options: { mode: "raw" },
      });
      setStatus("");
    } catch (error) {
      setStatus(`OCR 失败：${String(error)}`);
    }
  };

  const handleScreenshotOcr = async () => {
    setStatus("");
    try {
      await startScreenshotOcr();
    } catch (error) {
      setStatus(`截图 OCR 失败：${String(error)}`);
    }
  };

  const handleDelete = async (item: ActivityRecord) => {
    try {
      if (!(await confirmAction("确认删除这条记录？", "删除记录"))) return;
      await deleteActivity(item.id);
      void loadSources();
      setStatus("");
      await loadActivities([item.id]);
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
      await deleteActivities([...selectedIds]);
      void loadSources();
      setSelectedIds(new Set());
      setSelectionMode(false);
      setStatus("");
      await loadActivities([...selectedIds]);
    } catch (error) {
      setStatus(`批量删除失败：${String(error)}`);
    } finally {
      setBatchDeleting(false);
    }
  };

  const highlight = useSearchHighlight(debouncedQuery);
  const hasActiveFilters =
    query.trim() !== "" || timeRange !== "all" || !!source || !!contentType;
  const empty =
    emptyStates[
      hasActiveFilters
        ? "filtered"
        : favoritesOnly
          ? "favorites"
          : (kind ?? "all")
    ];
  const previewIndex = activities.findIndex(
    (row) => row.id === previewItem?.id,
  );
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
    setContentType(undefined);
    setSource("");
    setQuery("");
    setDebouncedQuery("");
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
            placeholder="搜索历史"
            title="搜索标题、来源或文字"
            value={query}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(event) => setQuery(event.target.value)}
          />
          {!query && <kbd>⌘F</kbd>}
        </label>
        <Select
          className="icon-text-button"
          aria-label="内容类型"
          value={contentType ?? ""}
          onChange={(e) => {
            setContentType(
              (e.target.value || undefined) as ActivityQuery["contentType"],
            );
            setPage(1);
          }}
        >
          <option value="">全部类型</option>
          {kind !== "capture" && (
            <>
              <option value="text">文本</option>
              <option value="image">图片</option>
            </>
          )}
          {kind !== "clipboard" && (
            <>
              {!kind && <option value="capture">全部截图</option>}
              <option value="long">长图</option>
              <option value="ocr">已识别文字</option>
            </>
          )}
        </Select>
        <Select
          className="icon-text-button"
          aria-label="来源应用"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setPage(1);
          }}
        >
          <option value="">全部来源</option>
          {sources.map((name) => (
            <option key={name} value={"@" + name}>
              {name || "未知来源"}
            </option>
          ))}
        </Select>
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
        {sourceError && (
          <FailureNotice
            message={sourceError}
            retry={() => void loadSources()}
          />
        )}
        {loadError ? (
          <FailureNotice
            message={loadError}
            retry={dateRange.invalid ? undefined : () => void loadActivities()}
          />
        ) : loading && activities.length === 0 ? (
          <div className="empty-state compact" aria-live="polite">
            <h2>正在读取历史</h2>
            <p>请稍候。</p>
          </div>
        ) : activities.length === 0 ? (
          <div className="empty-state compact">
            <div className="empty-illustration" aria-hidden="true">
              <empty.icon size={30} />
              {empty === emptyStates.all && <Clipboard size={16} />}
            </div>
            <h2>{empty.title}</h2>
            <p>{empty.description}</p>
            {hasActiveFilters ? (
              <button className="secondary-button" onClick={clearFilters}>
                <X size={14} />
                清除筛选
              </button>
            ) : favoritesOnly ? (
              onBrowseAll && (
                <button className="primary-button" onClick={onBrowseAll}>
                  <History size={16} />
                  浏览全部记录
                </button>
              )
            ) : (
              kind !== "clipboard" && (
                <button
                  className="primary-button"
                  disabled={busyMode !== null}
                  onClick={() => void runCapture("region")}
                >
                  <Crop size={16} />
                  {busyMode ? "正在截图…" : "开始截图"}
                </button>
              )
            )}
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
                          void editCapture(item.id);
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
                            <button onClick={() => void editCapture(item.id)}>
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
                  <Select
                    wrapperClass="page-size-select"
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
                  </Select>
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

      {status && !previewItem && (
        <Toast
          message={status}
          tone="error"
          onClose={() => {
            setStatus("");
            setPermissionDenied(false);
          }}
          action={
            permissionDenied ? (
              <button
                className="app-toast-action"
                onClick={() => {
                  void openPermissions();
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
          key={previewItem.id}
          index={previewIndex}
          total={activities.length}
          onRetry={() => void handleClipboardPreview(previewItem)}
          onStep={(delta) => {
            const next = activities[previewIndex + delta];
            if (next) void handleClipboardPreview(next);
          }}
          item={previewItem}
          preview={clipboardPreview}
          loading={previewLoading}
          error={previewError}
          onClose={closeClipboardPreview}
          onCopy={() => copyActivity(previewItem.id)}
        />
      )}
    </div>
  );
}
