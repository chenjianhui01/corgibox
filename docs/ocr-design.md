# 柯基盒 OCR 设计方案

状态：待确认  
更新日期：2026-11-11  
适用范围：macOS 首版，后续扩展到 Windows

## 1. 调研结论

### 1.1 Bob

Bob 不是开源软件，公开仓库只包含文档、更新源和下载信息，因此只能参考公开交互与产品设计，不能复用其实现。

Bob 1.18.0 和公开文档体现出的关键设计：

- OCR 与截图翻译是两个独立模块。
- OCR 使用独立窗口，不依附截图编辑器。
- 提供截图 OCR、静默截图 OCR、访达选图 OCR、剪贴板 OCR。
- OCR 结果默认自动复制，可关闭。
- OCR 窗口默认位于屏幕中央，可调整大小。
- 连续识别会把后续结果追加到当前文本框。
- 支持智能分段、原始行模式、二维码识别和失败重试。
- OCR 窗口支持 `Cmd+R` 重试、`Cmd+W` 和 `Esc` 关闭。

结论：独立 OCR 入口和截图编辑器中的 OCR 按钮并不冲突。前者用于快速提取文字，后者用于先标注、检查再识别。

### 1.2 macshot

macshot 是 GPL-3.0 项目，本项目不复制其代码，只参考公开架构和交互。

其可借鉴点：

- macOS 15 以上使用新版 `RecognizeTextRequest`，旧系统使用 `VNRecognizeTextRequest`。
- OCR 使用准确模式，并按用户语言优先级参与识别，避免中英混排被英文模型误判。
- OCR 在后台线程执行，并设置超时。
- 准确模式失败或无结果时，自动使用快速模式重试一次。
- 返回行级文本、置信度和位置信息。
- OCR 结果窗口采用“左侧原图、右侧可编辑文本”的布局。

### 1.3 TRex

TRex 是 MIT 项目，其 OCR 设计具有参考价值：

- OCR 引擎通过统一协议接入，Apple Vision 是默认实现。
- 动态读取 Vision 支持的语言。
- 识别前可做轻量图像增强。
- 准确模式失败后重试快速模式。
- OCR 任务不阻塞主线程。

首版不引入 Tesseract。Apple Vision 已覆盖当前核心语言，额外引入 Tesseract 会增加模型、语言包和打包体积。

### 1.4 Tauri 与 Apple Vision

当前“每次 OCR 动态执行 `swift -e`”的方式不可接受：

- 每次调用都可能触发 Swift 编译，首次延迟明显。
- 依赖本机安装 Xcode Command Line Tools。
- 错误处理、取消和并发控制较弱。

直接使用 Rust `objc2-vision` 可行，但它主要绑定旧版 Objective-C API。当前系统为 macOS 15.7.3，可以使用更稳定的新版 Swift Vision API。`rightkit-ocr` 虽然提供跨平台封装，但要求 Rust 1.98，高于当前 Rust 1.95，且项目仍较早，不作为首版基础依赖。

## 2. 最终交互方案

采用“两类入口、一套 OCR 服务、统一结果窗口”。

### 2.1 截图编辑器入口

在截图编辑器的底部操作栏增加“识别文字”按钮，使用 `ScanText` 图标。

- 识别当前画布内容，包括已有标注。
- 不关闭截图编辑器。
- OCR 完成后打开独立结果窗口。
- OCR 文本与当前截图记录关联。

该入口适合：

- 截图后先标注重点，再提取文字。
- 检查截图内容后再识别。
- 对已有截图重新识别。

### 2.2 独立截图 OCR 入口

主界面、快速面板和菜单栏菜单增加“截图 OCR”。

建议默认快捷键：

| 功能 | 建议快捷键 |
| --- | --- |
| 截图 OCR | `Control + Option + O` |
| 静默截图 OCR | `Control + Option + Shift + O` |

不使用 `Shift + Option + S` 和 `Option + C`，避免与当前已安装的 Bob 冲突。后续在设置中允许用户修改。

普通截图 OCR 流程：

```text
快捷键
  -> 区域选择
  -> 自动保存截图到历史
  -> 本地 OCR
  -> 打开 OCR 结果窗口
```

静默截图 OCR 流程：

```text
快捷键
  -> 区域选择
  -> 自动保存截图到历史
  -> 本地 OCR
  -> 自动复制文字
  -> 不打开结果窗口
```

### 2.3 历史截图入口

历史记录中的截图增加“识别文字”操作。

- 如果已有 OCR 结果，直接打开最近一次结果。
- 如果尚无结果，则重新识别。
- 重试会生成新的 OCR 记录，不覆盖历史结果。

### 2.4 OCR 结果窗口

使用单例 `ocr-result` 窗口，避免每次识别创建新窗口。

建议初始尺寸：

- 宽度：760 px
- 高度：500 px
- 最小尺寸：480 x 320
- 在鼠标所在显示器居中显示
- 可调整大小

布局：

