import { GifThumbnail } from "../components/GifThumbnail";
import { formatGifSize } from "../lib/gif";
import { errorText, t, locale } from "../lib/i18n";
import { Pagination, usePageSize } from "../components/Pagination";
import { useHistoryPage } from "../lib/useHistoryPage";
import { Select, FailureNotice } from "../components/Controls";
import { useSearchHighlight } from "../components/SearchHighlight";
import {
  ArrowUpToLine,
  CalendarDays,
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
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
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

export type HistoryPosition = {
  query: string;
  source: string;
  contentType?: ActivityQuery["contentType"];
  timeRange: TimeRange;
  customStart: string;
  customEnd: string;
  page: number;
  scroll: number;
  focused?: string;
  collapsed: string[];
};
interface ActivityViewProps {
  positions?: Map<string, HistoryPosition>;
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

export function recordTitle(item: ActivityRecord) {
  if (item.kind !== "capture")
    return ["剪贴板图片", "剪贴板文本"].includes(item.title)
      ? t(item.title)
      : item.title;
  if (item.mode === "gif") return t("GIF 录制");
  const part = /^长截图（(\d+)\/(\d+)）$/.exec(item.title);
  if (part) return t("长截图（{0}/{1}）", part[1], part[2]);
  return ["截图", "全屏截图", "窗口截图", "长截图", "重复上次区域"].includes(
    item.title,
  )
    ? t(item.title)
    : item.title;
}

function dayGroup(item: ActivityRecord) {
  if (item.pinned) return t("置顶");
  const date = new Date(item.createdAt);
  const today = new Date();
  if (dateInputValue(date) === dateInputValue(today)) return t("今天");
  today.setDate(today.getDate() - 1);
  if (dateInputValue(date) === dateInputValue(today)) return t("昨天");
  const monday = new Date();
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return date >= monday ? t("本周") : t("更早");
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
  return new Date(value).toLocaleString(locale(), {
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
  if (item.mode === "gif") return "";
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
  if (item.gif)
    return `${item.width} × ${item.height} · ${(item.gif.duration / 1000).toFixed(1)}s · ${formatGifSize(item.gif.bytes)}`;
  if (item.kind === "capture" && item.path === null) {
    return t("标注待渲染，打开编辑器并保存后可复制或识别");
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
      ) : item.mode === "gif" ? (
        <GifThumbnail grid={grid} item={item} poster={image} />
      ) : (
        <span className="activity-thumb">
          {image ? (
            <img
              src={image}
              className={
                grid &&
                item.width &&
                item.height &&
                item.height > 2 * item.width
                  ? "long-thumbnail"
                  : undefined
              }
              alt=""
              loading="lazy"
              decoding="async"
            />
          ) : (
            <Clipboard size={20} />
          )}
        </span>
      )}
      <span className="activity-copy">
        <strong>
          {hasText ? t("剪贴板文本") : highlight(recordTitle(item))}
          {item.pinned && <ArrowUpToLine size={12} />}
        </strong>
        <span>
          {highlight(
            hasText
              ? item.sourceAppName || t("来源应用未知")
              : activitySummary(item),
          )}
        </span>
      </span>
    </>
  );
}

export function ActivityView({
  title = t("全部记录"),
  kind,
  favoritesOnly = false,
  onBrowseAll,
  positions,
}: ActivityViewProps) {
  const section = kind ?? (favoritesOnly ? "favorites" : "all");
  const remembered = useRef(positions?.get(section)).current;
  const [collapsed, setCollapsed] = useState(
    () => new Set(remembered?.collapsed),
  );
  const groupDates = localStorage.getItem("history-groups") !== "off";
  const focusId = useRef(remembered?.focused);
  const [bulk, setBulk] = useState(false);
  const [density, setDensity] = useState(
    () => localStorage.getItem("grid-density") || "regular",
  );
  const [copied, setCopied] = useState("");
  const pendingStep = useRef<"first" | "last" | null>(null);
  useEffect(() => {
    if (copied) {
      const t = setTimeout(() => setCopied(""), 1450);
      return () => clearTimeout(t);
    }
  }, [copied]);
  const [source, setSource] = useState(remembered?.source ?? "");
  const [contentType, setContentType] = useState<ActivityQuery["contentType"]>(
    remembered?.contentType,
  );
  const [composing, setComposing] = useState(false);
  const [busyMode, setBusyMode] = useState<CaptureMode | null>(null);
  const [status, setStatus] = useState("");
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [query, setQuery] = useState(remembered?.query ?? "");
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
      y: Math.max(4, Math.min(y, window.innerHeight - 310)),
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
  const [timeRange, setTimeRange] = useState<TimeRange>(
    remembered?.timeRange ?? "all",
  );
  const [customStart, setCustomStart] = useState(remembered?.customStart ?? "");
  const [customEnd, setCustomEnd] = useState(remembered?.customEnd ?? "");
  const [page, setPage] = useState(remembered?.page ?? 1);
  const [pageSize, setPageSize] = usePageSize("page-size", 20);
  const [debouncedQuery, setDebouncedQuery] = useState(remembered?.query ?? "");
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
    counting,
    loadedQuery,
    loading,
    loadError,
    loadActivities,
    sources,
    sourcesReady,
    sourceError,
    loadSources,
  } = useHistoryPage(params, dateRange.invalid, setPage);
  // The session map lives in App. Search text never goes into persistent storage.
  const snapshot = useRef<HistoryPosition | null>(null);
  snapshot.current = {
    source,
    contentType,
    timeRange,
    customStart,
    customEnd,
    query,
    page: query === debouncedQuery ? page : 1,
    scroll: 0,
    collapsed: [...collapsed],
  };
  const restored = useRef(false);
  useLayoutEffect(() => {
    const scroll = document.querySelector<HTMLElement>(".content");
    return () => {
      if (snapshot.current)
        positions?.set(section, {
          ...snapshot.current,
          scroll: scroll?.scrollTop ?? 0,
          focused: focusId.current,
        });
    };
  }, [section, positions]);
  useLayoutEffect(() => {
    if (restored.current || loading || !activities.length || !remembered)
      return;
    restored.current = true;
    const content = list.current?.closest<HTMLElement>(".content");
    if (content) content.scrollTop = remembered.scroll;
    if (remembered.focused && document.activeElement !== search.current)
      Array.from(
        list.current?.querySelectorAll<HTMLButtonElement>(".activity-main") ??
          [],
      )
        .find((b) => b.dataset.record === remembered.focused)
        ?.focus({ preventScroll: true });
  }, [loading, activities, remembered]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    if (sourcesReady && source && !sources.includes(source.slice(1))) {
      setSource("");
      setPage(1);
    }
  }, [source, sources, sourcesReady]);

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

  useAppEvent<string[]>("history-deleted", (ids) => {
    if (previewItem && ids.includes(previewItem.id)) closeClipboardPreview();
    setSelectedIds(
      (prev) => new Set([...prev].filter((id) => !ids.includes(id))),
    );
  });
  useAppEvent<string>("capture-failed", (error) => {
    setBusyMode(null);
    setStatus(t("截图失败 · ") + errorText(error));
  });
  const gifCommand = async (item: ActivityRecord, action: string) => {
    try {
      if (action === "save") {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const file = await save({
          defaultPath: item.id + ".gif",
          filters: [{ name: "GIF", extensions: ["gif"] }],
        });
        if (!file) return;
        await invoke("save_capture_copy_from_file", {
          sourcePath: item.path,
          path: file,
        });
        setStatus(t("GIF 已保存"));
      } else {
        await invoke("gif_file_action", { id: item.id, action });
        if (action === "copy") setStatus(t("已复制文件"));
      }
    } catch (e) {
      setStatus(errorText(e));
    }
  };
  const editCapture = (id: string) =>
    openCaptureEditor(id).catch((e) =>
      setStatus(t("打开编辑器失败：") + errorText(e)),
    );
  const openPermissions = async () => {
    try {
      if (!(await requestScreenCapturePermission()))
        await openScreenCaptureSettings();
    } catch (e) {
      setStatus(t("打开录屏权限设置失败：") + errorText(e));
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
      const message = errorText(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus(t("需要屏幕录制权限。授权后请完全退出并重新打开柯基盒。"));
        await showScreenCapturePermissionDialog().catch((e) =>
          setStatus(t("权限提示失败：") + errorText(e)),
        );
      } else {
        setStatus(t("截图失败：{0}", message));
      }
    } finally {
      setBusyMode(null);
    }
  };

  const handleLongCapture = async (mode: "long" | "gif" = "long") => {
    setBusyMode(mode);
    setPermissionDenied(false);
    setStatus("");
    try {
      await startUnifiedCapture(mode);
    } catch (error) {
      const message = errorText(error);
      if (message.includes("SCREEN_CAPTURE_DENIED")) {
        setPermissionDenied(true);
        setStatus(t("需要屏幕录制权限。授权后请完全退出并重新打开柯基盒。"));
        await showScreenCapturePermissionDialog().catch((e) =>
          setStatus(t("权限提示失败：") + errorText(e)),
        );
      } else {
        setStatus(
          t(mode === "long" ? "长截图失败：{0}" : "GIF 录制失败：{0}", message),
        );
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
      setStatus(t("收藏失败：{0}", errorText(error)));
    }
  };

  const handlePin = async (item: ActivityRecord) => {
    try {
      await toggleActivityPinned(item.id);
      await loadActivities([item.id]);
    } catch (error) {
      setStatus(t("置顶失败：{0}", errorText(error)));
    }
  };

  const handlePinToDesktop = async (id: string) => {
    try {
      await pinCapture(id);
      setStatus("");
    } catch (error) {
      setStatus(t("固定到桌面失败：{0}", errorText(error)));
    }
  };

  const handleCopy = async (item: ActivityRecord) => {
    try {
      await copyActivity(item.id);
      setCopied(item.id);
      setStatus("");
    } catch (error) {
      setStatus(t("复制失败：{0}", errorText(error)));
    }
  };

  const closeClipboardPreview = useCallback(() => {
    pendingStep.current = null;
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
        setPreviewError(t("截图正在处理，请稍后重试"));
      } else setStatus(t("截图正在处理，暂时无法预览"));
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
          : debouncedQuery.trim()
            ? await getClipboardPreview(item.id, 0, debouncedQuery.trim())
            : await getClipboardPreview(item.id);
      if (requestId !== previewRequestSequence.current) {
        return;
      }
      setClipboardPreview(preview);
    } catch (error) {
      if (requestId === previewRequestSequence.current) {
        setPreviewError(errorText(error));
      }
    } finally {
      if (requestId === previewRequestSequence.current) {
        setPreviewLoading(false);
      }
    }
  };

  useEffect(() => {
    if (pendingStep.current) {
      if (loadError) {
        pendingStep.current = null;
        closeClipboardPreview();
        return;
      }
      if (loadedQuery !== params) return;
      const next =
        activities[pendingStep.current === "first" ? 0 : activities.length - 1];
      pendingStep.current = null;
      if (next) {
        void handleClipboardPreview(next);
        return;
      }
    }
    if (
      previewItem &&
      !activities.some(
        (activity) =>
          activity.id === previewItem.id && activity.path === previewItem.path,
      )
    ) {
      closeClipboardPreview();
    }
  }, [
    activities,
    closeClipboardPreview,
    previewItem,
    params,
    loadedQuery,
    loadError,
  ]);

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
      setStatus(t("OCR 失败：{0}", errorText(error)));
    }
  };

  const handleScreenshotOcr = async () => {
    setStatus("");
    try {
      await startScreenshotOcr();
    } catch (error) {
      setStatus(t("截图 OCR 失败：{0}", errorText(error)));
    }
  };

  const reportDelete = (
    report: { deleted: number; pending: number },
    count: number,
  ) => {
    if (!report) return;
    setStatus(
      t("已删除 ") +
        report.deleted +
        t(" 条记录") +
        (report.deleted < count ? t("，其余记录已不存在") : "") +
        (report.pending
          ? t("，有 ") +
            report.pending +
            t(" 个文件待清理，可在历史与存储中重试")
          : ""),
    );
  };
  const handleDelete = async (item: ActivityRecord) => {
    try {
      if (!(await confirmAction(t("确认删除这条记录？"), t("删除记录"))))
        return;
      const report = await deleteActivity(item.id);
      if (report?.cancelled) return;
      reportDelete(report, 1);
      void loadSources();
      await loadActivities([item.id]);
    } catch (error) {
      setStatus(t("删除失败：{0}", errorText(error)));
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

  const batch = async (value: boolean | "export") => {
    if (bulk || batchDeleting || !selectedIds.size) return;
    const ids = [...selectedIds];
    setBulk(true);
    try {
      if (value === "export") {
        const n = await invoke<number | null>("export_records", { ids });
        if (n !== null)
          setStatus(
            n === ids.length
              ? t("已导出 {0} 条记录", n)
              : t(
                  "已导出 {0} 条，{1} 条失败，请检查文件或标注状态",
                  n,
                  ids.length - n,
                ),
          );
      } else {
        const n = await invoke<number>("favorite_records", { ids, value });
        setStatus(t("已更新 {0} 条记录", n));
        setSelectedIds(new Set());
        setSelectionMode(false);
        await loadActivities(ids);
      }
    } catch (e) {
      setStatus(t("批量操作失败：{0}", errorText(e)));
    } finally {
      setBulk(false);
    }
  };
  const handleBatchDelete = async () => {
    if (selectedIds.size === 0 || batchDeleting || bulk) {
      return;
    }
    setBatchDeleting(true);
    try {
      if (
        !(await confirmAction(
          t("确认删除选中的 {0} 条记录？", selectedIds.size),
          t("批量删除记录"),
        ))
      ) {
        return;
      }
      const report = await deleteActivities([...selectedIds]);
      if (report?.cancelled) return;
      reportDelete(report, selectedIds.size);
      void loadSources();
      setSelectedIds(new Set());
      setSelectionMode(false);
      await loadActivities([...selectedIds]);
    } catch (error) {
      setStatus(t("批量删除失败：{0}", errorText(error)));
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
            {t("截图 OCR")}
          </button>
          <button
            className="secondary-button"
            disabled={busyMode !== null}
            onClick={() => void handleLongCapture()}
          >
            <GalleryVerticalEnd size={16} />
            {t("长截图")}
          </button>
          <button
            className="secondary-button"
            title={t("GIF 录制")}
            aria-label={t("GIF 录制")}
            disabled={busyMode !== null}
            onClick={() => void handleLongCapture("gif")}
          >
            GIF
          </button>
          <button
            className="primary-button"
            disabled={busyMode !== null}
            onClick={() => void runCapture("region")}
          >
            <Crop size={16} />
            {busyMode ? t("正在截图…") : t("截图")}
          </button>
        </div>
      </header>

      <div className="filter-bar activity-filter-bar">
        <label className="search-field">
          <Search size={16} />
          <span className="sr-only">{t("搜索活动")}</span>
          <input
            ref={search}
            type="search"
            placeholder={t("搜索历史")}
            title={t("搜索标题、来源或文字")}
            value={query}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(event) => setQuery(event.target.value)}
          />
          {!query && <kbd>⌘F</kbd>}
        </label>
        <Select
          className="icon-text-button"
          aria-label={t("内容类型")}
          value={contentType ?? ""}
          onChange={(e) => {
            setContentType(
              (e.target.value || undefined) as ActivityQuery["contentType"],
            );
            setPage(1);
          }}
        >
          <option value="">{t("全部类型")}</option>
          {kind !== "capture" && (
            <>
              <option value="text">{t("文本")}</option>
              <option value="image">{t("图片")}</option>
            </>
          )}
          {kind !== "clipboard" && (
            <>
              {!kind && <option value="capture">{t("全部截图")}</option>}
              <option value="gif">GIF</option>
              <option value="long">{t("长图")}</option>
              <option value="ocr">{t("已识别文字")}</option>
            </>
          )}
        </Select>
        <Select
          className="icon-text-button"
          aria-label={t("来源应用")}
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t("全部来源")}</option>
          {sources.map((name) => (
            <option key={name} value={"@" + name}>
              {name || t("未知来源")}
            </option>
          ))}
        </Select>
        <div className="date-filter">
          <button
            className="icon-text-button"
            aria-label={t("时间筛选")}
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen(!filterOpen)}
          >
            <CalendarDays size={15} />
            {t(
              timeRangeOptions.find((o) => o.value === timeRange)?.label ?? "",
            )}
          </button>
          {filterOpen && (
            <div className="time-filter-bar" aria-label={t("时间范围筛选")}>
              <span className="time-filter-label">
                <CalendarDays size={14} />
                {t("时间")}
              </span>
              {timeRangeOptions.map((option) => (
                <button
                  key={option.value}
                  className={`filter-chip ${timeRange === option.value ? "active" : ""}`}
                  aria-pressed={timeRange === option.value}
                  onClick={() => selectTimeRange(option.value)}
                >
                  {t(option.label)}
                </button>
              ))}
              {timeRange === "custom" && (
                <div className="custom-date-range">
                  <input
                    type="date"
                    aria-label={t("开始日期")}
                    value={customStart}
                    onChange={(event) => {
                      setCustomStart(event.target.value);
                      setPage(1);
                    }}
                  />
                  <span>{t("至")}</span>
                  <input
                    type="date"
                    aria-label={t("结束日期")}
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
                  {t("完成")}
                </button>
              )}
            </div>
          )}
        </div>
        {hasActiveFilters && (
          <button
            className="filter-chip"
            onClick={clearFilters}
            aria-label={t("清除筛选")}
          >
            <X size={14} />
          </button>
        )}
        <div className="layout-switch">
          {(
            [
              [false, List, t("列表视图")],
              [true, LayoutGrid, t("网格视图")],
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

      {hasActiveFilters && (
        <div className="history-conditions" aria-label={t("当前筛选")}>
          {!!query.trim() && (
            <button
              onClick={() => {
                setQuery("");
                setDebouncedQuery("");
                setPage(1);
              }}
            >
              {t("搜索 ·")} {query} ×
            </button>
          )}
          {source && (
            <button
              onClick={() => {
                setSource("");
                setPage(1);
              }}
            >
              {t("来源 ·")} {source.slice(1) || t("未知来源")} ×
            </button>
          )}
          {contentType && (
            <button
              onClick={() => {
                setContentType(undefined);
                setPage(1);
              }}
            >
              {t("类型 ·")}{" "}
              {
                {
                  text: t("文本"),
                  image: t("图片"),
                  capture: t("截图"),
                  ocr: t("已识别文字"),
                  gif: "GIF",
                  long: t("长图"),
                }[contentType]
              }{" "}
              ×
            </button>
          )}
          {timeRange !== "all" && (
            <button onClick={() => selectTimeRange("all")}>
              {t("时间 ·")}{" "}
              {timeRange === "custom"
                ? customStart + t(" 至 ") + customEnd
                : t(
                    timeRangeOptions.find((o) => o.value === timeRange)
                      ?.label ?? "",
                  )}{" "}
              ×
            </button>
          )}
        </div>
      )}
      <section className="activity-section" aria-label={t("历史记录")}>
        <div className="section-heading">
          <span>
            {counting ? (
              t("正在统计总数…")
            ) : (
              <>
                {t("共")} {total} {t("条")}
                {loading && t(" · 正在更新")}
              </>
            )}
          </span>
          <div className="section-heading-meta">
            {copied && <small aria-live="polite">{t("已复制")}</small>}
            {grid && (
              <Select
                aria-label={t("网格密度")}
                className="icon-text-button"
                value={density}
                onChange={(e) => {
                  setDensity(e.target.value);
                  localStorage.setItem("grid-density", e.target.value);
                }}
              >
                <option value="compact">{t("紧凑")}</option>
                <option value="regular">{t("标准")}</option>
                <option value="large">{t("大卡片")}</option>
              </Select>
            )}
            {activities.length > 0 && (
              <button
                type="button"
                className="icon-text-button"
                onClick={toggleSelectionMode}
              >
                {selectionMode ? <X size={15} /> : <ListChecks size={15} />}
                {selectionMode ? t("退出多选") : t("批量选择")}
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
              {t("全选本页")}
              <span>
                {t("已选")} {selectedIds.size} {t("条")}
              </span>
            </label>
            <div className="batch-options">
              <button
                disabled={bulk || batchDeleting || !selectedIds.size}
                onClick={() => void batch(true)}
              >
                {t("批量收藏")}
              </button>
              <button
                disabled={bulk || batchDeleting || !selectedIds.size}
                onClick={() => void batch(false)}
              >
                {t("取消收藏")}
              </button>
              <button
                disabled={bulk || batchDeleting || !selectedIds.size}
                onClick={() => void batch("export")}
              >
                {bulk ? t("正在处理…") : t("导出选中")}
              </button>
            </div>
            <button
              type="button"
              className="danger-button"
              disabled={selectedIds.size === 0 || batchDeleting}
              onClick={() => void handleBatchDelete()}
            >
              <Trash2 size={15} />
              {batchDeleting ? t("正在删除…") : t("删除选中")}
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
            <h2>{t("正在读取历史")}</h2>
            <p>{t("请稍候。")}</p>
          </div>
        ) : activities.length === 0 ? (
          <div className="empty-state compact">
            <div className="empty-illustration" aria-hidden="true">
              <empty.icon size={30} />
              {empty === emptyStates.all && <Clipboard size={16} />}
            </div>
            <h2>{t(empty.title)}</h2>
            <p>{t(empty.description)}</p>
            {hasActiveFilters ? (
              <button className="secondary-button" onClick={clearFilters}>
                <X size={14} />
                {t("清除筛选")}
              </button>
            ) : favoritesOnly ? (
              onBrowseAll && (
                <button className="primary-button" onClick={onBrowseAll}>
                  <History size={16} />
                  {t("浏览全部记录")}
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
                  {busyMode ? t("正在截图…") : t("开始截图")}
                </button>
              )
            )}
          </div>
        ) : (
          <>
            <div
              ref={list}
              data-density={density}
              data-icons={localStorage.getItem("history-icons")}
              data-times={localStorage.getItem("history-times")}
              className={"activity-list" + (grid ? " grid" : "")}
            >
              {activities.map((item, i) => (
                <Fragment key={item.id}>
                  {groupDates &&
                    (i === 0 ||
                      dayGroup(item) !== dayGroup(activities[i - 1])) && (
                      <h3 className="day-group">
                        <button
                          aria-expanded={!collapsed.has(dayGroup(item))}
                          onClick={() =>
                            setCollapsed((before) => {
                              const next = new Set(before);
                              const group = dayGroup(item);
                              if (next.has(group)) next.delete(group);
                              else next.add(group);
                              return next;
                            })
                          }
                        >
                          <span aria-hidden="true">
                            {collapsed.has(dayGroup(item)) ? "›" : "⌄"}
                          </span>
                          {dayGroup(item)}
                        </button>
                      </h3>
                    )}
                  {(!groupDates || !collapsed.has(dayGroup(item))) && (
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
                            aria-label={t("选择{0}", recordTitle(item))}
                          />
                        </label>
                      )}
                      <button
                        className="activity-main"
                        data-record={item.id}
                        onFocus={() => {
                          focusId.current = item.id;
                        }}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (
                            [
                              "ArrowDown",
                              "ArrowUp",
                              "ArrowRight",
                              "ArrowLeft",
                            ].includes(e.key)
                          ) {
                            const rows =
                              list.current?.querySelectorAll<HTMLButtonElement>(
                                ".activity-main",
                              );
                            if (!rows) return;
                            e.preventDefault();
                            const down = e.key === "ArrowDown";
                            const position = Array.from(rows).indexOf(
                              e.currentTarget,
                            );
                            if (grid && (down || e.key === "ArrowUp")) {
                              const rect =
                                e.currentTarget.getBoundingClientRect();
                              const target = Array.from(rows).filter((node) => {
                                const box = node.getBoundingClientRect();
                                return (
                                  Math.abs(box.x - rect.x) < 4 &&
                                  (down ? box.y > rect.y : box.y < rect.y)
                                );
                              });
                              target[down ? 0 : target.length - 1]?.focus();
                            } else
                              rows[
                                position +
                                  (down || e.key === "ArrowRight" ? 1 : -1)
                              ]?.focus();
                          } else if (e.key === " " && !selectionMode) {
                            e.preventDefault();
                            void handleClipboardPreview(item);
                          } else if (e.metaKey && e.key.toLowerCase() === "c") {
                            e.preventDefault();
                            void handleCopy(item);
                          }
                        }}
                        onClick={(event) => {
                          if (event.detail > 1) return;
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
                          title={item.sourceAppName ?? t("来源应用未知")}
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
                        <time
                          dateTime={item.createdAt}
                          title={new Date(item.createdAt).toLocaleString(
                            locale(),
                          )}
                        >
                          {formatTime(item.createdAt)}
                        </time>
                      </button>
                      {!selectionMode && (
                        <div className="activity-actions">
                          <button
                            aria-label={
                              item.kind === "capture"
                                ? t("预览截图")
                                : t("预览剪贴板内容")
                            }
                            title={t("预览 · 空格")}
                            onClick={() => void handleClipboardPreview(item)}
                          >
                            <Eye size={15} />
                          </button>
                          <button
                            aria-label={t("复制内容")}
                            title={t("复制")}
                            onClick={(e) => {
                              if (e.detail <= 1) void handleCopy(item);
                            }}
                          >
                            <Copy size={15} />
                          </button>
                          <button
                            aria-label={
                              item.favorite ? t("取消收藏") : t("收藏")
                            }
                            title={item.favorite ? t("取消收藏") : t("收藏")}
                            className={item.favorite ? "active" : ""}
                            onClick={() => void handleFavorite(item)}
                          >
                            <Heart size={15} />
                          </button>
                          <button
                            className="more-button"
                            aria-label={t("更多操作")}
                            title={t("更多操作")}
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
                            {t("复制")}
                          </button>
                          {item.mode === "gif" ? (
                            <>
                              <button
                                onClick={() => void gifCommand(item, "copy")}
                              >
                                {t("复制文件")}
                              </button>
                              <button
                                onClick={() => void gifCommand(item, "save")}
                              >
                                {t("另存为")}
                              </button>
                              <button
                                onClick={() => void gifCommand(item, "reveal")}
                              >
                                {t("在 Finder 中显示")}
                              </button>
                              <button onClick={() => void editCapture(item.id)}>
                                <Eye size={15} />
                                {t("GIF 预览")}
                              </button>
                            </>
                          ) : (
                            item.kind === "capture" && (
                              <>
                                <button
                                  onClick={() => void editCapture(item.id)}
                                >
                                  <Pencil size={15} />
                                  {t("标注截图")}
                                </button>
                                <button onClick={() => void handleOcr(item)}>
                                  <ScanText size={15} />
                                  {t("识别截图文字")}
                                </button>
                                <button
                                  onClick={() =>
                                    void handlePinToDesktop(item.id)
                                  }
                                >
                                  <Pin size={15} />
                                  {t("固定到桌面")}
                                </button>
                              </>
                            )
                          )}
                          <button onClick={() => void handlePin(item)}>
                            <ArrowUpToLine size={15} />
                            {item.pinned ? t("取消置顶记录") : t("置顶记录")}
                          </button>
                          <button
                            className="remove-record"
                            onClick={() => void handleDelete(item)}
                          >
                            <Trash2 size={15} />
                            {t("删除记录")}
                          </button>
                        </div>
                      )}
                    </article>
                  )}
                </Fragment>
              ))}
            </div>
            <Pagination
              label={t("历史记录分页")}
              page={page}
              size={pageSize}
              total={total}
              counting={counting}
              busy={loading}
              onPage={(next) => {
                setPage(next);
                list.current?.closest(".content")?.scrollTo?.(0, 0);
              }}
              onSize={(size) => {
                setPageSize(size);
                setPage(1);
                list.current?.closest(".content")?.scrollTo?.(0, 0);
              }}
            />
          </>
        )}
      </section>

      {status && !previewItem && (
        <Toast
          message={status}
          tone={
            status.startsWith(t("已删除"))
              ? status.includes(t("待清理"))
                ? "info"
                : "success"
              : "error"
          }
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
                {t("打开屏幕录制设置")}
              </button>
            ) : undefined
          }
        />
      )}
      {previewItem && (
        <ClipboardPreviewDialog
          key={previewItem.id}
          index={(page - 1) * pageSize + Math.max(0, previewIndex)}
          total={Math.max(total, activities.length)}
          onRetry={() => void handleClipboardPreview(previewItem)}
          onStep={(delta) => {
            if (pendingStep.current) return;
            const next = activities[previewIndex + delta];
            if (next) void handleClipboardPreview(next);
            else if (page + delta >= 1 && page + delta <= totalPages) {
              pendingStep.current = delta > 0 ? "first" : "last";
              setPage(page + delta);
            }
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
