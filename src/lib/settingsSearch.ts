import { t } from "./i18n";
import { languages } from "./languages";
import type { ShortcutSettings, ClipboardIntervalMs } from "../types";

export const tabs = [
  ["general", "通用"],
  ["appearance", "外观"],
  ["capture", "截图"],
  ["clipboard", "剪贴板"],
  ["awake", "保持唤醒"],
  ["shortcuts", "快捷键"],
  ["translation", "翻译"],
  ["privacy", "隐私与安全"],
  ["storage", "历史与存储"],
  ["logs", "日志与诊断"],
  ["about", "关于"],
] as const;
export type SettingsTab = (typeof tabs)[number][0];
type ShortcutKey = keyof ShortcutSettings;

export const shortcutRows: Array<{
  key: ShortcutKey;
  label: string;
  detail: string;
}> = [
  {
    key: "keepAwake",
    label: "切换保持唤醒",
    detail: "使用默认模式和时长开启，再按一次结束",
  },
  {
    key: "quickPanel",
    label: "剪贴板快速面板",
    detail: "快速搜索、预览和复制剪贴板历史",
  },
  {
    key: "regionCapture",
    label: "截图",
    detail: "单击选中窗口，拖动自由框选",
  },
  {
    key: "windowCapture",
    label: "截图（旧快捷键）",
    detail: "沿用旧版自定义快捷键，清空后移除此项",
  },
  {
    key: "windowCaptureAlt",
    label: "截图（旧备用键）",
    detail: "可留空或设置为另一组组合键",
  },
  {
    key: "fullscreenCapture",
    label: "全屏截图",
    detail: "截取当前主显示器",
  },
  {
    key: "longCapture",
    label: "长截图",
    detail: "选择区域后向上或向下滚动，自动识别并锁定拼接方向",
  },
  {
    key: "gifCapture",
    label: "GIF 录制",
    detail: "框选录制区域，再按一次结束录制",
  },
  {
    key: "screenshotOcr",
    label: "截图 OCR",
    detail: "截图识别后打开结果窗口",
  },
  {
    key: "silentScreenshotOcr",
    label: "静默截图 OCR",
    detail: "识别完成后直接复制文字",
  },
];

export const intervalOptions: Array<{
  value: ClipboardIntervalMs;
  label: string;
  detail: string;
}> = [
  {
    value: 1000,
    label: "1 秒",
    detail: "正常",
  },
  {
    value: 500,
    label: "0.5 秒",
    detail: "频繁",
  },
];

export const trayClickItems = [
  ["main", "打开主界面"],
  ["capture", "截图"],
  ["quickPanel", "剪贴板快速面板"],
] as const;

export const trayMenuItems = [
  ["show", "打开柯基盒"],
  ["capture", "截图"],
  ["full", "全屏截图"],
  ["long", "长截图"],
  ["gif", "GIF 录制"],
  ["ocr", "截图 OCR"],
  ["silent", "静默截图 OCR"],
  ["screenshots", "查看截图记录"],
  ["pins", "桌面贴图"],
  ["quick", "剪贴板快速面板"],
  ["pause", "暂停／恢复剪贴板监听"],
  ["awake", "保持唤醒"],
  ["logs", "日志与诊断"],
  ["about", "关于柯基盒"],
] as const;

export const permissions = [
  {
    id: "screenRecording",
    title: "屏幕录制",
    detail: "用于截图、长截图和截图识别。",
  },
  {
    id: "accessibility",
    title: "辅助功能",
    detail: "可选，用于长截图自动滚动和快速面板粘贴到原应用。",
  },
] as const;

export const choices = {
  capture: [
    [
      "capturePrewarm",
      "启动时预热截图",
      "低电量模式下跳过预热，空闲时回收常驻窗口。关闭后首次截图可能稍慢。",
    ],
    ["windowSnap", "智能窗口吸附", "关闭后只使用拖拽选区。"],
    [
      "captureCopy",
      "自动复制截图",
      "适用于编辑、贴图、普通 OCR 和单段长截图。手动复制始终可用。",
    ],
    [
      "ocrCopy",
      "自动复制新识别的文字",
      "静默 OCR 始终复制文字，重新打开已有结果不会覆盖剪贴板。",
    ],
  ],
  clipboard: [
    ["monitorText", "记录剪贴板文本", "关闭后不再读取新的文本内容。"],
    [
      "recordOcrCopies",
      "记录截图 OCR 复制的文字",
      "默认关闭。开启后，复制的识别结果也会按剪贴板监听和过滤规则记录。",
    ],
    ["monitorImages", "记录剪贴板图片", "关闭后跳过图片读取和保存。"],
  ],
} as const;

