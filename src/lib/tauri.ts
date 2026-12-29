import { t } from "./i18n";
import { defaultLanguages } from "./languages";
import { Channel, invoke } from "@tauri-apps/api/core";
import { downloadDir, join } from "@tauri-apps/api/path";
import { confirm, message, save } from "@tauri-apps/plugin-dialog";
import type {
  AppInfo,
  AppSettings,
  ActivityPage,
  ActivityQuery,
  ActivityRecord,
  AnnotationShape,
  CaptureImage,
  CaptureRecord,
  ClipboardPreview,
  HistoryMaintenanceStatus,
  HistoryCleanupPreview,
  HistoryCleanupResult,
  LogEntry,
  LogLevel,
  OcrOptions,
  OcrResultPayload,
  OcrTranslationPayload,
  OrphanCleanupResult,
  StorageSummary,
  TranslationDirection,
  TranslationModelConfig,
  TranslationStyle,
  WindowPickerWindow,
} from "../types";

export const defaultAppSettings: AppSettings = {
  captureCopy: true,
  ocrCopy: true,
  recordOcrCopies: false,
  gif: {
    maxMiB: 0,
    pauseKey: "Control+Alt+P",
    fps: 8,
    seconds: 30,
    maxEdge: 960,
    countdown: 3,
    cursor: true,
    preview: true,
    history: true,
    copy: false,
  },
  capturePrewarm: true,
  windowSnap: true,
  monitorText: true,
  monitorImages: true,

  clipboardIntervalMs: 1000,
  uiLanguage: "zh-CN",
  trayClick: "main",
  trayHiddenItems: [],
  keepAwake: {
    mode: "display",
    minutes: 60,
    indicator: true,
    remind: false,
    notifyOnExpiry: false,
    protect: true,
    threshold: 15,
    onLock: "keep",
    stopOnUnplug: false,
    longReminder: true,
  },
  clipboardPaused: false,
  clipboardExcludedApps: [],
  filterCodes: false,
  requireKnownSource: false,
  historyAutoCleanupDays: 0,
  historyStorageWarningBytes: 2 * 1024 * 1024 * 1024,
  historyPreserveFavorites: true,
  historyPreservePinned: true,
  shortcuts: {
    keepAwake: "",
    quickPanel: "Control+Alt+Space",
    regionCapture: "F1",
    windowCapture: "",
    windowCaptureAlt: "",
    fullscreenCapture: "Control+Alt+F",
    gifCapture: "Control+Alt+G",
    longCapture: "Control+Alt+L",
    screenshotOcr: "Control+Alt+O",
    silentScreenshotOcr: "Control+Alt+Shift+O",
  },
};

export const defaultTranslationModelConfig: TranslationModelConfig = {
  baseUrl: "https://api.deepseek.com/anthropic",
  model: "deepseek-flash",
  ...defaultLanguages,
  glossary: "",
  translationMode: "smart",
  dictionaryDetail: "standard",
  explanationLanguage: "interface",
  apiKeyConfigured: false,
};

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

export type CaptureToastTone = "info" | "success" | "error";

export interface CaptureToastPayload {
  id: string;
  message: string;
  tone: CaptureToastTone;
  durationMs: number;
  actionLabel: string | null;
  action: "openHistory" | "openDataFolder" | "openScreenCaptureSettings" | null;
}

export async function getCaptureToast(): Promise<CaptureToastPayload | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<CaptureToastPayload | null>("get_capture_toast");
}

export async function toggleClipboardMonitor(): Promise<boolean> {
  return invoke("toggle_clipboard_monitor");
}

export async function getAppSettings(): Promise<AppSettings> {
  if (!isTauri()) {
    return defaultAppSettings;
  }
  return invoke<AppSettings>("get_app_settings");
}

export async function updateAppSettings(
  settings: AppSettings,
): Promise<AppSettings> {
  if (!isTauri()) {
    return settings;
  }
  return invoke<AppSettings>("update_app_settings", { settings });
}

export async function getAutostartEnabled(): Promise<boolean> {
  if (!isTauri()) {
    return false;
  }
  return invoke<boolean>("get_autostart_enabled");
}

export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (!isTauri()) {
    return enabled;
  }
  return invoke<boolean>("set_autostart_enabled", { enabled });
}

