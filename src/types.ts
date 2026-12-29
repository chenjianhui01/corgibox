import type { LanguageChoice, LanguagePreferences } from "./lib/languages";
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

export type CaptureMode = "region" | "window" | "fullscreen" | "long" | "gif";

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
  gif?: import("./lib/gif").GifMeta | null;
  matchPreview?: string | null;
  previewTruncated?: boolean;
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

export interface RuntimeDiagnostics {
  translationConfigured?: boolean | null;
  accessibility: boolean;
  screenRecording: boolean;
  shortcuts: {
    label: string;
    accelerator: string;
    registered: boolean;
    error: string | null;
  }[];
}

export interface ActivityQuery {
  sourceApp?: string;
  contentType?: "text" | "image" | "capture" | "long" | "gif" | "ocr";
  retainedIds?: string[];
  kind?: "capture" | "clipboard";
  favoriteOnly?: boolean;
  clipboardType?: "text" | "image";
  query?: string;
  limit?: number;
  offset?: number;
  startAt?: string;
  endAt?: string;
}

export interface ActivityPage {
  order?: string[];
  items: ActivityRecord[];
  total: number;
}

export interface ClipboardPreview {
  matchOffset?: number | null;
  matchStart?: number;
  matchEnd?: number;
  search?: string;
  page?: number;
  pageCount?: number;
  lines?: number;
  firstLine?: number;
  characters?: number;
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

export interface StorageSummary {
  backupBytes?: number;
  pendingDeletions?: number;
  totalBytes: number;
  databaseBytes: number;
  captureBytes: number;
  clipboardBytes: number;
  annotationBytes: number;
  previewBytes: number;
  logBytes: number;
  transientBytes: number;
  otherBytes: number;
  activityCount: number;
  captureCount: number;
  clipboardCount: number;
  ocrCount: number;
  orphanClipboardCount: number;
}

export interface HistoryCleanupPreview {
  confirmation: string;
  activityCount: number;
  captureCount: number;
  clipboardCount: number;
  estimatedBytes: number;
  cutoff: string;
}

export interface HistoryCleanupResult {
  skipped?: number;
  deletedActivities: number;
  deletedCaptures: number;
  deletedClipboardItems: number;
  releasedBytes: number;
  cutoff: string;
}

export interface OrphanCleanupResult {
  removedFiles: number;
  releasedBytes: number;
}

export interface HistoryMaintenanceStatus {
  lastRunAt: string | null;
  success: boolean | null;
  deletedActivities: number;
  releasedBytes: number;
  cutoff: string | null;
  message: string | null;
}

export type AnnotationTool =
  | "move"
  | "rect"
  | "ellipse"
  | "arrow"
  | "line"
  | "pen"
  | "highlight"
  | "number"
  | "text"
  | "mosaic"
  | "redact";
export type EditorTool = AnnotationTool | "select";
export type AnnotationShapeTool = Exclude<AnnotationTool, "move">;

export interface AnnotationPoint {
  x: number;
  y: number;
}

export interface AnnotationShape {
  tool: AnnotationShapeTool;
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

export type OcrMode = "paragraph" | "raw" | "code" | "translate";
export type ResultMode = "ocr" | "translation";

export interface OcrOptions {
  retryDocumentId?: string;
  languages?: string[];
  level?: "accurate" | "fast";
  languageCorrection?: boolean;
  mode?: OcrMode;
}

export interface OcrResultPayload {
  lookupLayout?: "word" | "phrase" | null;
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

export type TranslationMode = "smart" | "direct" | "dictionary";
export type DictionaryDetail = "brief" | "standard" | "detailed";
export type DictionaryPart =
  | "all"
  | { meaning: number }
  | { example: number }
  | { exampleTranslation: number }
  | { examplePair: number }
  | { collocationTranslation: number }
  | { collocationPair: number }
  | { collocation: number };
export interface DictionaryEntry {
  language?: string;
  lemma: string;
  phonetic: string;
  meanings: Array<{
    meaning: string;
    scenario: string;
    partOfSpeech: string;
    example: string;
    exampleTranslation: string;
  }>;
  collocations: Array<{ phrase: string; translation: string }>;
  tip: string;
}
export interface OcrTranslationPayload {
  truncated?: boolean;
  cached?: boolean;
  firstMs?: number | null;
  firstSenseMs?: number | null;
  dictionary?: DictionaryEntry | null;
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
  dictionary?: DictionaryEntry;
  requestId: string;
  documentId: string;
  delta: string;
}

export type ClipboardIntervalMs = 500 | 1000;

export type AwakeMode = "display" | "system";
export interface AwakePreferences {
  mode: AwakeMode;
  minutes: number;
  indicator: boolean;
  remind: boolean;
  notifyOnExpiry: boolean;
  protect: boolean;
  threshold: number;
  onLock: "keep" | "system" | "stop";
  stopOnUnplug: boolean;
  longReminder: boolean;
}
export interface AwakeStatus {
  mode: AwakeMode | null;
  selected: AwakeMode;
  choice: AwakeMode | null;
  lastEnd: { at: string; reason: string } | null;
  batteryWarning: boolean;
  secondsLeft: number | null;
  until: string | null;
  error: string | null;
}

export interface ShortcutSettings {
  keepAwake: string;
  quickPanel: string;
  regionCapture: string;
  windowCapture: string;
  windowCaptureAlt: string;
  fullscreenCapture: string;
  longCapture: string;
  gifCapture: string;
  screenshotOcr: string;
  silentScreenshotOcr: string;
}

export type TranslationDirection =
  | "auto"
  | "zh-en"
  | "en-zh"
  | { source: LanguageChoice; target: LanguageChoice };
export type TranslationStyle =
  | "general"
  | "technical"
  | "code"
  | "academic"
  | "ui";

export interface TranslationModelConfig extends LanguagePreferences {
  baseUrl: string;
  model: string;
  glossary: string;
  translationMode?: TranslationMode;
  dictionaryDetail?: DictionaryDetail;
  explanationLanguage?: "interface" | "source" | "target";
  apiKeyConfigured: boolean;
}

export interface AppSettings {
  gif?: {
    maxMiB?: number;
    pauseKey?: string;
    fps: number;
    seconds: number;
    maxEdge: number;
    countdown: number;
    cursor: boolean;
    preview: boolean;
    history: boolean;
    copy: boolean;
  };
  captureCopy?: boolean;
  ocrCopy?: boolean;
  recordOcrCopies?: boolean;
  capturePrewarm?: boolean;
  windowSnap?: boolean;
  monitorText?: boolean;
  monitorImages?: boolean;

  clipboardIntervalMs: ClipboardIntervalMs;
  uiLanguage?: import("./lib/i18n").InterfaceLanguage | "system";
  filterCodes?: boolean;
  requireKnownSource?: boolean;
  clipboardPauseUntil?: number | null;
  trayClick: "main" | "capture" | "quickPanel";
  trayHiddenItems: string[];
  keepAwake: AwakePreferences;
  clipboardPaused: boolean;
  clipboardExcludedApps?: string[];
  historyAutoCleanupDays: number;
  historyStorageWarningBytes: number;
  historyPreserveFavorites: boolean;
  historyPreservePinned: boolean;
  shortcuts: ShortcutSettings;
}
