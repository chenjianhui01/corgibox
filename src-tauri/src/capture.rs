use crate::clipboard::ClipboardMonitorState;
use crate::logging::{LogLevel, LogStore};
use crate::storage::{Database, NewCapture};
use arboard::{Clipboard, ImageData};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use serde::Serialize;
use std::io::Cursor;
use std::path::Path;
use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const DEFAULT_SHORTCUTS: [(&str, CaptureMode); 6] = [
    ("F1", CaptureMode::Region),
    ("F2", CaptureMode::Window),
    ("Control+Alt+A", CaptureMode::Region),
    ("Control+Alt+W", CaptureMode::Window),
    ("Control+Alt+F", CaptureMode::Fullscreen),
    ("Control+Alt+R", CaptureMode::Repeat),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureMode {
    Region,
    Window,
    Fullscreen,
    Repeat,
}

impl CaptureMode {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "region" => Ok(Self::Region),
            "window" => Ok(Self::Window),
            "fullscreen" => Ok(Self::Fullscreen),
            "repeat" => Ok(Self::Repeat),
            _ => Err(format!("不支持的截图方式：{value}")),
        }
    }

    fn slug(self) -> &'static str {
        match self {
            Self::Region => "region",
            Self::Window => "window",
            Self::Fullscreen => "fullscreen",
            Self::Repeat => "repeat",
        }
    }
}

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

pub fn capture_args(mode: CaptureMode, path: &Path) -> Vec<String> {
    let path = path.to_string_lossy().to_string();
    match mode {
        CaptureMode::Region | CaptureMode::Repeat => {
            vec!["-x".into(), "-i".into(), path]
        }
        CaptureMode::Window => {
            vec!["-x".into(), "-i".into(), "-w".into(), "-o".into(), path]
        }
        CaptureMode::Fullscreen => vec!["-x".into(), "-m".into(), path],
    }
}

pub fn start_background_capture(app: AppHandle, mode: CaptureMode) {
    if mode == CaptureMode::Window {
        let window_app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = tauri::async_runtime::spawn_blocking(move || {
                crate::window_picker::open(&window_app)
            })
            .await
            .map_err(|error| error.to_string())
            .and_then(|result| result)
            {
                let store = app.state::<LogStore>();
                let _ = store.append(LogLevel::Warn, "capture", &error);
                let _ = app.emit("capture-failed", error);
            }
        });
        return;
    }
    tauri::async_runtime::spawn(async move {
        let store = app.state::<LogStore>().inner().clone();
        let database = app.state::<Database>().inner().clone();
        let capture_app = app.clone();
        let capture_store = store.clone();
        let capture_database = database.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            run_capture(&capture_app, &capture_store, &capture_database, mode)
        })
        .await;

        match result {
            Ok(Ok(record)) => {
                match finalize_capture_record(app.clone(), store.clone(), database.clone(), record)
                    .await
                {
                    Ok(record) => {
                        let _ = app.emit("capture-completed", record);
                    }
                    Err(error) => {
                        let _ = store.append(LogLevel::Warn, "capture", &error);
                        let _ = app.emit("capture-failed", error);
                    }
                }
            }
            Ok(Err(error)) => {
                let store = app.state::<LogStore>();
                let _ = store.append(LogLevel::Warn, "capture", &error);
                let _ = app.emit("capture-failed", error);
            }
            Err(error) => {
                let message = format!("截图任务异常：{error}");
                let store = app.state::<LogStore>();
                let _ = store.append(LogLevel::Error, "capture", &message);
                let _ = app.emit("capture-failed", message);
            }
        }
    });
}

