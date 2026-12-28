use crate::logging::{LogLevel, LogStore};
use crate::storage::{Database, NewClipboardText};
use arboard::Clipboard;
use chrono::Utc;
use regex::Regex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default, Copy, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Health {
    #[default]
    Starting,
    Running,
    Recovering,
    Failed,
    Paused,
    Disabled,
}
#[derive(Default)]
struct MonitorGate {
    paused: bool,
    until: Option<i64>,
    generation: u64,
    baseline: Option<i64>,
    excluded_apps: Vec<String>,
    monitor_text: bool,
    monitor_images: bool,
    require_known_source: bool,
    filter_codes: bool,
    health: Health,
    reconnect: bool,
}

impl MonitorGate {
    fn dormant(&self) -> bool {
        self.paused || (!self.monitor_text && !self.monitor_images)
    }
    fn transition(&mut self, paused: bool, change_count: Option<i64>) {
        self.generation += 1;
        self.paused = paused;
        self.baseline = change_count;
    }
}

#[derive(Clone)]
pub struct ClipboardMonitorState {
    wake: Arc<Condvar>,
    gate: Arc<Mutex<MonitorGate>>,
    interval_ms: Arc<AtomicU64>,
    own_change: Arc<Mutex<Option<i64>>>,
}

#[tauri::command]
pub fn reconnect_clipboard(app: AppHandle, monitor: tauri::State<'_, ClipboardMonitorState>) {
    let mut state = monitor.gate.lock().unwrap();
    if state.dormant() {
        return;
    }
    state.reconnect = true;
    state.generation += 1;
    drop(state);
    monitor.report(&app, Health::Recovering);
    monitor.wake.notify_one();
}

impl ClipboardMonitorState {
    pub fn health(&self) -> Health {
        let gate = self.gate.lock().unwrap();
        if gate.paused {
            Health::Paused
        } else if gate.dormant() {
            Health::Disabled
        } else {
            gate.health
        }
    }
    fn report(&self, app: &AppHandle, next: Health) {
        {
            let mut gate = self.gate.lock().unwrap();
            if gate.health == next {
                return;
            }
            gate.health = next;
        }
        let _ = app.emit("monitor-health", self.health());
        if let Some(store) = app.try_state::<crate::settings::SettingsStore>() {
            let _ = crate::menu::refresh(app, &store.snapshot());
        }
    }
    pub fn set_paused(&self, paused: bool, until: Option<i64>) {
        let mut gate = self.gate.lock().unwrap();
        gate.until = until;
        gate.transition(paused, clipboard_change_count());
        self.wake.notify_one();
    }

    pub fn set_filters(&self, settings: &crate::settings::AppSettings) {
        let mut state = self.gate.lock().unwrap();
        state.excluded_apps = settings.clipboard_excluded_apps.clone();
        state.require_known_source = settings.require_known_source;
        state.filter_codes = settings.filter_codes;
        state.monitor_text = settings.monitor_text;
        state.monitor_images = settings.monitor_images;
        let paused = state.paused;
        state.transition(paused, clipboard_change_count());
        self.wake.notify_one();
    }

    pub fn set_interval_ms(&self, interval_ms: u64) {
        let _guard = self.gate.lock().unwrap();
        self.interval_ms.store(interval_ms, Ordering::Relaxed);
        self.wake.notify_one();
    }

    // 已有 PNG 直接发布压缩数据，按系统剪贴板的本次变更跳过回读。
    #[cfg(target_os = "macos")]
    pub fn copy_png(&self, bytes: Vec<u8>) -> bool {
        objc2::rc::autoreleasepool(|_| {
            let board = objc2_app_kit::NSPasteboard::generalPasteboard();
            let mut own = self.own_change.lock().unwrap();
            *own = write_png(&board, bytes);
            own.is_some()
        })
    }

