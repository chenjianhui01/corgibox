import { locale, setInterfaceLanguage } from "../lib/i18n";
import { searchSettings } from "../lib/settingsSearch";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "./SettingsView";
import { entries, tabs } from "../lib/settingsSearch";

const api = vi.hoisted(() => {
  const defaultSettings = {
    gif: {
      fps: 10,
      seconds: 30,
      maxEdge: 1280,
      countdown: 3,
      cursor: true,
      preview: true,
      history: true,
      copy: false,
    },
    clipboardIntervalMs: 1000,
    trayClick: "main",
    trayHiddenItems: [],
    keepAwake: {
      mode: "display",
      minutes: 60,
      indicator: true,
      remind: false,
      notifyOnExpiry: false,
      protect: true,
      threshold: 15,
      onLock: "keep",
      stopOnUnplug: false,
      longReminder: true,
    },
    clipboardPaused: false,
    historyAutoCleanupDays: 0,
    historyStorageWarningBytes: 2 * 1024 * 1024 * 1024,
    historyPreserveFavorites: true,
    historyPreservePinned: true,
    shortcuts: {
      keepAwake: "",
      quickPanel: "Control+Alt+Space",
      regionCapture: "F1",
      windowCapture: "",
      windowCaptureAlt: "",
      fullscreenCapture: "Control+Alt+F",
      longCapture: "Control+Alt+L",
      gifCapture: "Control+Alt+G",
      screenshotOcr: "Control+Alt+O",
      silentScreenshotOcr: "Control+Alt+Shift+O",
    },
  };
  const defaultTranslationConfig = {
    baseUrl: "https://api.deepseek.com/anthropic",
    model: "deepseek-flash",
    targetLanguage: "auto",
    chineseTarget: "en",
    foreignTarget: "zh-Hans",
    glossary: "",
    apiKeyConfigured: false,
  };
  return {
    defaultSettings,
    defaultTranslationConfig,
    toggleClipboardMonitor: vi.fn(),
    appInfo: vi.fn(),
    isTauri: vi.fn(),
    runtimeDiagnostics: vi.fn(),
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
    clearDictionaryCache: vi.fn(),
    updateAppSettings: vi.fn(),
    updateTranslationModelConfig: vi.fn(),
    writeDiagnosticLog: vi.fn(),
  };
});

vi.mock("../lib/tauri", () => ({
  toggleClipboardMonitor: api.toggleClipboardMonitor,
  appInfo: api.appInfo,
  isTauri: api.isTauri,
  runtimeDiagnostics: api.runtimeDiagnostics,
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
  clearDictionaryCache: api.clearDictionaryCache,
  updateAppSettings: api.updateAppSettings,
  updateTranslationModelConfig: api.updateTranslationModelConfig,
  writeDiagnosticLog: api.writeDiagnosticLog,
}));

