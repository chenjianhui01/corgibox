<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" height="96" alt="柯基盒应用图标">
</p>

<h1 align="center">柯基盒 · CorgiBox</h1>

<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<p align="center"><strong>框住你想记录的一切。</strong></p>

<p align="center">
  截图、长截图、GIF 录制、标注、文字识别与翻译，一款轻巧、免费、开源的 macOS 效率工具。<br>
  macOS 14 及以上 · Apple Silicon 与 Intel
</p>

<p align="center">
  <a href="#下载与安装">下载安装</a> ·
  <a href="#界面预览">功能预览</a> ·
  <a href="#第一次使用">常用快捷键</a> ·
  <a href="docs/usage.md">使用指南</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/releases">版本记录</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/issues">问题反馈</a>
</p>

## 下载与安装

[v0.2.27](https://github.com/chenjianhui01/corgibox/releases/tag/v0.2.27) 新增[智能词典](#本地文字识别与翻译)，框选单词或短语即可查看不同场景下的释义和双语例句。打开苹果菜单 →「关于本机」，按芯片或处理器选择安装包。

| 芯片 | 安装包 | SHA-256 |
| --- | --- | --- |
| Apple Silicon（M 系列） | [arm64.dmg](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-arm64.dmg) | [校验文件](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-arm64.dmg.sha256) |
| Intel | [x86_64.dmg](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-x86_64.dmg) | [校验文件](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-x86_64.dmg.sha256) |

> 应用使用本地签名，PKG 未签名，未经过 Apple 公证。macOS 可能拦截安装，请保留系统安全保护。

<details>
<summary>校验 SHA-256、安装步骤与权限</summary>

将 DMG 和对应的 `.sha256` 文件放在同一目录。在终端进入该目录，按芯片类型执行其中一条命令。

```sh
# Apple Silicon
shasum -a 256 -c CorgiBox-v0.2.27-macos-arm64.dmg.sha256

# Intel
shasum -a 256 -c CorgiBox-v0.2.27-macos-x86_64.dmg.sha256
```

结果应显示 `OK`。如果校验失败，请停止安装，检查两个文件的版本和架构是否一致。

1. 确认下载来源和校验结果后，退出正在运行的旧版柯基盒。
2. 打开 DMG，双击其中的 PKG。安装器会检查系统版本和芯片类型。
3. 从「应用程序」打开 CorgiBox。首次截图或录制 GIF 时，按提示授予屏幕录制权限。可在「设置 → 通用」重新检查权限。自动滚动和自动粘贴需要辅助功能权限。

Intel 版通过 Apple Silicon 上的 Rosetta 验证，尚未完成 Intel 真机和 macOS 14 真机安装测试。

</details>

## 界面预览

[滚动长截图](#滚动长截图) · [GIF 录制](#gif-录制) · [截图与标注](#截图与标注) · [文字识别与翻译](#本地文字识别与翻译) · [剪贴板](#剪贴板快速面板) · [历史记录](#历史记录与批量整理) · [保持唤醒](#保持唤醒) · [个性化](#外观与快捷键)

界面预览使用示例数据。长截图演示额外添加了操作提示。

### 滚动长截图

保存长网页、聊天记录或操作日志时，按 `⌃⌥L` 框选滚动区域。可以从顶部向下截，也可以从最新一条消息向上回溯。首次拼接成功后，方向自动锁定。

[![滚动截取周六环湖散步计划，右侧实时显示新增内容、段数和总高度](docs/previews/scroll.gif)](docs/previews/scroll-result.png)

<p align="center">向下滚动，七站行程拼成一张图。<a href="docs/previews/scroll-result.png">查看完整长图</a></p>

- 预览面板显示新接上的内容和总高度。点一下可放大检查，拖动面板可避开正文。
- 滚动太快时会有提示。漏了一段可点「撤销上段」，滚回预览位置再继续。等待页面加载时可以暂停。
- 点「完成」后，单张长图会自动复制并打开编辑器。超长内容会分段保存到历史记录，保留原剪贴板。

### GIF 录制

想把一串操作发给同事？按 `⌃⌥G` 框选要演示的区域，选择是否显示鼠标，按 `Enter` 或双击选区开始倒计时。录制时按 `⌃⌥P` 暂停或继续，再按 `⌃⌥G` 完成。

[![GIF 预览播放一段 8.5 秒的操作，依次选中集合时间、路线和提醒，最后预览合并结果](docs/previews/gif-playback.gif)](docs/previews/gif-playback.gif)

*这段 8.5 秒的示例展示了如何在[剪贴板快速面板](#剪贴板快速面板)合并三条文字。[查看静态预览](docs/previews/gif-preview.png)*

- **录制前**　可以复用上次选区、指定尺寸或锁定宽高比。也能按 `F1` 选区，点击工具栏的 **GIF** →「开始录制」。只录选区内的实时画面，不录声音。请先隐藏敏感内容，截图标注里的遮挡不会用于录制。
- **录制中**　可移动或收起工具栏，查看剩余时间和估算体积。暂停期间不计时，操作有误可在同一选区重录。
- **录制后**　在独立预览按空格暂停，拖动进度条定位，滚轮放大检查细节。按 `⌘C` 复制，按 `⌘S` 另存。若粘贴后只显示首帧，可用「复制文件」或拖出已保存的 GIF。

<details>
<summary>如何控制文件大小？在哪里找回录制？</summary>

在「设置 → 截图 → GIF 录制」选择预设，或单独调整帧率和输出长边上限。

| 预设 | 最高帧率 | 长边上限 |
| --- | --- | --- |
| 轻量 | 5 FPS | 640 px |
| 均衡（默认） | 8 FPS | 960 px |
| 高清 | 10 FPS | 1280 px |

默认最多录 30 秒，可改为 10 或 15 秒。还可以设置约 5、10、20 或 50 MiB 的体积上限，实际文件可能略大。想让文字更清楚，可以先缩小选区，只录需要展示的部分。

默认保存到本机历史。可在历史记录或快速面板中筛选 **GIF**，超过 10 MiB 的动图需手动播放。关闭历史保存后，请在关闭预览前另存文件。

</details>

### 截图与标注

写操作教程时，按 `F1` 单击窗口或拖动框选。用**自动序号**标出步骤，用箭头和荧光笔指出关键位置。双击选区空白处即可复制带标注的截图，直接粘贴到文档里。

[![用序号、方框、箭头和椭圆标出设置中的两个操作位置](docs/previews/editor.png)](docs/previews/editor.png)

- **精确框选和取色**　十字准星、像素坐标和 8 倍放大镜帮助对齐边缘。按住 `⌥` 暂停窗口吸附，框选前按 `C` 可复制光标下的十六进制色值。
- **贴在桌面作参照**　把截图贴在窗口旁，边看边操作。滚轮可缩放至 10%～800%，双击恢复原始尺寸，右键可继续标注、识别或翻译。
- **遮挡隐私**　分享前用实色遮挡盖住敏感信息，再打开导出文件确认。默认保留可编辑原图。历史编辑器中的「永久遮挡」会合并全部标注并清理这条记录的原图，**无法撤销**，也不会清除已复制或另存的副本。

### 本地文字识别与翻译

图片里的行程无法选中？按 `⌃⌥O` 框选文字，柯基盒会用 Mac 上的 Apple Vision 识别。可以对照原图校对，或指定识别语言后重试。只需复制文字时，按 `⌃⌥⇧O` 使用**静默 OCR**，识别不到文字时原剪贴板内容不变。

| 校对原图中的集合时间和地点 | 对照英文行程和中文译文 |
| --- | --- |
| [![本地 OCR 的原图和识别文本](docs/previews/ocr.png)](docs/previews/ocr.png) | [![原文与译文并排显示](docs/previews/translate.png)](docs/previews/translate.png) |

截图工具栏的「翻译」支持简体中文、繁体中文、英语、日语、韩语、法语、德语、西班牙语、意大利语、葡萄牙语和俄语。可以指定翻译方向，用术语表统一专有名词。翻译中断时，已返回的内容会标为未完成。

**智能词典**　框选 `take off`，在紧凑词典里对照「起飞」「脱下」「走红」的使用场景和双语例句。反过来，框选「处理」也能比较不同英文表达。双击释义即可复制，按 ↑ / ↓ 选择后按 ⌘ Enter 也可以。需要核对截图时，点击「原图与详情」。

> **截图和本地 OCR 无需配置模型。** 使用在线翻译前，请在「设置 → 翻译」填写服务地址、模型和 API Key。应用会把待译文字、术语表和翻译指令发给所选服务商，截图留在本机。服务商可能收费。

### 剪贴板快速面板

按 `⌃⌥空格` 搜索复制过的文字和图片。单击记录可再次复制，悬停后点「预览」可选取一段文字，或放大、拖动查看图片。

**把分散在几条消息里的行程合成一条。** 依次右键点击集合时间、路线和物品清单，选择「加入合并复制」。点「预览排序」调整顺序，选好换行、空格、逗号或空行，再点「合并复制」即可一次粘贴。

| 第一步 · 从不同应用选出三条文字 | 第二步 · 调整顺序，确认合并结果 |
| --- | --- |
| [![快速面板中已勾选三条记录](docs/previews/quick.png)](docs/previews/quick.png) | [![合并预览中用换行分隔集合时间、路线和物品清单](docs/previews/merge.png)](docs/previews/merge.png) |

<details>
<summary>在长文本中查找并复制几行</summary>

打开文本预览，按 `⌘F` 跨页查找。按回车跳到下一处，按 `⇧回车` 返回上一处。对照行号选中文字即可复制。普通文本还可右键选择编辑后复制，原记录保持不变。

[![带行号的剪贴板文本预览](docs/previews/text.png)](docs/previews/text.png)

</details>

### 历史记录与批量整理

只记得截图上有「老桥」两个字？在主窗口按 `⌘F`，可以搜索已识别的文字，也可以按来源应用、内容类型和日期缩小范围。网格里能直接阅读文本、辨认长图，选中后按空格预览，按 `⌘C` 复制。

[![同一页查看环湖长图、剪贴板文本、翻译截图和标注示例](docs/previews/history.png)](docs/previews/history.png)

常用内容可以置顶或收藏。切换分类再回来，会保留上次的浏览位置。手动删除记录后有 **10 秒**可以撤销。

<details>
<summary>将截图、GIF 和文字导出到同一个文件夹</summary>

进入多选，勾选需要的记录后点击「导出选中」。截图按当前标注效果导出为 PNG，动图保留原始 GIF，文字保存为 TXT。所有文件放在同一个带时间的文件夹里。也可以一次收藏多条记录。

[![选中行程文字和长截图进行批量收藏或导出](docs/previews/batch.png)](docs/previews/batch.png)

</details>

### 保持唤醒

右键点击菜单栏图标。演示时选「屏幕常亮」，下载大文件时选「仅保持 Mac 运行」，允许屏幕熄灭。可按小时和分钟设置持续时间，或指定结束时刻。低电量保护默认在使用电池且电量降至 15% 时结束唤醒。

[![保持唤醒的模式、时长和电池保护设置](docs/previews/awake.png)](docs/previews/awake.png)

### 外观与快捷键

按 `⌘,` 打开设置，按 `⌘F` 搜索具体选项。可以切换浅色、深色或跟随系统，为截图和剪贴板分别选择网格或列表，并在紧凑、标准、大卡片之间切换。菜单栏右键显示哪些操作也可在「通用」里勾选。

<details>
<summary>查看外观、系统权限和快捷键设置</summary>

[![外观设置中的主题、网格密度和各分类布局](docs/previews/appearance.png)](docs/previews/appearance.png)

| 通用 · 查看权限和监听状态 | 快捷键 · 修改组合键和检查注册状态 |
| --- | --- |
| [![通用设置](docs/previews/general.png)](docs/previews/general.png) | [![快捷键设置](docs/previews/shortcuts.png)](docs/previews/shortcuts.png) |

</details>

### 切换界面语言

在「设置 → 通用 → 界面语言」选择「跟随系统」「简体中文」或「English」，点击「保存设置」。切回中文时，选择 **Settings → General → Interface language → 简体中文 → Save settings**。识别语言、翻译偏好和历史内容保持不变。

## 第一次使用

| 想做什么 | 默认快捷键 |
| --- | --- |
| 截取窗口或区域 | `F1` |
| 截取全屏 | `⌃⌥F` |
| 滚动长截图 | `⌃⌥L` |
| 开始或结束 GIF 录制 | `⌃⌥G` |
| 暂停或继续 GIF 录制 | `⌃⌥P` |
| 识别图片文字 | `⌃⌥O` |
| 静默 OCR，直接复制文字 | `⌃⌥⇧O` |
| 打开剪贴板快速面板 | `⌃⌥空格` |

`⌃` 是 Control，`⌥` 是 Option，`⇧` 是 Shift，`⌘` 是 Command。若 `F1` 只调节亮度，请试试 `fn + F1`。

全局快捷键在「设置 → 快捷键」修改。暂停键只在 GIF 录制期间使用，单独在「设置 → 截图 → GIF 录制」里调整。

**隐私**　历史记录保存在本机。在「设置 → 隐私与安全 → 来源应用黑名单」排除指定应用。来源识别可能有误，复制密码等敏感内容前建议先从菜单栏暂停剪贴板监听。

## 更新与反馈

在「设置 → 关于」手动检查更新，也可开启每日自动检查。自动检查默认关闭，应用不会自动下载安装包。

<details>
<summary>检查更新失败，或正在使用较早版本？</summary>

- 遇到 GitHub API 限流时，柯基盒会自动尝试从发布页读取最新正式版号。未能获取时，请按提示稍后重试，或直接访问[版本发布页](https://github.com/chenjianhui01/corgibox/releases)。
- v0.2.19 及更早版本使用的官网已停用，请从本页手动下载并安装新版。

</details>

使用问题或功能建议可提交至 [GitHub Issues](https://github.com/chenjianhui01/corgibox/issues)，也可通过「设置 → 关于 → 问题反馈」发送邮件。涉及隐私或安全的问题，请按[安全反馈说明](SECURITY.md)私下联系。

## 开发与贡献

从源码运行或提交改动，请先阅读[贡献指南](CONTRIBUTING.md)。从 `main` 创建 `feature/*` 或 `fix/*` 分支，验证后合入主线。

[维护与发布](docs/maintenance.md) · [技术设计](docs/corgibox-design.md) · [决策记录](docs/decisions.md) · [参考项目](research/open-source-references.md) · [早期实施计划](docs/superpowers/plans/2026-11-11-foundation.md)

## 许可

从 v0.2.22 起，项目原创代码采用 [Apache License 2.0](LICENSE)，允许商用、修改和再分发。再分发时请附上许可证，保留适用的版权和 [NOTICE](NOTICE) 声明，并在修改过的文件中注明变更。已发布版本以各自标签中的许可为准，例如 [v0.2.21 的 MIT 许可证](https://github.com/chenjianhui01/corgibox/blob/v0.2.21/LICENSE)。

图像、图标和 Logo 的使用范围见[素材说明](docs/assets.md)。第三方组件适用各自的许可，详见[依赖清单](docs/third-party.md)和[完整声明与源码获取方式](src-tauri/THIRD_PARTY_NOTICES.txt)。

从 v0.2.21 起，可在「设置 → 关于 → 第三方开源许可」离线查看随包声明。v0.2.20 用户可查阅[该版本的第三方许可](https://github.com/chenjianhui01/corgibox/blob/ad8c5002c45584cbc803965dd6b839345331ee8e/src-tauri/THIRD_PARTY_NOTICES.txt)。
