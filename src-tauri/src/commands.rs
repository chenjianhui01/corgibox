use crate::capture;
use crate::logging::{LogEntry, LogLevel, LogPage, LogQuery, LogStore};
use crate::storage::{
    ActivityPage, ActivityQuery, ActivityRecord, CaptureImage, ClipboardPreview, Database,
    HistoryCleanupPreview, HistoryCleanupResult, OrphanCleanupResult, StorageSummary,
};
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
pub fn request_screen_capture_permission() -> Result<bool, String> {
    Ok(capture::request_screen_capture_access())
}

#[tauri::command]
pub async fn open_screen_capture_settings(accessibility: Option<bool>) -> Result<(), String> {
    let url = if accessibility.unwrap_or(false) {
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
    } else {
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
    };
    let status = tauri::async_runtime::spawn_blocking(move || {
        Command::new("/usr/bin/open").arg(url).status()
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("请在 macOS 系统设置的「隐私与安全性」中手动授权".into())
    }
}

#[tauri::command]
pub async fn activity_sources(database: State<'_, Database>) -> Result<Vec<String>, String> {
    let db = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.activity_sources())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_activities(
    store: State<'_, LogStore>,
    database: State<'_, Database>,
    query: ActivityQuery,
) -> Result<Vec<ActivityRecord>, String> {
    let store = store.inner().clone();
    let database = database.inner().clone();
    let ticket = database.reserve_history_query(false);
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let mut query = query;
        query.retained_ids.clear();
        let result = database
            .read_history_page(ticket, query, false, |_| {})
            .map(|p| p.items);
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
    partial: tauri::ipc::Channel<ActivityPage>,
    store: State<'_, LogStore>,
    database: State<'_, Database>,
    query: ActivityQuery,
) -> Result<ActivityPage, String> {
    let store = store.inner().clone();
    let database = database.inner().clone();
    let ticket = database.reserve_history_query(true);
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let result = database.read_history_page(ticket, query, true, |page| {
            let _ = partial.send(page.clone());
        });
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
pub async fn delete_activity(
    database: State<'_, Database>,
    id: String,
) -> Result<DeleteReport, String> {
    delete_activities(database, vec![id]).await
}

#[derive(Serialize)]
pub struct DeleteReport {
    deleted: usize,
    pending: usize,
}

#[tauri::command]
pub async fn delete_activities(
    database: State<'_, Database>,
    ids: Vec<String>,
) -> Result<DeleteReport, String> {
    let db = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(DeleteReport {
            deleted: db.delete_activities(&ids)?,
            pending: db.pending_deletions()?,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn retry_pending_deletions(database: State<'_, Database>) -> Result<usize, String> {
    let db = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.retry_pending_deletions())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_storage_summary(database: State<'_, Database>) -> Result<StorageSummary, String> {
    let database = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || database.storage_summary())
        .await
        .map_err(|error| format!("存储统计任务异常：{error}"))?
}

#[tauri::command]
pub async fn repair_clipboard_history(database: State<'_, Database>) -> Result<usize, String> {
    let database = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || database.repair_clipboard_history())
        .await
        .map_err(|error| format!("剪贴板修复任务异常：{error}"))?
}

#[tauri::command]
pub async fn preview_history_cleanup(
    database: State<'_, Database>,
    days: u32,
    preserve_favorites: bool,
    preserve_pinned: bool,
    kind: Option<String>,
) -> Result<HistoryCleanupPreview, String> {
    let database = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        database.preview_history_cleanup_kind(
            days,
            preserve_favorites,
            preserve_pinned,
            kind.as_deref(),
        )
    })
    .await
    .map_err(|error| format!("历史清理预览任务异常：{error}"))?
}

#[tauri::command]
pub async fn cleanup_history_before(
    database: State<'_, Database>,
    days: u32,
    preserve_favorites: bool,
    preserve_pinned: bool,
    kind: Option<String>,
    confirmation: String,
) -> Result<HistoryCleanupResult, String> {
    let database = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        database.cleanup_history_before_kind(
            days,
            preserve_favorites,
            preserve_pinned,
            kind.as_deref(),
            Some(&confirmation),
        )
    })
    .await
    .map_err(|error| format!("历史清理任务异常：{error}"))?
}

#[tauri::command]
pub async fn cleanup_storage_orphans(
    database: State<'_, Database>,
) -> Result<OrphanCleanupResult, String> {
    let database = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || database.cleanup_storage_orphans())
        .await
        .map_err(|error| format!("孤儿文件清理任务异常：{error}"))?
}

#[tauri::command]
pub fn open_data_folder(app: AppHandle) -> Result<(), String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(&directory).spawn();
    #[cfg(target_os = "windows")]
    let result = Command::new("explorer").arg(&directory).spawn();
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let result = Command::new("xdg-open").arg(&directory).spawn();
    result
        .map(|_| ())
        .map_err(|error| format!("无法打开数据目录：{error}"))
}