export function visibleShortcut(
  key: ShortcutKey,
  shortcuts?: ShortcutSettings,
) {
  return !key.startsWith("windowCapture") || !!shortcuts?.[key];
}

export interface SettingTarget {
  tab: SettingsTab;
  id: string;
}

interface Entry extends SettingTarget {
  label: string;
  section?: string;
  aliases?: string;
  detail?: string;
  shortcut?: ShortcutKey;
  native?: boolean;
  requires?: "canRetry" | "canClearKey";
}

const aliases: Record<string, string> = {
  capturePrewarm: "预热截图 启动速度 截图启动速度 常驻",
  windowSnap: "窗口识别 智能识别 窗口截图 自动吸附",
  captureCopy: "截图自动复制 复制到剪贴板",
  ocrCopy: "OCR自动复制 识别后复制 文字识别",
  monitorText: "文本监听 文字 复制文本",
  monitorImages: "图片监听 复制图片 图像",
  recordOcrCopies: "OCR剪贴板 重复记录 识别文字入库",
  screenRecording: "录屏 屏幕捕捉 截图权限",
  accessibility: "自动滚动 辅助权限 粘贴到原应用",
  silentScreenshotOcr: "静默OCR 静默识别",
  screenshotOcr: "OCR识别 文字识别",
  longCapture: "长图 滚动截图",
  gifCapture: "GIF 录制 动图",
  quickPanel: "快速面板快捷键",
};

