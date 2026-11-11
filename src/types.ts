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

export interface ActivityRecord {
  id: string;
  kind: "capture" | "clipboard";
  title: string;
  createdAt: string;
  favorite: boolean;
  pinned: boolean;
  mode: CaptureMode | null;
  width: number | null;
  height: number | null;
  text: string | null;
  path: string | null;
  previewDataUrl: string | null;
  sourceAppName: string | null;
  sourceAppBundleId: string | null;
  sourceAppIconPath: string | null;
}

export interface ActivityQuery {
  kind?: "capture" | "clipboard";
  favoriteOnly?: boolean;
  query?: string;
  limit?: number;
}

export interface CaptureImage {
  id: string;
  path: string;
  width: number;
  height: number;
  dataUrl: string;
}

export interface WindowPickerWindow {
  id: number;
  ownerPid: number;
  ownerName: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowPickerPayload {
  windows: WindowPickerWindow[];
  width: number;
  height: number;
  initialWindowId: number | null;
}

export type OcrMode = "paragraph" | "raw" | "code";

export interface OcrOptions {
  languages?: string[];
  level?: "accurate" | "fast";
  languageCorrection?: boolean;
  mode?: OcrMode;
}

export interface OcrResultPayload {
  documentId: string;
  captureId: string;
  path: string;
  text: string;
  originalText: string;
  language: string | null;
  engine: string;
  recognitionLevel: string;
  confidence: number | null;
  mode: OcrMode;
  durationMs: number;
  captureWidth: number;
  captureHeight: number;
  copiedToClipboard: boolean;
}