export async function getHistoryMaintenanceStatus(): Promise<HistoryMaintenanceStatus> {
  if (!isTauri()) {
    return {
      lastRunAt: null,
      success: null,
      deletedActivities: 0,
      releasedBytes: 0,
      cutoff: null,
      message: null,
    };
  }
  return invoke<HistoryMaintenanceStatus>("get_history_maintenance_status");
}

export async function getStorageSummary(): Promise<StorageSummary> {
  return invoke<StorageSummary>("get_storage_summary");
}

export async function previewHistoryCleanup(
  days: number,
  preserveFavorites: boolean,
  preservePinned: boolean,
  kind: "capture" | "clipboard" | null = null,
): Promise<HistoryCleanupPreview> {
  return invoke<HistoryCleanupPreview>("preview_history_cleanup", {
    days,
    preserveFavorites,
    preservePinned,
    kind,
  });
}

export async function cleanupHistoryBefore(
  days: number,
  preserveFavorites: boolean,
  preservePinned: boolean,
  kind: "capture" | "clipboard" | null = null,
  confirmation: string,
): Promise<HistoryCleanupResult> {
  return invoke<HistoryCleanupResult>("cleanup_history_before", {
    confirmation,
    days,
    preserveFavorites,
    preservePinned,
    kind,
  });
}

export async function repairClipboardHistory(): Promise<number> {
  return invoke<number>("repair_clipboard_history");
}

export async function cleanupStorageOrphans(): Promise<OrphanCleanupResult> {
  return invoke<OrphanCleanupResult>("cleanup_storage_orphans");
}

export async function openDataFolder(): Promise<void> {
  await invoke("open_data_folder");
}

export async function startUnifiedCapture(
  mode: UnifiedCaptureIntent,
): Promise<void> {
  if (!isTauri()) {
    throw new Error(t("请在柯基盒桌面应用中使用截图功能"));
  }
  await invoke("start_unified_capture", { mode });
}

export async function ocrRecognizeCapture(options: {
  captureId: string;
  force?: boolean;
  options?: OcrOptions;
  autoTranslate?: boolean;
}): Promise<OcrResultPayload> {
  return invoke<OcrResultPayload>("ocr_recognize_capture", options);
}

export async function translateOcrDocument(
  documentId: string,
  direction: TranslationDirection = "auto",
  translationStyle: TranslationStyle = "general",
  requestId: string,
  translationMode?: TranslationModelConfig["translationMode"],
  refresh?: boolean,
): Promise<OcrTranslationPayload> {
  return invoke<OcrTranslationPayload>("translation_translate_document", {
    documentId,
    direction,
    translationStyle,
    translationMode,
    refresh,
    requestId,
  });
}

export async function cancelTranslation(requestId: string): Promise<boolean> {
  return invoke<boolean>("translation_cancel", { requestId });
}

export async function clearDictionaryCache(): Promise<void> {
  return invoke<void>("translation_clear_cache");
}

export async function translateTestConnection(): Promise<string> {
  return invoke<string>("translation_test_connection");
}

export async function getTranslationModelConfig(): Promise<TranslationModelConfig> {
  if (!isTauri()) {
    return defaultTranslationModelConfig;
  }
  return invoke<TranslationModelConfig>("translation_get_config");
}

export async function updateTranslationModelConfig(
  config: Omit<TranslationModelConfig, "apiKeyConfigured">,
  apiKey?: string | null,
): Promise<TranslationModelConfig> {
  return invoke<TranslationModelConfig>("translation_update_config", {
    baseUrl: config.baseUrl,
    model: config.model,
    targetLanguage: config.targetLanguage,
    chineseTarget: config.chineseTarget,
    foreignTarget: config.foreignTarget,
    glossary: config.glossary,
    translationMode: config.translationMode,
    dictionaryDetail: config.dictionaryDetail,
    explanationLanguage: config.explanationLanguage,
    apiKey: apiKey?.trim() || null,
    clearKey: apiKey === null,
  });
}

export async function copyTranslationText(
  documentId: string,
  expectedText: string,
  selection?: { translatedAt: string; part: import("../types").DictionaryPart },
): Promise<void> {
  await invoke("translation_copy_text", {
    documentId,
    expectedText,
    selection,
  });
}

export async function getOcrResultSession(): Promise<OcrResultPayload | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<OcrResultPayload | null>("ocr_get_session");
}

