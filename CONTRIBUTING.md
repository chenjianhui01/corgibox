# 参与柯基盒开发

欢迎提交可复现的问题、功能建议和小范围修复。涉及截图、剪贴板或账号的敏感问题请走[私下反馈渠道](SECURITY.md)。

提交原创代码前，请确认你有权按照项目的 [Apache License 2.0](LICENSE) 提供该贡献。第三方代码和素材须保留其来源及适用的许可声明。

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

## 选择工作分支

从最新 `main` 开始。使用旧克隆时先核对远端和提交历史，避免合入历史整理前的提交。以下命令假设 `origin` 指向主仓库，使用个人 fork 时从对应的上游远端更新主线。

```sh
git status --short --branch
git switch main
git pull --ff-only origin main
git switch -c feature/display-brightness
```

| 任务 | 分支示例 | 提交内容 |
| --- | --- | --- |
| 新功能 | `feature/display-brightness` | 说明用户能完成的操作、兼容性和验证结果 |
| 缺陷修复 | `fix/clipboard-preview` | 记录复现步骤、原因、修复方式并补充回归测试 |
| 正式发布 | `release/vX.Y.Z` | 由维护者从主线创建，流程见[维护与发布](docs/maintenance.md) |

修复问题时把示例命令最后一行的分支名换成 `fix/<主题>`。一个工作分支只处理一个主题。只推送自己的工作分支，向 `main` 发起拉取请求。合并后切回并更新本地 `main`，确认工作已合入后再清理短期分支。已发布的分支和标签保留，后续修复从主线另开分支。

## 验证改动

```sh
pnpm exec vitest run
pnpm exec tsc --noEmit
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
pnpm cache:test
```

按变更范围选择测试。涉及截图时说明显示器布局、缩放比例、权限和取消路径。涉及菜单栏、快捷键或唤醒时验证退出、重启和资源释放。涉及安装包时按[维护与发布](docs/maintenance.md)核对目标系统和架构，并区分真机测试和 Rosetta 测试。

## 提交前

1. 用 `git diff main...HEAD` 检查当前分支的全部已提交差异。
2. 检查 Git 作者与提交者邮箱。如果希望隐藏个人邮箱，请使用自己 GitHub 账户设置中的隐私邮箱。
3. 一次改动聚焦一个问题，说明复现方法、验证结果及未覆盖的平台。不要随附数据库、签名材料、发布令牌、完整日志或自动生成的本机文件。
4. 修改原生组件后检查 `git status`。构建可能改写 `src-tauri/binaries/` 中受跟踪的文件，请单独审阅这些差异。
5. 引入第三方代码或素材时请标明来源与许可，确保有权提交。提交前使用 `git diff --cached` 核对实际内容。

日常开发无需配置发布令牌，也无需运行发布或缓存回收命令。

## 历史查询性能回归

执行 `pnpm benchmark:history`，使用临时 SQLite 库分别生成 1 万、10 万和 50 万条短文本。每个用例执行 20 轮，每轮重置应用的计数缓存和游标，保留操作系统缓存。输出首屏、含总数的完整查询和相邻页的 P95。单字、双字、长词和第 90% 位置的跳页分别比较。测试不访问实际用户数据。对比时保持相同机器、构建模式和电源状态，将页面渲染和数据库耗时分开记录。

界面回归至少检查 880、1080、1320 像素窗口宽度下三档卡片的列数和高度、文本渐隐、悬停按钮、键盘操作和密度记忆。设置项应在中文浅色和英文深色下检查最小窗口及搜索定位。
