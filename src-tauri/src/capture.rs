use crate::clipboard::ClipboardMonitorState;
use crate::logging::{LogLevel, LogStore};
use crate::storage::Database;
use arboard::{Clipboard, ImageData};
use serde::Serialize;
use std::time::Instant;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRecord {
    pub id: String,
    pub path: String,
    pub mode: String,
    pub captured_at: String,
    pub width: u32,
    pub height: u32,
    pub copied_to_clipboard: Option<bool>,
    pub preview_data_url: String,
}

pub async fn finalize_capture_record(
    app: AppHandle,
    store: LogStore,
    database: Database,
    record: CaptureRecord,
) -> Result<CaptureRecord, String> {
    finalize_capture_record_inner(app, store, database, record, None).await
}

pub async fn finalize_capture_record_with_image(
    app: AppHandle,
    store: LogStore,
    database: Database,
    record: CaptureRecord,
    image: image::DynamicImage,
) -> Result<CaptureRecord, String> {
    finalize_capture_record_inner(app, store, database, record, Some(image)).await
}

async fn finalize_capture_record_inner(
    app: AppHandle,
    store: LogStore,
    database: Database,
    record: CaptureRecord,
    image: Option<image::DynamicImage>,
) -> Result<CaptureRecord, String> {
    tauri::async_runtime::spawn_blocking(move || {
        finalize_capture(&app, &store, &database, record, image)
    })
    .await
    .map_err(|error| format!("截图后处理任务异常：{error}"))?
}

fn finalize_capture(
    app: &AppHandle,
    store: &LogStore,
    database: &Database,
    mut record: CaptureRecord,
    image: Option<image::DynamicImage>,
) -> Result<CaptureRecord, String> {
    let finalize_started = Instant::now();
    let image_started = Instant::now();
    let image = match image {
        Some(image) => image,
        None => image::open(&record.path).map_err(|error| format!("无法读取截图：{error}"))?,
    };
    let image_ms = image_started.elapsed().as_millis();

    let clipboard_started = Instant::now();
    let copied_to_clipboard = copy_capture_image_to_clipboard(app, store, &image);
    let clipboard_ms = clipboard_started.elapsed().as_millis();
    record.copied_to_clipboard = Some(copied_to_clipboard);
    database
        .set_capture_copied_to_clipboard(&record.id, copied_to_clipboard)
        .map_err(|error| format!("更新截图状态失败：{error}"))?;
    let preview_started = Instant::now();
    database.save_capture_preview(&record.id, &image)?;
    record.preview_data_url.clear();
    let preview_ms = preview_started.elapsed().as_millis();
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "screenshot finalized copied={} image_ms={} clipboard_ms={} preview_ms={} finalize_ms={}",
            copied_to_clipboard,
            image_ms,
            clipboard_ms,
            preview_ms,
            finalize_started.elapsed().as_millis()
        ),
    );
    Ok(record)
}

pub fn copy_capture_image_to_clipboard(
    app: &AppHandle,
    store: &LogStore,
    image: &image::DynamicImage,
) -> bool {
    let (copied, hash) = copy_image_to_clipboard(image, store);
    if let Some(hash) = hash {
        if let Some(state) = app.try_state::<ClipboardMonitorState>() {
            state.suppress_hash(hash);
        }
    }
    copied
}

#[cfg(target_os = "macos")]
pub fn screen_capture_allowed() -> bool {
    use core_graphics::access::ScreenCaptureAccess;
    ScreenCaptureAccess.preflight()
}

#[cfg(not(target_os = "macos"))]
pub fn screen_capture_allowed() -> bool {
    true
}

#[cfg(target_os = "macos")]
pub fn request_screen_capture_access() -> bool {
    use core_graphics::access::ScreenCaptureAccess;
    ScreenCaptureAccess.request()
}

#[cfg(not(target_os = "macos"))]
pub fn request_screen_capture_access() -> bool {
    true
}

fn copy_image_to_clipboard(
    image: &image::DynamicImage,
    store: &LogStore,
) -> (bool, Option<String>) {
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    let raw = rgba.into_raw();
    let hash = blake3::hash(&raw).to_hex().to_string();
    let data = ImageData {
        width: width as usize,
        height: height as usize,
        bytes: raw.into(),
    };

    match Clipboard::new().and_then(|mut clipboard| clipboard.set_image(data)) {
        Ok(()) => (true, Some(hash)),
        Err(error) => {
            let _ = store.append(
                LogLevel::Warn,
                "capture",
                &format!("copy screenshot to clipboard failed: {error}"),
            );
            (false, None)
        }
    }
}
