export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  module: string;
  message: string;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  logPath: string;
}

export type CaptureMode = "region" | "window" | "fullscreen" | "repeat";

export interface CaptureRecord {
  id: string;
  path: string;
  mode: CaptureMode;
  capturedAt: string;
  width: number;
  height: number;
  copiedToClipboard: boolean | null;
  previewDataUrl: string;
}