// 只使用静态界面文案。权限与旧版快捷键的可见性和页面使用同一条件。
export const entries: readonly Entry[] = [
  {
    tab: "appearance",
    id: "theme",
    label: "外观模式",
    aliases: "浅色 深色 跟随系统 light dark theme appearance",
  },
  {
    tab: "appearance",
    id: "history-layout",
    label: "历史布局",
    aliases:
      "时间分组 网格密度 列表 紧凑 卡片 网格 来源图标 显示记录时间 grid density grouping source time layout",
  },
  {
    tab: "general",
    id: "overview",
    label: "状态概览",
    aliases: "概览 系统状态 overview status",
  },
  {
    tab: "general",
    id: "ui-language",
    label: "界面语言",
    aliases:
      "中文 英文 language English Chinese 简体中文 跟随系统 system default",
  },
  {
    tab: "capture",
    id: "gif-recording",
    label: "GIF 录制",
    aliases:
      "动图 帧率 鼠标指针 最大录制时长 长边 倒计时 录制质量 轻量 均衡 高清 暂停快捷键 文件大小上限 gif recording fps cursor duration countdown quality pause shortcut file size",
  },
  ...tabs.map(([tab, label]) => ({
    tab,
    label,
    id: "category-" + tab,
    section: "分类",
  })),
  ...shortcutRows.map(({ key, label, detail }) => ({
    tab: "shortcuts" as const,
    id: "key-" + key,
    shortcut: key,
    label,
    detail,
    section: "全局快捷键",
    aliases: aliases[key],
  })),
  {
    tab: "shortcuts",
    id: "shortcut-status",
    label: "全局快捷键",
    aliases: "热键 快捷键冲突 快捷键注册状态 重新检查 注册",
  },
  {
    tab: "shortcuts",
    id: "retry-shortcuts",
    label: "重试未注册项",
    requires: "canRetry",
  },
  {
    tab: "translation",
    id: "clear-key",
    label: "清除密钥",
    requires: "canClearKey",
  },
  {
    tab: "general",
    id: "startup",
    label: "登录时自动启动",
    aliases: "启动与运行 开机启动 开机自启 自动运行 登录启动 开机自动启动",
  },
  {
    tab: "general",
    id: "permissions",
    label: "系统权限",
    native: true,
    aliases: "授权 权限检查 重新检查",
  },
  ...permissions.map(({ id, title, detail }) => ({
    tab: "general" as const,
    id,
    label: title,
    detail,
    native: true,
    section: "系统权限",
    aliases: aliases[id],
  })),
  {
    tab: "general",
    id: "tray-left",
    label: "菜单栏左键操作",
    aliases: "单击 托盘 左键点击",
  },
  ...trayClickItems.map(([key, label]) => ({
    tab: "general" as const,
    id: "left-" + key,
    label,
    section: "菜单栏 · 左键操作",
  })),
  {
    tab: "general",
    id: "tray-menu",
    label: "右键菜单",
    section: "菜单栏",
    aliases: "右键自定义 自定义菜单 菜单栏右键菜单 托盘 下拉菜单",
  },
  {
    tab: "awake",
    id: "awake",
    label: "唤醒模式与时长",
    aliases:
      "屏幕常亮 防休眠 不熄屏 保持 Mac 运行 Amphetamine 指定结束时间 自定义时长 结束日期 今天 明天 上次结束 结束原因 最近时长",
  },
  {
    tab: "awake",
    id: "awake-defaults",
    label: "默认唤醒模式",
    aliases: "默认持续时间 唤醒时长",
  },
  {
    tab: "awake",
    id: "awake-lock",
    label: "锁屏后",
    aliases: "自动结束 仅保持 Mac 运行 锁定屏幕",
  },
  {
    tab: "awake",
    id: "awake-unplug",
    label: "断开电源后自动结束",
    aliases: "拔掉充电器 断电保护 电池",
  },
  {
    tab: "awake",
    id: "awake-expiry",
    label: "自然到期后提醒",
    aliases: "计时结束通知 到期通知",
  },
  {
    tab: "awake",
    id: "awake-long",
    label: "不限时唤醒满 4 小时提醒",
    aliases: "长时间提醒 无限时间",
  },
  {
    tab: "awake",
    id: "awake-protect",
    label: "低电量保护",
    aliases: "电池 电量阈值 自动结束",
  },
  {
    tab: "awake",
    id: "awake-remind",
    label: "结束前提醒",
    aliases: "唤醒到期提醒",
  },
  {
    tab: "awake",
    id: "awake-indicator",
    label: "菜单栏唤醒标识",
    aliases: "常亮图标",
  },
  ...trayMenuItems.map(([id, label]) => ({
    tab: "general" as const,
    id: "tray-" + id,
    label,
    section: "菜单栏 · 右键菜单",
    aliases:
      id === "silent" ? "静默OCR" : id === "pause" ? "暂停监听 恢复监听" : "",
  })),
  ...(["capture", "clipboard"] as const).flatMap((tab) =>
    choices[tab].map(([id, label, detail]) => ({
      tab,
      id,
      label,
      detail,
      section: tab === "capture" ? "截图与识别" : "记录内容",
      aliases: aliases[id],
    })),
  ),
  {
    tab: "clipboard",
    id: "interval",
    label: "剪贴板监控间隔",
    aliases: "剪贴板监听频率 剪贴板监控频率 采集周期 1秒 0.5秒 500毫秒",
  },
  {
    tab: "clipboard",
    id: "monitor",
    label: "暂停或恢复剪贴板监听",
    aliases:
      "暂停剪贴板监听 暂停监听 恢复监听 剪贴板监控 临时暂停 5分钟 15分钟 30分钟",
  },
  {
    tab: "privacy",
    id: "filterCodes",
    label: "跳过 4 至 8 位纯数字（含验证码）",
    aliases: "验证码 隐私过滤 OTP",
  },
  {
    tab: "privacy",
    id: "requireKnownSource",
    label: "跳过未明确声明来源的内容（可能略过普通应用）",
    aliases: "严格来源 隐私过滤",
  },
  {
    tab: "privacy",
    id: "exclusions",
    label: "来源应用黑名单",
    aliases: "排除应用 排除来源 忽略应用 Bundle ID 隐藏类型",
  },
  {
    tab: "translation",
    id: "baseUrl",
    label: "Base URL",
    aliases: "接口地址 服务地址 API地址 BaseURL",
  },
  {
    tab: "translation",
    id: "model",
    label: "模型",
    aliases: "翻译模型 大模型",
  },
  {
    tab: "translation",
    id: "language",
    label: "默认目标语言",
    aliases: [
      "自动中英互译 智能翻译 多语言 截图翻译 英文 日文 韩文",
      ...languages.flatMap((l) => [l.label, l.native, l.english]),
    ].join(" "),
  },
  {
    tab: "translation",
    id: "chineseTarget",
    label: "中文原文译为",
    section: "智能翻译",
    aliases: "中文默认译为 中文翻译偏好",
  },
  {
    tab: "translation",
    id: "foreignTarget",
    label: "外文原文译为",
    section: "智能翻译",
    aliases: "外语默认译为 外文翻译偏好",
  },
  {
    tab: "translation",
    id: "translationMode",
    label: "默认翻译模式",
    aliases: "智能翻译 直接翻译 词典释义 单词 短语 查词",
  },
  {
    tab: "translation",
    id: "explanationLanguage",
    label: "释义说明语言",
    aliases: "词典解释语言 原文语言 目标语言",
  },
  {
    tab: "translation",
    id: "dictionaryCache",
    label: "清空词典缓存",
    aliases: "清除缓存 查词 词典缓存 clear dictionary cache",
  },
  {
    tab: "translation",
    id: "dictionaryDetail",
    label: "词典释义详细程度",
    aliases: "双语例句 词性 用法 搭配 发音",
  },
  {
    tab: "translation",
    id: "glossary",
    label: "术语表",
    aliases: "词汇映射 翻译术语",
  },
  {
    tab: "translation",
    id: "apiKey",
    label: "API Key",
    aliases: "密钥 API密钥 加密 翻译APIKey",
  },
  {
    tab: "translation",
    id: "connection",
    label: "测试连接",
    aliases: "测试翻译 连接测试",
  },
  {
    tab: "storage",
    id: "usage",
    label: "当前总占用",
    aliases:
      "磁盘空间 存储占用 数据库备份 截图原图 剪贴板图片 标注文件 预览图 临时文件",
  },
  {
    tab: "storage",
    id: "maintenance",
    label: "自动维护",
    aliases: "历史自动维护",
  },
  {
    tab: "storage",
    id: "auto-clean",
    label: "自动清理",
    section: "自动维护",
    aliases:
      "自动清理历史策略 过期历史 保留天数 清理周期 30天 90天 180天 365天",
  },
  {
    tab: "storage",
    id: "warning",
    label: "容量预警",
    section: "自动维护",
    aliases: "存储容量预警 磁盘空间 容量上限 1GB 2GB 5GB",
  },
  {
    tab: "storage",
    id: "expired",
    label: "清理过期历史",
    aliases: "手动清理 历史清理",
  },
  {
    tab: "storage",
    id: "scope",
    label: "清理范围",
    section: "清理过期历史",
    aliases: "历史清理类型 仅截图 仅剪贴板",
  },
  {
    tab: "storage",
    id: "days",
    label: "清理早于",
    section: "清理过期历史",
    aliases: "天数 时间范围 30天 90天 180天 365天",
  },
  ...["保留收藏", "保留置顶"].flatMap((label, i) =>
    ["自动清理", "手动清理"].map((section, j) => ({
      tab: "storage" as const,
      id: (j ? "manual" : "auto") + (i ? "-pins" : "-favorites"),
      label,
      section,
      aliases: section + label,
    })),
  ),
  {
    tab: "storage",
    id: "history-clean",
    label: "清理历史",
    section: "手动清理",
    aliases: "删除历史记录",
  },
  {
    tab: "storage",
    id: "database",
    label: "整理数据库",
    aliases: "优化数据库 合并搜索索引 回收日志空间",
  },
  { tab: "storage", id: "statistics", label: "刷新统计", aliases: "重新统计" },
  {
    tab: "storage",
    id: "orphans",
    label: "清理孤儿文件",
    aliases: "未引用文件 清理文件",
  },
  {
    tab: "storage",
    id: "folder",
    label: "打开数据目录",
    aliases: "存储路径 数据文件夹",
  },
  { tab: "logs", id: "log-refresh", label: "刷新日志" },
  {
    tab: "logs",
    id: "log-folder",
    label: "日志目录",
    aliases: "打开日志文件夹",
  },
  {
    tab: "logs",
    id: "log-clear",
    label: "清空日志",
    aliases: "清理日志 删除日志",
  },
  { tab: "logs", id: "log-export", label: "导出诊断包", aliases: "导出日志" },
  {
    tab: "logs",
    id: "log-search",
    label: "搜索日志",
    aliases: "搜索模块或日志内容",
  },
  {
    tab: "logs",
    id: "log-module",
    label: "按模块筛选",
    aliases: "日志模块 模块筛选",
  },
  {
    tab: "logs",
    id: "log-level",
    label: "按级别筛选",
    aliases: "日志级别 错误 警告 信息",
  },
  {
    tab: "logs",
    id: "log-pages",
    label: "日志分页",
    aliases: "每页记录数 跳转页码",
  },
  {
    tab: "about",
    id: "version",
    label: "应用版本",
    aliases: "当前版本 版本号",
  },
  {
    tab: "about",
    id: "check-update",
    label: "检查更新",
    aliases: "手动检查更新 版本更新 新版本 升级 跳过此版本 恢复提醒",
  },
  {
    tab: "about",
    id: "auto-update",
    label: "自动检查更新",
    aliases: "自动更新 自动升级 更新提醒",
  },
  {
    tab: "about",
    id: "project",
    label: "GitHub 项目主页",
    aliases: "项目地址 仓库 源码",
  },
  {
    tab: "about",
    id: "releases",
    label: "版本发布页",
    aliases: "GitHub Releases 安装包 下载 更新日志 发布记录",
  },
  {
    tab: "about",
    id: "licenses",
    label: "第三方开源许可",
    aliases: "许可证 版权声明 授权 第三方依赖 源码获取 MIT license notices",
  },
  {
    tab: "about",
    id: "issues",
    label: "GitHub Issues",
    aliases: "提交问题 反馈 建议 Bug",
  },
  {
    tab: "about",
    id: "feedback",
    label: "问题反馈",
    aliases: "反馈邮件 邮箱 联系作者 联系我们 写邮件反馈 hicorgihome@163.com",
  },
];

