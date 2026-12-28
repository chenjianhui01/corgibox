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

pub async fn finalize_capture_record_with_image(
    app: AppHandle,
    store: LogStore,
    database: Database,
    record: CaptureRecord,
    image: image::DynamicImage,
    copy_image: bool,
) -> Result<CaptureRecord, String> {
    tauri::async_runtime::spawn_blocking(move || {
        finalize_capture(&app, &store, &database, record, image, copy_image)
    })
    .await
    .map_err(|error| format!("截图后处理任务异常：{error}"))?
}

fn finalize_capture(
    app: &AppHandle,
    store: &LogStore,
    database: &Database,
    mut record: CaptureRecord,
    image: image::DynamicImage,
    copy_image: bool,
) -> Result<CaptureRecord, String> {
    let finalize_started = Instant::now();
    let preview_started = Instant::now();
    let preview = database.save_capture_preview(&record.id, &image);
    let preview_ms = preview_started.elapsed().as_millis();
    let clipboard_started = Instant::now();
    let copied_to_clipboard = copy_image && copy_pixels(app, image.into_rgba8()).is_ok();
    let clipboard_ms = clipboard_started.elapsed().as_millis();
    record.copied_to_clipboard = Some(copied_to_clipboard);
    database
        .set_capture_copied_to_clipboard(&record.id, copied_to_clipboard)
        .map_err(|e| format!("更新截图状态失败：{e}"))?;
    if let Err(error) = preview {
        let _ = store.append(
            LogLevel::Warn,
            "capture",
            &format!("preview pending: {error}"),
        );
    }
    record.preview_data_url.clear();
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "screenshot finalized copied={} clipboard_ms={} preview_ms={} finalize_ms={}",
            copied_to_clipboard,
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
    match copy_pixels(app, image.to_rgba8()) {
        Ok(()) => true,
        Err(e) => {
            let _ = store.append(
                LogLevel::Warn,
                "capture",
                &format!("copy screenshot to clipboard failed: {e}"),
            );
            false
        }
    }
}

pub fn copy_pixels(app: &AppHandle, rgba: image::RgbaImage) -> Result<(), String> {
    app.state::<ClipboardMonitorState>().copy_pixels(rgba)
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

pub fn write_clipboard_pixels(rgba: image::RgbaImage) -> Result<(), String> {
    let (width, height) = rgba.dimensions();
    let raw = rgba.into_raw();
    let data = ImageData {
        width: width as usize,
        height: height as usize,
        bytes: raw.into(),
    };

    Clipboard::new()
        .and_then(|mut c| c.set_image(data))
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn commit_captures(
    app: &AppHandle,
    db: &Database,
    items: &[crate::storage::NewCapture],
) -> Result<(), String> {
    commit_with_meta(app, db, items, None)
}
pub fn commit_with_meta(
    app: &AppHandle,
    db: &crate::storage::Database,
    items: &[crate::storage::NewCapture],
    meta: Option<&crate::gif_capture::Meta>,
) -> Result<(), String> {
    if db.insert_with_meta(items, meta).is_ok() {
        return Ok(());
    }
    std::thread::sleep(std::time::Duration::from_millis(120));
    let Err(error) = db.insert_with_meta(items, meta) else {
        return Ok(());
    };
    let _ = app.state::<LogStore>().append(
        LogLevel::Error,
        "capture",
        &format!("history commit failed after retry: {error}"),
    );
    let mut recovered = 0;
    if let Ok(dir) = app.path().app_data_dir() {
        for item in items {
            if recover_image(&dir, std::path::Path::new(&item.path)).is_ok() {
                recovered += 1;
            }
        }
    }
    let message = if recovered == items.len() {
        "截图历史保存失败，原图已移至数据目录的 Recovery 文件夹"
    } else {
        "截图历史保存失败，请立即检查数据目录的 captures 和 Recovery 文件夹"
    };
    let _ = crate::windows::show_capture_toast(
        app,
        message,
        "error",
        8500,
        Some("打开目录"),
        Some("openDataFolder"),
    );
    Err(message.into())
}

fn recover_image(root: &std::path::Path, path: &std::path::Path) -> std::io::Result<()> {
    let folder = root.join("Recovery");
    std::fs::create_dir_all(&folder)?;
    let name = path.file_name().ok_or(std::io::ErrorKind::InvalidInput)?;
    // 不覆盖同名文件。原图和恢复目录在同一应用数据卷。
    let target = folder.join(format!(
        "{}-{}",
        rand::random::<u64>(),
        name.to_string_lossy()
    ));
    std::fs::rename(path, target)
}

#[test]
fn recovery_survives_startup_cleanup() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(dir.path().into()).unwrap();
    std::fs::create_dir_all(dir.path().join("captures")).unwrap();
    let file = dir.path().join("captures/shot.png");
    std::fs::write(&file, b"original").unwrap();
    recover_image(dir.path(), &file).unwrap();
    db.cleanup_startup_files_before(std::time::SystemTime::now())
        .unwrap();
    let saved = dir
        .path()
        .join("Recovery")
        .read_dir()
        .unwrap()
        .next()
        .unwrap()
        .unwrap();
    assert_eq!(std::fs::read(saved.path()).unwrap(), b"original");
}