    pub fn copy_gif(&self, path: &str, as_file: bool) -> Result<(), String> {
        use objc2_foundation::{NSData, NSDataReadingOptions, NSString};
        objc2::rc::autoreleasepool(|_| {
            let url = tauri::Url::from_file_path(path).map_err(|_| "Invalid GIF path")?;
            let data = if as_file {
                if !std::path::Path::new(path).is_file() {
                    return Err("GIF unavailable".into());
                }
                None
            } else {
                Some(
                    NSData::dataWithContentsOfFile_options_error(
                        &NSString::from_str(path),
                        NSDataReadingOptions::MappedIfSafe,
                    )
                    .map_err(|_| "GIF unavailable")?,
                )
            };
            let mut own = self.own_change.lock().unwrap();
            let board = objc2_app_kit::NSPasteboard::generalPasteboard();
            board.clearContents();
            let ok = if let Some(data) = data {
                board.setData_forType(Some(&data), &NSString::from_str("com.compuserve.gif"))
            } else {
                board.setString_forType(
                    &NSString::from_str(url.as_str()),
                    &NSString::from_str("public.file-url"),
                )
            };
            *own = Some(board.changeCount() as i64);
            if ok {
                Ok(())
            } else {
                Err("GIF 复制失败".into())
            }
        })
    }

    // Map the immutable PNG when safe instead of materializing a second Rust buffer.
    pub fn copy_png_file(&self, path: &str) -> Result<(), String> {
        use objc2_foundation::{NSData, NSDataReadingOptions, NSString};
        objc2::rc::autoreleasepool(|_| {
            let data = NSData::dataWithContentsOfFile_options_error(
                &NSString::from_str(path),
                NSDataReadingOptions::MappedIfSafe,
            )
            .map_err(|_| "无法读取图片")?;
            let mut own = self.own_change.lock().unwrap();
            let board = objc2_app_kit::NSPasteboard::generalPasteboard();
            *own = write_png_data(&board, &data);
            if own.is_some() {
                Ok(())
            } else {
                Err("图片复制失败，请另存为文件".into())
            }
        })
    }

    pub fn copy_text(&self, text: &str, record: bool) -> Result<(), String> {
        let mut own = self.own_change.lock().unwrap();
        let count = objc2::rc::autoreleasepool(|_| {
            write_text(&objc2_app_kit::NSPasteboard::generalPasteboard(), text)
        })
        .ok_or_else(|| "写入系统剪贴板失败".to_string())?;
        *own = (!record).then_some(count);
        Ok(())
    }

    pub fn copy_pixels(&self, image: image::RgbaImage) -> Result<(), String> {
        let mut own = self.own_change.lock().unwrap();
        crate::capture::write_clipboard_pixels(image)?;
        *own = clipboard_change_count();
        Ok(())
    }
}

fn write_text(board: &objc2_app_kit::NSPasteboard, text: &str) -> Option<i64> {
    let value = objc2_foundation::NSString::from_str(text);
    let count = board.clearContents();
    board
        .setString_forType(&value, unsafe { objc2_app_kit::NSPasteboardTypeString })
        .then_some(count as i64)
}

#[cfg(target_os = "macos")]
fn write_png(board: &objc2_app_kit::NSPasteboard, bytes: Vec<u8>) -> Option<i64> {
    let data = objc2_foundation::NSData::from_vec(bytes);
    write_png_data(board, &data)
}
fn write_png_data(
    board: &objc2_app_kit::NSPasteboard,
    data: &objc2_foundation::NSData,
) -> Option<i64> {
    let change = board.clearContents();
    // SAFETY: AppKit 的全局 PNG 类型常量在进程生命周期内有效。
    board
        .setData_forType(Some(data), unsafe { objc2_app_kit::NSPasteboardTypePNG })
        .then_some(change as i64)
}

