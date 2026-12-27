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
  getTranslationModelConfig: vi.fn(),
  showWindow: vi.fn(),
  setFocus: vi.fn(),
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
    setFocus: api.setFocus,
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
  getTranslationModelConfig: api.getTranslationModelConfig,
  showWindow: api.showWindow,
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
    api.getTranslationModelConfig.mockResolvedValue({
      baseUrl: "https://example.org",
      model: "demo",
      apiKeyConfigured: true,
      targetLanguage: "auto",
      chineseTarget: "en",
      foreignTarget: "zh-Hans",
    });
    api.updateOcrText.mockReset().mockResolvedValue(undefined);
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

  it("缺少密钥不发请求，保存设置后恢复窗口，点击重试才翻译当前草稿", async () => {
    const config = await api.getTranslationModelConfig();
    api.getTranslationModelConfig.mockResolvedValue({
      ...config,
      apiKeyConfigured: false,
    });
    render(<OcrResult />);
    expect(await screen.findByText("尚未配置翻译服务")).toBeVisible();
    expect(screen.getByText(/填写 API Key/)).toBeVisible();
    expect(api.translateOcrDocument).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("OCR 识别文本"), {
      target: { value: "draft" },
    });
    fireEvent.change(screen.getByLabelText("目标语言"), {
      target: { value: "ko" },
    });
    fireEvent.click(screen.getByText("前往配置"));
    await waitFor(() =>
      expect(api.showWindow).toHaveBeenCalledWith("translation"),
    );
    expect(api.setAlwaysOnTop).toHaveBeenCalledWith(false);
    api.getTranslationModelConfig.mockResolvedValue(config);
    act(() =>
      eventApi.handlers.get("translation-config-changed")?.({ payload: null }),
    );
    await screen.findByText("翻译设置已更新");
    expect(api.setAlwaysOnTop).toHaveBeenLastCalledWith(true);
    expect(api.setFocus).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("OCR 识别文本")).toHaveValue("draft");
    expect(screen.getByLabelText("目标语言")).toHaveValue("ko");
    expect(api.translateOcrDocument).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("重试翻译"));
    await screen.findByText("翻译完成");
    expect(api.updateOcrText).toHaveBeenCalledWith("ocr-1", "draft");
    expect(api.translateOcrDocument).toHaveBeenCalledOnce();
    expect(api.translateOcrDocument).toHaveBeenCalledWith(
      "ocr-1",
      { source: "auto", target: "ko" },
      "general",
      expect.any(String),
    );
  });

  it.each([
    ["model", "模型名称"],
    ["baseUrl", "服务地址"],
  ])("从 OCR 翻译时拦截空白 %s，未保存返回仍可配置", async (field, hint) => {
    api.getOcrResultSession.mockResolvedValue({
      ...(await api.getOcrResultSession()),
      autoTranslate: false,
      resultMode: "ocr",
    });
    api.getTranslationModelConfig.mockResolvedValue({
      ...(await api.getTranslationModelConfig()),
      [field]: " ",
    });
    render(<OcrResult />);
    fireEvent.click(await screen.findByText("翻译当前文字"));
    await screen.findByText(new RegExp("填写" + hint));
    fireEvent.click(screen.getByText("前往配置"));
    await waitFor(() => expect(api.showWindow).toHaveBeenCalledOnce());
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByText("前往配置")).toBeVisible();
    expect(api.setAlwaysOnTop).toHaveBeenLastCalledWith(true);
    expect(api.translateOcrDocument).not.toHaveBeenCalled();
  });

  it("流式请求失败后明确提示，打开设置失败不丢原文，重试恢复", async () => {
    let refuse!: (e: string) => void;
    api.translateOcrDocument.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    render(<OcrResult />);
    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenCalledOnce(),
    );
    const requestId = api.translateOcrDocument.mock.calls[0][3];
    act(() =>
      eventApi.handlers.get("translation-delta")?.({
        payload: { requestId, documentId: "ocr-1", delta: "半段" },
      }),
    );
    await act(async () => refuse("翻译连接中断，请检查网络后重试"));
    expect(screen.getByRole("alert")).toHaveTextContent("翻译连接中断");
    expect(screen.getByDisplayValue("半段")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("译文不完整");
    api.showWindow.mockRejectedValueOnce("窗口不可用");
    fireEvent.click(screen.getByText("打开翻译设置"));
    await screen.findByText(/无法打开翻译设置/);
    expect(api.setAlwaysOnTop).toHaveBeenLastCalledWith(true);
    expect(screen.getByLabelText("OCR 识别文本")).toHaveValue("Hello");
    fireEvent.click(screen.getByText("重试翻译"));
    await screen.findByText("翻译完成");
  });

  it("修改原文立即撤销旧译文，失败保留草稿，可重试保存关闭", async () => {
    render(<OcrResult />);
    await screen.findByText("翻译完成");
    api.updateOcrText.mockRejectedValueOnce("写入失败");
    fireEvent.change(screen.getByLabelText("OCR 识别文本"), {
      target: { value: "new" },
    });
    expect(screen.getByLabelText("模型译文")).not.toHaveValue("你好");
    fireEvent.click(screen.getByLabelText("关闭 OCR 窗口"));
    expect(await screen.findByText("重试保存")).toBeVisible();
    expect(api.hide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("重试保存"));
    await screen.findByText("修改已保存");
    fireEvent.click(screen.getByText("恢复识别原文"));
    fireEvent.click(screen.getByLabelText("关闭 OCR 窗口"));
    await waitFor(() => expect(api.hide).toHaveBeenCalledTimes(1));
    expect(api.updateOcrText).toHaveBeenLastCalledWith("ocr-1", "Hello");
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
    expect(
      screen.getByRole("option", { name: "代码编程" }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("原文语言"), {
      target: { value: "zh-Hans" },
    });
    fireEvent.change(screen.getByLabelText("目标语言"), {
      target: { value: "en" },
    });
    fireEvent.change(screen.getByLabelText("翻译场景"), {
      target: { value: "technical" },
    });
    fireEvent.click(screen.getByRole("button", { name: "翻译" }));

    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenLastCalledWith(
        "ocr-1",
        { source: "zh-Hans", target: "en" },
        "technical",
        expect.any(String),
      ),
    );
  });

  it("交换语言时保留原文，仅在确认翻译后提交新方向", async () => {
    render(<OcrResult />);
    await screen.findByText("翻译完成");
    for (const name of ["原文语言", "目标语言", "识别语言"]) {
      expect(
        screen.getByLabelText(name).querySelectorAll("option"),
      ).toHaveLength(12);
    }
    fireEvent.click(screen.getByLabelText("交换语言"));
    expect(screen.getByLabelText("原文语言")).toHaveValue("zh-Hans");
    expect(screen.getByLabelText("目标语言")).toHaveValue("en");
    expect(screen.getByLabelText("OCR 识别文本")).toHaveValue("Hello");
    expect(api.translateOcrDocument).toHaveBeenCalledTimes(1);
  });

  it("手动指定目标不改变默认目标提示，调整原文语言时重算智能方向", async () => {
    api.getTranslationModelConfig.mockResolvedValue({
      baseUrl: "https://example.org",
      model: "demo",
      apiKeyConfigured: true,
      targetLanguage: "auto",
      chineseTarget: "ko",
      foreignTarget: "ja",
    });
    api.getOcrResultSession.mockResolvedValue({
      ...(await api.getOcrResultSession()),
      language: null,
      autoTranslate: false,
    });
    render(<OcrResult />);
    await screen.findByText("默认 · 日语");
    expect(screen.getByLabelText("交换语言")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("目标语言"), {
      target: { value: "pt" },
    });
    expect(screen.getByText("默认 · 日语")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("原文语言"), {
      target: { value: "zh-Hant" },
    });
    expect(screen.getByText("默认 · 韩语")).toBeInTheDocument();
    expect(screen.getByLabelText("目标语言")).toHaveValue("pt");
    expect(api.translateOcrDocument).not.toHaveBeenCalled();
  });

  it("切换语言后丢弃旧请求的流式和最终结果", async () => {
    let finish!: (v: unknown) => void;
    api.translateOcrDocument.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<OcrResult />);
    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenCalledTimes(1),
    );
    const requestId = api.translateOcrDocument.mock.calls[0][3];
    fireEvent.change(screen.getByLabelText("目标语言"), {
      target: { value: "fr" },
    });
    expect(api.cancelTranslation).toHaveBeenCalledWith(requestId);
    act(() =>
      eventApi.handlers.get("translation-delta")?.({
        payload: { requestId, documentId: "ocr-1", delta: "过期" },
      }),
    );
    expect(screen.getByLabelText("模型译文")).not.toHaveValue("过期");
    fireEvent.click(screen.getByRole("button", { name: "翻译" }));
    await screen.findByText("翻译完成");
    await act(async () => finish({ translatedText: "旧结果" }));
    expect(screen.getByLabelText("模型译文")).toHaveValue("你好");
    expect(api.translateOcrDocument).toHaveBeenLastCalledWith(
      "ocr-1",
      { source: "auto", target: "fr" },
      "general",
      expect.any(String),
    );
  });

  it("指定日语重新识别后按原有方向和场景翻译一次", async () => {
    api.ocrRecognizeCapture.mockResolvedValue({
      ...(await api.getOcrResultSession()),
      documentId: "ocr-2",
      language: "ja",
      text: "設定",
      originalText: "設定",
    });
    render(<OcrResult />);
    await screen.findByText("翻译完成");
    for (const [name, value] of [
      ["原文语言", "ja"],
      ["目标语言", "ko"],
      ["翻译场景", "technical"],
      ["识别语言", "ja"],
    ]) {
      fireEvent.change(screen.getByLabelText(name), { target: { value } });
    }
    fireEvent.click(screen.getByText("重新识别文字"));
    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenCalledTimes(2),
    );
    expect(api.ocrRecognizeCapture).toHaveBeenCalledWith({
      captureId: "capture-1",
      force: true,
      autoTranslate: true,
      options: { mode: "raw", retryDocumentId: "ocr-1", languages: ["ja"] },
    });
    expect(api.translateOcrDocument).toHaveBeenLastCalledWith(
      "ocr-2",
      { source: "ja", target: "ko" },
      "technical",
      expect.any(String),
    );
    expect(screen.getByLabelText("OCR 识别文本")).toHaveValue("設定");
    expect(screen.getByLabelText("识别语言")).toHaveValue("ja");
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
    expect(screen.getByLabelText("翻译场景")).toBeEnabled();
    expect(screen.getByLabelText("目标语言")).toBeEnabled();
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
    expect(screen.queryByLabelText("原文语言")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("模型译文")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "翻译当前文字" }));

    await waitFor(() => expect(api.setTitle).toHaveBeenCalledWith("截图翻译"));
    await waitFor(() =>
      expect(api.translateOcrDocument).toHaveBeenCalledWith(
        "ocr-1",
        "auto",
        "general",
        expect.any(String),
      ),
    );
    expect(await screen.findByLabelText("翻译场景")).toBeInTheDocument();
  });
});
