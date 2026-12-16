use crate::logging::{LogLevel, LogStore};
use crate::storage::{Database, NewClipboardImage, NewClipboardText};
use arboard::Clipboard;
use chrono::Utc;
use regex::Regex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
struct MonitorGate {
    paused: bool,
    generation: u64,
    baseline: Option<i64>,
}

impl MonitorGate {
    fn transition(&mut self, paused: bool, change_count: Option<i64>) {
        self.generation += 1;
        self.paused = paused;
        self.baseline = change_count;
    }
}

#[derive(Clone)]
pub struct ClipboardMonitorState {
    gate: Arc<Mutex<MonitorGate>>,
    interval_ms: Arc<AtomicU64>,
    suppressed_hash: Arc<Mutex<Option<String>>>,
    own_png_change: Arc<Mutex<Option<i64>>>,
}

impl ClipboardMonitorState {
    pub fn set_paused(&self, paused: bool) {
        self.gate
            .lock()
            .unwrap()
            .transition(paused, clipboard_change_count());
    }

    pub fn set_interval_ms(&self, interval_ms: u64) {
        self.interval_ms.store(interval_ms, Ordering::Relaxed);
    }

    // 长图已有 PNG，直接发布压缩数据。按本次系统剪贴板代数跳过监控回读。
    #[cfg(target_os = "macos")]
    pub fn copy_png(&self, bytes: Vec<u8>) -> bool {
        objc2::rc::autoreleasepool(|_| {
            let board = objc2_app_kit::NSPasteboard::generalPasteboard();
            let mut own = self.own_png_change.lock().unwrap();
            *own = write_png(&board, bytes);
            own.is_some()
        })
    }

    pub fn suppress_hash(&self, hash: String) {
        *self.suppressed_hash.lock().unwrap() = Some(hash);
    }
}

#[cfg(target_os = "macos")]
fn write_png(board: &objc2_app_kit::NSPasteboard, bytes: Vec<u8>) -> Option<i64> {
    let data = objc2_foundation::NSData::from_vec(bytes);
    let change = board.clearContents();
    // SAFETY: AppKit 的全局 PNG 类型常量在进程生命周期内有效。
    board
        .setData_forType(Some(&data), unsafe { objc2_app_kit::NSPasteboardTypePNG })
        .then_some(change as i64)
}

