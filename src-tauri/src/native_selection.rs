use crate::capture::{self, CaptureMode, CaptureRecord};
use crate::logging::{LogLevel, LogStore};
use crate::storage::{Database, NewCapture};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Default)]
pub struct NativeSelectionState {
    running: Arc<AtomicBool>,
}

impl NativeSelectionState {
    fn try_begin(&self) -> bool {
        self.running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn finish(&self) {
        self.running.store(false, Ordering::Release);
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SelectionRequest {
    id: String,
    output_dir: String,
    output_path: String,
    exclude_bundle_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectionResponse {
    id: String,
    selection_path: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    error: Option<String>,
}

#[tauri::command]
pub fn start_native_selection(app: AppHandle, mode: String) -> Result<(), String> {
    let mode = CaptureMode::parse(&mode)?;
    if mode == CaptureMode::Window {
        return Err("窗口截图仍使用窗口选择器".to_string());
    }
    start_background(app, mode);
    Ok(())
}

pub fn start_background(app: AppHandle, mode: CaptureMode) {
    let state = app.state::<NativeSelectionState>().inner().clone();
    let store = app.state::<LogStore>().inner().clone();
    if !state.try_begin() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            "duplicate screenshot shortcut ignored while selection is active",
        );
        return;
    }

    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking({
            let app = app.clone();
            move || run_selection(&app, mode)
        })
        .await;

        match result {
            Ok(Ok(record)) => {
                let _ = app.emit("capture-completed", record);
            }
            Ok(Err(error)) => {
                let _ = store.append(LogLevel::Warn, "capture", &error);
                let _ = app.emit("capture-failed", error);
            }
            Err(error) => {
                let message = format!("原生选区任务异常：{error}");
                let _ = store.append(LogLevel::Error, "capture", &message);
                let _ = app.emit("capture-failed", message);
            }
        }
        state.finish();
    });
}

fn run_selection(app: &AppHandle, mode: CaptureMode) -> Result<CaptureRecord, String> {
    let trigger_started = Instant::now();
    if !capture::screen_capture_allowed() {
        return Err(
            "SCREEN_CAPTURE_DENIED:需要屏幕录制权限。授权后请完全退出并重新打开柯基盒".to_string(),
        );
    }

    let helper = find_helper().ok_or_else(|| {
        "找不到原生截图选区模块，请先运行 scripts/build_screen_capture_selection.sh".to_string()
    })?;
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let mode_slug = mode.slug();
    let captures_dir = data_dir.join("captures");
    let frozen_dir = data_dir.join("frozen").join(&id);
    fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    fs::create_dir_all(&frozen_dir).map_err(|error| error.to_string())?;
    let output_path = captures_dir.join(format!("Screenshot-{mode_slug}-{id}.png"));

    let icon_dir = data_dir.join("assets").join("source-icons");
    let source_app_task =
        std::thread::spawn(move || crate::source_app::current_source_app(&icon_dir));
    let request_ready_ms = trigger_started.elapsed().as_millis();
    let request = SelectionRequest {
        id: id.clone(),
        output_dir: frozen_dir.display().to_string(),
        output_path: output_path.display().to_string(),
        exclude_bundle_id: "com.chenjianhui01.corgibox".to_string(),
    };
    let payload = serde_json::to_string(&request).map_err(|error| error.to_string())?;
    let helper_started = Instant::now();
    let output = Command::new(&helper)
        .arg(payload)
        .output()
        .map_err(|error| format!("无法启动原生截图选区：{error}"))?;
    let helper_lifetime_ms = helper_started.elapsed().as_millis();
    if !output.status.success() {
        return Err(format!(
            "原生截图选区退出异常：{}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let store = app.state::<LogStore>();
    for line in String::from_utf8_lossy(&output.stderr).lines() {
        if !line.trim().is_empty() {
            let _ = store.append(LogLevel::Info, "capture", line);
        }
    }
    let source_app = source_app_task.join().unwrap_or_default();
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "native selection helper finished request_ready_ms={} helper_lifetime_ms={} source_app={}",
            request_ready_ms,
            helper_lifetime_ms,
            source_app.name.as_deref().unwrap_or("unknown")
        ),
    );
    let response: SelectionResponse = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("原生截图选区响应无效：{error}"))?;
    if response.id != id {
        return Err("原生截图选区响应 ID 不匹配".to_string());
    }
    if let Some(error) = response.error {
        return Err(error);
    }
    let selected_path = response
        .selection_path
        .ok_or_else(|| "原生截图选区没有返回图片".to_string())?;
    let (width, height) = image::image_dimensions(&selected_path)
        .map_err(|error| format!("无法读取截图：{error}"))?;
    let width = response.width.unwrap_or(width);
    let height = response.height.unwrap_or(height);

    let record = CaptureRecord {
        id: id.clone(),
        path: selected_path,
        mode: mode_slug.to_string(),
        captured_at: timestamp.to_rfc3339(),
        width,
        height,
        copied_to_clipboard: None,
        preview_data_url: String::new(),
    };
    let database = app.state::<Database>();
    database
        .insert_capture(NewCapture {
            id: record.id.clone(),
            path: record.path.clone(),
            mode: record.mode.clone(),
            width: record.width,
            height: record.height,
            copied_to_clipboard: false,
            created_at: record.captured_at.clone(),
            source_app_name: source_app.name,
            source_app_bundle_id: source_app.bundle_id,
            source_app_icon_path: source_app.icon_path,
        })
        .map_err(|error| format!("保存截图历史失败：{error}"))?;

    for label in ["main", "quick"] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.hide();
        }
    }
    crate::windows::show_capture_editor(
        app,
        &record.id,
        &record.path,
        record.width,
        record.height,
    )?;
    let store = app.state::<LogStore>().inner().clone();
    let database = app.state::<Database>().inner().clone();
    let finalized = tauri::async_runtime::block_on(capture::finalize_capture_record(
        app.clone(),
        store,
        database,
        record,
    ))?;
    Ok(finalized)
}

fn find_helper() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("CORGIBOX_SCREEN_CAPTURE_SELECTION_HELPER") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let names = [
        "screen-capture-selection",
        "screen-capture-selection-aarch64-apple-darwin",
        "screen-capture-selection-x86_64-apple-darwin",
    ];
    let mut candidates = Vec::new();
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            candidates.extend(names.iter().map(|name| directory.join(name)));
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.extend(
        names
            .iter()
            .map(|name| manifest.join("binaries").join(name)),
    );
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(test)]
mod tests {
    use super::NativeSelectionState;

    #[test]
    fn allows_only_one_active_selection() {
        let state = NativeSelectionState::default();
        assert!(state.try_begin());
        assert!(!state.try_begin());
        state.finish();
        assert!(state.try_begin());
    }
}