pub fn run_capture(
    app: &AppHandle,
    store: &LogStore,
    database: &Database,
    mode: CaptureMode,
) -> Result<CaptureRecord, String> {
    if !screen_capture_allowed() {
        return Err(
            "SCREEN_CAPTURE_DENIED:需要屏幕录制权限。授权后请完全退出并重新打开柯基盒".to_string(),
        );
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法读取应用数据目录：{error}"))?;
    let captures_dir = data_dir.join("captures");
    std::fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    let source_app =
        crate::source_app::current_source_app(&data_dir.join("assets").join("source-icons"));

    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let path = captures_dir.join(format!("Screenshot-{}-{}.png", mode.slug(), id));

    let labels = ["main", "quick"];
    let visible_windows = labels
        .iter()
        .filter_map(|label| {
            app.get_webview_window(label).map(|window| {
                let was_visible = window.is_visible().unwrap_or(false);
                (window, was_visible)
            })
        })
        .collect::<Vec<_>>();

    for (window, _) in &visible_windows {
        let _ = window.hide();
    }
    sleep(Duration::from_millis(140));

    let capture_result = (|| {
        let status = Command::new("/usr/sbin/screencapture")
            .args(capture_args(mode, &path))
            .status()
            .map_err(|error| format!("无法启动系统截图：{error}"))?;

        if !status.success() || !path.exists() {
            return Err("截图已取消".to_string());
        }

        let ready_started = Instant::now();
        let (width, height) =
            image::image_dimensions(&path).map_err(|error| format!("无法读取截图：{error}"))?;
        let record = CaptureRecord {
            id: id.clone(),
            path: path.display().to_string(),
            mode: mode.slug().to_string(),
            captured_at: timestamp.to_rfc3339(),
            width,
            height,
            copied_to_clipboard: None,
            preview_data_url: String::new(),
        };
        let history_started = Instant::now();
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
        let history_ms = history_started.elapsed().as_millis();
        let editor_started = Instant::now();
        if let Err(error) = crate::windows::show_capture_editor(
            app,
            &record.id,
            &record.path,
            record.width,
            record.height,
        ) {
            let _ = store.append(
                LogLevel::Warn,
                "capture",
                &format!("open floating editor failed: {error}"),
            );
        }
        let editor_ms = editor_started.elapsed().as_millis();
        let ready_ms = ready_started.elapsed().as_millis();
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "screenshot ready mode={} width={} height={} history_ms={} editor_ms={} ready_ms={}",
                mode.slug(),
                width,
                height,
                history_ms,
                editor_ms,
                ready_ms
            ),
        );
        Ok(record)
    })();

    for (window, was_visible) in visible_windows {
        if was_visible && capture_result.is_err() {
            let _ = window.show();
            if window.label() == "main" {
                let _ = window.set_focus();
            }
        }
    }

    capture_result
}

pub fn run_window_capture_by_id(
    app: &AppHandle,
    store: &LogStore,
    database: &Database,
    window: &crate::window_picker::PickerWindow,
) -> Result<CaptureRecord, String> {
    if !screen_capture_allowed() {
        return Err(
            "SCREEN_CAPTURE_DENIED:需要屏幕录制权限。授权后请完全退出并重新打开柯基盒".to_string(),
        );
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法读取应用数据目录：{error}"))?;
    let captures_dir = data_dir.join("captures");
    std::fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    let source_app = crate::source_app::source_app_for_pid(
        window.owner_pid,
        &data_dir.join("assets").join("source-icons"),
        &window.owner_name,
    );
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let path = captures_dir.join(format!("Screenshot-window-{id}.png"));
    let window_id_arg = format!("-l{}", window.id);
    let status = Command::new("/usr/sbin/screencapture")
        .args(["-x", "-o", &window_id_arg])
        .arg(&path)
        .status()
        .map_err(|error| format!("无法启动窗口截图：{error}"))?;
    if !status.success() || !path.exists() {
        return Err("窗口截图失败".to_string());
    }

    let (width, height) =
        image::image_dimensions(&path).map_err(|error| format!("无法读取截图：{error}"))?;
    let record = CaptureRecord {
        id: id.clone(),
        path: path.display().to_string(),
        mode: "window".to_string(),
        captured_at: timestamp.to_rfc3339(),
        width,
        height,
        copied_to_clipboard: None,
        preview_data_url: String::new(),
    };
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
    crate::windows::show_capture_editor(
        app,
        &record.id,
        &record.path,
        record.width,
        record.height,
    )?;
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "window selected id={} owner={} width={} height={}",
            window.id, window.owner_name, width, height
        ),
    );
    Ok(record)
}

pub async fn finalize_capture_record(
    app: AppHandle,
    store: LogStore,
    database: Database,
    record: CaptureRecord,
) -> Result<CaptureRecord, String> {
    tauri::async_runtime::spawn_blocking(move || finalize_capture(&app, &store, &database, record))
        .await
        .map_err(|error| format!("截图后处理任务异常：{error}"))?
}

