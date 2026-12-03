use crate::capture::{self, CaptureMode, CaptureRecord};
use crate::logging::{LogEntry, LogLevel, LogStore};
use crate::storage::{
    ActivityPage, ActivityQuery, ActivityRecord, CaptureImage, ClipboardPreview, Database,
};
use arboard::Clipboard;
use serde::Serialize;
use std::fs;
use std::process::Command;
use std::time::Instant;
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Emitter, Manager, State,
};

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
    database: State<'_, Database>,
    mode: String,
) -> Result<CaptureRecord, String> {
    let mode = CaptureMode::parse(&mode)?;
    let store = store.inner().clone();
    let database = database.inner().clone();
    let capture_app = app.clone();
    let capture_store = store.clone();
    let capture_database = database.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        capture::run_capture(&capture_app, &capture_store, &capture_database, mode)
    })
    .await
    .map_err(|error| format!("截图任务异常：{error}"))??;

    let result = capture::finalize_capture_record(app.clone(), store, database, result).await?;
    let _ = app.emit("capture-completed", &result);
    Ok(result)
}

#[tauri::command]
pub async fn open_window_picker(app: AppHandle) -> Result<(), String> {
    let picker_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::window_picker::open(&picker_app))
        .await
        .map_err(|error| format!("窗口选择任务异常：{error}"))??;
    Ok(())
}

#[tauri::command]
pub fn get_window_picker_session(
    state: State<'_, crate::window_picker::WindowPickerSession>,
) -> Option<crate::window_picker::WindowPickerPayload> {
    crate::window_picker::session_payload(&state)
}

#[tauri::command]
pub async fn capture_selected_window(
    app: AppHandle,
    store: State<'_, LogStore>,
    database: State<'_, Database>,
    id: u32,
) -> Result<CaptureRecord, String> {
    let window = crate::window_picker::selected_window(&app, id)
        .ok_or_else(|| "所选窗口已失效".to_string())?;
    crate::window_picker::hide_for_capture(&app);
    let store = store.inner().clone();
    let database = database.inner().clone();
    let capture_app = app.clone();
    let capture_store = store.clone();
    let capture_database = database.clone();
    let capture_result = tauri::async_runtime::spawn_blocking(move || {
        capture::run_window_capture_by_id(&capture_app, &capture_store, &capture_database, &window)
    })
    .await
    .map_err(|error| format!("窗口截图任务异常：{error}"));
    let record = match capture_result {
        Ok(Ok(record)) => record,
        Ok(Err(error)) => {
            let _ = store.append(LogLevel::Warn, "capture", &error);
            crate::window_picker::cancel(&app);
            let _ = app.emit("capture-failed", &error);
            return Err(error);
        }
        Err(error) => {
            let _ = store.append(LogLevel::Error, "capture", &error);
            crate::window_picker::cancel(&app);
            let _ = app.emit("capture-failed", &error);
            return Err(error);
        }
    };
    let finalized = capture::finalize_capture_record(app.clone(), store.clone(), database, record)
        .await
        .inspect_err(|error| {
            let _ = store.append(LogLevel::Warn, "capture", error);
        });
    crate::window_picker::finish_capture(&app);
    let result = finalized?;
    let _ = app.emit("capture-completed", &result);
    Ok(result)
}

#[tauri::command]
pub fn cancel_window_picker(app: AppHandle) {
    crate::window_picker::cancel(&app);
}

#[tauri::command]
pub fn request_screen_capture_permission() -> Result<bool, String> {
    Ok(capture::request_screen_capture_access())
}

#[tauri::command]
pub fn open_screen_capture_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let result = Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn();

    #[cfg(not(target_os = "macos"))]
    let result = Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "unsupported platform",
    ));

    result
        .map(|_| ())
        .map_err(|error| format!("无法打开屏幕录制设置：{error}"))
}

#[tauri::command]
pub fn latest_capture(app: AppHandle) -> Result<Option<CaptureRecord>, String> {
    capture::latest_capture(&app)
}