pub fn start_monitor(
    app: AppHandle,
    database: Database,
    log: LogStore,
    interval_ms: u64,
    paused: bool,
) -> ClipboardMonitorState {
    let interval_ms = Arc::new(AtomicU64::new(interval_ms));
    let state = ClipboardMonitorState {
        gate: Arc::new(Mutex::new(MonitorGate {
            paused,
            ..Default::default()
        })),
        interval_ms: interval_ms.clone(),
        suppressed_hash: Arc::new(Mutex::new(None)),
        own_png_change: Arc::new(Mutex::new(None)),
    };
    let gate = state.gate.clone();
    let interval = state.interval_ms.clone();
    let suppressed_hash = state.suppressed_hash.clone();
    let own_png_change = state.own_png_change.clone();
    let source_icons_dir = app
        .path()
        .app_data_dir()
        .ok()
        .map(|path| path.join("assets").join("source-icons"));

    thread::Builder::new()
        .name("corgibox-clipboard".to_string())
        .spawn(move || {
            let detect_source = || {
                source_icons_dir
                    .as_deref()
                    .map(crate::source_app::current_source_app)
                    .unwrap_or_default()
            };
            let mut clipboard = match Clipboard::new() {
                Ok(clipboard) => clipboard,
                Err(error) => {
                    let _ = log.append(
                        LogLevel::Error,
                        "clipboard",
                        &format!("create clipboard handle failed: {error}"),
                    );
                    return;
                }
            };
            let mut last_hash = String::new();
            let mut last_change_count: Option<i64> = None;

            loop {
                let (paused, generation) = {
                    let mut state = gate.lock().unwrap();
                    if let Some(baseline) = state.baseline.take() {
                        last_change_count = Some(baseline);
                        last_hash.clear();
                    }
                    (state.paused, state.generation)
                };
                if paused {
                    sleep_for_interval(&interval);
                    continue;
                }

                if let Some(change_count) = clipboard_change_count() {
                    if last_change_count == Some(change_count) {
                        sleep_for_interval(&interval);
                        continue;
                    }
                    last_change_count = Some(change_count);
                    if own_png_change.lock().unwrap().take() == Some(change_count) {
                        last_hash.clear();
                        sleep_for_interval(&interval);
                        continue;
                    }
                }

                if let Ok(text) = clipboard.get_text() {
                    if gate.lock().unwrap().generation != generation {
                        continue;
                    }
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        let hash = blake3::hash(text.as_bytes()).to_hex().to_string();
                        if hash != last_hash {
                            if consume_suppressed(&suppressed_hash, &hash) {
                                last_hash = hash;
                                sleep_for_interval(&interval);
                                continue;
                            }
                            last_hash = hash.clone();
                            if should_ignore_text(&text) {
                                let _ = log.append(
                                    LogLevel::Info,
                                    "clipboard",
                                    "clipboard text ignored by sensitive-content filter",
                                );
                            } else {
                                let now = Utc::now();
                                let source_app = detect_source();
                                let item = database.insert_clipboard_text(NewClipboardText {
                                    id: format!(
                                        "clip-{}-{}",
                                        now.format("%Y%m%d-%H%M%S"),
                                        now.timestamp_millis() % 1000
                                    ),
                                    text,
                                    content_hash: hash,
                                    created_at: now.to_rfc3339(),
                                    source_app_name: source_app.name,
                                    source_app_bundle_id: source_app.bundle_id,
                                    source_app_icon_path: source_app.icon_path,
                                });
                                match item {
                                    Ok(activity) => {
                                        let _ = app.emit("clipboard-updated", activity.id);
                                    }
                                    Err(error) => {
                                        let _ = log.append(
                                            LogLevel::Error,
                                            "clipboard",
                                            &format!("persist clipboard text failed: {error}"),
                                        );
                                    }
                                }
                            }
                        }
                        sleep_for_interval(&interval);
                        continue;
                    }
                }

                if let Ok(image) = clipboard.get_image() {
                    if gate.lock().unwrap().generation != generation {
                        continue;
                    }
                    let hash = blake3::hash(&image.bytes).to_hex().to_string();
                    if hash != last_hash {
                        if consume_suppressed(&suppressed_hash, &hash) {
                            last_hash = hash;
                            sleep_for_interval(&interval);
                            continue;
                        }
                        last_hash = hash.clone();
                        let now = Utc::now();
                        let source_app = detect_source();
                        let id = format!(
                            "clip-{}-{}",
                            now.format("%Y%m%d-%H%M%S"),
                            now.timestamp_millis() % 1000
                        );
                        let Some(buffer) = image::RgbaImage::from_raw(
                            image.width as u32,
                            image.height as u32,
                            image.bytes.into_owned(),
                        ) else {
                            sleep_for_interval(&interval);
                            continue;
                        };
                        let dynamic = image::DynamicImage::ImageRgba8(buffer);
                        match database.save_clipboard_image(&id, &dynamic) {
                            Ok(saved) => {
                                let item = database.insert_clipboard_image(NewClipboardImage {
                                    id,
                                    path: saved.path,
                                    preview_path: Some(saved.preview_path),
                                    width: image.width as u32,
                                    height: image.height as u32,
                                    content_hash: hash,
                                    created_at: now.to_rfc3339(),
                                    source_app_name: source_app.name,
                                    source_app_bundle_id: source_app.bundle_id,
                                    source_app_icon_path: source_app.icon_path,
                                });
                                match item {
                                    Ok(activity) => {
                                        let _ = app.emit("clipboard-updated", activity.id);
                                    }
                                    Err(error) => {
                                        let _ = log.append(
                                            LogLevel::Error,
                                            "clipboard",
                                            &format!("persist clipboard image failed: {error}"),
                                        );
                                    }
                                }
                            }
                            Err(error) => {
                                let _ = log.append(
                                    LogLevel::Error,
                                    "clipboard",
                                    &format!("save clipboard image failed: {error}"),
                                );
                            }
                        }
                    }
                }

                sleep_for_interval(&interval);
            }
        })
        .ok();

    state
}

