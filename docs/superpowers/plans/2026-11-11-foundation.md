# 柯基盒工程基础 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立一个可运行的 Tauri 2 桌面应用外壳，包含主窗口、快速面板、设置入口、内置日志查看器和可测试的 Rust/React 基础结构。

**Architecture:** React 只负责界面与交互，Rust 持有日志、设置和窗口状态。Tauri 负责窗口、托盘和系统事件，macOS 原生能力在后续阶段通过独立平台模块接入。第一阶段不实现截图、OCR 和剪贴板业务，只搭好可运行、可测试的工程基础。

**Tech Stack:** Tauri 2、Rust、React 19、TypeScript、Vite、Vitest、Testing Library、tracing、tracing-appender、serde、chrono

---

## 文件结构

```text
package.json                     npm 脚本和前端依赖
vite.config.ts                   Vite 与 Vitest 配置
tsconfig.json                    TypeScript 配置
index.html                       前端入口
src/main.tsx                     React 挂载入口
src/App.tsx                      应用外壳与页面切换
src/App.test.tsx                 应用外壳行为测试
src/test/setup.ts                测试环境初始化
src/styles.css                   全局样式
src/types.ts                     前端共享类型
src/lib/tauri.ts                 Tauri 命令的类型化封装
src/pages/QuickPanel.tsx         快速面板
src/pages/ActivityView.tsx       统一活动占位页
src/pages/LogsView.tsx           日志与诊断页
src/pages/SettingsView.tsx       设置占位页
src/components/IconButton.tsx    统一图标按钮
src-tauri/Cargo.toml             Rust 依赖
src-tauri/build.rs               Tauri 构建脚本
src-tauri/tauri.conf.json        Tauri 窗口与打包配置
src-tauri/capabilities/default.json  窗口最小权限
src-tauri/src/main.rs            可执行入口
src-tauri/src/lib.rs             Tauri 应用构建
src-tauri/src/logging.rs         日志写入、读取和脱敏
src-tauri/src/commands.rs        Tauri 命令
src-tauri/src/menu.rs            macOS 菜单栏和托盘
src-tauri/icons/                 应用与托盘图标
```

### Task 1: 仓库基线

**Files:**
- Create: `.gitignore`
- Create: `README.md`
- Create: `docs/superpowers/plans/2026-11-11-foundation.md`

- [x] **Step 1: 初始化 Git 仓库**

```bash
git init -b main
git remote add origin https://github.com/chenjianhui01/corgibox.git
```

预期：`git status` 显示仓库已初始化，且 `origin` 指向私有仓库。

- [x] **Step 2: 提交设计与计划**

```bash
git add .gitignore README.md AGENTS.md docs research assets/references/corgi
git commit -m "docs: initialize CorgiBox design and plan"
```

预期：生成第一个本地提交。

### Task 2: 前端工程与测试环境

**Files:**
- Create: `package.json`
- Create: `vite.config.ts`
- Create: `tsconfig.json`
- Create: `index.html`
- Create: `src/test/setup.ts`

- [x] **Step 1: 创建前端配置**

`package.json`：

```json
{
  "name": "corgibox",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "test": "vitest run",
    "test:watch": "vitest",
    "tauri": "tauri"
  },
  "dependencies": {
    "@tauri-apps/api": "^2.0.0",
    "lucide-react": "^0.468.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.0.0",
    "@testing-library/jest-dom": "^6.6.0",
    "@testing-library/react": "^16.1.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.3.0",
    "jsdom": "^25.0.0",
    "typescript": "^5.7.0",
    "vite": "^6.0.0",
    "vitest": "^2.1.0"
  }
}
```

`vite.config.ts`：

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
  },
});
```

`src/test/setup.ts`：

```ts
import "@testing-library/jest-dom/vitest";
```

- [x] **Step 2: 安装依赖**

```bash
pnpm install
```

预期：锁文件生成，依赖安装成功。

### Task 3: Rust 日志服务

**Files:**
- Create: `src-tauri/src/logging.rs`
- Test: `src-tauri/src/logging.rs` 内的 `#[cfg(test)]`

- [x] **Step 1: 写失败测试**

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_api_keys_and_bearer_tokens() {
        let input = "Authorization: Bearer secret-token\napi_key=sk-abcdefghijklmnop";
        let output = redact_sensitive(input);
        assert!(!output.contains("secret-token"));
        assert!(!output.contains("sk-abcdefghijklmnop"));
        assert!(output.contains("[REDACTED]"));
    }

    #[test]
    fn appends_and_reads_recent_entries() {
        let dir = tempfile::tempdir().unwrap();
        let store = LogStore::new(dir.path().to_path_buf());
        store.append(LogLevel::Info, "capture", "capture started").unwrap();
        store.append(LogLevel::Error, "ocr", "ocr failed").unwrap();

        let entries = store.read_recent(10).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].module, "ocr");
        assert_eq!(entries[1].level, LogLevel::Error);
    }
}
```

- [x] **Step 2: 运行测试确认失败**

```bash
cargo test --manifest-path src-tauri/Cargo.toml logging::tests::redacts_api_keys_and_bearer_tokens
```

预期：编译失败，提示 `LogStore`、`LogLevel` 或 `redact_sensitive` 未定义。

- [x] **Step 3: 实现最小日志服务**

```rust
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub timestamp: DateTime<Utc>,
    pub level: LogLevel,
    pub module: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct LogStore {
    path: PathBuf,
}

