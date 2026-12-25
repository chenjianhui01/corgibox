# 维护与发布

[返回首页](../README.md) · [开发环境](../CONTRIBUTING.md)

## macOS 安装与打包

- macOS 14.0 及以上。可在“关于本机”查看芯片和系统版本。Apple 芯片选 `arm64`，Intel 处理器选 `x86_64`。
- 打开 DMG，双击其中的 PKG。系统安装器会在写入应用前检查芯片、系统版本及目标卷版本，安装位置为 `/Applications/CorgiBox.app`。安装前请退出正在运行的柯基盒。本地应用沿用项目签名，PKG 未签名，未进行 Apple 公证，系统可能拦截。
- 准备好 Xcode 工具链和项目依赖后，首次构建两个架构需执行 `rustup target add aarch64-apple-darwin x86_64-apple-darwin`。运行 `pnpm package:macos` 生成两套 DMG 和配套的 SHA-256 文件，输出到 `src-tauri/target/installers/`。单独构建可用 `pnpm package:macos arm64` 或 `pnpm package:macos x86_64`。
- 最低系统版本由 `src-tauri/tauri.conf.json` 中的 `bundle.macOS.minimumSystemVersion` 控制。打包时核验应用声明以及三个可执行文件的架构、最低版本和签名。仅重打包已有应用时可加 `--built`，此选项不会重新编译代码。

## 分发许可与图像

`pnpm build` 在编译前检查[素材清单](assets.md)、前端已安装依赖与锁文件、双架构 Rust 依赖、[第三方清单](third-party.md)和许可全文。需先执行 `pnpm install --frozen-lockfile`，首次解析 Rust 依赖可能需要联网。许可资源已纳入 Tauri 的 bundle 配置。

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

### 正式发布后自动清理

分支 `release/vX.Y.Z` 和对应标签推送后，用 `pnpm release:publish -- <命令及参数>` 包装实际的发布命令。该命令应在上传并发布 GitHub 正式版后退出。命令成功后，脚本会校验发布结果并自动清理。

分步发布或重试时，最后执行 `pnpm release:verify`。该入口只读取远端状态，校验成功后自动回收本地缓存。直接在 GitHub 网页发布不会触发本机脚本。

1. 检查项目版本、本地分支和标签与远端提交是否一致。发布脚本优先读取环境变量 `GITHUB_TOKEN`，否则读取仓库外的 `~/.config/corgibox-release/github-token`。目录权限为 `0700`，文件权限为 `0600`，均须归当前用户所有。使用单行令牌，不支持符号链接或硬链接。请勿将发布凭据存入工作区。
2. 检查正式 Release 及附件状态，核对两种架构的 DMG 和配套校验文件的大小、SHA-256。优先使用 `src-tauri/target/installers/` 中的产物，兼容 `../corgibox-release/` 归档。已发布的 v0.2.18 及更早版本沿用原有的 arm64 校验。

发布失败、草稿版、预发布版和校验失败都会保留缓存。如果清理时正有其他编译任务，等任务结束后重试发布校验即可。
