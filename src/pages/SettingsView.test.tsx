import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "./SettingsView";

const api = vi.hoisted(() => {
  const defaultSettings = {
    clipboardIntervalMs: 1000,
    trayClick: "main",
    clipboardPaused: false,
    historyAutoCleanupDays: 0,
    historyStorageWarningBytes: 2 * 1024 * 1024 * 1024,
    historyPreserveFavorites: true,
    historyPreservePinned: true,
    shortcuts: {
      quickPanel: "Control+Alt+Space",
      regionCapture: "F1",
      windowCapture: "",
      windowCaptureAlt: "",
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
    toggleClipboardMonitor: vi.fn(),
    appInfo: vi.fn(),
    cleanupHistoryBefore: vi.fn(),
    cleanupStorageOrphans: vi.fn(),
    repairClipboardHistory: vi.fn(),
    confirmAction: vi.fn(),
    getAppSettings: vi.fn(),
    getAutostartEnabled: vi.fn(),
    getHistoryMaintenanceStatus: vi.fn(),
    getStorageSummary: vi.fn(),
    getTranslationModelConfig: vi.fn(),
    openDataFolder: vi.fn(),
    previewHistoryCleanup: vi.fn(),
    setAutostartEnabled: vi.fn(),
    translateTestConnection: vi.fn(),
    updateAppSettings: vi.fn(),
    updateTranslationModelConfig: vi.fn(),
    writeDiagnosticLog: vi.fn(),
  };
});

vi.mock("../lib/tauri", () => ({
  toggleClipboardMonitor: api.toggleClipboardMonitor,
  appInfo: api.appInfo,
  isTauri: () => false,
  cleanupHistoryBefore: api.cleanupHistoryBefore,
  cleanupStorageOrphans: api.cleanupStorageOrphans,
  repairClipboardHistory: api.repairClipboardHistory,
  confirmAction: api.confirmAction,
  defaultAppSettings: api.defaultSettings,
  defaultTranslationModelConfig: api.defaultTranslationConfig,
  getAppSettings: api.getAppSettings,
  getAutostartEnabled: api.getAutostartEnabled,
  getHistoryMaintenanceStatus: api.getHistoryMaintenanceStatus,
  getStorageSummary: api.getStorageSummary,
  getTranslationModelConfig: api.getTranslationModelConfig,
  openDataFolder: api.openDataFolder,
  previewHistoryCleanup: api.previewHistoryCleanup,
  setAutostartEnabled: api.setAutostartEnabled,
  translateTestConnection: api.translateTestConnection,
  updateAppSettings: api.updateAppSettings,
  updateTranslationModelConfig: api.updateTranslationModelConfig,
  writeDiagnosticLog: api.writeDiagnosticLog,
}));

describe("设置页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.appInfo.mockResolvedValue({
      name: "柯基盒",
      version: "0.1.0",
      platform: "macos",
      logPath: "/tmp/corgibox.log",
    });
    api.getAppSettings.mockResolvedValue(api.defaultSettings);
    api.getAutostartEnabled.mockResolvedValue(false);
    api.getHistoryMaintenanceStatus.mockResolvedValue({
      lastRunAt: "2026-12-07T01:00:00Z",
      success: true,
      deletedActivities: 3,
      releasedBytes: 4 * 1024 * 1024,
      cutoff: "2026-09-08T00:00:00Z",
      message: null,
    });
    api.setAutostartEnabled.mockImplementation(
      async (enabled: boolean) => enabled,
    );
    api.getStorageSummary.mockResolvedValue({
      totalBytes: 256 * 1024 * 1024,
      databaseBytes: 12 * 1024 * 1024,
      captureBytes: 150 * 1024 * 1024,
      clipboardBytes: 70 * 1024 * 1024,
      annotationBytes: 2 * 1024 * 1024,
      previewBytes: 3 * 1024 * 1024,
      logBytes: 5 * 1024 * 1024,
      transientBytes: 4 * 1024 * 1024,
      otherBytes: 10 * 1024 * 1024,
      activityCount: 120,
      captureCount: 80,
      clipboardCount: 40,
      ocrCount: 12,
      orphanClipboardCount: 0,
    });
    api.previewHistoryCleanup.mockResolvedValue({
      activityCount: 8,
      captureCount: 5,
      clipboardCount: 3,
      estimatedBytes: 12 * 1024 * 1024,
      cutoff: "2026-09-08T00:00:00Z",
    });
    api.confirmAction.mockResolvedValue(true);
    api.cleanupHistoryBefore.mockResolvedValue({
      deletedActivities: 8,
      deletedCaptures: 5,
      deletedClipboardItems: 3,
      releasedBytes: 12 * 1024 * 1024,
      cutoff: "2026-09-08T00:00:00Z",
    });
    api.cleanupStorageOrphans.mockResolvedValue({
      removedFiles: 2,
      releasedBytes: 1024,
    });
    api.openDataFolder.mockResolvedValue(undefined);
    api.writeDiagnosticLog.mockResolvedValue(undefined);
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

  it("保留截图主快捷键并移除截图备用项", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "快捷键" }));
    expect(
      await screen.findByRole("button", { name: "修改截图快捷键，当前F1" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("截图（备用）")).not.toBeInTheDocument();
  });

  it("可以切换剪贴板监控频率并保存", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "剪贴板" }));

    const frequent = await screen.findByRole("radio", { name: /0.5 秒/ });
    fireEvent.click(frequent);
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => {
      expect(api.updateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ clipboardIntervalMs: 500 }),
      );
    });
  });

  it("来源应用黑名单随剪贴板分类保存", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "剪贴板" }));
    fireEvent.change(await screen.findByLabelText("来源应用黑名单"), {
      target: { value: "密码管理器\ncom.example.secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() =>
      expect(api.updateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          clipboardExcludedApps: ["密码管理器", "com.example.secret"],
        }),
      ),
    );
  });

  it("可以立即暂停剪贴板监听", async () => {
    api.toggleClipboardMonitor.mockResolvedValue(true);
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "剪贴板" }));

    fireEvent.click(
      await screen.findByRole("switch", { name: "暂停剪贴板监听" }),
    );
    expect(
      await screen.findByRole("switch", { name: "恢复剪贴板监听" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(api.toggleClipboardMonitor).toHaveBeenCalledOnce();
    expect(api.updateAppSettings).not.toHaveBeenCalled();
  });

  it("可以立即开启开机自启", async () => {
    render(<SettingsView />);

    const toggle = await screen.findByRole("switch", {
      name: "开启开机自启",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(api.setAutostartEnabled).toHaveBeenCalledWith(true),
    );
    expect(
      screen.getByRole("switch", { name: "关闭开机自启" }),
    ).toHaveAttribute("aria-checked", "true");
  });

  it("展示存储占用并确认后清理过期历史", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));

    expect(await screen.findByText("256 MB")).toBeInTheDocument();
    const cleanupType = screen.getByLabelText("历史清理类型");
    fireEvent.change(cleanupType, { target: { value: "clipboard" } });
    await waitFor(() => expect(cleanupType).toHaveValue("clipboard"));
    fireEvent.click(screen.getByRole("button", { name: "清理历史" }));

    await waitFor(() =>
      expect(api.previewHistoryCleanup).toHaveBeenCalledWith(
        90,
        true,
        true,
        "clipboard",
      ),
    );
    await waitFor(() =>
      expect(api.cleanupHistoryBefore).toHaveBeenCalledWith(
        90,
        true,
        true,
        "clipboard",
      ),
    );
    expect(api.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining("8 条历史记录"),
      "清理历史记录",
    );
  });

  it("没有可清理记录时显示明确反馈", async () => {
    api.cleanupHistoryBefore.mockClear();
    api.previewHistoryCleanup.mockResolvedValue({
      activityCount: 0,
      captureCount: 0,
      clipboardCount: 0,
      estimatedBytes: 0,
      cutoff: "2026-09-08T00:00:00Z",
    });
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));

    fireEvent.click(await screen.findByRole("button", { name: "清理历史" }));

    expect(
      await screen.findByText("90 天前没有可清理的历史记录"),
    ).toBeInTheDocument();
    expect(
      screen
        .getByText("90 天前没有可清理的历史记录")
        .closest(".storage-status"),
    ).not.toBeNull();
    expect(api.cleanupHistoryBefore).not.toHaveBeenCalled();
  });

  it("发现缺失主记录时需确认才可备份恢复，成功后刷新统计", async () => {
    const summary = await api.getStorageSummary();
    api.getStorageSummary.mockResolvedValueOnce({
      ...summary,
      orphanClipboardCount: 1,
    });
    api.confirmAction.mockResolvedValueOnce(false);
    api.repairClipboardHistory.mockResolvedValue(1);
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));
    const button = await screen.findByRole("button", {
      name: "备份并恢复记录",
    });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(api.repairClipboardHistory).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(
      await screen.findByText(/已恢复 1 条剪贴板记录/),
    ).toBeInTheDocument();
    expect(api.repairClipboardHistory).toHaveBeenCalledOnce();
    expect(button).not.toBeInTheDocument();
  });

  it("确认后可以清理孤儿文件", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));

    fireEvent.click(
      await screen.findByRole("button", { name: "清理孤儿文件" }),
    );

    await waitFor(() => expect(api.cleanupStorageOrphans).toHaveBeenCalled());
    expect(api.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining("历史记录本身不会删除"),
      "清理孤儿文件",
    );
  });

  it("可以保存自动清理和收藏置顶保护策略", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));

    fireEvent.change(await screen.findByLabelText("自动清理历史策略"), {
      target: { value: "90" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "自动清理保留收藏" }));
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() =>
      expect(api.updateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          historyAutoCleanupDays: 90,
          historyPreserveFavorites: false,
          historyPreservePinned: true,
        }),
      ),
    );
  });

  it("显示最近一次自动清理结果", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));

    expect(await screen.findByText("最近一次自动清理")).toBeInTheDocument();
    expect(screen.getByText(/删除 3 条 · 释放 4.0 MB/)).toBeInTheDocument();
  });

  it("历史文件超过预警线时显示提示", async () => {
    api.getAppSettings.mockResolvedValue({
      ...api.defaultSettings,
      historyStorageWarningBytes: 100 * 1024 * 1024,
    });
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));

    expect(
      await screen.findByText("历史文件已超过容量预警线"),
    ).toBeInTheDocument();
  });

  it("显示当前应用版本", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "关于" }));

    expect(await screen.findByText("v0.1.0")).toBeInTheDocument();
  });

  it("可以保存翻译 API Key 到本地数据库", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "翻译" }));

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

  it("分类保存只应用当前页的值并保留其他草稿", async () => {
    render(<SettingsView />);
    fireEvent.click(
      await screen.findByRole("radio", { name: "剪贴板快速面板" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "剪贴板" }));
    fireEvent.click(screen.getByRole("radio", { name: /0.5 秒/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await screen.findByText("已保存剪贴板设置");
    expect(api.updateAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({ trayClick: "main", clipboardIntervalMs: 500 }),
    );
    fireEvent.click(screen.getByRole("button", { name: /通用/ }));
    expect(
      screen.getByRole("radio", { name: "剪贴板快速面板" }),
    ).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() =>
      expect(api.updateAppSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          trayClick: "quickPanel",
          clipboardIntervalMs: 500,
        }),
      ),
    );
  });
  it("翻译配置异常时仍可修改快捷键，冲突时提示", async () => {
    api.getTranslationModelConfig.mockRejectedValueOnce(new Error("测试失败"));
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "翻译" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "快捷键" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /修改剪贴板快速面板快捷键/ }),
    );
    fireEvent.keyDown(window, { key: "F1", code: "F1" });
    expect(screen.getByRole("status")).toHaveTextContent("该快捷键已用于截图");
  });
});
