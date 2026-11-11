import { invoke } from "@tauri-apps/api/core";
import { message, save } from "@tauri-apps/plugin-dialog";
import type {
  AppInfo,
  ActivityQuery,
  ActivityRecord,
  CaptureMode,
  CaptureImage,
  CaptureRecord,
  LogEntry,
  LogLevel,
  OcrOptions,
  OcrResultPayload,
  WindowPickerPayload,
} from "../types";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

export async function captureScreenshot(
  mode: CaptureMode,
): Promise<CaptureRecord> {
  if (!isTauri()) {
    throw new Error("请在柯基盒桌面应用中使用截图功能");
  }
  return invoke<CaptureRecord>("capture_screenshot", { mode });
}

export async function openWindowPicker(): Promise<void> {
  await invoke("open_window_picker");
}

export async function getWindowPickerSession(): Promise<WindowPickerPayload | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<WindowPickerPayload | null>("get_window_picker_session");
}

export async function captureSelectedWindow(id: number): Promise<void> {
  await invoke("capture_selected_window", { id });
}

export async function cancelWindowPicker(): Promise<void> {
  await invoke("cancel_window_picker");
}

export async function ocrRecognizeCapture(options: {
  captureId: string;
  imageDataUrl?: string;
  force?: boolean;
  options?: OcrOptions;
}): Promise<OcrResultPayload> {
  return invoke<OcrResultPayload>("ocr_recognize_capture", options);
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
    "柯基盒还没有获得当前版本的屏幕录制权限。请在系统设置中启用 CorgiBox，然后完全退出并重新打开应用。",
    {
      title: "需要屏幕录制权限",
      kind: "warning",
    },
  );
}

export async function openScreenCaptureSettings(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("open_screen_capture_settings");
}

export async function loadLatestCapture(): Promise<CaptureRecord | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<CaptureRecord | null>("latest_capture");
}

export async function listActivities(
  query: ActivityQuery = {},
): Promise<ActivityRecord[]> {
  if (!isTauri()) {
    return [];
  }
  return invoke<ActivityRecord[]>("list_activities", { query });
}

export async function toggleActivityFavorite(id: string): Promise<boolean> {
  return invoke<boolean>("toggle_activity_favorite", { id });
}

export async function toggleActivityPinned(id: string): Promise<boolean> {
  return invoke<boolean>("toggle_activity_pinned", { id });
}

export async function deleteActivity(id: string): Promise<void> {
  await invoke("delete_activity", { id });
}

export async function copyActivity(id: string): Promise<void> {
  await invoke("copy_activity", { id });
}

export async function getCaptureImage(id: string): Promise<CaptureImage> {
  return invoke<CaptureImage>("get_capture_image", { id });
}

export interface EditorSession {
  id: string;
  path: string;
  width: number;
  height: number;
}

export async function getEditorSession(): Promise<EditorSession | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<EditorSession | null>("get_editor_session");
}

export async function saveCaptureAnnotation(
  id: string,
  dataUrl: string,
): Promise<CaptureImage> {
  return invoke<CaptureImage>("save_capture_annotation", { id, dataUrl });
}

export async function copyCaptureData(dataUrl: string): Promise<void> {
  await invoke("copy_capture_data", { dataUrl });
}

export async function saveCaptureCopy(
  dataUrl: string,
  path: string,
): Promise<string> {
  return invoke<string>("save_capture_copy", { dataUrl, path });
}

export async function chooseCaptureSavePath(
  defaultPath: string,
): Promise<string | null> {
  if (!isTauri()) {
    return null;
  }
  return save({
    defaultPath,
    filters: [{ name: "PNG 图片", extensions: ["png"] }],
  });
}

export async function openCaptureEditor(id: string): Promise<void> {
  await invoke("open_capture_editor", { id });
}

export async function pinCapture(id: string): Promise<void> {
  await invoke("pin_capture", { id });
}

export async function pinCaptureSnapshot(
  dataUrl: string,
  width: number,
  height: number,
): Promise<void> {
  await invoke("pin_capture_snapshot", { dataUrl, width, height });
}

export async function setClipboardPaused(paused: boolean): Promise<boolean> {
  return invoke<boolean>("set_clipboard_paused", { paused });
}

export async function readLogs(limit = 200): Promise<LogEntry[]> {
  return invoke<LogEntry[]>("read_logs", { limit });
}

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
    return "浏览器预览模式不会导出文件";
  }
  return invoke<string>("export_diagnostics");
}

export async function showWindow(label: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("show_window", { label });
}
