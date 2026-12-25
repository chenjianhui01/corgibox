# 柯基盒 · CorgiBox

**macOS 14+** · Apple Silicon 与 Intel · 完全免费

柯基盒是一款 macOS 菜单栏工具。按 `F1` 截图，直接标注、提取文字或翻译。按 `⌃⌥空格` 搜索刚复制过的文本和图片。

[版本发布页](https://github.com/chenjianhui01/corgibox/releases) · [使用指南](docs/usage.md) · [开发与贡献](CONTRIBUTING.md) · [隐私与安全反馈](SECURITY.md)

## 安装

当前正式版为 [v0.2.21](https://github.com/chenjianhui01/corgibox/releases/tag/v0.2.21)。也可按[贡献指南](CONTRIBUTING.md)从源码运行。

在苹果菜单选择「关于本机」，按芯片类型下载同一版本的 DMG 和对应的 `.sha256` 文件。

| 关于本机 | 安装包 | 校验文件 |
| --- | --- | --- |
| Apple M 系列芯片 | [Apple Silicon · DMG](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.21/CorgiBox-v0.2.21-macos-arm64.dmg) | [arm64.sha256](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.21/CorgiBox-v0.2.21-macos-arm64.dmg.sha256) |
| Intel 处理器 | [Intel · DMG](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.21/CorgiBox-v0.2.21-macos-x86_64.dmg) | [x86_64.sha256](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.21/CorgiBox-v0.2.21-macos-x86_64.dmg.sha256) |

在下载目录中，按芯片类型选择对应的一条命令，确认结果为 `OK`。

```sh
# Apple Silicon
shasum -a 256 -c CorgiBox-v0.2.21-macos-arm64.dmg.sha256
# Intel
shasum -a 256 -c CorgiBox-v0.2.21-macos-x86_64.dmg.sha256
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

## 版本与更新

- **v0.2.19 及更早版本**使用的官网已停用，请手动安装新版。
- 从 v0.2.20 起，可在「设置 → 关于」手动检查 GitHub Releases，也可开启每日自动检查。自动检查默认关闭。仓库私有期间，下载需要登录有访问权限的 GitHub 账号，应用无法匿名查询版本。
- 从 v0.2.21 起，打开「设置 → 关于 → 第三方开源许可」，可离线查看。已发布的 v0.2.20 用户请直接查阅[该版本依赖的许可声明](https://github.com/chenjianhui01/corgibox/blob/ad8c5002c45584cbc803965dd6b839345331ee8e/src-tauri/THIRD_PARTY_NOTICES.txt)。
- Intel 版已在 Apple Silicon 上通过 Rosetta 验证，仍需补充 Intel 真机和 macOS 14 真机安装测试。

## 反馈与参与

使用问题和功能建议可提交至 [GitHub Issues](https://github.com/chenjianhui01/corgibox/issues)。涉及隐私或安全的问题请先阅读 [安全反馈说明](SECURITY.md)。也可以从「设置 → 关于 → 问题反馈」撰写邮件。

- 从 `main` 创建 `feature/*` 功能分支或 `fix/*` 修复分支，验证后合入主线。详见[贡献指南](CONTRIBUTING.md)。
- [使用指南](docs/usage.md) 介绍完整操作、历史记录和当前限制。
- [维护与发布](docs/maintenance.md) 介绍双架构打包、校验、发布后自动同步 `main` 和缓存管理。
- [技术设计](docs/corgibox-design.md) · [决策记录](docs/decisions.md) · [参考项目](research/open-source-references.md) · [早期实施计划](docs/superpowers/plans/2026-11-11-foundation.md)

## 许可

当前主线的原创代码采用 [Apache License 2.0](LICENSE)，允许商用、修改和再分发。再分发时请附上许可证，保留适用的版权和 [NOTICE](NOTICE) 声明，并在修改过的文件中注明变更。已发布版本的许可见各自的版本标签，例如 [v0.2.21](https://github.com/chenjianhui01/corgibox/blob/v0.2.21/LICENSE)。

图像、图标和 Logo 的使用范围见[素材说明](docs/assets.md)。第三方组件适用各自的许可，详见[依赖清单](docs/third-party.md)及[完整声明与源码获取方式](src-tauri/THIRD_PARTY_NOTICES.txt)。
