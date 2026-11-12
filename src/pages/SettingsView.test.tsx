import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "./SettingsView";

const api = vi.hoisted(() => {
  const defaultSettings = {
    clipboardIntervalMs: 1000,
    shortcuts: {
      quickPanel: "Control+Alt+Space",
      regionCapture: "F1",
      regionCaptureAlt: "Control+Alt+A",
      windowCapture: "F2",
      windowCaptureAlt: "Control+Alt+W",
      fullscreenCapture: "Control+Alt+F",
      screenshotOcr: "Control+Alt+O",
      silentScreenshotOcr: "Control+Alt+Shift+O",
    },
  };
  return {
    defaultSettings,
    appInfo: vi.fn(),
    getAppSettings: vi.fn(),
    updateAppSettings: vi.fn(),
  };
});

vi.mock("../lib/tauri", () => ({
  appInfo: api.appInfo,
  defaultAppSettings: api.defaultSettings,
  getAppSettings: api.getAppSettings,
  updateAppSettings: api.updateAppSettings,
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
    api.updateAppSettings.mockImplementation(async (settings) => settings);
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
    expect(
      screen.getByText("设置已保存，快捷键与剪贴板监控已生效"),
    ).toBeInTheDocument();
  });

  it("可以录入并保存新的快捷键", async () => {
    render(<SettingsView />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: /修改快速面板快捷键/,
      }),
    );
    fireEvent.keyDown(window, {
      key: "K",
      code: "KeyK",
      ctrlKey: true,
      altKey: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => {
      expect(api.updateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          shortcuts: expect.objectContaining({
            quickPanel: "Control+Alt+K",
          }),
        }),
      );
    });
  });

  it("显示当前应用版本", async () => {
    render(<SettingsView />);

    expect(await screen.findByText("v0.1.0")).toBeInTheDocument();
  });
});