export async function updateOcrText(
  documentId: string,
  text: string,
): Promise<void> {
  await invoke("ocr_update_text", { documentId, text });
}

export async function copyOcrText(documentId: string): Promise<void> {
  await invoke("ocr_copy_text", { documentId });
}

export async function startScreenshotOcr(silent = false): Promise<void> {
  await invoke("start_screenshot_ocr", { silent });
}

export async function requestScreenCapturePermission(): Promise<boolean> {
  if (!isTauri()) {
    return false;
  }
  return invoke<boolean>("request_screen_capture_permission");
}

export async function showScreenCapturePermissionDialog(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await message(
    t(
      "柯基盒还没有获得当前版本的屏幕录制权限。请在系统设置中启用 CorgiBox，然后完全退出并重新打开应用。",
    ),
    {
      title: t("需要屏幕录制权限"),
      kind: "warning",
    },
  );
}

export async function confirmAction(
  text: string,
  title = t("确认操作"),
): Promise<boolean> {
  if (!isTauri()) {
    return window.confirm(text);
  }
  return confirm(text, {
    title,
    kind: "warning",
    okLabel: t("确认"),
    cancelLabel: t("取消"),
  });
}

export async function openScreenCaptureSettings(
  accessibility = false,
): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("open_screen_capture_settings", { accessibility });
}

export async function listActivities(
  query: ActivityQuery = {},
): Promise<ActivityRecord[]> {
  if (!isTauri()) {
    return [];
  }
  return invoke<ActivityRecord[]>("list_activities", { query });
}

export async function listActivityPage({
  onPartial,
  ...query
}: ActivityQuery & {
  onPartial?: (page: ActivityPage) => void;
} = {}): Promise<ActivityPage> {
  if (!isTauri()) {
    return { items: [], total: 0 };
  }
  const partial = new Channel<ActivityPage>();
  partial.onmessage = (value) => onPartial?.(value);
  return invoke<ActivityPage>("list_activity_page", { query, partial });
}

export async function toggleActivityFavorite(id: string): Promise<boolean> {
  return invoke<boolean>("toggle_activity_favorite", { id });
}

export async function toggleActivityPinned(id: string): Promise<boolean> {
  return invoke<boolean>("toggle_activity_pinned", { id });
}

export type DeleteReport = {
  deleted: number;
  pending: number;
  cancelled?: boolean;
};
async function delayedDelete(
  count: number,
  remove: () => Promise<DeleteReport>,
): Promise<DeleteReport> {
  const { deletionGracePeriod } = await import("./deletionGracePeriod");
  return (await deletionGracePeriod(count))
    ? remove()
    : { deleted: 0, pending: 0, cancelled: true };
}
export const deleteActivity = (id: string) =>
  delayedDelete(1, () => invoke<DeleteReport>("delete_activity", { id }));
export const deleteActivities = (ids: string[]) =>
  delayedDelete(ids.length, () =>
    invoke<DeleteReport>("delete_activities", { ids }),
  );
export const retryPendingDeletions = () =>
  invoke<number>("retry_pending_deletions");

export async function copyActivity(id: string): Promise<void> {
  await invoke("copy_activity", { id });
}

export async function copyClipboardSelection(text: string): Promise<void> {
  await invoke("copy_clipboard_selection", { text });
}

