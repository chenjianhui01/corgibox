<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" height="96" alt="柯基盒应用图标">
</p>

<h1 align="center">柯基盒 · CorgiBox</h1>

<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<p align="center">
  常驻 Mac 菜单栏，帮你截长图、提取文字、找回复制过的内容。<br>
  <strong>完全免费</strong> · macOS 14 及以上 · Apple Silicon 与 Intel
</p>

<p align="center">
  <a href="#下载与安装">下载安装</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="docs/usage.md">使用指南</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/releases">版本记录</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/issues">问题反馈</a>
</p>

[![柯基盒历史网格，集中展示截图、标注和多行文本](docs/previews/history.png)](docs/previews/history.png)

## v0.2.24 更新

剪贴板记录可暂停 5、15 或 30 分钟。搜索长文本时，打开预览即可定位到命中页。网格视图支持三档卡片密度，紧凑模式可在同一屏显示更多记录。详见[使用指南](docs/usage.md)。

## 用柯基盒做什么

| 场景 | 操作 |
| --- | --- |
| **截图与标注** | 按 `F1`，单击窗口或拖动框选。用箭头、自动序号和荧光笔标出重点，双击选区空白处即可复制。 |
| **滚动长截图** | 按 `⌃⌥L` 框选网页或聊天记录，向上或向下滚动。首次拼接后锁定方向，可实时预览、暂停或撤销上一段。 |
| **本地文字识别** | 按 `⌃⌥O` 框选图片中的文字，在本机识别。只想复制文字时，用 `⌃⌥⇧O` 启动静默 OCR。 |
| **多语言翻译** | 在截图工具栏点击翻译，并排对照原文和译文。支持中文、英语、日语、韩语等 11 种语言选项，可自定义术语表。 |
| **剪贴板历史** | 按 `⌃⌥空格` 搜索复制过的文字和图片。单击记录再次复制，悬停后点「预览」可选取部分文字或放大图片。 |
| **查找与整理** | 按 `⌘F` 搜索文字或来源应用，按时间、内容类型筛选。切换网格视图可以直接阅读文本缩略图，也可以收藏或置顶常用内容。 |
| **桌面贴图** | 把截图贴在桌面上，边看边操作。滚轮缩放，双击恢复原始尺寸，右键可继续标注或识别文字。 |
| **保持唤醒** | 演示时让屏幕常亮，下载时仅保持 Mac 运行。右键点击菜单栏图标，选择时长或指定结束时间。 |

`⌃` 是 Control，`⌥` 是 Option，`⇧` 是 Shift。快捷键可在「设置 → 快捷键」中修改。

### 切换界面语言

在「设置 → 通用 → 界面语言」选择「跟随系统」「简体中文」或「English」。点击「保存设置」即可切换。使用英文时，通过 **Settings → General → Interface language → 简体中文 → Save settings** 切回中文。识别语言、翻译偏好和已保存的内容保持不变。

## 下载与安装