#[tauri::command]
pub async fn list_activities(
    store: State<'_, LogStore>,
    database: State<'_, Database>,
    query: ActivityQuery,
) -> Result<Vec<ActivityRecord>, String> {
    let store = store.inner().clone();
    let database = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let result = database.list_activities(query);
        let elapsed_ms = started.elapsed().as_millis();
        if elapsed_ms >= 50 {
            let count = result.as_ref().map(Vec::len).unwrap_or_default();
            let _ = store.append(
                LogLevel::Info,
                "activity",
                &format!("list activities count={count} elapsed_ms={elapsed_ms}"),
            );
        }
        result
    })
    .await
    .map_err(|error| format!("历史查询任务异常：{error}"))?
}

#[tauri::command]
pub async fn list_activity_page(
    store: State<'_, LogStore>,
    database: State<'_, Database>,
    query: ActivityQuery,
) -> Result<ActivityPage, String> {
    let store = store.inner().clone();
    let database = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let result = database.activity_page(query);
        let elapsed_ms = started.elapsed().as_millis();
        if elapsed_ms >= 50 {
            let (count, total) = result
                .as_ref()
                .map(|page| (page.items.len(), page.total))
                .unwrap_or_default();
            let _ = store.append(
                LogLevel::Info,
                "activity",
                &format!("list activity page count={count} total={total} elapsed_ms={elapsed_ms}"),
            );
        }
        result
    })
    .await
    .map_err(|error| format!("历史查询任务异常：{error}"))?
}

#[tauri::command]
pub fn toggle_activity_favorite(database: State<'_, Database>, id: String) -> Result<bool, String> {
    database.toggle_favorite(&id)
}

#[tauri::command]
pub fn toggle_activity_pinned(database: State<'_, Database>, id: String) -> Result<bool, String> {
    database.toggle_pinned(&id)
}

#[tauri::command]
pub fn delete_activity(database: State<'_, Database>, id: String) -> Result<(), String> {
    database.delete_activity(&id)
}

#[tauri::command]
pub fn delete_activities(database: State<'_, Database>, ids: Vec<String>) -> Result<usize, String> {
    database.delete_activities(&ids)
}

#[tauri::command]
pub fn copy_activity(
    app: AppHandle,
    database: State<'_, Database>,
    id: String,
) -> Result<(), String> {
    let hash = database.copy_content_to_clipboard(&id)?;
    if let Some(hash) = hash {
        if let Some(state) = app.try_state::<crate::clipboard::ClipboardMonitorState>() {
            state.suppress_hash(hash);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_clipboard_preview(
    database: State<'_, Database>,
    id: String,
) -> Result<ClipboardPreview, String> {
    database.get_clipboard_preview(&id)
}

#[tauri::command]
pub fn get_capture_image(
    database: State<'_, Database>,
    id: String,
) -> Result<CaptureImage, String> {
    database.get_capture_image(&id)
}

#[tauri::command]
pub fn get_capture_annotations(
    database: State<'_, Database>,
    id: String,
) -> Result<serde_json::Value, String> {
    database.get_capture_annotations(&id)
}

#[tauri::command]
pub fn store_editor_snapshot(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("编辑器快照格式无效".to_string());
    };
    let capture_id = request
        .headers()
        .get("x-capture-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "缺少截图 ID".to_string())?;
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("editor")
        .join("snapshots");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join(format!("{}.png", safe_component(capture_id)));
    fs::write(&path, bytes).map_err(|error| format!("无法写入编辑器快照：{error}"))?;
    Ok(path.display().to_string())
}

#[tauri::command]
pub fn save_capture_annotation_from_file(
    database: State<'_, Database>,
    id: String,
    source_path: String,
    annotations: serde_json::Value,
) -> Result<(), String> {
    let bytes = fs::read(source_path).map_err(|error| format!("无法读取编辑器快照：{error}"))?;
    database.save_annotation_state(&id, &bytes, &annotations)?;
    Ok(())
}

#[tauri::command]
pub fn save_capture_annotations(
    database: State<'_, Database>,
    id: String,
    annotations: serde_json::Value,
) -> Result<(), String> {
    database.save_capture_annotations(&id, &annotations)
}

#[tauri::command]
pub fn copy_capture_file(app: AppHandle, source_path: String) -> Result<(), String> {
    let bytes = fs::read(source_path).map_err(|error| format!("无法读取编辑器快照：{error}"))?;
    let image =
        image::load_from_memory(&bytes).map_err(|error| format!("图片格式无效：{error}"))?;
    copy_image_to_clipboard(&app, image)
}

fn copy_image_to_clipboard(app: &AppHandle, image: image::DynamicImage) -> Result<(), String> {
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    let raw = rgba.into_raw();
    let hash = blake3::hash(&raw).to_hex().to_string();
    let mut clipboard = Clipboard::new().map_err(|error| error.to_string())?;
    clipboard
        .set_image(arboard::ImageData {
            width: width as usize,
            height: height as usize,
            bytes: raw.into(),
        })
        .map_err(|error| error.to_string())?;
    if let Some(state) = app.try_state::<crate::clipboard::ClipboardMonitorState>() {
        state.suppress_hash(hash);
    }
    Ok(())
}

#[tauri::command]
pub fn save_capture_copy_from_file(source_path: String, path: String) -> Result<String, String> {
    let mut path = std::path::PathBuf::from(path);
    if path.extension().is_none() {
        path.set_extension("png");
    }
    fs::copy(source_path, &path).map_err(|error| format!("另存截图失败：{error}"))?;
    Ok(path.display().to_string())
}

fn safe_component(value: &str) -> String {
    let value = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '-'
            }
        })
        .collect::<String>();
    if value.is_empty() {
        "snapshot".to_string()
    } else {
        value
    }
}