describe("设置页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.isTauri.mockReturnValue(false);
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
      confirmation: "preview-token",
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

  it("界面语言只在保存成功后切换，支持搜索并切回中文", async () => {
    const { unmount } = render(<SettingsView />);
    try {
      const select = await screen.findByRole("combobox", { name: "界面语言" });
      expect(select).toHaveValue("zh-CN");
      fireEvent.change(select, { target: { value: "en" } });
      expect(locale()).toBe("zh-CN");
      api.updateAppSettings.mockRejectedValueOnce("无法保存设置");
      fireEvent.click(screen.getByText("保存设置"));
      await screen.findByText(/无法保存设置/);
      expect(locale()).toBe("zh-CN");
      fireEvent.click(screen.getByText("保存设置"));
      const english = await screen.findByRole("combobox", {
        name: "Interface language",
      });
      expect(document.documentElement.lang).toBe("en");
      expect(screen.getByText("General")).toBeVisible();
      expect(
        searchSettings("interface language", { diagnostics: false })[0].id,
      ).toBe("ui-language");
      expect(api.updateTranslationModelConfig).not.toHaveBeenCalled();
      fireEvent.change(english, { target: { value: "zh-CN" } });
      fireEvent.click(screen.getByText("Save settings"));
      expect(await screen.findByText("界面语言")).toBeVisible();
    } finally {
      unmount();
      setInterfaceLanguage("zh-CN");
    }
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

  it("来源应用黑名单随隐私分类保存", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "隐私与安全" }));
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
        "preview-token",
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

  it("开启自动清理先预览，取消不会保存或删除", async () => {
    api.confirmAction.mockResolvedValueOnce(false);
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "历史与存储" }));
    fireEvent.change(await screen.findByLabelText("自动清理历史策略"), {
      target: { value: "30" },
    });
    fireEvent.click(screen.getByText("保存设置"));
    await waitFor(() =>
      expect(api.confirmAction).toHaveBeenCalledWith(
        expect.stringContaining("预计删除 8 条"),
        "确认自动清理策略",
      ),
    );
    expect(api.updateAppSettings).not.toHaveBeenCalled();
    expect(api.cleanupHistoryBefore).not.toHaveBeenCalled();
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

  it("11 种语言支持智能偏好，切换固定目标时保留两条规则", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "翻译" }));
    const target = await screen.findByLabelText("默认目标语言");
    const chinese = screen.getByLabelText("中文原文译为");
    const foreign = screen.getByLabelText("外文原文译为");
    expect(target.querySelectorAll("option")).toHaveLength(12);
    for (const field of [chinese, foreign])
      expect(field.querySelectorAll("option")).toHaveLength(11);
    fireEvent.change(chinese, { target: { value: "ja" } });
    fireEvent.change(foreign, { target: { value: "zh-Hant" } });
    fireEvent.change(target, { target: { value: "ko" } });
    expect(chinese).toBeDisabled();
    expect(foreign).toBeDisabled();
    fireEvent.change(target, { target: { value: "auto" } });
    expect(chinese).toHaveValue("ja");
    expect(foreign).toHaveValue("zh-Hant");
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() =>
      expect(api.updateTranslationModelConfig.mock.calls[0]?.[0]).toMatchObject(
        {
          targetLanguage: "auto",
          chineseTarget: "ja",
          foreignTarget: "zh-Hant",
        },
      ),
    );
  });

  it("可以保存翻译 API Key 到本地数据库", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "翻译" }));

    const input = await screen.findByPlaceholderText("尚未配置");
    fireEvent.change(screen.getByLabelText("默认翻译模式"), {
      target: { value: "dictionary" },
    });
    fireEvent.click(screen.getByRole("button", { name: "清空词典缓存" }));
    expect(api.clearDictionaryCache).toHaveBeenCalledOnce();
    await screen.findByText("已清空词典缓存");
    fireEvent.change(screen.getByLabelText("词典释义详细程度"), {
      target: { value: "detailed" },
    });
    fireEvent.change(input, { target: { value: "fixture-only" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => {
      expect(api.updateTranslationModelConfig).toHaveBeenCalledWith(
        {
          baseUrl: "https://api.deepseek.com/anthropic",
          model: "deepseek-flash",
          targetLanguage: "auto",
          chineseTarget: "en",
          foreignTarget: "zh-Hans",
          glossary: "",
          translationMode: "dictionary",
          dictionaryDetail: "detailed",
        },
        "fixture-only",
      );
    });
    expect(screen.getByText("API Key 已配置")).toBeInTheDocument();
  });

  it("右键菜单默认全选，按菜单顺序保存隐藏项，保留左键行为与快捷键", async () => {
    render(<SettingsView />);
    await screen.findByText("已选 14/14 项");
    const save = screen.getByRole("button", { name: "保存设置" });
    const capture = screen.getByRole("checkbox", { name: "截图" });
    const pins = screen.getByRole("checkbox", { name: "桌面贴图" });
    expect(capture).toBeChecked();
    expect(save).toBeDisabled();
    fireEvent.click(pins);
    fireEvent.click(capture);
    expect(screen.getByText("已选 12/14 项")).toBeVisible();
    expect(api.updateAppSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "截图" }));
    fireEvent.click(save);
    await screen.findByText("已保存通用设置");
    expect(api.updateAppSettings).toHaveBeenCalledWith({
      ...api.defaultSettings,
      trayClick: "capture",
      trayHiddenItems: ["capture", "pins"],
    });
    expect(save).toBeDisabled();
    fireEvent.click(capture);
    fireEvent.click(capture);
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByText("恢复本页默认"));
    expect(capture).toBeChecked();
    expect(pins).toBeChecked();
    expect(save).toBeEnabled();
  });
  it("右键菜单读取保存偏好，全部隐藏只影响可选项，失败时可重试", async () => {
    api.getAppSettings.mockResolvedValueOnce({
      ...api.defaultSettings,
      trayHiddenItems: ["logs"],
    });
    render(<SettingsView />);
    await screen.findByText("已选 13/14 项");
    expect(
      screen.getByRole("checkbox", { name: "日志与诊断" }),
    ).not.toBeChecked();
    fireEvent.click(screen.getByText("全部显示"));
    expect(screen.getByText("全部显示")).toBeDisabled();
    fireEvent.click(screen.getByText("全部隐藏"));
    expect(screen.getByText("已选 0/14 项")).toBeVisible();
    expect(screen.getByText("全部隐藏")).toBeDisabled();
    api.updateAppSettings.mockRejectedValueOnce("无法更新菜单");
    const save = screen.getByRole("button", { name: "保存设置" });
    fireEvent.click(save);
    await screen.findByText(/保存失败.*无法更新菜单/);
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await screen.findByText("已保存通用设置");
    expect(api.updateAppSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        trayHiddenItems: [
          "show",
          "capture",
          "full",
          "long",
          "gif",
          "ocr",
          "silent",
          "screenshots",
          "pins",
          "quick",
          "pause",
          "awake",
          "logs",
          "about",
        ],
      }),
    );
  });
  it("保持唤醒单独保存和恢复默认，保留通用页菜单草稿", async () => {
    render(<SettingsView />);
    const tray = await screen.findByRole("checkbox", { name: "保持唤醒" });
    expect(screen.queryByLabelText("默认持续时间")).toBeNull();
    fireEvent.click(tray);
    fireEvent.click(screen.getByRole("button", { name: "保持唤醒" }));
    expect(screen.queryByText("启动与运行")).toBeNull();
    const duration = screen.getByLabelText("默认持续时间");
    fireEvent.change(duration, { target: { value: "120" } });
    fireEvent.click(screen.getByText("恢复本页默认"));
    expect(duration).toHaveValue("60");
    fireEvent.change(duration, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await screen.findByText("已保存保持唤醒设置");
    expect(api.updateAppSettings).toHaveBeenLastCalledWith({
      ...api.defaultSettings,
      keepAwake: { ...api.defaultSettings.keepAwake, minutes: 30 },
    });
    fireEvent.click(screen.getByRole("button", { name: /通用/ }));
    expect(
      screen.getByRole("checkbox", { name: "保持唤醒" }),
    ).not.toBeChecked();
    expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
  });
  it("搜索低电量保护定位保持唤醒页，右键菜单搜索仍定位通用页", async () => {
    render(<SettingsView />);
    await screen.findByText("启动与运行");
    const search = screen.getByLabelText("搜索设置");
    fireEvent.change(search, { target: { value: "低电量保护" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(
      screen.getByRole("button", { name: "保持唤醒", pressed: true }),
    ).toBeVisible();
    expect(
      screen.getByLabelText("低电量阈值").closest("[data-setting]"),
    ).toHaveClass("setting-located");
    fireEvent.change(search, { target: { value: "右键 保持唤醒" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(
      screen.getByRole("button", { name: "通用", pressed: true }),
    ).toBeVisible();
    expect(
      screen.getByRole("checkbox", { name: "保持唤醒" }).closest("label"),
    ).toHaveClass("setting-located");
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
  it("快速面板快捷键只在快捷键页展示，搜索快速面板可直接定位", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "剪贴板" }));
    await screen.findByText("剪贴板监控");
    expect(screen.queryByText("剪贴板快速面板")).toBeNull();
    expect(screen.queryByTitle("修改快速面板快捷键")).toBeNull();
    const field = screen.getByLabelText("搜索设置");
    fireEvent.change(field, { target: { value: "快速面板" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(
      await screen.findByRole("button", {
        name: "修改剪贴板快速面板快捷键，当前⌃ + ⌥ + 空格",
      }),
    ).toBeVisible();
    expect(api.updateAppSettings).not.toHaveBeenCalled();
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
  it("搜索设置，单独保存截图偏好", async () => {
    render(<SettingsView />);
    const field = screen.getByLabelText("搜索设置");
    fireEvent.change(field, { target: { value: "吸附" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(await screen.findByLabelText("智能窗口吸附"));
    await waitFor(() =>
      expect(api.updateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ windowSnap: false }),
      ),
    );
    await screen.findByText(/已保存/);
  });
  it("权限归入通用，快捷键按实际组合键显示状态，重试只在点击时触发", async () => {
    api.isTauri.mockReturnValue(true);
    const shortcut = {
      label: "截图",
      accelerator: "F1",
      registered: false,
      error: null,
    };
    const result = {
      screenRecording: true,
      accessibility: false,
      shortcuts: [shortcut],
    };
    api.runtimeDiagnostics.mockResolvedValue(result);
    const { rerender } = render(<SettingsView />);
    await screen.findByText("系统权限");
    expect(screen.queryByText("重试未注册项")).toBeNull();
    const input = screen.getByLabelText("搜索设置");
    fireEvent.change(input, { target: { value: "权限" } });
    expect(screen.getByRole("button", { name: "通用" })).toBeVisible();
    expect(screen.getByRole("button", { name: "日志与诊断" })).toBeVisible();
    expect(screen.getByRole("option", { name: /系统权限$/ })).toBeVisible();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByText("快捷键"));
    await screen.findByText("未注册");
    expect(screen.queryByText("系统权限")).toBeNull();
    expect(api.runtimeDiagnostics).not.toHaveBeenCalledWith(true);
    api.runtimeDiagnostics.mockResolvedValueOnce({
      ...result,
      shortcuts: [{ ...shortcut, registered: true }],
    });
    fireEvent.click(screen.getByText("重试未注册项"));
    await screen.findByText("已注册");
    expect(screen.getByText(/检查完成 · 已注册 1 项/)).toBeVisible();
    expect(api.runtimeDiagnostics).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText("重试未注册项")).toBeNull();
    fireEvent.click(screen.getByLabelText("修改截图快捷键，当前F1"));
    fireEvent.keyDown(window, { key: "F9", code: "F9" });
    expect(screen.getByText("待保存")).toBeVisible();
    expect(screen.queryByText("已注册")).toBeNull();
    api.runtimeDiagnostics.mockResolvedValue({
      ...result,
      shortcuts: [{ ...shortcut, accelerator: "F9", registered: true }],
    });
    fireEvent.click(screen.getByText("保存设置"));
    await screen.findByText("已注册");
    expect(api.runtimeDiagnostics).toHaveBeenLastCalledWith(false);
    rerender(<SettingsView active={false} />);
    api.runtimeDiagnostics.mockClear();
    fireEvent.focus(window);
    expect(api.runtimeDiagnostics).not.toHaveBeenCalled();
  });
  it("每个静态结果在对应分类有且仅有一个定位目标", async () => {
    api.isTauri.mockReturnValue(true);
    api.runtimeDiagnostics.mockResolvedValue({
      screenRecording: true,
      accessibility: true,
      shortcuts: [],
    });
    const { container } = render(<SettingsView />);
    await screen.findByText("系统权限");
    for (const [tab, name] of tabs) {
      if (tab === "logs") api.isTauri.mockReturnValue(false);
      fireEvent.click(screen.getByRole("button", { name }));
      const targets = entries.filter(
        (item) =>
          item.tab === tab &&
          !item.id.startsWith("category-") &&
          !item.shortcut?.startsWith("windowCapture") &&
          !item.requires,
      );
      await waitFor(() => {
        for (const item of targets) {
          expect(
            container.querySelectorAll('[data-setting="' + item.id + '"]'),
            item.id,
          ).toHaveLength(1);
        }
      });
    }
  });
  it("鼠标悬停和键盘选中同步，中文选词不误跳转，同页选中右键菜单不改变选项", async () => {
    render(<SettingsView />);
    const checkbox = await screen.findByRole("checkbox", {
      name: "剪贴板快速面板",
    });
    const field = screen.getByRole("combobox", { name: "搜索设置" });
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "快速面板" } });
    const target = screen.getByRole("option", { name: /右键菜单.*快速面板/ });
    expect(target.querySelector("mark")).toHaveTextContent("快速面板");
    fireEvent.mouseMove(target);
    expect(target).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(
      screen.getByRole("option", { name: /左键操作.*快速面板/ }),
    ).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(screen.getByRole("listbox")).toBeVisible();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(checkbox.closest("label")).toHaveClass("setting-located");
    expect(checkbox).toBeChecked();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(api.updateAppSettings).not.toHaveBeenCalled();
  });
  it("无结果、清空、失焦及 Esc，离开设置后不拦截 ⌘F", async () => {
    const { rerender } = render(<SettingsView />);
    await screen.findByText("启动与运行");
    const field = screen.getByLabelText("搜索设置");
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    fireEvent.change(field, { target: { value: "没有对应词条xyz" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByText("未找到匹配的设置")).toBeVisible();
    fireEvent.click(screen.getByLabelText("清空设置搜索"));
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "黑名单" } });
    expect(screen.getByText("找到 1 项设置")).toBeVisible();
    fireEvent.blur(field);
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(field, { target: { value: "清理" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).toHaveValue("");
    rerender(<SettingsView active={false} />);
    expect(fireEvent.keyDown(window, { key: "f", metaKey: true })).toBe(true);
    expect(field).not.toHaveFocus();
  });
  it("仅在选择后加载，定位存储与翻译字段，跳转保留草稿和隐私", async () => {
    render(<SettingsView />);
    const field = screen.getByLabelText("搜索设置");
    fireEvent.click(await screen.findByRole("checkbox", { name: "桌面贴图" }));
    fireEvent.change(field, { target: { value: "API Key" } });
    expect(api.getTranslationModelConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("option", { name: /翻译.*API Key/ }));
    const key = await screen.findByPlaceholderText("尚未配置");
    await waitFor(() =>
      expect(key.closest("label")).toHaveClass("setting-located"),
    );
    fireEvent.change(key, { target: { value: "private-field-123" } });
    fireEvent.change(field, { target: { value: "private-field-123" } });
    expect(screen.getByText("未找到匹配的设置")).toBeVisible();
    fireEvent.change(field, { target: { value: "容量预警" } });
    expect(api.getStorageSummary).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    const warning = await screen.findByLabelText("存储容量预警");
    await waitFor(() =>
      expect(warning.closest("label")).toHaveClass("setting-located"),
    );
    fireEvent.change(field, { target: { value: "清理历史" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("button", { name: "清理历史" })).toHaveClass(
      "setting-located",
    );
    expect(warning.closest("label")).not.toHaveClass("setting-located");
    expect(api.previewHistoryCleanup).not.toHaveBeenCalled();
    expect(api.confirmAction).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "密钥" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByPlaceholderText("尚未配置")).toHaveValue(
      "private-field-123",
    );
    fireEvent.change(field, { target: { value: "桌面贴图" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(
      screen.getByRole("checkbox", { name: "桌面贴图" }),
    ).not.toBeChecked();
    expect(api.updateTranslationModelConfig).not.toHaveBeenCalled();
    expect(api.updateAppSettings).not.toHaveBeenCalled();
  });
  it("切换目标后延迟返回的翻译配置不抢回位置", async () => {
    let finish!: (value: typeof api.defaultTranslationConfig) => void;
    api.getTranslationModelConfig.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<SettingsView />);
    await screen.findByText("启动与运行");
    const field = screen.getByLabelText("搜索设置");
    for (const value of ["目标语言", "来源应用黑名单"]) {
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: "Enter" });
    }
    finish(api.defaultTranslationConfig);
    const area = await screen.findByLabelText("来源应用黑名单");
    expect(area.closest("label")).toHaveClass("setting-located");
    expect(screen.queryByText("目标语言")).toBeNull();
  });
  it("搜索只定位清空日志，不触发清空，录制快捷键时 ⌘F 不抢焦点", async () => {
    render(<SettingsView />);
    await screen.findByText("启动与运行");
    const field = screen.getByLabelText("搜索设置");
    fireEvent.change(field, { target: { value: "清空日志" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("button", { name: "清空" })).toHaveClass(
      "setting-located",
    );
    expect(api.confirmAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "快捷键" }));
    fireEvent.click(screen.getByLabelText("修改截图快捷键，当前F1"));
    expect(field).toBeDisabled();
    fireEvent.keyDown(window, { key: "f", code: "KeyF", metaKey: true });
    expect(field).not.toHaveFocus();
    expect(screen.getByLabelText("修改截图快捷键，当前⌘ + F")).toBeVisible();
  });
});
