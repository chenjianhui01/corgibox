import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OcrResult } from "./OcrResult";

const api = vi.hoisted(() => ({
  copyOcrText: vi.fn(),
  copyTranslationText: vi.fn(),
  getOcrResultSession: vi.fn(),
  ocrRecognizeCapture: vi.fn(),
  translateOcrDocument: vi.fn(),
  updateOcrText: vi.fn(),
  hide: vi.fn(),
  setAlwaysOnTop: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    hide: api.hide,
    setAlwaysOnTop: api.setAlwaysOnTop,
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

vi.mock("../lib/tauri", () => ({
  copyOcrText: api.copyOcrText,
  copyTranslationText: api.copyTranslationText,
  getOcrResultSession: api.getOcrResultSession,
  ocrRecognizeCapture: api.ocrRecognizeCapture,
  translateOcrDocument: api.translateOcrDocument,
  updateOcrText: api.updateOcrText,
}));

describe("OCR 翻译结果", () => {
  beforeEach(() => {
    api.getOcrResultSession.mockResolvedValue({
      documentId: "ocr-1",
      captureId: "capture-1",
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
  });

  it("自动翻译并展示译文", async () => {
    render(<OcrResult />);

    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenCalledWith("ocr-1", "auto"),
    );
    expect(api.translateOcrDocument).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByLabelText("模型译文")).toHaveValue("你好"),
    );
    expect(screen.getByText("翻译完成")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("翻译方向"), {
      target: { value: "zh-en" },
    });
    fireEvent.click(screen.getByRole("button", { name: "重新翻译" }));

    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenLastCalledWith(
        "ocr-1",
        "zh-en",
      ),
    );
  });
});