pub fn start_monitor(
    app: AppHandle,
    database: Database,
    log: LogStore,
    settings: &crate::settings::AppSettings,
) -> ClipboardMonitorState {
    let interval_ms = Arc::new(AtomicU64::new(settings.clipboard_interval_ms));
    let state = ClipboardMonitorState {
        wake: Default::default(),
        gate: Arc::new(Mutex::new(MonitorGate {
            paused: settings.clipboard_paused,
            until: settings.clipboard_pause_until,
            baseline: clipboard_change_count(),
            excluded_apps: settings.clipboard_excluded_apps.clone(),
            require_known_source: settings.require_known_source,
            filter_codes: settings.filter_codes,
            monitor_text: settings.monitor_text,
            monitor_images: settings.monitor_images,
            ..Default::default()
        })),
        interval_ms: interval_ms.clone(),
        own_change: Arc::new(Mutex::new(None)),
    };
    let monitor = state.clone();
    let source_icons_dir = app
        .path()
        .app_data_dir()
        .ok()
        .map(|path| path.join("assets").join("source-icons"));

    let worker = thread::Builder::new()
        .name("corgibox-clipboard".to_string())
        .spawn(move || {
            let mut clipboard = None;

            let mut failures = 0_u32;
            let mut last_change_count: Option<i64> = None;
            loop {
                let generation = {
                    let mut state = monitor.gate.lock().unwrap();
                    if state.dormant() {
                        if let Some(until) = state.until.filter(|_| state.paused) {
                            let left = until.saturating_sub(Utc::now().timestamp());
                            if left <= 0 {
                                drop(state);
                                if tauri::async_runtime::block_on(crate::settings::resume_if_due(
                                    &app, until,
                                ))
                                .is_err()
                                {
                                    thread::sleep(Duration::from_secs(5));
                                }
                            } else {
                                let _wait = monitor
                                    .wake
                                    .wait_timeout(state, Duration::from_secs(left.min(15) as u64))
                                    .unwrap();
                            }
                        } else {
                            let _wait = monitor.wake.wait(state).unwrap();
                        }
                        continue;
                    }
                    if std::mem::take(&mut state.reconnect) {
                        clipboard = None;
                        failures = 0;
                        last_change_count = clipboard_change_count();
                    }
                    if let Some(baseline) = state.baseline.take() {
                        last_change_count = Some(baseline);
                    }
                    state.generation
                };
                if clipboard.is_none() {
                    match Clipboard::new() {
                        Ok(handle) => {
                            clipboard = Some(handle);
                            failures = 0;
                            monitor.report(&app, Health::Running);
                        }
                        Err(_) => {
                            failures = failures.saturating_add(1);
                            if failures == 1 {
                                let _ = log.append(
                                    LogLevel::Error,
                                    "clipboard",
                                    "clipboard unavailable; retrying",
                                );
                            }
                            monitor.report(
                                &app,
                                if failures < 4 {
                                    Health::Recovering
                                } else {
                                    Health::Failed
                                },
                            );
                            let gate = monitor.gate.lock().unwrap();
                            let _wait = monitor
                                .wake
                                .wait_timeout_while(
                                    gate,
                                    Duration::from_secs(1 << failures.min(5)),
                                    |g| g.generation == generation,
                                )
                                .unwrap();
                            continue;
                        }
                    }
                }
                objc2::rc::autoreleasepool(|_| {
                    let change = clipboard_change_count();
                    if change.is_none() || change != last_change_count {
                        last_change_count = change;
                        let result = monitor.record_change(
                            &database,
                            clipboard.as_mut().unwrap(),
                            source_icons_dir.as_deref(),
                            generation,
                            change,
                        );
                        match result {
                            Ok(value) => {
                                monitor.report(&app, Health::Running);
                                if let Some(id) = value {
                                    let _ = app.emit("clipboard-updated", id);
                                }
                            }
                            Err(_) => {
                                let _ = log.append(
                                    LogLevel::Error,
                                    "clipboard",
                                    "clipboard write failed",
                                );
                                monitor.report(&app, Health::Recovering);
                                for delay in [120, 400] {
                                    let gate = monitor.gate.lock().unwrap();
                                    let (gate, _) = monitor
                                        .wake
                                        .wait_timeout_while(
                                            gate,
                                            Duration::from_millis(delay),
                                            |s| s.generation == generation,
                                        )
                                        .unwrap();
                                    if gate.generation != generation || gate.dormant() {
                                        return;
                                    }
                                    drop(gate);
                                    if change.is_none() || change != clipboard_change_count() {
                                        break;
                                    }
                                    if let Ok(value) = monitor.record_change(
                                        &database,
                                        clipboard.as_mut().unwrap(),
                                        source_icons_dir.as_deref(),
                                        generation,
                                        change,
                                    ) {
                                        monitor.report(&app, Health::Running);
                                        if let Some(id) = value {
                                            let _ = app.emit("clipboard-updated", id);
                                        }
                                        return;
                                    }
                                }
                                monitor.report(&app, Health::Failed);
                            }
                        }
                    }
                });
                let gate = monitor.gate.lock().unwrap();
                let interval = monitor.interval_ms.load(Ordering::Relaxed);
                let _wait = monitor
                    .wake
                    .wait_timeout_while(
                        gate,
                        Duration::from_millis(interval.clamp(500, 1000)),
                        |state| {
                            !state.dormant()
                                && state.generation == generation
                                && monitor.interval_ms.load(Ordering::Relaxed) == interval
                        },
                    )
                    .unwrap();
            }
        });
    if worker.is_err() {
        state.gate.lock().unwrap().health = Health::Failed;
    }

    state
}