export async function activitySources(): Promise<string[]> {
  return isTauri() ? invoke<string[]>("activity_sources") : [];
}
export async function runtimeDiagnostics(retry = false) {
  return invoke<import("../types").RuntimeDiagnostics>("runtime_diagnostics", {
    retry,
  });
}
export async function getClipboardPreview(
  id: string,
  page = 0,
  query?: string,
  cursor?: number,
  previous?: boolean,
): Promise<ClipboardPreview> {
  return invoke<ClipboardPreview>("get_clipboard_preview", {
    id,
    page,
    ...(query ? { query } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    ...(previous ? { previous } : {}),
  });
}

export async function getCaptureImage(id: string): Promise<CaptureImage> {
  return invoke<CaptureImage>("get_capture_image", { id });
}

export async function getCaptureAnnotations(
  id: string,
): Promise<AnnotationShape[]> {
  return invoke<AnnotationShape[]>("get_capture_annotations", { id });
}

export interface EditorSession {
  id: string;
  path: string;
  width: number;
  height: number;
}

export interface UnifiedCaptureOverlayPayload {
  intent: UnifiedCaptureIntent;
  memoryBacked: boolean;
  id: string;
  displayId: number;
  imagePath: string;
  previewPath: string;
  frameReady: boolean;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
}

export interface UnifiedCaptureFrameReadyEvent {
  id: string;
  displayId: number;
}

export interface UnifiedCaptureSelection {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type UnifiedCaptureAction =
  | "copy"
  | "edit"
  | "gif"
  | "long"
  | "ocr"
  | "pin"
  | "save"
  | "silent-ocr"
  | "translate";

export type UnifiedCaptureIntent =
  | "region"
  | "fullscreen"
  | "gif"
  | "long"
  | "ocr"
  | "silent-ocr";

export async function getEditorSession(): Promise<EditorSession | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<EditorSession | null>("get_editor_session");
}

export async function getUnifiedCaptureOverlay(
  displayId: number,
): Promise<UnifiedCaptureOverlayPayload | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<UnifiedCaptureOverlayPayload | null>(
    "get_unified_capture_overlay",
    { displayId },
  );
}

export async function markUnifiedCaptureOverlayPainted(
  id: string,
  displayId: number,
): Promise<void> {
  await invoke("notify_unified_capture_overlay_painted", { id, displayId });
}

export async function releaseUnifiedCaptureOverlay(
  id: string,
  displayId: number,
) {
  await invoke("release_unified_capture_overlay", { id, displayId });
}

export async function claimUnifiedCaptureOverlay(
  id: string,
  displayId: number,
): Promise<boolean> {
  return invoke<boolean>("claim_unified_capture_overlay", { id, displayId });
}

export type OverlayPointer = { displayId: number; x: number; y: number };

export function overlayPointer(id: string) {
  return invoke<OverlayPointer | null>("overlay_pointer", { id });
}

export function sampleOverlayPixels(
  id: string,
  displayId: number,
  tile: UnifiedCaptureSelection,
) {
  return invoke<string>("sample_overlay_pixels", { id, displayId, ...tile });
}

export function copyOverlayColor(id: string, color: string) {
  return invoke<void>("copy_overlay_color", { id, color });
}

export async function getUnifiedWindowCandidates(
  id: string,
  displayId: number,
): Promise<WindowPickerWindow[]> {
  return invoke<WindowPickerWindow[]>("get_unified_window_candidates", {
    id,
    displayId,
  });
}

export async function completeUnifiedCaptureSelection(
  id: string,
  displayId: number,
  selection: UnifiedCaptureSelection,
  action: UnifiedCaptureAction,
): Promise<CaptureRecord> {
  return invoke<CaptureRecord>("complete_unified_capture_selection", {
    id,
    displayId,
    selection,
    action,
  });
}

export async function startUnifiedLongCapture(
  id: string,
  displayId: number,
  selection: UnifiedCaptureSelection,
): Promise<void> {
  await invoke("start_unified_long_capture", { id, displayId, selection });
}

export async function startUnifiedGifCapture(
  id: string,
  displayId: number,
  selection: UnifiedCaptureSelection,
  gifStart?: { fps: number; cursor: boolean },
): Promise<void> {
  await invoke("start_unified_long_capture", {
    id,
    displayId,
    selection,
    gif: true,
    gifStart,
  });
}

export async function completeUnifiedAnnotatedCapture(
  id: string,
  displayId: number,
  action: UnifiedCaptureAction,
  bytes: Uint8Array,
): Promise<CaptureRecord> {
  return invoke<CaptureRecord>("complete_unified_annotated_capture", bytes, {
    headers: {
      "x-capture-id": id,
      "x-display-id": String(displayId),
      "x-capture-action": action,
    },
  });
}

export interface OverlayImage {
  path: string;
  width: number;
  height: number;
}

export async function prepareOverlayImage(
  id: string,
  displayId: number,
  selection: UnifiedCaptureSelection,
): Promise<OverlayImage> {
  return invoke<OverlayImage>("prepare_overlay_image", {
    id,
    displayId,
    selection,
  });
}

export async function closeUnifiedCaptureOverlay(id: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("close_unified_capture_overlay", { id });
}

