# 柯基盒 · CorgiBox

一款免费的 macOS 菜单栏工具。按 `F1` 截图，直接标注、提取文字或翻译。按 `⌃⌥空格` 搜索刚复制过的文本和图片。

[版本发布页](https://github.com/chenjianhui01/corgibox/releases) · [使用指南](docs/usage.md) · [开发与贡献](CONTRIBUTING.md) · [隐私与安全反馈](SECURITY.md)

## 安装

需要 macOS 14 或更高版本。请从 [Releases](https://github.com/chenjianhui01/corgibox/releases) 选择包含安装包的正式版。若页面上只有源码标签，可按[贡献指南](CONTRIBUTING.md)从源码运行。

在苹果菜单选择「关于本机」，按芯片类型下载同一版本的 DMG 和对应的 `.sha256` 文件。

| 关于本机 | 安装包文件名结尾 |
| --- | --- |
| Apple M 系列芯片 | `-macos-arm64.dmg` |
| Intel 处理器 | `-macos-x86_64.dmg` |

在下载目录执行校验。以下以 v0.2.20 的 Apple Silicon 安装包为例，其他版本或架构请替换文件名。

```sh
shasum -a 256 -c CorgiBox-v0.2.20-macos-arm64.dmg.sha256
```

确认来源和校验结果后退出旧版，打开 DMG，双击 PKG。安装器会检查系统和芯片，应用安装在 `/Applications/CorgiBox.app`。当前安装包未使用 Apple Developer ID 签名和公证，macOS 可能拦截安装。请勿关闭系统安全保护。

## 第一次使用

| 操作 | 默认快捷键或入口 |
| --- | --- |
| 框选、单击窗口、标注、贴图及本地 OCR | `F1`，功能键模式下可尝试 `fn + F1` |
| 全屏截图 | `⌃⌥F` |
| 长截图 | `⌃⌥L`，选区后向上或向下滚动，首次识别后锁定方向 |
| 剪贴板快速面板 | `⌃⌥空格`，单击复制，悬停后可预览 |
| 翻译 | 在「设置 → 翻译」配置模型服务，支持 11 种语言 |
| 保持唤醒 | 右键点击菜单栏图标，选择屏幕常亮或仅保持 Mac 运行 |

首次截图时按系统提示授予屏幕录制权限。可在「设置 → 通用」重新检查权限，在「设置 → 快捷键」修改冲突的组合键。

**分享前请留意**，标注历史可能保留可编辑原图。请分享已遮挡的导出图，并重新打开检查。OCR 在本机运行，在线翻译会把待翻译文本发给你配置的服务商。处理敏感内容时可以暂停剪贴板监听。

## 当前进度

- `main` 是开发主线。已完成 Git 历史邮箱脱敏、签名构建路径重映射和双架构打包检查。历史标签对应当时的源码，与当前开发版可能不同。
- 从 [v0.2.20](https://github.com/chenjianhui01/corgibox/releases/tag/v0.2.20) 起，应用通过 GitHub Releases 检查更新，可手动检查或开启每日自动检查。仓库私有或尚无正式版时，应用无法匿名获取最新版本。v0.2.19 及更早版本使用的官网已停用，升级时请手动安装新版。
- v0.2.20 提供 Apple Silicon 和 Intel 两种架构的安装包及独立的 SHA-256 校验文件。仍需补充 Intel 真机和 macOS 14 下的完整安装测试，并在公开前复核素材授权。

## 反馈与参与

使用问题和功能建议可提交至 [GitHub Issues](https://github.com/chenjianhui01/corgibox/issues)。涉及隐私或安全的问题请先阅读 [安全反馈说明](SECURITY.md)。也可以从「设置 → 关于 → 问题反馈」撰写邮件。

- [贡献指南](CONTRIBUTING.md) 包含本机开发、测试和提交说明。
- [使用指南](docs/usage.md) 介绍完整操作、历史记录和当前限制。
- [维护与发布](docs/maintenance.md) 介绍双架构打包、校验和缓存管理。
- [技术设计](docs/corgibox-design.md) · [决策记录](docs/decisions.md) · [参考项目](research/open-source-references.md) · [早期实施计划](docs/superpowers/plans/2026-11-11-foundation.md)

## 许可

CorgiBox 的原创代码采用 [MIT 许可证](LICENSE)。分发时请保留版权和许可声明。第三方依赖遵循各自的许可，详情见[依赖清单](docs/third-party.md)。参考图片、图标和名称的使用需另行确认相关权利。