impl ClipboardMonitorState {
    fn record_change(
        &self,
        database: &Database,
        clipboard: &mut Clipboard,
        source_icons_dir: Option<&std::path::Path>,
        generation: u64,
        change: Option<i64>,
    ) -> Result<Option<String>, String> {
        if change.is_some() && *self.own_change.lock().unwrap() == change {
            return Ok(None);
        }
        // 先检查系统类型和来源，再读取内容或缓存图标。
        let Some(origin) = pasteboard_origin() else {
            return Ok(None);
        };
        let (excluded, text_enabled, image_enabled, filter_codes) = {
            let state = self.gate.lock().unwrap();
            if state.require_known_source
                && crate::source_app::declared_origin(origin.as_deref()).is_none()
            {
                return Ok(None);
            }
            (
                state.excluded_apps.clone(),
                state.monitor_text,
                state.monitor_images,
                state.filter_codes,
            )
        };
        if !excluded.is_empty() && crate::source_app::excluded_source(&excluded, origin.as_deref())
        {
            return Ok(None);
        }
        let detect_source = || {
            source_icons_dir
                .map(|dir| crate::source_app::clipboard_source(dir, origin.as_deref()))
                .unwrap_or_default()
        };
        let still_current = || {
            self.gate.lock().unwrap().generation == generation && clipboard_change_count() == change
        };
        if !still_current() {
            return Ok(None);
        }
        let now = Utc::now();
        let id = format!(
            "clip-{}-{}",
            now.format("%Y%m%d-%H%M%S"),
            now.timestamp_millis() % 1000
        );
        if text_enabled {
            if let Ok(text) = clipboard.get_text() {
                if !text.trim().is_empty() {
                    if !still_current()
                        || should_ignore_text(&text)
                        || (filter_codes && looks_like_code(&text))
                    {
                        return Ok(None);
                    }
                    let hash = blake3::hash(text.as_bytes()).to_hex().to_string();
                    let source = detect_source();
                    if !still_current() || source.excluded(&excluded) {
                        return Ok(None);
                    }
                    let item = database.record_clipboard_text(NewClipboardText {
                        id,
                        text,
                        content_hash: hash,
                        created_at: now.to_rfc3339(),
                        source_app_name: source.name,
                        source_app_bundle_id: source.bundle_id,
                        source_app_icon_path: source.icon_path,
                    })?;
                    return Ok(Some(item));
                }
            }
        }
        if !image_enabled {
            return Ok(None);
        }
        // 图片解码可能耗时，先确定来源，避免把解码期间切换到的应用记为来源。
        let source = detect_source();
        if source.excluded(&excluded) || !still_current() {
            return Ok(None);
        }
        let Ok(image) = clipboard.get_image() else {
            return Ok(None);
        };
        if !still_current() {
            return Ok(None);
        }
        let hash = blake3::hash(&image.bytes).to_hex().to_string();
        if !still_current() {
            return Ok(None);
        }
        let Some(buffer) = image::RgbaImage::from_raw(
            image.width as u32,
            image.height as u32,
            image.bytes.into_owned(),
        ) else {
            return Ok(None);
        };
        database
            .record_clipboard_image(id, buffer, hash, now.to_rfc3339(), source)
            .map(Some)
    }
}

fn hidden_type(name: &str) -> bool {
    matches!(
        name,
        "org.nspasteboard.ConcealedType"
            | "org.nspasteboard.TransientType"
            | "org.nspasteboard.AutoGeneratedType"
            | "com.agilebits.onepassword"
            | "de.petermaurer.TransientPasteboardType"
            | "com.typeit4me.clipping"
            | "Pasteboard generator type"
    )
}

// None 表示不允许读取；Some(None) 表示剪贴板未声明来源。
#[cfg(target_os = "macos")]
fn pasteboard_origin() -> Option<Option<String>> {
    objc2::rc::autoreleasepool(|_| {
        let board = objc2_app_kit::NSPasteboard::generalPasteboard();
        let types = board.types()?;
        if types.iter().any(|t| hidden_type(&t.to_string()))
            || board.pasteboardItems().is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item.types().iter().any(|t| hidden_type(&t.to_string())))
            })
        {
            return None;
        }
        Some(
            board
                .stringForType(&objc2_foundation::NSString::from_str(
                    "org.nspasteboard.source",
                ))
                .map(|s| s.to_string()),
        )
    })
}