#[tauri::command]
pub fn open_capture_editor(app: AppHandle, id: String) -> Result<(), String> {
    let database = app.state::<Database>();
    let capture = database.get_capture_image(&id)?;
    crate::windows::show_capture_editor(&app, &id, &capture.path, capture.width, capture.height)
}

#[tauri::command]
pub fn get_editor_session(
    session: State<'_, crate::windows::EditorSession>,
) -> Option<crate::windows::EditorPayload> {
    session.0.lock().unwrap().clone()
}

#[tauri::command]
pub fn pin_capture(app: AppHandle, id: String) -> Result<(), String> {
    let database = app.state::<Database>();
    let activity = database.get_activity(&id)?;
    let path = activity.path.ok_or_else(|| "截图文件不存在".to_string())?;
    crate::windows::show_pinned_capture(
        &app,
        &id,
        &path,
        activity.width.unwrap_or(520),
        activity.height.unwrap_or(360),
    )
}

#[tauri::command]
pub fn pin_capture_snapshot_from_file(
    app: AppHandle,
    source_path: String,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let bytes = fs::read(source_path).map_err(|error| format!("无法读取编辑器快照：{error}"))?;
    pin_capture_snapshot_bytes(&app, &bytes, width, height)
}

fn pin_capture_snapshot_bytes(
    app: &AppHandle,
    bytes: &[u8],
    width: u32,
    height: u32,
) -> Result<(), String> {
    let store = app.state::<LogStore>().inner().clone();
    let pins_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("pins");
    fs::create_dir_all(&pins_dir).map_err(|error| error.to_string())?;
    let id = format!("pin-{}", chrono::Utc::now().timestamp_millis());
    let path = pins_dir.join(format!("{id}.png"));
    fs::write(&path, bytes).map_err(|error| error.to_string())?;
    if let Err(error) =
        crate::windows::show_pinned_capture(app, &id, &path.display().to_string(), width, height)
    {
        let _ = store.append(LogLevel::Error, "capture", &error);
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub fn set_clipboard_paused(
    state: State<'_, crate::clipboard::ClipboardMonitorState>,
    paused: bool,
) -> bool {
    state.set_paused(paused);
    state.is_paused()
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
pub fn export_diagnostics(store: State<'_, LogStore>) -> Result<String, String> {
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
    let target_label = match label.as_str() {
        "logs" | "settings" => "main",
        other => other,
    };
    crate::windows::show_application_window(&app, target_label)?;
    if matches!(label.as_str(), "logs" | "settings") {
        app.emit("navigate", label)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}
