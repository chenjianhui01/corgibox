use crate::capture::{self, CaptureMode, CaptureRecord};
use crate::logging::{LogEntry, LogLevel, LogStore};
use serde::Serialize;
use std::fs;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
    pub log_path: String,
}

fn current_app_info(store: &LogStore) -> AppInfo {
    AppInfo {
        name: "柯基盒".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        log_path: store.path().display().to_string(),
    }
}

#[tauri::command]
pub fn app_info(store: State<'_, LogStore>) -> AppInfo {
    current_app_info(&store)
}

#[tauri::command]
pub async fn capture_screenshot(
    app: AppHandle,
    store: State<'_, LogStore>,
    mode: String,
) -> Result<CaptureRecord, String> {
    let mode = CaptureMode::parse(&mode)?;
    let store = store.inner().clone();
    let capture_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        capture::run_capture(&capture_app, &store, mode)
    })
    .await
    .map_err(|error| format!("截图任务异常：{error}"))??;

    let _ = app.emit("capture-completed", &result);
    Ok(result)
}

#[tauri::command]
pub fn latest_capture(app: AppHandle) -> Result<Option<CaptureRecord>, String> {
    capture::latest_capture(&app)
}

#[tauri::command]
pub fn read_logs(store: State<'_, LogStore>, limit: usize) -> Result<Vec<LogEntry>, String> {
    store.read_recent(limit).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn write_diagnostic_log(
    store: State<'_, LogStore>,
    level: String,
    module: String,
    message: String,
) -> Result<(), String> {
    let level = match level.as_str() {
        "warn" => LogLevel::Warn,
        "error" => LogLevel::Error,
        _ => LogLevel::Info,
    };
    store
        .append(level, &module, &message)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn clear_logs(store: State<'_, LogStore>) -> Result<(), String> {
    store.clear().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn open_logs_folder(store: State<'_, LogStore>) -> Result<(), String> {
    let Some(parent) = store.path().parent() else {
        return Err("日志目录不存在".to_string());
    };

    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(parent).spawn();

    #[cfg(target_os = "windows")]
    let result = Command::new("explorer").arg(parent).spawn();

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let result = Command::new("xdg-open").arg(parent).spawn();

    result
        .map(|_| ())
        .map_err(|error| format!("无法打开日志目录：{error}"))
}

#[tauri::command]
pub fn export_diagnostics(
    store: State<'_, LogStore>,
) -> Result<String, String> {
    let logs = store.read_recent(500).map_err(|error| error.to_string())?;
    let info = current_app_info(&store);
    let export_dir = store
        .path()
        .parent()
        .ok_or_else(|| "日志目录不存在".to_string())?
        .join("exports");
    fs::create_dir_all(&export_dir).map_err(|error| error.to_string())?;

    let path = export_dir.join(format!(
        "corgibox-diagnostics-{}.json",
        chrono::Utc::now().format("%Y%m%d-%H%M%S")
    ));
    let payload = serde_json::json!({
        "app": info,
        "logs": logs,
    });
    fs::write(
        &path,
        serde_json::to_string_pretty(&payload).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;

    Ok(path.display().to_string())
}

#[tauri::command]
pub fn show_window(app: AppHandle, label: String) -> Result<(), String> {
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("窗口不存在：{label}"))?;
    window.show().map_err(|error| error.to_string())?;
    if label == "quick" {
        window.center().map_err(|error| error.to_string())?;
    }
    window.set_focus().map_err(|error| error.to_string())
}