#[cfg(not(target_os = "macos"))]
fn pasteboard_origin() -> Option<Option<String>> {
    Some(None)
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

fn looks_like_code(text: &str) -> bool {
    let text = text.trim();
    (4..=8).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
}

pub fn should_ignore_text(text: &str) -> bool {
    static SECRET_PATTERNS: OnceLock<Regex> = OnceLock::new();
    let patterns = SECRET_PATTERNS.get_or_init(|| {
        Regex::new(
            r#"(?ixm)
            ^[\x20\t]*-----BEGIN\ [A-Z0-9\ ]*PRIVATE\ KEY-----
            |\bgh[pousr]_[A-Za-z0-9_]{30,}\b
            |\bgithub_pat_[A-Za-z0-9_]{30,}\b
            |\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b
            |\bxox[baprs]-[A-Za-z0-9-]{20,}\b
            |\b(?:AKIA|ASIA)[A-Z0-9]{16}\b
            |\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b
            |\b(?:password|passwd|pwd|private[_-]?key|(?:aws[_-]?)?secret[_-]?access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"',}]+
            |\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?)://[^\s/:]+:[^\s@]+@
            |\b(?:https?|amqps?|rediss)://[^\s/:]+:[^\s@]+@
            |\b(?:authorization|proxy-authorization)\s*:\s*basic\s+[A-Za-z0-9+/=]{8,}
            |\bbearer\s+[A-Za-z0-9._~+/=-]{16,}
            |\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|authorization|bearer)
              ["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{16,}
            "#,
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
    fn sleep_when_nothing_is_enabled() {
        let mut state = MonitorGate::default();
        assert!(state.dormant());
        state.monitor_images = true;
        assert!(!state.dormant());
        state.transition(true, None);
        assert!(state.dormant());
    }
    #[test]
    fn privacy_filters_apply_to_markers_and_exact_sources() {
        for marker in [
            "org.nspasteboard.ConcealedType",
            "org.nspasteboard.AutoGeneratedType",
            "org.nspasteboard.TransientType",
        ] {
            assert!(hidden_type(marker));
        }
        assert!(!hidden_type("public.utf8-plain-text"));
        let app = crate::source_app::SourceApp {
            name: Some("私密应用".into()),
            bundle_id: Some("com.Example.App".into()),
            icon_path: None,
        };
        assert!(app.excluded(&["私密应用".into()]));
        assert!(app.excluded(&["com.example.app".into()]));
        assert!(!app.excluded(&["Example".into()]));
        assert!(crate::source_app::excluded_source(
            &["org.test".into()],
            Some("org.Test")
        ));
    }
    #[test]
    fn internal_text_skips_only_its_own_change() {
        objc2::rc::autoreleasepool(|_| {
            let board = objc2_app_kit::NSPasteboard::pasteboardWithUniqueName();
            let first = write_text(&board, "柯基盒").unwrap();
            assert_eq!(first, board.changeCount() as i64);
            assert_ne!(first, write_text(&board, "柯基盒").unwrap());
            board.clearContents();
        });
    }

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
        // 用重复字符验证识别边界，不在源码中保存完整的令牌或私钥样本。
        let key_type = "OPENSSH";
        assert!(should_ignore_text(&format!(
            "-----BEGIN {key_type} PRIVATE KEY-----"
        )));
        for (prefix, minimum) in [
            ("ghp_", 30),
            ("github_pat_", 30),
            ("sk-", 24),
            ("xoxb-", 20),
            ("AKIA", 16),
        ] {
            let sample = |length| format!("{prefix}{}", "X".repeat(length));
            assert!(should_ignore_text(&sample(minimum)), "{prefix}");
            assert!(!should_ignore_text(&sample(minimum - 1)), "{prefix}");
        }
        let part = "X".repeat(8);
        assert!(should_ignore_text(&format!(
            "Authorization: Bearer eyJ{part}.{part}.{part}"
        )));
        assert!(should_ignore_text(&format!("sk-proj-{}", "X".repeat(24))));
    }

    #[test]
    fn privacy_variants() {
        for sample in [
            r#"{"password":"test-only"}"#,
            "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
            "postgres://user:dummy@localhost",
            "https://example:dummy@localhost",
            "Authorization: Basic abcdefghijklmnop",
            "SECRET_ACCESS_KEY=test-only",
            "config\n-----BEGIN PRIVATE KEY-----",
        ] {
            assert!(should_ignore_text(sample));
        }
        assert!(looks_like_code(" 123456 "));
        assert!(!looks_like_code("ABC123"));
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
