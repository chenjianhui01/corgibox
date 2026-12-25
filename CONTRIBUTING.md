# 参与柯基盒开发

欢迎提交可复现的问题、功能建议和小范围修复。涉及截图、剪贴板或账号的敏感问题请走[私下反馈渠道](SECURITY.md)。

## 在 macOS 上运行

项目使用 React、TypeScript、Vite、Tauri 2、Rust 和 SQLite。原生截图和 OCR 组件由 Swift 编译。需要 macOS 14 或更高版本、Xcode 工具链、Rust 稳定版、Node.js、pnpm 和 Python 3。当前验证环境使用 Node.js 24 和 pnpm 11.25.0。pnpm 版本以 `package.json` 的 `packageManager` 为准。

默认分支 `main` 用于开发。需要复现历史版本时，在安装依赖前切换到对应的版本标签。已有工作副本可从项目根目录直接执行安装和启动命令。

```sh
git clone https://github.com/chenjianhui01/corgibox.git
cd corgibox
pnpm install --frozen-lockfile
pnpm tauri dev
```

Tauri 启动前会编译截图和 OCR 辅助程序。仅查看前端页面可用 `pnpm dev`，完整的菜单栏、系统权限和快捷键需要在桌面应用里验证。测试前先退出已运行的柯基盒，用模拟数据代替个人剪贴板、截图和翻译内容。

## 验证改动

```sh
pnpm exec vitest run
pnpm exec tsc --noEmit
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
pnpm cache:test
```

按变更范围选择测试。涉及截图时说明显示器布局、缩放比例、权限和取消路径。涉及菜单栏、快捷键或唤醒时验证退出、重启和资源释放。涉及安装包时按[维护与发布](docs/maintenance.md)核对目标系统和架构，并区分真机测试和 Rosetta 测试。

## 提交前

1. 从最新的 `main` 创建工作分支。使用旧克隆的贡献者请先确认基线已同步，避免把历史改写前的提交重新合并进来。
2. 检查 Git 作者与提交者邮箱。如果希望隐藏个人邮箱，请使用自己 GitHub 账户设置中的隐私邮箱。
3. 一次改动聚焦一个问题，说明复现方法、验证结果及未覆盖的平台。不要随附数据库、签名材料、发布令牌、完整日志或自动生成的本机文件。
4. 修改原生组件后检查 `git status`。构建可能改写 `src-tauri/binaries/` 中受跟踪的文件，请单独审阅这些差异。
5. 引入第三方代码或素材时请标明来源与许可，确保有权提交。提交前使用 `git diff --cached` 核对实际内容。

日常开发无需配置发布令牌，也无需运行发布或缓存回收命令。