```text
+------------------------------------------------------+
| OCR | 语言 | 智能分段 | 重试 | 连续识别 | 翻译 | 复制 |
+-------------------+----------------------------------+
|                   |                                  |
|   原图预览         |   可编辑 OCR 文本                 |
|                   |                                  |
+-------------------+----------------------------------+
| 来源应用 | 置信度 | 字符数 | 状态                       |
+------------------------------------------------------+
```

窗口行为：

- 默认保持显示，不因点击外部立即消失。
- 提供置顶按钮，可切换是否悬浮在其他窗口之上。
- `Cmd+Enter` 复制全文。
- `Cmd+R` 重新识别。
- `Cmd+W` 或 `Esc` 关闭。
- 无文字时显示空状态和“重新框选”。
- 识别中显示进度与取消按钮。

## 3. OCR 文本模式

结果窗口提供两种模式：

- 原始行：完全按照 Vision 返回的行顺序展示，适合代码和表格。
- 智能分段：根据文本位置、行高和标点重建段落，适合网页、文章和文档。

默认使用智能分段，并允许一键切回原始行。

代码模式：

- 关闭 `usesLanguageCorrection`。
- 保留空格和缩进。
- 不自动合并下一行，除非用户手动触发。
- 后续可增加等宽字体显示。

## 4. 技术架构

### 4.1 分层

```text
React OCR 窗口 / 编辑器按钮 / 快速面板
                    |
               Tauri Command
                    |
              Rust OcrService
          /                     \
macOS Vision Backend      Windows OCR Backend
          |                     |
 Swift Vision Sidecar   Windows.Media.Ocr
                    |
             OcrDocumentStore
                    |
                  SQLite
```

### 4.2 macOS Vision 后端

首版采用预编译的 Swift sidecar，而不是运行时编译 Swift。

sidecar 作为长驻进程运行：

- 启动后通过标准输入读取 JSON Lines 请求。
- 通过标准输出返回 JSON Lines 结果。
- 标准错误只输出诊断日志。
- Rust 设置请求超时；超时或进程崩溃时杀掉并重启 sidecar。
- 应用退出时主动结束 sidecar。

请求示例：

```json
{
  "id": "ocr-request-1",
  "imagePath": "/path/to/image.png",
  "languages": ["zh-Hans", "zh-Hant", "en-US"],
  "level": "accurate",
  "languageCorrection": true,
  "mode": "paragraph"
}
```

响应示例：

```json
{
  "id": "ocr-request-1",
  "text": "识别后的文本",
  "language": "zh-Hans",
  "confidence": 0.92,
  "engine": "Apple Vision",
  "level": "accurate",
  "durationMs": 680,
  "lines": [
    {
      "text": "第一行",
      "confidence": 0.95,
      "x": 0.1,
      "y": 0.2,
      "width": 0.5,
      "height": 0.04
    }
  ]
}
```

Vision 配置：

- macOS 15 以上优先使用新版 `RecognizeTextRequest`。
- 较低版本回退到 `VNRecognizeTextRequest`。
- 默认使用 `accurate`。
- 默认开启语言自动检测。
- 首选语言为用户系统语言，再补充简体中文、繁体中文和英文。
- 普通文本开启语言纠正，代码模式关闭。
- 准确模式失败或没有结果时，自动使用 `fast` 重试一次。
- 识别在后台执行，不占用 Tauri IPC 主线程。

### 4.3 Windows 预留

Rust 定义统一接口：

```rust
pub trait OcrBackend {
    fn recognize(&self, request: OcrRequest) -> Result<OcrResult, OcrError>;
    fn supported_languages(&self) -> Result<Vec<String>, OcrError>;
}
```

macOS 首版实现 Swift Vision；Windows 后续实现 `Windows.Media.Ocr`。UI、数据库和结果窗口不依赖具体平台实现。

## 5. 识别质量策略

### 5.1 语言

- 默认自动检测。
- 同时提供简体中文、繁体中文、英文作为候选。
- 用户可在结果窗口手动指定语言并重试。
- 小语种可后续增加语言选择。

### 5.2 智能分段

算法建议：

1. 过滤空白行和置信度过低的观察结果。
2. 将 Vision 左下角坐标转换成左上角归一化坐标。
3. 按纵向位置排序，再按横向位置排序。
4. 根据横向重叠和间距识别多列区域。
5. 根据行高、垂直间距和标点判断是否属于同一段。
6. 中文换行直接拼接；英文换行根据需要补空格。
7. 代码模式保留原始换行和缩进。

不直接照搬 Bob 或 GPL 项目的代码，只独立实现通用排版算法。

### 5.3 图像增强

首版不默认增强原图。仅在以下情况重试一次：

- 准确模式没有识别到文字。
- 平均置信度明显偏低。
- 图像背景对比度不足。

增强策略限制为灰度、对比度和轻微亮度调整，不改变文字结构。

## 6. 数据库设计

新增 `ocr_documents` 表：

```sql
CREATE TABLE ocr_documents (
    id TEXT PRIMARY KEY,
    capture_id TEXT NOT NULL REFERENCES capture_details(activity_id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    edited_text TEXT,
    language TEXT,
    engine TEXT NOT NULL,
    recognition_level TEXT NOT NULL,
    confidence REAL,
    mode TEXT NOT NULL,
    blocks_json TEXT NOT NULL DEFAULT '[]',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_ocr_documents_capture
    ON ocr_documents(capture_id, created_at DESC);
```

