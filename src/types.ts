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

export type CaptureMode = "region" | "window" | "fullscreen" | "long";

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
  mode: CaptureMode | "repeat" | null;
  width: number | null;
  height: number | null;
  text: string | null;
  path: string | null;
  previewPath: string | null;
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
  offset?: number;
  startAt?: string;
  endAt?: string;
}

export interface ActivityPage {
  items: ActivityRecord[];
  total: number;
}

export interface ClipboardPreview {
  id: string;
  contentType: "text" | "image";
  text: string | null;
  imagePath: string | null;
  width: number | null;
  height: number | null;
  createdAt: string;
  sourceAppName: string | null;
}

export interface CaptureImage {
  id: string;
  path: string;
  width: number;
  height: number;
  dataUrl: string;
}

export type AnnotationTool = "move" | "rect" | "arrow" | "pen" | "mosaic" | "text";

export interface AnnotationPoint {
  x: number;
  y: number;
}

export interface AnnotationShape {
  tool: AnnotationTool;
  color: string;
  lineWidth: number;
  fontSize?: number;
  points: AnnotationPoint[];
  text?: string;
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

export type OcrMode = "paragraph" | "raw" | "code" | "translate";
export type ResultMode = "ocr" | "translation";

export interface OcrOptions {
  languages?: string[];
  level?: "accurate" | "fast";
  languageCorrection?: boolean;
  mode?: OcrMode;
}

export interface OcrResultPayload {
  documentId: string;
  captureId: string;
  resultMode: ResultMode;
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
  autoTranslate: boolean;
  translation: OcrTranslationPayload | null;
}

export interface OcrTranslationPayload {
  ocrDocumentId: string;
  translatedText: string;
  targetLanguage: string;
  provider: string;
  model: string;
  translatedAt: string;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
}

export interface TranslationDeltaEvent {
  requestId: string;
  documentId: string;
  delta: string;
}

export type ClipboardIntervalMs = 500 | 1000;

export interface ShortcutSettings {
  regionCapture: string;
  regionCaptureAlt: string;
  windowCapture: string;
  windowCaptureAlt: string;
  fullscreenCapture: string;
  longCapture: string;
  screenshotOcr: string;
  silentScreenshotOcr: string;
}

export type TranslationTargetLanguage = "auto" | "zh-Hans" | "en";
export type TranslationDirection = "auto" | "zh-en" | "en-zh";
export type TranslationStyle =
  | "general"
  | "technical"
  | "code"
  | "academic"
  | "ui";

export interface TranslationModelConfig {
  baseUrl: string;
  model: string;
  targetLanguage: TranslationTargetLanguage;
  glossary: string;
  apiKeyConfigured: boolean;
}

export interface AppSettings {
  clipboardIntervalMs: ClipboardIntervalMs;
  clipboardPaused: boolean;
  shortcuts: ShortcutSettings;
}