从苹果菜单打开「关于本机」，根据芯片或处理器选择 [v0.2.24](https://github.com/chenjianhui01/corgibox/releases/tag/v0.2.24) 安装包和对应的校验文件。

| 关于本机显示 | 下载安装包 | SHA-256 校验文件 |
| --- | --- | --- |
| Apple M 系列芯片 | [Apple Silicon 版 · DMG](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.24/CorgiBox-v0.2.24-macos-arm64.dmg) | [arm64.sha256](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.24/CorgiBox-v0.2.24-macos-arm64.dmg.sha256) |
| Intel 处理器 | [Intel 版 · DMG](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.24/CorgiBox-v0.2.24-macos-x86_64.dmg) | [x86_64.sha256](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.24/CorgiBox-v0.2.24-macos-x86_64.dmg.sha256) |

<details>
<summary>如何校验安装包？</summary>

将 DMG 和对应的 `.sha256` 文件放在同一目录。在终端进入该目录，按芯片类型执行其中一条命令。

```sh
# Apple Silicon
shasum -a 256 -c CorgiBox-v0.2.24-macos-arm64.dmg.sha256

# Intel
shasum -a 256 -c CorgiBox-v0.2.24-macos-x86_64.dmg.sha256
```

结果应显示 `OK`。如果校验失败，请停止安装，检查两个文件的版本和架构是否一致。

</details>

1. 确认下载来源和校验结果后，退出正在运行的旧版柯基盒。
2. 打开 DMG，双击其中的 PKG。安装器会检查系统版本和芯片类型。
3. 从「应用程序」打开 CorgiBox。首次截图时按系统提示授予屏幕录制权限。

> **安装提示**　当前安装包尚未使用 Apple Developer ID 签名，也未经过 Apple 公证。macOS 可能拦截安装，请勿关闭系统安全保护。
>
> Intel 版已在 Apple Silicon 上通过 Rosetta 验证，尚未完成 Intel 真机和 macOS 14 真机安装测试。

## 界面预览

以下截图使用真实界面和模拟数据。点击图片查看原图，英文界面见 [English README](README.en.md#screenshots)。

| 截图标注 · 箭头、序号与重点框选 | 本地 OCR · 查看原图并校对文字 |
| --- | --- |
| [![截图标注](docs/previews/editor.png)](docs/previews/editor.png) | [![本地文字识别](docs/previews/ocr.png)](docs/previews/ocr.png) |
| **截图翻译 · 并排对照原文与译文** | **保持唤醒 · 设定时长与低电量保护** |
| [![英文行程与简体中文译文](docs/previews/translate.png)](docs/previews/translate.png) | [![保持唤醒](docs/previews/awake.png)](docs/previews/awake.png) |
| **剪贴板快速面板 · 查找文字与图片** | **文本预览 · 查看行号、选取部分内容** |
| [![剪贴板快速面板](docs/previews/quick.png)](docs/previews/quick.png) | [![带行号的文本预览](docs/previews/text.png)](docs/previews/text.png) |
| **通用设置 · 切换语言、检查权限** | **快捷键 · 自定义组合键、核对注册状态** |
| [![通用设置](docs/previews/general.png)](docs/previews/general.png) | [![快捷键设置](docs/previews/shortcuts.png)](docs/previews/shortcuts.png) |

## 第一次使用

- **试试截图**　按 `F1` 框选，按 `⌃⌥F` 截取全屏。若 `F1` 只调节亮度，请试试 `fn + F1`。可在「设置 → 通用」重新检查权限。
- **查找之前的内容**　在主窗口按 `⌘F` 搜索截图和剪贴板历史，可按来源应用、内容类型筛选。选中记录后按空格预览，按 `⌘C` 复制。
- **配置翻译**　在「设置 → 翻译」填写服务地址、模型和 API Key。截图和本地 OCR 无需配置模型。在线翻译会将待翻译文本发送给所选服务商，服务商可能另行收费。

### 隐私与分享

截图、历史记录和 OCR 在本机处理。可在「设置 → 剪贴板」排除指定应用。由于来源识别可能有误，复制密码等敏感内容前，建议先从菜单栏暂停剪贴板监听。

分享前请用**实色遮挡**覆盖敏感区域，导出后重新打开确认。编辑历史可能保留未遮挡的原图，请只分享检查过的导出文件。

## 更新与反馈

在「设置 → 关于」手动检查更新，也可开启每日自动检查。自动检查默认关闭，应用不会自动下载安装包。

<details>
<summary>检查更新失败，或正在使用较早版本？</summary>

- 遇到 GitHub API 限流时，柯基盒会自动尝试从发布页读取最新正式版号。未能获取时，请按提示稍后重试，或直接访问[版本发布页](https://github.com/chenjianhui01/corgibox/releases)。
- v0.2.19 及更早版本使用的官网已停用，请从本页手动下载并安装新版。

</details>

使用问题或功能建议可提交至 [GitHub Issues](https://github.com/chenjianhui01/corgibox/issues)，也可通过「设置 → 关于 → 问题反馈」发送邮件。涉及隐私或安全的问题，请按[安全反馈说明](SECURITY.md)私下联系。

## 开发进度

基于 v0.2.24 的开发版已加入永久遮挡、手动删除撤销、跨页查找和合并预览。历史记录支持折叠时间分组、批量收藏与导出，可在设置中选择浅色、深色或跟随系统，macOS 原生标题栏与界面同步切换。中文短词索引和大图处理也已更新。操作说明见[使用指南](docs/usage.md)。

已通过自动化测试、macOS WebKit 界面检查和 Apple Silicon 本机签名构建及启动验证。下一步是双架构发布前回归。上述改动尚未包含在本页的正式版安装包中。

## 开发与贡献

从源码运行或提交改动，请先阅读[贡献指南](CONTRIBUTING.md)。从 `main` 创建 `feature/*` 或 `fix/*` 分支，验证后合入主线。

[维护与发布](docs/maintenance.md) · [技术设计](docs/corgibox-design.md) · [决策记录](docs/decisions.md) · [参考项目](research/open-source-references.md) · [早期实施计划](docs/superpowers/plans/2026-11-11-foundation.md)

## 许可

从 v0.2.22 起，项目原创代码采用 [Apache License 2.0](LICENSE)，允许商用、修改和再分发。再分发时请附上许可证，保留适用的版权和 [NOTICE](NOTICE) 声明，并在修改过的文件中注明变更。已发布版本以各自标签中的许可为准，例如 [v0.2.21 的 MIT 许可证](https://github.com/chenjianhui01/corgibox/blob/v0.2.21/LICENSE)。

图像、图标和 Logo 的使用范围见[素材说明](docs/assets.md)。第三方组件适用各自的许可，详见[依赖清单](docs/third-party.md)和[完整声明与源码获取方式](src-tauri/THIRD_PARTY_NOTICES.txt)。

从 v0.2.21 起，可在「设置 → 关于 → 第三方开源许可」离线查看随包声明。v0.2.20 用户可查阅[该版本的第三方许可](https://github.com/chenjianhui01/corgibox/blob/ad8c5002c45584cbc803965dd6b839345331ee8e/src-tauri/THIRD_PARTY_NOTICES.txt)。