export const tabNames = Object.fromEntries(tabs) as Record<SettingsTab, string>;
export interface SearchContext {
  diagnostics: boolean;
  canRetry?: boolean;
  canClearKey?: boolean;
  shortcuts?: ShortcutSettings;
}
export type SearchResult = Entry & { hint: string; score: number };

export function searchSettings(
  query: string,
  context: SearchContext,
): SearchResult[] {
  const words = [
    ...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean)),
  ];
  if (!words.length) return [];
  const hits: SearchResult[] = [];
  for (const entry of entries) {
    const item = {
      ...entry,
      label: t(entry.label),
      section: entry.section && t(entry.section),
      detail: entry.detail && t(entry.detail),
    };
    if (
      (item.native && !context.diagnostics) ||
      (item.requires && !context[item.requires]) ||
      (item.shortcut && !visibleShortcut(item.shortcut, context.shortcuts))
    )
      continue;
    const name = item.label.toLowerCase();
    const path = entry.section === "分类" ? "" : (item.section ?? "");
    const hints = item.aliases?.split(" ") ?? [];
    if (item.label !== entry.label) hints.push(entry.label);
    if (item.aliases && t(item.aliases) !== item.aliases)
      hints.push(...t(item.aliases).split(" "));
    if (name.includes(" ")) hints.push(item.label.replaceAll(" ", ""));
    let score = 0;
    const matchedHints = new Set<string>();
    let specific = false;
    for (const word of words) {
      const alias = hints.find((s) => s.toLowerCase().includes(word));
      if (name === word) score += 100;
      else if (name.startsWith(word)) score += 80;
      else if (name.includes(word)) score += 65;
      else if (alias) {
        score += 45;
        matchedHints.add(alias);
      } else if (path.toLowerCase().includes(word)) score += 35;
      else if (item.detail?.toLowerCase().includes(word)) {
        score += 20;
        matchedHints.add(item.detail);
      } else if (t(tabNames[item.tab]).toLowerCase().includes(word)) {
        score += 10;
        continue;
      } else {
        score = -1;
        break;
      }
      specific = true;
    }
    if (score > 0 && specific)
      hits.push({ ...item, hint: [...matchedHints].join(" · "), score });
  }
  // 每组内按相关性排列，最佳命中的分类在最前；键盘顺序与分组顺序一致。
  hits.sort((a, b) => b.score - a.score);
  const groups = new Map<SettingsTab, SearchResult[]>();
  for (const hit of hits) {
    const group = groups.get(hit.tab);
    if (group) group.push(hit);
    else groups.set(hit.tab, [hit]);
  }
  return [...groups.values()].flat();
}