#[tauri::command]
pub async fn copy_activity(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let database = app.state::<Database>();
        let item = database.get_activity(&id)?;
        if let Some(text) = item.text {
            app.state::<crate::clipboard::ClipboardMonitorState>()
                .copy_text(&text, false)?;
        } else if let Some(path) = item.path {
            copy_image_file(&app, &path)?;
        } else {
            return Err("该记录没有可复制内容".into());
        }
        if item.kind == "clipboard" && database.touch_clipboard(&id).is_ok() {
            let _ = app.emit("clipboard-updated", &id);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn copy_image_file(app: &AppHandle, path: &str) -> Result<(), String> {
    if path.ends_with(".gif") {
        return app
            .state::<crate::clipboard::ClipboardMonitorState>()
            .copy_gif(path, false);
    }
    use std::io::{Read, Seek, SeekFrom};
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut head = [0u8; 8];
    let mut tail = [0u8; 8];
    if file.read_exact(&mut head).is_ok()
        && &head == b"\x89PNG\r\n\x1a\n"
        && file.seek(SeekFrom::End(-8)).is_ok()
        && file.read_exact(&mut tail).is_ok()
        && &tail == b"IEND\xaeB\x60\x82"
    {
        let copied = app
            .state::<crate::clipboard::ClipboardMonitorState>()
            .copy_png_file(path);
        if copied.is_ok() {
            return Ok(());
        }
        if !image::image_dimensions(path)
            .is_ok_and(|(w, h)| u64::from(w) * u64::from(h) <= 16_000_000)
        {
            return copied;
        }
        return capture::copy_pixels(
            app,
            image::open(path).map_err(|e| e.to_string())?.into_rgba8(),
        );
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let image = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
    capture::copy_pixels(app, image.into_rgba8())
}

#[tauri::command]
pub fn copy_clipboard_selection(
    monitor: State<'_, crate::clipboard::ClipboardMonitorState>,
    text: String,
) -> Result<(), String> {
    if text.is_empty() {
        return Err("请先选择要复制的文字".into());
    }
    monitor.copy_text(&text, false)
}

#[tauri::command]
pub async fn get_clipboard_preview(
    window: tauri::WebviewWindow,
    cursor: Option<usize>,
    previous: Option<bool>,
    query: Option<String>,
    page: Option<usize>,
    database: State<'_, Database>,
    id: String,
) -> Result<ClipboardPreview, String> {
    let db = database.inner().clone();
    use std::sync::atomic::{AtomicU64, Ordering};
    static PREVIEWS: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];
    let generation = &PREVIEWS[usize::from(window.label() == "quick-panel")];
    let ticket = generation.fetch_add(1, Ordering::Relaxed) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        db.find_preview(
            &id,
            page.unwrap_or_default(),
            query.as_deref().unwrap_or(""),
            cursor,
            previous.unwrap_or_default(),
            || generation.load(Ordering::Relaxed) != ticket,
        )
    })
    .await
    .map_err(|e| e.to_string())?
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
pub async fn store_editor_snapshot(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("编辑器快照格式无效".into());
    };
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or("缺少快照信息")
    };
    let id = header("x-capture-id")?.to_string();
    let version = header("x-capture-version")?
        .parse::<i64>()
        .map_err(|_| "快照版本无效")?;
    let copy = header("x-capture-copy")? == "1";
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let db = app.state::<Database>().inner().clone();
        let source = db.editor_source(&id)?;
        // 大型非交错 RGBA 快照逐行校验，避免再保留一份全尺寸位图。
        let image = if u64::from(source.width) * u64::from(source.height) >= 4_000_000
            && bytes.get(24..29) == Some(&[8, 6, 0, 0, 0])
        {
            crate::long_export::stream_preview(
                std::io::Cursor::new(&bytes),
                source.width,
                source.height,
            )?
        } else {
            let dims = image::ImageReader::with_format(
                std::io::Cursor::new(&bytes),
                image::ImageFormat::Png,
            )
            .into_dimensions()
            .map_err(|e| e.to_string())?;
            if dims != (source.width, source.height) {
                return Err("标注图尺寸与当前截图不符".into());
            }
            image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
                .map_err(|e| e.to_string())?
        };
        let rendered = db.publish_render(&id, version, &bytes)?;
        #[cfg(target_os = "macos")]
        let copy = copy
            && !app
                .state::<crate::clipboard::ClipboardMonitorState>()
                .copy_png(bytes);
        if copy {
            // 回退仍复制完整渲染文件，不能复制上面的采样缩略图。
            capture::copy_pixels(
                &app,
                image::open(&rendered.path)
                    .map_err(|e| e.to_string())?
                    .into_rgba8(),
            )?;
        }
        tauri::async_runtime::spawn_blocking(move || {
            let _ = db.save_version_preview(&id, &image, version);
            let _ = app.emit("capture-completed", &id);
        });
        Ok(rendered.path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct EditorDraft {
    version: i64,
    path: Option<String>,
}

#[tauri::command]
pub fn save_capture_annotations(
    app: AppHandle,
    database: State<'_, Database>,
    id: String,
    annotations: serde_json::Value,
) -> Result<EditorDraft, String> {
    let version = database.save_capture_annotations(&id, &annotations)?;
    let path = database
        .rendered_image(&id)
        .ok()
        .filter(|r| r.version == version && std::path::Path::new(&r.path).is_file())
        .map(|r| r.path);
    if path.is_none() {
        app.state::<crate::translation::TranslationTaskState>()
            .cancel_capture(&id);
        let mut session = app
            .state::<crate::windows::OcrResultSession>()
            .inner()
            .0
            .lock()
            .unwrap();
        if session.as_ref().is_some_and(|item| item.capture_id == id) {
            *session = None;
            drop(session);
            if let Some(w) = app.get_webview_window("ocr-result") {
                let _ = w.hide();
            }
        }
        let _ = app.emit("capture-completed", &id);
    }
    Ok(EditorDraft { version, path })
}

#[tauri::command]
pub async fn flatten_redaction(app: AppHandle, id: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pending = app.state::<Database>().flatten_redaction(&id, &path)?;
        crate::windows::invalidate_capture(&app, &id);
        let lang = crate::settings::language(&app);
        let msg = if pending > 0 {
            lang.pick(
                "遮挡已固化，仍有文件待清理，请在历史与存储中重试",
                "Redaction applied. Retry file cleanup in History & Storage.",
            )
        } else {
            lang.pick(
                "遮挡已固化，重新打开记录可继续编辑",
                "Redaction applied. Reopen the record to continue editing.",
            )
        };
        let _ = crate::windows::show_capture_toast(
            &app,
            msg,
            if pending > 0 { "error" } else { "success" },
            4800,
            None,
            None,
        );
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn copy_capture_file(app: AppHandle, source_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || copy_image_file(&app, &source_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_capture_copy_from_file(
    source_path: String,
    path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_capture_copy_blocking(source_path, path))
        .await
        .map_err(|e| e.to_string())?
}
pub(crate) fn save_capture_copy_blocking(
    source_path: String,
    path: String,
) -> Result<String, String> {
    let mut path = std::path::PathBuf::from(path);
    if source_path.ends_with(".gif") {
        if path.extension().is_none() {
            path.set_extension("gif");
        }
        if !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("gif"))
        {
            return Err("Expected .gif".into());
        }
        let mut src = fs::File::open(&source_path).map_err(|e| e.to_string())?;
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid folder")?)
            .map_err(|e| e.to_string())?;
        std::io::copy(&mut src, &mut tmp).map_err(|e| e.to_string())?;
        tmp.persist(&path).map_err(|e| e.to_string())?;
        return Ok(path.display().to_string());
    }
    if path.extension().is_none() {
        path.set_extension("png");
    }
    fs::copy(source_path, &path).map_err(|error| format!("另存截图失败：{error}"))?;
    Ok(path.display().to_string())
}

#[tauri::command]
pub fn open_capture_editor(app: AppHandle, id: String) -> Result<(), String> {
    if id.starts_with("gif-") {
        let item = app.state::<Database>().get_activity(&id)?;
        return crate::gif_capture::existing(&app, item);
    }
    let database = app.state::<Database>();
    let capture = database.editor_source(&id)?;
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
    let image = database.rendered_image(&id)?;
    crate::windows::show_pinned_capture(&app, &id, image.width, image.height)
}

#[tauri::command]
pub async fn read_logs(
    store: State<'_, LogStore>,
    id: String,
    limit: usize,
    filters: LogQuery,
    partial: tauri::ipc::Channel<Vec<LogEntry>>,
) -> Result<LogPage, String> {
    let store = store.inner().clone();
    let session = store.start_query(id);
    tauri::async_runtime::spawn_blocking(move || {
        store
            .query(&session, limit, filters, |entries| {
                let _ = partial.send(entries);
            })
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_log_page(
    store: State<'_, LogStore>,
    id: String,
    page: usize,
    limit: usize,
) -> Result<Vec<LogEntry>, String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .read_page(&id, page, limit)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn release_log_query(store: State<'_, LogStore>, id: String) {
    store.release_query(&id);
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
    if label == "quick-panel" {
        crate::windows::toggle_quick_panel(&app);
        return Ok(());
    }
    let target_label = match label.as_str() {
        "logs" | "settings" | "translation" => "main",
        other => other,
    };
    crate::windows::show_application_window(&app, target_label)?;
    if matches!(label.as_str(), "logs" | "settings" | "translation") {
        app.emit_to("main", "navigate", label)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn copy_merged_text(
    app: AppHandle,
    ids: Vec<String>,
    separator: Option<String>,
) -> Result<(), String> {
    let separator = separator.unwrap_or_else(|| "\n".to_string());
    if !matches!(separator.as_str(), "\n" | "\n\n" | " " | ", ") {
        return Err("无效分隔符".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let text = app.state::<Database>().merge_text(&ids, &separator)?;
        copy_clipboard_selection(app.state(), text)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn optimize_storage(database: State<'_, Database>) -> Result<(), String> {
    let db = database.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.optimize_storage())
        .await
        .map_err(|e| e.to_string())?
}
