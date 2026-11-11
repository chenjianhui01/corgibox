import { invoke } from "@tauri-apps/api/core";
import type {
  AppInfo,
  CaptureMode,
  CaptureRecord,
  LogEntry,
  LogLevel,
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

export async function loadLatestCapture(): Promise<CaptureRecord | null> {
  if (!isTauri()) {
    return null;
  }
  return invoke<CaptureRecord | null>("latest_capture");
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

export async function showWindow(label: "main" | "quick"): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke("show_window", { label });
}