impl LogStore {
    pub fn new(dir: PathBuf) -> Self {
        fs::create_dir_all(&dir).ok();
        Self {
            path: dir.join("corgibox.log"),
        }
    }

    pub fn append(&self, level: LogLevel, module: &str, message: &str) -> std::io::Result<()> {
        let entry = LogEntry {
            timestamp: Utc::now(),
            level,
            module: module.to_string(),
            message: redact_sensitive(message),
        };
        let mut file = OpenOptions::new().create(true).append(true).open(&self.path)?;
        writeln!(file, "{}", serde_json::to_string(&entry).unwrap())?;
        Ok(())
    }

    pub fn read_recent(&self, limit: usize) -> std::io::Result<Vec<LogEntry>> {
        if !Path::new(&self.path).exists() {
            return Ok(Vec::new());
        }
        let file = fs::File::open(&self.path)?;
        let mut entries: Vec<LogEntry> = BufReader::new(file)
            .lines()
            .filter_map(Result::ok)
            .filter_map(|line| serde_json::from_str(&line).ok())
            .collect();
        if entries.len() > limit {
            entries = entries.split_off(entries.len() - limit);
        }
        Ok(entries)
    }
}

pub fn redact_sensitive(input: &str) -> String {
    let mut output = input.to_string();
    for marker in ["Bearer ", "api_key=", "sk-"] {
        if let Some(index) = output.find(marker) {
            let start = index + marker.len();
            let end = output[start..]
                .find(|c: char| c.is_whitespace())
                .map(|offset| start + offset)
                .unwrap_or(output.len());
            output.replace_range(start..end, "[REDACTED]");
        }
    }
    output
}
```

- [x] **Step 4: 运行日志测试**

```bash
cargo test --manifest-path src-tauri/Cargo.toml logging::tests
```

预期：两个测试通过。

### Task 4: Tauri 命令与窗口

**Files:**
- Create: `src-tauri/src/commands.rs`
- Create: `src-tauri/src/lib.rs`
- Create: `src-tauri/src/main.rs`
- Create: `src-tauri/tauri.conf.json`
- Create: `src-tauri/capabilities/default.json`

- [x] **Step 1: 创建 Tauri 配置**

`src-tauri/tauri.conf.json`：

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "CorgiBox",
  "version": "0.1.0",
  "identifier": "com.chenjianhui01.corgibox",
  "build": {
    "beforeDevCommand": "pnpm dev",
    "devUrl": "http://localhost:1420",
    "beforeBuildCommand": "pnpm build",
    "frontendDist": "../dist"
  },
  "app": {
    "macOSPrivateApi": true,
    "windows": [
      {
        "label": "main",
        "title": "柯基盒",
        "width": 1120,
        "height": 760,
        "minWidth": 880,
        "minHeight": 600,
        "center": true,
        "visible": true
      },
      {
        "label": "quick",
        "title": "柯基盒快速面板",
        "width": 460,
        "height": 620,
        "resizable": false,
        "decorations": false,
        "alwaysOnTop": true,
        "skipTaskbar": true,
        "visible": false
      }
    ],
    "security": {
      "csp": "default-src 'self'; img-src 'self' asset: data:; style-src 'self' 'unsafe-inline'; script-src 'self'"
    }
  },
  "bundle": {
    "active": true,
    "targets": "all",
    "icon": ["icons/icon.icns", "icons/icon.png"]
  }
}
```

- [x] **Step 2: 暴露最小命令**

`src-tauri/src/commands.rs`：

```rust
use crate::logging::{LogEntry, LogLevel, LogStore};
use serde::Serialize;
use tauri::{AppHandle, State};

#[derive(Serialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
}

#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        name: "柯基盒".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        platform: std::env::consts::OS.into(),
    }
}

#[tauri::command]
pub fn read_logs(store: State<'_, LogStore>, limit: usize) -> Result<Vec<LogEntry>, String> {
    store.read_recent(limit).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn write_diagnostic_log(
    store: State<'_, LogStore>,
    module: String,
    message: String,
) -> Result<(), String> {
    store
        .append(LogLevel::Info, &module, &message)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}
```

- [x] **Step 3: 注册命令**

`src-tauri/src/lib.rs`：