fn sleep_for_interval(interval_ms: &AtomicU64) {
    let millis = interval_ms.load(Ordering::Relaxed).clamp(500, 1_000);
    thread::sleep(Duration::from_millis(millis));
}

#[cfg(target_os = "macos")]
fn clipboard_change_count() -> Option<i64> {
    use objc2_app_kit::NSPasteboard;

    Some(NSPasteboard::generalPasteboard().changeCount() as i64)
}

#[cfg(not(target_os = "macos"))]
fn clipboard_change_count() -> Option<i64> {
    None
}

fn consume_suppressed(suppressed: &Mutex<Option<String>>, current_hash: &str) -> bool {
    let mut guard = suppressed.lock().unwrap();
    let matched = guard.as_deref() == Some(current_hash);
    if guard.is_some() {
        *guard = None;
    }
    matched
}

pub fn should_ignore_text(text: &str) -> bool {
    static SECRET_PATTERNS: OnceLock<Regex> = OnceLock::new();
    let patterns = SECRET_PATTERNS.get_or_init(|| {
        Regex::new(
            r"(?ix)
            ^-----BEGIN\ [A-Z0-9\ ]*PRIVATE\ KEY-----
            |\bgh[pousr]_[A-Za-z0-9_]{30,}\b
            |\bgithub_pat_[A-Za-z0-9_]{30,}\b
            |\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b
            |\bxox[baprs]-[A-Za-z0-9-]{20,}\b
            |\b(?:AKIA|ASIA)[A-Z0-9]{16}\b
            |\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b
            |\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|authorization|bearer)
              \s*[:=]\s*[A-Za-z0-9._~+/=-]{24,}
            ",
        )
        .expect("valid sensitive-content regex")
    });
    patterns.is_match(text.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn png_round_trip_uses_an_isolated_pasteboard() {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG};
        objc2::rc::autoreleasepool(|_| {
            let board = NSPasteboard::pasteboardWithUniqueName();
            let mut png = std::io::Cursor::new(Vec::new());
            image::RgbaImage::new(4, 1000)
                .write_to(&mut png, image::ImageFormat::Png)
                .unwrap();
            let data = png.into_inner();
            let count = write_png(&board, data.clone());
            assert_eq!(count, Some(board.changeCount() as i64));
            let read = board.dataForType(unsafe { NSPasteboardTypePNG }).unwrap();
            assert_eq!(read.to_vec(), data);
            board.clearContents();
        });
    }

    #[test]
    fn resume_skips_the_last_change_while_paused() {
        let mut gate = MonitorGate::default();
        let before = gate.generation;
        gate.transition(true, Some(3));
        gate.transition(false, Some(8));
        assert!(!gate.paused);
        assert_ne!(gate.generation, before);
        assert_eq!(gate.baseline.take(), Some(8));
    }

    #[test]
    fn ignores_private_keys_and_common_tokens() {
        assert!(should_ignore_text(
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----"
        ));
        assert!(should_ignore_text(
            "ghp_abcdefghijklmnopqrstuvwxyzABCDE1234567890"
        ));
        assert!(should_ignore_text(
            "sk-proj-abcdefghijklmnopqrstuvwxyzABCDE1234567890"
        ));
        assert!(should_ignore_text(
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature"
        ));
    }

    #[test]
    fn keeps_ordinary_text_and_short_codes() {
        assert!(!should_ignore_text("普通剪贴板文本"));
        assert!(!should_ignore_text("验证码 123456"));
        assert!(!should_ignore_text(
            "https://example.com/api-key-documentation"
        ));
    }
}