规则：

- 每次重新识别新增一条记录，保留历史版本。
- 用户编辑后的文本写入 `edited_text`。
- 复制和翻译优先使用 `edited_text`，为空时使用 `text`。
- OCR 文本写入截图活动的搜索文本，使统一历史可以搜索。
- 删除截图时，通过外键级联删除 OCR 记录。

## 7. Tauri 命令

建议接口：

```text
ocr_recognize_capture(captureId, options)
ocr_recognize_canvas(imageDataUrl, captureId, options)
ocr_recognize_file(path, options)
ocr_cancel(requestId)
ocr_get_document(documentId)
ocr_update_text(documentId, text)
ocr_copy_text(documentId)
ocr_open_result(documentId)
ocr_get_settings()
ocr_update_settings(settings)
```

OCR 结果窗口使用事件接收数据：

```text
ocr-prepare
ocr-progress
ocr-completed
ocr-failed
```

## 8. 快捷键设计

首版默认值：

| 操作 | 快捷键 |
| --- | --- |
| 截图 OCR | `Control + Option + O` |
| 静默截图 OCR | `Control + Option + Shift + O` |
| OCR 结果复制 | `Cmd + Enter` |
| OCR 重新识别 | `Cmd + R` |
| 关闭 OCR 窗口 | `Cmd + W` / `Esc` |

设置页需要展示快捷键冲突状态。后续允许用户修改。

## 9. 日志与隐私

日志模块使用 `ocr`：

- 记录请求 ID、截图 ID、图片尺寸、引擎、语言、识别级别和耗时。
- 记录失败类型和重试次数。
- 不记录 OCR 正文。
- 不记录图片路径中的敏感目录名称。
- 不上传截图。
- 只有用户后续主动点击翻译或大模型处理时，才发送 OCR 文本。

## 10. 测试方案

Rust 单元测试：

- 请求和响应 JSON 序列化。
- 段落重建。
- 中英文换行拼接。
- 坐标转换。
- 超时、进程退出和自动重启。
- OCR 数据入库和搜索。
- 删除截图时级联删除 OCR 记录。

Swift sidecar 测试：

- 中文截图。
- 英文截图。
- 中英混排。
- 代码截图。
- 低对比度截图。
- 空图片和无文字图片。
- 连续多次识别。

前端测试：

- OCR 窗口加载、空结果和失败状态。
- 编辑文本后保存。
- 复制、重试和关闭。
- 快捷键不会在输入框内误触。
- 连续识别追加文本。

验收指标：

- 首次 OCR 不依赖 Swift 运行时编译。
- 小尺寸截图普通 OCR 目标在 2 秒内完成。
- 大截图目标在 5 秒内完成或进入可取消状态。
- OCR 不阻塞截图编辑器和主界面。
- 重试不会覆盖已有 OCR 记录。

## 11. 实施阶段

### 阶段一：基础闭环

- Swift Vision sidecar。
- Rust OCR 服务和超时处理。
- 独立 OCR 结果窗口。
- 截图编辑器“识别文字”按钮。
- 历史截图“识别文字”操作。
- `Control + Option + O` 截图 OCR。
- SQLite 存储、搜索关联和日志。

### 阶段二：体验增强

- 静默截图 OCR。
- 连续识别。
- 智能分段 / 原始行切换。
- 代码模式。
- 自动复制设置。
- 置顶和窗口位置记忆。

### 阶段三：扩展能力

- 访达选图 OCR。
- 剪贴板图片 OCR。
- 二维码识别。
- 翻译入口。
- 发送 OCR 文本给 DeepSeek。

## 12. 推荐默认值

- OCR 与截图翻译保持独立。
- 普通截图 OCR 展示独立结果窗口。
- 静默截图 OCR 不展示窗口，直接复制。
- OCR 结果默认自动复制：开启。
- 智能分段：开启。
- 自动检测语言：开启。
- OCR 窗口位置：当前显示器中央。
- OCR 窗口默认保持显示，可切换置顶。
- OCR 原文默认本地处理，不上传网络。
- 重新识别保留历史版本。

## 13. 参考来源

- Bob 官方 OCR 文档：https://bobtranslate.com/guide/quickstart/ocr.html
- Bob 更新历史：https://bobtranslate.com/general/changelog.html
- Bob OCR 结果对象：https://bobtranslate.com/plugin/object/ocrresult.html
- macshot：https://github.com/sw33tLie/macshot
- TRex：https://github.com/amebalabs/TRex
- eSearch：https://github.com/xushengfeng/eSearch
- Tauri + Apple Vision 示例：https://github.com/mACiSmE/todo-menubar
- subtrans Swift OCR 辅助程序：https://github.com/grarizki/subtrans
- `objc2-vision`：https://crates.io/crates/objc2-vision

许可证说明：

- Bob 为闭源软件，只参考公开文档和实际交互。
- macshot、eSearch 为 GPL-3.0，不复制其代码。
- TRex 为 MIT，可参考实现思路，但柯基盒仍采用独立实现。