```rust
mod commands;
mod logging;

use logging::LogStore;
use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            app.manage(LogStore::new(data_dir.join("logs")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::read_logs,
            commands::write_diagnostic_log,
            commands::show_main_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CorgiBox");
}
```

`src-tauri/src/main.rs`：

```rust
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    corgibox_lib::run();
}
```

- [x] **Step 4: 构建 Rust 工程**

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

预期：日志测试和基础编译通过。

### Task 5: React 应用外壳

**Files:**
- Create: `src/App.tsx`
- Create: `src/App.test.tsx`
- Create: `src/main.tsx`
- Create: `src/styles.css`
- Create: `src/types.ts`

- [x] **Step 1: 写应用外壳失败测试**

`src/App.test.tsx`：

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App", () => {
  it("switches between activity and log views", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "全部活动" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "日志与诊断" }));
    expect(screen.getByRole("heading", { name: "日志与诊断" })).toBeInTheDocument();
  });
});
```

- [x] **Step 2: 运行测试确认失败**

```bash
pnpm test src/App.test.tsx
```

预期：失败，提示无法找到 `src/App.tsx`。

- [x] **Step 3: 实现最小应用外壳**

`src/App.tsx`：

```tsx
import { Activity, ScrollText, Settings } from "lucide-react";
import { useState } from "react";
import { ActivityView } from "./pages/ActivityView";
import { LogsView } from "./pages/LogsView";
import { SettingsView } from "./pages/SettingsView";

type View = "activity" | "logs" | "settings";

const navItems = [
  { id: "activity" as const, label: "全部活动", icon: Activity },
  { id: "logs" as const, label: "日志与诊断", icon: ScrollText },
  { id: "settings" as const, label: "设置", icon: Settings },
];

export default function App() {
  const [view, setView] = useState<View>("activity");

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">C</span>
          <div>
            <strong>柯基盒</strong>
            <span>CorgiBox</span>
          </div>
        </div>
        <nav>
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              aria-current={view === id ? "page" : undefined}
              onClick={() => setView(id)}
            >
              <Icon size={17} />
              {label}
            </button>
          ))}
        </nav>
      </aside>
      <section className="content">
        {view === "activity" && <ActivityView />}
        {view === "logs" && <LogsView />}
        {view === "settings" && <SettingsView />}
      </section>
    </main>
  );
}
```

- [x] **Step 4: 添加占位页面并运行测试**

```bash
pnpm test src/App.test.tsx
```

预期：测试通过。

### Task 6: 快速面板与日志页

**Files:**
- Create: `src/pages/QuickPanel.tsx`
- Create: `src/pages/LogsView.tsx`
- Create: `src/pages/ActivityView.tsx`
- Create: `src/pages/SettingsView.tsx`
- Create: `src/lib/tauri.ts`

- [x] **Step 1: 为日志筛选写失败测试**

```tsx
it("filters logs by module", async () => {
  render(<LogsView initialLogs={[
    { timestamp: "2026-11-11T00:00:00Z", level: "info", module: "capture", message: "started" },
    { timestamp: "2026-11-11T00:00:01Z", level: "error", module: "ocr", message: "failed" },
  ]} />);
  fireEvent.change(screen.getByLabelText("按模块筛选"), { target: { value: "ocr" } });
  expect(screen.getByText("failed")).toBeInTheDocument();
  expect(screen.queryByText("started")).not.toBeInTheDocument();
});
```

- [x] **Step 2: 运行并确认失败**

```bash
pnpm test src/pages/LogsView.test.tsx
```

预期：失败，提示日志页面或筛选控件不存在。

- [x] **Step 3: 实现日志页**

日志页必须具备模块选择、级别选择、搜索、复制和导出按钮。数据通过 `read_logs` 命令读取；测试通过 `initialLogs` 注入，不依赖真实 Tauri。

- [x] **Step 4: 运行全部前端测试**

```bash
pnpm test
```

预期：全部通过。

### Task 7: 启动应用并验证窗口

**Files:**
- Create: `scripts/build_and_run.sh`

- [x] **Step 1: 添加启动脚本**

```bash
#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
pnpm install
pnpm tauri dev
```

- [x] **Step 2: 运行应用**

```bash
chmod +x scripts/build_and_run.sh
./scripts/build_and_run.sh
```

预期：应用启动，显示主窗口和“全部活动”页面。

- [x] **Step 3: 验证日志页面**

点击“日志与诊断”，确认页面切换、模块筛选和空状态正常显示。

### Task 8: 第一阶段提交

**Files:**
- Modify: `docs/decisions.md`

- [x] **Step 1: 运行完整检查**

```bash
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build
```

预期：全部通过。

- [x] **Step 2: 提交**

```bash
git add .
git commit -m "feat: add CorgiBox app shell and diagnostics"
```

预期：工作区干净，生成第二阶段可继续开发的提交。