fn finalize_capture(
    app: &AppHandle,
    store: &LogStore,
    database: &Database,
    mut record: CaptureRecord,
) -> Result<CaptureRecord, String> {
    let finalize_started = Instant::now();
    let image_started = Instant::now();
    let image = image::open(&record.path).map_err(|error| format!("无法读取截图：{error}"))?;
    let image_ms = image_started.elapsed().as_millis();

    let clipboard_started = Instant::now();
    let (copied_to_clipboard, clipboard_hash) = copy_image_to_clipboard(&image, store);
    let clipboard_ms = clipboard_started.elapsed().as_millis();
    record.copied_to_clipboard = Some(copied_to_clipboard);
    database
        .set_capture_copied_to_clipboard(&record.id, copied_to_clipboard)
        .map_err(|error| format!("更新截图状态失败：{error}"))?;
    if let Some(hash) = clipboard_hash {
        if let Some(state) = app.try_state::<ClipboardMonitorState>() {
            state.suppress_hash(hash);
        }
    }

    let preview_started = Instant::now();
    let preview = image.thumbnail(520, 360);
    let mut preview_bytes = Cursor::new(Vec::new());
    preview
        .write_to(&mut preview_bytes, image::ImageFormat::Png)
        .map_err(|error| format!("无法生成预览：{error}"))?;
    record.preview_data_url = format!(
        "data:image/png;base64,{}",
        STANDARD.encode(preview_bytes.into_inner())
    );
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

pub fn latest_capture(app: &AppHandle) -> Result<Option<CaptureRecord>, String> {
    let captures_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法读取应用数据目录：{error}"))?
        .join("captures");
    if !captures_dir.exists() {
        return Ok(None);
    }

    let latest = std::fs::read_dir(&captures_dir)
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|value| value.to_str()) == Some("png"))
        .max_by_key(|path| {
            std::fs::metadata(path)
                .and_then(|metadata| metadata.modified())
                .ok()
        });

    latest
        .map(|path| capture_record_from_path(&path, None))
        .transpose()
}

fn capture_record_from_path(
    path: &Path,
    copied_to_clipboard: Option<bool>,
) -> Result<CaptureRecord, String> {
    let image = image::open(path).map_err(|error| format!("无法读取截图：{error}"))?;
    let (width, height) = (image.width(), image.height());
    let preview = image.thumbnail(520, 360);
    let mut preview_bytes = Cursor::new(Vec::new());
    preview
        .write_to(&mut preview_bytes, image::ImageFormat::Png)
        .map_err(|error| format!("无法生成预览：{error}"))?;
    let preview_data_url = format!(
        "data:image/png;base64,{}",
        STANDARD.encode(preview_bytes.into_inner())
    );
    let mode = path
        .file_name()
        .and_then(|value| value.to_str())
        .and_then(|value| value.split('-').nth(1))
        .unwrap_or("region")
        .to_string();
    let modified = std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map(chrono::DateTime::<Utc>::from)
        .unwrap_or_else(|_| Utc::now());
    let id = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("capture")
        .to_string();

    Ok(CaptureRecord {
        id,
        path: path.display().to_string(),
        mode,
        captured_at: modified.to_rfc3339(),
        width,
        height,
        copied_to_clipboard,
        preview_data_url,
    })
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn parses_supported_capture_modes() {
        assert_eq!(CaptureMode::parse("region").unwrap(), CaptureMode::Region);
        assert_eq!(CaptureMode::parse("window").unwrap(), CaptureMode::Window);
        assert_eq!(
            CaptureMode::parse("fullscreen").unwrap(),
            CaptureMode::Fullscreen
        );
        assert_eq!(CaptureMode::parse("repeat").unwrap(), CaptureMode::Repeat);
        assert!(CaptureMode::parse("unknown").is_err());
    }

    #[test]
    fn builds_expected_screencapture_arguments() {
        let path = Path::new("/tmp/capture.png");

        assert_eq!(
            capture_args(CaptureMode::Region, path),
            vec!["-x", "-i", "/tmp/capture.png"]
        );
        assert_eq!(
            capture_args(CaptureMode::Window, path),
            vec!["-x", "-i", "-w", "-o", "/tmp/capture.png"]
        );
        assert_eq!(
            capture_args(CaptureMode::Fullscreen, path),
            vec!["-x", "-m", "/tmp/capture.png"]
        );
        assert_eq!(
            capture_args(CaptureMode::Repeat, path),
            vec!["-x", "-i", "/tmp/capture.png"]
        );
    }

    #[test]
    fn registers_function_keys_for_region_and_window_capture() {
        assert!(DEFAULT_SHORTCUTS
            .iter()
            .any(|(accelerator, mode)| *accelerator == "F1" && *mode == CaptureMode::Region));
        assert!(DEFAULT_SHORTCUTS
            .iter()
            .any(|(accelerator, mode)| *accelerator == "F2" && *mode == CaptureMode::Window));
    }
}