export function storeEditorSnapshot(
  captureId: string,
  bytes: Uint8Array,
  version: number,
  copy: boolean,
): Promise<string> {
  return invoke<string>("store_editor_snapshot", bytes, {
    headers: {
      "x-capture-id": captureId,
      "x-capture-version": String(version),
      "x-capture-copy": copy ? "1" : "0",
    },
  });
}

export function saveCaptureAnnotations(
  id: string,
  annotations: AnnotationShape[],
) {
  return invoke<{ version: number; path: string | null }>(
    "save_capture_annotations",
    { id, annotations },
  );
}

export async function copyCaptureFile(sourcePath: string): Promise<void> {
  await invoke("copy_capture_file", { sourcePath });
}

export async function saveCaptureCopyFromFile(
  sourcePath: string,
  path: string,
): Promise<string> {
  return invoke<string>("save_capture_copy_from_file", { sourcePath, path });
}

export async function chooseCaptureSavePath(
  defaultFileName: string,
): Promise<string | null> {
  if (!isTauri()) {
    return null;
  }
  const directory = await downloadDir();
  const defaultPath = await join(directory, defaultFileName);
  return save({
    defaultPath,
    filters: [{ name: t("PNG 图片"), extensions: ["png"] }],
  });
}

export function captureSaveFileName(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ]
    .join("")
    .concat(".png");
}

export async function openCaptureEditor(id: string): Promise<void> {
  await invoke("open_capture_editor", { id });
}

export async function pinCapture(id: string): Promise<void> {
  await invoke("pin_capture", { id });
}

export function readPinViewport() {
  return invoke<{
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
  }>("pin_viewport", { frame: null, content: null, fit: false });
}

type PinContent = { left: number; top: number; width: number; height: number };

export function setPinFrame(
  bounds:
    | (PinContent & {
        x: number;
        y: number;
        w: number;
        h: number;
        fillsWindow: boolean;
      })
    | null,
  layoutOnly = false,
) {
  const frame =
    !layoutOnly && bounds
      ? { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
      : null;
  const content =
    bounds && !bounds.fillsWindow
      ? {
          left: bounds.left,
          top: bounds.top,
          width: bounds.width,
          height: bounds.height,
        }
      : null;
  return invoke<void>("pin_viewport", { frame, content, fit: !content });
}

export function setPinNotice(message: string) {
  return invoke<void>("pin_notice", { message });
}

export function loadPinImage(id: string, reload: boolean) {
  return invoke<{ path: string; width: number; height: number }>(
    "load_pin_image",
    { id, reload },
  );
}

export async function readLogs(
  id: string,
  limit: number,
  filters: { module?: string; level?: string; query: string },
  onFirstPage: (entries: LogEntry[]) => void,
) {
  const partial = new Channel<LogEntry[]>();
  partial.onmessage = onFirstPage;
  return invoke<{ entries: LogEntry[]; modules: string[]; total: number }>(
    "read_logs",
    { id, limit, filters, partial },
  );
}
export const readLogPage = (id: string, page: number, limit: number) =>
  invoke<LogEntry[]>("read_log_page", { id, page, limit });
export const releaseLogQuery = (id: string) =>
  invoke<void>("release_log_query", { id });

export async function writeDiagnosticLog(
  module: string,
  message: string,
  level: LogLevel = "info",
): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("write_diagnostic_log", { level, module, message });
}

export async function openLogsFolder(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("open_logs_folder");
}

export async function clearLogs(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("clear_logs");
}

export async function exportDiagnostics(): Promise<string> {
  if (!isTauri()) {
    return t("浏览器预览模式不会导出文件");
  }
  return invoke<string>("export_diagnostics");
}

export async function showWindow(label: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("show_window", { label });
}

export const copyMergedText = (ids: string[], separator?: string) =>
  invoke<void>("copy_merged_text", { ids, separator });
export const clipboardOcr = (id: string, requestId: string) =>
  invoke<string>("clipboard_ocr", { id, requestId });
export const clipboardTranslate = (
  id: string,
  endpoint: string,
  requestId: string,
) => invoke<string>("clipboard_translate", { id, endpoint, requestId });
export const pastePrevious = () =>
  invoke<"scheduled" | "needsAccessibility">("paste_previous");

export const optimizeStorage = () => invoke<void>("optimize_storage");
