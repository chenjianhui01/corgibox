# 维护与发布

[返回首页](../README.md) · [开发环境](../CONTRIBUTING.md)

## 从开发到正式版

1. 功能与修复分别在 `feature/*` 和 `fix/*` 上完成，按[贡献指南](../CONTRIBUTING.md)验证后合入 `main`。确认工作区干净、主线与 `origin/main` 一致，且 origin 读写地址均指向 `chenjianhui01/corgibox`。
2. 从主线创建新的 `release/vX.Y.Z`。先检查远端无同名分支、标签或 Release。更新 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 中的 corgibox 条目和 `src-tauri/tauri.conf.json`。同步首页的正式版、两套下载与校验链接以及使用指南。
3. 明确列出暂存文件，检查提交身份和差异，提交版本变更。完成测试、双架构打包、安装验证后，再次确认工作区干净。在该提交上创建附注标签。以下命令中的版本号须替换为本次新版本。

```sh
git tag -a vX.Y.Z -m "CorgiBox vX.Y.Z"
git push --atomic --no-follow-tags origin refs/heads/release/vX.Y.Z refs/tags/vX.Y.Z
```

4. 按下方发布流程上传两份 DMG 及各自的 SHA-256 文件。验证成功后让主线包含发布提交，后续工作从更新后的主线开始。已发布的分支及标签长期保留。

## macOS 安装与打包

- macOS 14.0 及以上。可在“关于本机”查看芯片和系统版本。Apple 芯片选 `arm64`，Intel 处理器选 `x86_64`。
- 打开 DMG，双击其中的 PKG。系统安装器会在写入应用前检查芯片、系统版本及目标卷版本，安装位置为 `/Applications/CorgiBox.app`。安装前请退出正在运行的柯基盒。本地应用沿用项目签名，PKG 未签名，未进行 Apple 公证，系统可能拦截。
- 准备好 Xcode 工具链和项目依赖后，首次构建两个架构需执行 `rustup target add aarch64-apple-darwin x86_64-apple-darwin`。运行 `pnpm package:macos` 生成两套 DMG 和配套的 SHA-256 文件，输出到 `src-tauri/target/installers/`。单独构建可用 `pnpm package:macos arm64` 或 `pnpm package:macos x86_64`。
- 最低系统版本由 `src-tauri/tauri.conf.json` 中的 `bundle.macOS.minimumSystemVersion` 控制。打包时核验应用声明以及三个可执行文件的架构、最低版本和签名。仅重打包已有应用时可加 `--built`，此选项不会重新编译代码。

## 分发许可与图像

`pnpm build` 在编译前检查[素材清单](assets.md)、前端已安装依赖与锁文件、双架构 Rust 依赖、[第三方清单](third-party.md)和许可全文。需先执行 `pnpm install --frozen-lockfile`，首次解析 Rust 依赖可能需要联网。许可资源已纳入 Tauri 的 bundle 配置。变更项目许可时，同步检查根目录的 `LICENSE`、`NOTICE`、`package.json` 和 `src-tauri/Cargo.toml`，执行 `pnpm notices:generate` 重新生成随包声明，再运行 `pnpm notices:check`。

应用包内的 `Contents/Resources/THIRD_PARTY_NOTICES.txt` 受签名保护。签名后、使用 `--built` 重打包及解开 PKG 后均须与仓库中对应文件逐字节一致。更换正式版时请同步更新首页的下载地址、校验命令与对应版本的许可链接。

## 签名和构建路径

普通开发可用 `pnpm tauri dev`。本机签名构建需要名为 `CorgiBox Local Signing` 的本地签名身份。首次配置前请审阅 `scripts/setup_local_signing.sh`，该脚本会创建专用钥匙串并添加本机证书信任。不要上传证书私钥、口令或钥匙串。此方式只用于本地签名，不能替代 Apple Developer ID 和公证。

```sh
./scripts/build_signed_app.sh arm64
./scripts/build_signed_app.sh x86_64
```

签名构建会将 Rust 编译器记录的用户目录、工程目录、Cargo 和 Rustup 目录以及临时目录映射到虚拟的 `/build/` 路径。该设置仅在构建子进程生效。发布版不再从编译机器的源码目录寻找 OCR 和截图工具。

签名后、使用 `--built` 重打包前和解开最终 PKG 后，脚本都会检查主程序、截图及 OCR 工具。若检测到未脱敏的路径，停止打包并报告对应的文件名。请检查依赖及构建脚本，使用签名构建入口重新编译。生成的校验文件仅记录 SHA-256 和 DMG 文件名。

## 构建缓存与正式发布

