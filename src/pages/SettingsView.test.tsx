import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "./SettingsView";

const api = vi.hoisted(() => {
  const defaultSettings = {
    clipboardIntervalMs: 1000,
    clipboardPaused: false,
    shortcuts: {
      regionCapture: "F1",
      regionCaptureAlt: "Control+Alt+A",
      windowCapture: "F2",
      windowCaptureAlt: "Control+Alt+W",
      fullscreenCapture: "Control+Alt+F",
      longCapture: "Control+Alt+L",
      screenshotOcr: "Control+Alt+O",
      silentScreenshotOcr: "Control+Alt+Shift+O",
    },
  };
  const defaultTranslationConfig = {
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
    targetLanguage: "auto",
    glossary: "",
    apiKeyConfigured: false,
  };
  return {
    defaultSettings,
    defaultTranslationConfig,
    appInfo: vi.fn(),
    getAppSettings: vi.fn(),
    getTranslationModelConfig: vi.fn(),
    translateTestConnection: vi.fn(),
    updateAppSettings: vi.fn(),
    updateTranslationModelConfig: vi.fn(),
  };
});

vi.mock("../lib/tauri", () => ({
  appInfo: api.appInfo,
  defaultAppSettings: api.defaultSettings,
  defaultTranslationModelConfig: api.defaultTranslationConfig,
  getAppSettings: api.getAppSettings,
  getTranslationModelConfig: api.getTranslationModelConfig,
  translateTestConnection: api.translateTestConnection,
  updateAppSettings: api.updateAppSettings,
  updateTranslationModelConfig: api.updateTranslationModelConfig,
}));

describe("设置页", () => {
  beforeEach(() => {
    api.appInfo.mockResolvedValue({
      name: "柯基盒",
      version: "0.1.0",
      platform: "macos",
      logPath: "/tmp/corgibox.log",
    });
    api.getAppSettings.mockResolvedValue(api.defaultSettings);
    api.getTranslationModelConfig.mockResolvedValue(
      api.defaultTranslationConfig,
    );
    api.translateTestConnection.mockResolvedValue("你好");
    api.updateAppSettings.mockImplementation(async (settings) => settings);
    api.updateTranslationModelConfig.mockImplementation(async (config) => ({
      ...config,
      apiKeyConfigured: true,
    }));
  });

  it("可以切换剪贴板监控频率并保存", async () => {
    render(<SettingsView />);

    const frequent = await screen.findByRole("radio", { name: /0.5 秒/ });
    fireEvent.click(frequent);
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => {
      expect(api.updateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ clipboardIntervalMs: 500 }),
      );
    });
  });

  it("可以暂停剪贴板监听并保存", async () => {
    render(<SettingsView />);

    fireEvent.click(
      await screen.findByRole("switch", { name: "暂停剪贴板监听" }),
    );
    expect(
      screen.getByRole("switch", { name: "恢复剪贴板监听" }),
    ).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => {
      expect(api.updateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ clipboardPaused: true }),
      );
    });
  });

  it("显示当前应用版本", async () => {
    render(<SettingsView />);

    expect(await screen.findByText("v0.1.0")).toBeInTheDocument();
  });

  it("可以保存翻译 API Key 到本地数据库", async () => {
    render(<SettingsView />);

    const input = await screen.findByPlaceholderText("尚未配置");
    fireEvent.change(input, { target: { value: "test-key" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => {
      expect(api.updateTranslationModelConfig).toHaveBeenCalledWith(
        {
          baseUrl: "https://api.deepseek.com/anthropic",
          model: "deepseek-flash",
          targetLanguage: "auto",
          glossary: "",
        },
        "test-key",
      );
    });
    expect(screen.getByText("API Key 已配置")).toBeInTheDocument();
  });
});
