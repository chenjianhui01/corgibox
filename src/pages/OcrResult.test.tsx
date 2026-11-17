import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OcrResult } from "./OcrResult";

const api = vi.hoisted(() => ({
  cancelTranslation: vi.fn(),
  copyOcrText: vi.fn(),
  copyTranslationText: vi.fn(),
  getOcrResultSession: vi.fn(),
  ocrRecognizeCapture: vi.fn(),
  translateOcrDocument: vi.fn(),
  updateOcrText: vi.fn(),
  hide: vi.fn(),
  setAlwaysOnTop: vi.fn(),
  setSize: vi.fn(),
  setTitle: vi.fn(),
}));

const eventApi = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => void>(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    hide: api.hide,
    setAlwaysOnTop: api.setAlwaysOnTop,
    setSize: api.setSize,
    setTitle: api.setTitle,
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: eventApi.listen,
}));

vi.mock("../lib/tauri", () => ({
  cancelTranslation: api.cancelTranslation,
  copyOcrText: api.copyOcrText,
  copyTranslationText: api.copyTranslationText,
  getOcrResultSession: api.getOcrResultSession,
  ocrRecognizeCapture: api.ocrRecognizeCapture,
  translateOcrDocument: api.translateOcrDocument,
  updateOcrText: api.updateOcrText,
}));

describe("OCR 翻译结果", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getOcrResultSession.mockResolvedValue({
      documentId: "ocr-1",
      captureId: "capture-1",
      resultMode: "translation",
      path: "/tmp/capture.png",
      text: "Hello",
      originalText: "Hello",
      language: "en-US",
      engine: "Apple Vision",
      recognitionLevel: "accurate",
      confidence: 0.98,
      mode: "raw",
      durationMs: 120,
      captureWidth: 800,
      captureHeight: 600,
      copiedToClipboard: false,
      autoTranslate: true,
      translation: null,
    });
    api.translateOcrDocument.mockResolvedValue({
      ocrDocumentId: "ocr-1",
      translatedText: "你好",
      targetLanguage: "zh-Hans",
      provider: "DeepSeek Anthropic",
      model: "deepseek-flash",
      translatedAt: "2026-11-16T09:00:00Z",
      inputTokens: 12,
      outputTokens: 3,
      durationMs: 420,
    });
    api.cancelTranslation.mockResolvedValue(true);
    api.setSize.mockResolvedValue(undefined);
    api.setTitle.mockResolvedValue(undefined);
    eventApi.handlers.clear();
    eventApi.listen.mockImplementation(
      async (eventName: string, handler: (event: unknown) => void) => {
        eventApi.handlers.set(eventName, handler);
        return vi.fn();
      },
    );
  });

  it("自动翻译并展示译文", async () => {
    render(<OcrResult />);

    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenCalledWith(
        "ocr-1",
        "auto",
        "general",
        expect.any(String),
      ),
    );
    expect(api.translateOcrDocument).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByLabelText("模型译文")).toHaveValue("你好"),
    );
    expect(screen.getByText("翻译完成")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "代码编程" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("翻译方向"), {
      target: { value: "zh-en" },
    });
    fireEvent.change(screen.getByLabelText("翻译场景"), {
      target: { value: "technical" },
    });
    fireEvent.click(screen.getByRole("button", { name: "重新翻译" }));

    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenLastCalledWith(
        "ocr-1",
        "zh-en",
        "technical",
        expect.any(String),
      ),
    );
  });

  it("流式显示译文并可以停止翻译", async () => {
    let resolveTranslation:
      | ((value: Awaited<ReturnType<typeof api.translateOcrDocument>>) => void)
      | undefined;
    api.translateOcrDocument.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTranslation = resolve;
        }),
    );
    render(<OcrResult />);

    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByLabelText("翻译场景")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("翻译方向")).not.toBeInTheDocument();
    expect(screen.getByText("流式翻译中")).toBeInTheDocument();
    const requestId = api.translateOcrDocument.mock.calls[0][3] as string;
    await waitFor(() =>
      expect(eventApi.handlers.has("translation-delta")).toBe(true),
    );
    act(() => {
      eventApi.handlers.get("translation-delta")?.({
        payload: {
          requestId,
          documentId: "ocr-1",
          delta: "你好",
        },
      });
    });
    expect(screen.getByLabelText("模型译文")).toHaveValue("你好");

    fireEvent.click(screen.getByRole("button", { name: "停止翻译" }));
    await waitFor(() =>
      expect(api.cancelTranslation).toHaveBeenCalledWith(requestId),
    );
    expect(screen.getByText("翻译已取消")).toBeInTheDocument();

    await act(async () => {
      resolveTranslation?.({
        ocrDocumentId: "ocr-1",
        translatedText: "你好",
        targetLanguage: "zh-Hans",
        provider: "DeepSeek Anthropic",
        model: "deepseek-flash",
        translatedAt: "2026-11-16T09:00:00Z",
        inputTokens: 12,
        outputTokens: 3,
        durationMs: 420,
      });
    });
  });

  it("OCR 模式只显示原文区域，并可切换到翻译", async () => {
    api.getOcrResultSession.mockResolvedValue({
      documentId: "ocr-1",
      captureId: "capture-1",
      resultMode: "ocr",
      path: "/tmp/capture.png",
      text: "Hello",
      originalText: "Hello",
      language: "en-US",
      engine: "Apple Vision",
      recognitionLevel: "accurate",
      confidence: 0.98,
      mode: "paragraph",
      durationMs: 120,
      captureWidth: 800,
      captureHeight: 600,
      copiedToClipboard: false,
      autoTranslate: false,
      translation: null,
    });
    render(<OcrResult />);

    expect(await screen.findByText("OCR 原文")).toBeInTheDocument();
    expect(screen.queryByLabelText("翻译场景")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("翻译方向")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("模型译文")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "翻译当前文字" }));

    await waitFor(() =>
      expect(api.setTitle).toHaveBeenCalledWith("截图翻译"),
    );
    expect(api.translateOcrDocument).toHaveBeenCalledWith(
      "ocr-1",
      "auto",
      "general",
      expect.any(String),
    );
    expect(await screen.findByLabelText("翻译场景")).toBeInTheDocument();
  });
});
