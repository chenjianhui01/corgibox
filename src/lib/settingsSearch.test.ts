import { expect, it } from "vitest";
import { entries, searchSettings, tabs } from "./settingsSearch";
import { defaultAppSettings } from "./tauri";

const context = { diagnostics: true, shortcuts: defaultAppSettings.shortcuts };
const ids = (text: string) =>
  searchSettings(text, context).map((hit) => hit.id);

it("所有分类和可见选项均有唯一目标，可以通过完整标题查到", () => {
  expect(new Set(entries.map((item) => item.id)).size).toBe(entries.length);
  for (const [key, name] of tabs) expect(ids(name)[0]).toBe("category-" + key);
  for (const item of entries) {
    const hits = searchSettings(item.label, {
      ...context,
      canRetry: true,
      canClearKey: true,
      shortcuts: {
        ...context.shortcuts,
        windowCapture: "F7",
        windowCaptureAlt: "F8",
      },
    });
    expect(
      hits.map((hit) => hit.id),
      item.label,
    ).toContain(item.id);
  }
});

it.each([
  ["GitHub 项目主页","project"],
  ["更新日志","releases"],
  ["许可证", "licenses"],
  ["license", "licenses"],
  ["GitHub Issues","issues"],
  ["防休眠","awake"],
  ["Amphetamine","awake"],
  ["低电量","awake-protect"],
  ["断电保护","awake-unplug"],
  ["锁屏后","awake-lock"],
  ["长时间提醒","awake-long"],
  ["到期通知","awake-expiry"],
  ["唤醒 快捷键","key-keepAwake"],
  ["录屏", "screenRecording"],
  ["权限 录屏", "screenRecording"],
  ["0.5秒", "interval"],
  ["动时预", "capturePrewarm"],
  ["启动速度", "capturePrewarm"],
  ["快速面板", "key-quickPanel"],
  ["排除应用", "exclusions"],
  ["静默ocr", "key-silentScreenshotOcr"],
  ["  右键   oCr  ", "tray-ocr"],
  ["右键菜单", "tray-menu"],
  ["左键 快速面板", "left-quickPanel"],
  ["日志 级别", "log-level"],
  ["历史 容量", "warning"],
  ["保留 手动 置顶", "manual-pins"],
  ["翻译 api key", "apiKey"],
  ["apikey", "apiKey"],
  ["aSe UrL", "baseUrl"],
  ["日本語", "language"],
  ["韩语", "language"],
  ["俄语", "language"],
  ["中文原文译为", "chineseTarget"],
  ["外文原文译为", "foreignTarget"],
  ["术语", "glossary"],
  ["常驻窗口", "capturePrewarm"],
  ["屏幕录制", "screenRecording"],
])(" %s 首选定位 %s", (term, id) => expect(ids(term)[0]).toBe(id));

it("多词必须全部匹配；按最佳命中分组并在组内按相关性降序", () => {
  expect(ids("  ")).toEqual([]);
  expect(ids("右键 术语表")).toEqual([]);
  expect(ids(".*")).toEqual([]);
  const results = searchSettings("截图", context);
  const groups = results
    .map((r) => r.tab)
    .filter((tab, i, arr) => !i || tab !== arr[i - 1]);
  expect(new Set(groups).size).toBe(groups.length);
  for (const key of groups) {
    const scores = results.filter((r) => r.tab === key).map((r) => r.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  }
});

it("隐藏当前不可用的权限、旧快捷键及条件操作，不索引已保存的值", () => {
  expect(ids("旧快捷键")).toEqual([]);
  expect(ids("重试未注册项")).toEqual([]);
  expect(ids("清除密钥")).toEqual([]);
  expect(searchSettings("录屏", { diagnostics: false })).toEqual([]);
  const upgraded = {
    ...context,
    shortcuts: { ...context.shortcuts, windowCapture: "Control+Alt+F7" },
  };
  expect(searchSettings("旧快捷键", upgraded)[0].id).toBe("key-windowCapture");
  expect(searchSettings("Control+Alt+F7", upgraded)).toEqual([]);
});