Rust 开发和测试构建关闭增量编译，保留回溯所需的行号。这样可以减少磁盘占用，代价是修改 Rust 代码后重新编译会慢一些。

| 命令 | 行为 |
| --- | --- |
| `pnpm cache:status` | 查看本项目的调试、发布和前端缓存占用 |
| `pnpm cache:clean` | 清理 Rust 编译中间文件、前端产物、Vite 和 Prettier 缓存、Tauri 生成的接口定义 |
| `pnpm cache:test` | 在临时目录中验证清理范围及发布成功和失败时的行为 |

`pnpm test` 和 `pnpm tauri`（包含签名构建）会在启动时检查 Rust 调试和发布目录。合计达到 8 GiB 时优先回收占用较大目录的中间文件。阈值由 `scripts/build_cache.py` 的 `LIMIT_KIB` 控制。单次编译期间允许超出阈值，直接调用 Cargo 不触发容量检查。

清理仅限本项目。保留 `bundle` 下的应用包、独立 DMG、前端依赖、原生工具、签名文件和全局 Cargo 缓存。检测到 Cargo 持锁、目标目录是符号链接或含 Git 跟踪文件时停止清理。

### 正式发布后同步主线与清理缓存

| 操作 | 命令 | 对主线的影响 |
| --- | --- | --- |
| 正式发布 | `pnpm release:publish -- <发布命令及参数>` | 发布命令成功退出且核验通过后自动同步 |
| 已分步发布，或只需重试同步 | `pnpm release:verify --sync-main` | 重新核验并同步，不重复上传 |
| 仅复核已发布版本 | `pnpm release:verify` | 只读远端，不推送也不切换分支 |

以上命令均在相应的 `release/vX.Y.Z` 分支执行，成功后自动清理本地构建缓存。通过 GitHub 网页发布不会启动本机脚本，需在本机完成第二行操作。维护者需要 Git 推送权限。GitHub API 校验优先读取环境变量 `GITHUB_TOKEN`，否则读取仓库外的 `~/.config/corgibox-release/github-token`。目录权限为 `0700`，文件权限为 `0600`，均须归当前用户所有。使用单行令牌，不支持符号链接或硬链接。请勿将发布凭据存入工作区。

1. 脚本核对本地版本、分支、标签及远端提交，检查正式 Release、附件状态、大小及 SHA-256。优先使用 `src-tauri/target/installers/` 中的产物，兼容 `../corgibox-release/` 归档。v0.2.18 及更早版本沿用原有的 arm64 校验。
2. 启用同步时，确认工作区干净、主线未被其他工作区占用、origin 指向主仓库，且本次版本为 GitHub 最新正式版。仅当本地与远端主线都能快进至该提交时才继续。普通推送只更新远端 `main`，回读确认后切回本地 `main` 并执行快进合并。若远端已是目标提交，则跳过推送。
3. 检查 `git status -sb`、`git rev-parse HEAD origin/main 'vX.Y.Z^{commit}'`、首页下载地址和 `pnpm cache:status`。正常完成时位于 `main`，三个提交一致。
4. 校验或同步失败时保留缓存。先核对 Release 是否已经发布。网络或权限问题解决后在发布分支重试同步。若主线已分叉，使用 `git log --left-right --oneline origin/main...release/vX.Y.Z` 查看差异，通过单独的合并请求整合主线上的新提交，保留发布标签，禁止强推。只需补做清理时，待编译结束后运行 `pnpm cache:clean`。

## 保护 main

在需要防止误操作的工作副本中，先用 `git config --get core.hooksPath` 确认是否有自定义路径。使用默认路径且没有同名钩子时，可在项目根目录执行以下命令。

```sh
hook="$(git rev-parse --git-path hooks/pre-push)"
test ! -e "$hook" && test ! -L "$hook" && install -m 755 scripts/pre-push "$hook"
```

本地钩子拒绝删除或非快进更新远端 `main`，允许正常快进和新建发布分支。它只对当前工作副本生效，可以被跳过，无法约束 GitHub 网页、API 或其他克隆。已有钩子时请保留原逻辑，合并检查时要让两个检查都能读取完整的标准输入。

维护者可在 GitHub 套餐支持规则集且凭据具有仓库管理权限时，执行 `python3 -B scripts/protect_main.py --apply` 启用远端保护。脚本仅为本项目的 `main` 新增禁止删除和非快进的分支规则集，不修改可见性，不覆盖已有规则。去掉 `--apply` 可只读核对该规则集。遇到 403 时先核对套餐和权限，不能将本地检查视为远端保护已生效。
