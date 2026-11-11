# 柯基盒 / CorgiBox

柯基盒是一款 macOS 优先的截图、OCR、翻译、大模型处理和剪贴板效率工具。

当前仓库处于第一阶段开发中，目标是先完成可运行的应用外壳、菜单栏入口、快速面板、设置与内置日志诊断。

## 当前进度

- Tauri 2 + Rust + React 工程可构建、可运行。
- 已实现主窗口、快速面板、设置页和日志与诊断页。
- 已接入区域、窗口、全屏和重复区域截图命令。
- 截图会保存到应用数据目录，并复制到系统剪贴板。
- 最近一次截图会在应用重启后恢复显示。
- `Control + Option + A/W/F/R` 已注册为全局截图快捷键。

当前截图使用 macOS 系统 `screencapture` 命令完成首个可用闭环。下一阶段将替换为 ScreenCaptureKit 冻结画面、自定义遮罩和标注画布。

## 文档

- 产品与技术设计：`docs/corgibox-design.md`
- 决策记录：`docs/decisions.md`
- 开源项目调研：`research/open-source-references.md`
- 第一阶段实现计划：`docs/superpowers/plans/2026-11-11-foundation.md`

## 技术栈

- Tauri 2
- Rust
- React
- TypeScript
- Vite
- SQLite

## 开发原则

- macOS 优先，同时保留 Windows 平台适配边界。
- 截图和 OCR 默认在本机处理。
- 在线模型只接收用户主动发送的识别文本。
- 日志不得记录截图内容、OCR 正文、剪贴板正文和 API Key。
- 新功能优先采用先写测试、再实现的方式。
