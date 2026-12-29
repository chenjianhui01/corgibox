use serde::Serialize;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
};

const EDITOR_TOOLBAR_HEIGHT: f64 = 58.0;
const EDITOR_TOOLBAR_WRAP_HEIGHT: f64 = 104.0;
const EDITOR_TOOLBAR_WRAP_WIDTH: f64 = 880.0;
const EDITOR_MAX_WIDTH: f64 = 960.0;
const EDITOR_MAX_HEIGHT: f64 = 700.0;
const EDITOR_MIN_WIDTH: f64 = 360.0;
const PIN_MIN_ZOOM: f64 = 0.1;
const PIN_MAX_SCREEN_RATIO: f64 = 0.8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorPayload {
    pub id: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Default)]
pub struct EditorSession(pub Mutex<Option<EditorPayload>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureToastPayload {
    pub id: String,
    pub message: String,
    pub tone: String,
    pub duration_ms: u64,
    pub action_label: Option<String>,
    pub action: Option<String>,
}

#[derive(Default)]
pub struct CaptureToastSession(pub Mutex<Option<CaptureToastPayload>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrResultPayload {
    pub lookup_layout: Option<String>,
    pub document_id: String,
    pub capture_id: String,
    pub result_mode: String,
    pub path: String,
    pub text: String,
    pub original_text: String,
    pub language: Option<String>,
    pub engine: String,
    pub recognition_level: String,
    pub confidence: Option<f64>,
    pub mode: String,
    pub duration_ms: u64,
    pub capture_width: u32,
    pub capture_height: u32,
    pub copied_to_clipboard: bool,
    pub auto_translate: bool,
    pub translation: Option<OcrTranslationPayload>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrTranslationPayload {
    pub ocr_document_id: String,
    pub translated_text: String,
    pub truncated: bool,
    pub cached: bool,
    pub first_ms: Option<u64>,
    pub first_sense_ms: Option<u64>,
    pub dictionary: Option<crate::translation::dictionary::Dictionary>,
    pub target_language: String,
    pub provider: String,
    pub model: String,
    pub translated_at: String,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub duration_ms: u64,
}

#[derive(Default)]
pub struct OcrResultSession(pub Mutex<Option<OcrResultPayload>>);

pub fn show_application_window(app: &AppHandle, label: &str) -> Result<(), String> {
    let window = if let Some(window) = app.get_webview_window(label) {
        window
    } else if label == "main" {
        WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
            .title(crate::settings::language(app).pick("柯基盒", "CorgiBox"))
            .inner_size(1120.0, 760.0)
            .min_inner_size(880.0, 600.0)
            .center()
            .build()
            .map_err(|error| format!("无法重新创建管理窗口：{error}"))?
    } else {
        return Err(format!("窗口不存在：{label}"));
    };
    #[cfg(target_os = "macos")]
    app.show().map_err(|error| error.to_string())?;
    let _ = window.unminimize();
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}

pub fn show_capture_editor(
    app: &AppHandle,
    id: &str,
    path: &str,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let (display_width, display_height) = editor_window_size(width, height);
    let payload = EditorPayload {
        id: id.to_string(),
        path: path.to_string(),
        width,
        height,
    };
    *app.state::<EditorSession>().0.lock().unwrap() = Some(payload.clone());

    let window = match app.get_webview_window("editor") {
        Some(window) => window,
        None => WebviewWindowBuilder::new(
            app,
            "editor",
            WebviewUrl::App("index.html?window=editor".into()),
        )
        .title(crate::settings::language(app).pick("截图标注", "Annotate Screenshot"))
        .inner_size(display_width, display_height)
        .min_inner_size(64.0, 48.0)
        .resizable(true)
        .decorations(false)
        .always_on_top(true)
        .transparent(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .visible(false)
        .build()
        .map_err(|error| format!("创建截图编辑器失败：{error}"))?,
    };
    if window.is_visible().unwrap_or(false) {
        window.hide().map_err(|error| error.to_string())?;
    }

    window
        .set_size(LogicalSize::new(display_width, display_height))
        .map_err(|error| error.to_string())?;
    center_on_cursor_monitor(app, &window, display_width, display_height)?;
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    app.emit_to("editor", "editor-prepare", payload)
        .map_err(|error| error.to_string())
}

fn editor_window_size(width: u32, height: u32) -> (f64, f64) {
    let width = width.max(1) as f64;
    let height = height.max(1) as f64;
    let width_scale = (EDITOR_MAX_WIDTH / width).min(1.0);
    let display_width = (width * width_scale).max(EDITOR_MIN_WIDTH);
    let display_image_height = height * (display_width / width);
    let toolbar_height = if display_width < EDITOR_TOOLBAR_WRAP_WIDTH {
        EDITOR_TOOLBAR_WRAP_HEIGHT
    } else {
        EDITOR_TOOLBAR_HEIGHT
    };
    let natural_height = display_image_height.max(150.0) + toolbar_height;
    (display_width, natural_height.min(EDITOR_MAX_HEIGHT))
}

pub fn show_capture_toast(
    app: &AppHandle,
    message: impl Into<String>,
    tone: &str,
    duration_ms: u64,
    action_label: Option<&str>,
    action: Option<&str>,
) -> Result<(), String> {
    let payload = CaptureToastPayload {
        id: format!(
            "capture-toast-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| error.to_string())?
                .as_millis()
        ),
        message: message.into(),
        tone: tone.to_string(),
        duration_ms,
        action_label: action_label.map(str::to_string),
        action: action.map(str::to_string),
    };
    *app.state::<CaptureToastSession>().0.lock().unwrap() = Some(payload.clone());
    let window = match app.get_webview_window("capture-toast") {
        Some(window) => window,
        None => WebviewWindowBuilder::new(
            app,
            "capture-toast",
            WebviewUrl::App("index.html?window=capture-toast".into()),
        )
        .title(crate::settings::language(app).pick("柯基盒操作提示", "CorgiBox Notification"))
        .inner_size(380.0, 92.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|error| format!("创建操作提示窗失败：{error}"))?,
    };

    let cursor = app.cursor_position().ok();
    let monitor = cursor
        .and_then(|position| {
            app.monitor_from_point(position.x, position.y)
                .ok()
                .flatten()
        })
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor();
        let position = monitor.position();
        let size = monitor.size();
        let width = (380.0 * scale).round() as i32;
        let height = (92.0 * scale).round() as i32;
        let margin = (24.0 * scale).round() as i32;
        let bottom_margin = (72.0 * scale).round() as i32;
        let x = position.x + size.width as i32 - width - margin;
        let y = position.y + size.height as i32 - height - bottom_margin;
        let _ = window.set_size(LogicalSize::new(380.0, 92.0));
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
    window.show().map_err(|error| error.to_string())?;
    app.emit_to("capture-toast", "capture-toast", payload)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_capture_toast(
    session: tauri::State<'_, CaptureToastSession>,
) -> Option<CaptureToastPayload> {
    session.0.lock().unwrap().clone()
}

pub fn show_ocr_result(
    app: &AppHandle,
    mut payload: OcrResultPayload,
) -> Result<OcrResultPayload, String> {
    let translation_mode = payload.result_mode == "translation";
    if payload.text.len() <= 384 {
        let mode = app
            .state::<crate::storage::Database>()
            .translation_mode()
            .unwrap_or_default();
        payload.lookup_layout =
            crate::translation::classifier::term(&payload.text, &mode, "general").map(|term| {
                if term.contains(char::is_whitespace) {
                    "phrase".to_owned()
                } else {
                    "word".to_owned()
                }
            });
    }
    let compact = payload.lookup_layout.is_some();
    let minimum = if compact { (510., 420.) } else { (720., 480.) };
    let (display_width, display_height, title) = if translation_mode {
        (
            match payload.lookup_layout.as_deref() {
                Some("word") => 560.,
                Some(_) => 620.,
                None => 1040.,
            },
            match payload.lookup_layout.as_deref() {
                Some("word") => 520.,
                Some(_) => 580.,
                None => 700.,
            },
            crate::settings::language(app).pick("截图翻译", "Screenshot Translation"),
        )
    } else {
        (
            820.0,
            620.0,
            crate::settings::language(app).pick("OCR 结果", "OCR Results"),
        )
    };

    *app.state::<OcrResultSession>().0.lock().unwrap() = Some(payload.clone());
    let window = match app.get_webview_window("ocr-result") {
        Some(window) => window,
        None => WebviewWindowBuilder::new(
            app,
            "ocr-result",
            WebviewUrl::App("index.html?window=ocr-result".into()),
        )
        .title(title)
        .inner_size(display_width, display_height)
        .min_inner_size(minimum.0, minimum.1)
        .resizable(true)
        .decorations(false)
        .always_on_top(true)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .visible(false)
        .build()
        .map_err(|error| format!("创建 OCR 结果窗口失败：{error}"))?,
    };
    let was_visible = window.is_visible().unwrap_or(false);
    window
        .set_min_size(Some(LogicalSize::new(minimum.0, minimum.1)))
        .map_err(|e| e.to_string())?;
    window.set_title(title).map_err(|error| error.to_string())?;
    window
        .set_size(LogicalSize::new(display_width, display_height))
        .map_err(|error| error.to_string())?;
    if !was_visible {
        center_on_cursor_monitor(app, &window, display_width, display_height)?;
    }
    app.emit_to("ocr-result", "ocr-result-prepare", payload.clone())
        .map_err(|error| error.to_string())?;
    window
        .set_always_on_top(true)
        .map_err(|error| error.to_string())?;
    if !was_visible {
        window.show().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
    }
    Ok(payload)
}

pub fn show_pinned_capture(
    app: &AppHandle,
    id: &str,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let label = format!("pin-{}", sanitize_label(id));
    if let Some(window) = app.get_webview_window(&label) {
        window.show().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }

    let url = format!("index.html?window=pin&id={}", urlencoding(id));
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|cursor| app.monitor_from_point(cursor.x, cursor.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let scale_factor = monitor
        .as_ref()
        .map(|value| value.scale_factor())
        .unwrap_or(1.0);
    let monitor_width = monitor
        .as_ref()
        .map(|value| value.size().width)
        .unwrap_or(800);
    let monitor_height = monitor
        .as_ref()
        .map(|value| value.size().height)
        .unwrap_or(600);
    let (pin_width, pin_height) =
        pinned_window_size(width, height, monitor_width, monitor_height, scale_factor);
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title(crate::settings::language(app).pick("柯基盒贴图", "Pinned Image"))
        .inner_size(pin_width, pin_height)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        // 边缘拖动与滚轮共用等比缩放，避免系统自由拉伸时留下透明边。
        .resizable(false)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .build()
        .map_err(|error| format!("创建贴图窗口失败：{error}"))?;
    window.center().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}

fn pinned_window_size(
    width: u32,
    height: u32,
    monitor_width: u32,
    monitor_height: u32,
    scale_factor: f64,
) -> (f64, f64) {
    let scale_factor = scale_factor.max(0.1);
    let logical_width = width.max(1) as f64 / scale_factor;
    let logical_height = height.max(1) as f64 / scale_factor;
    let max_width = monitor_width.max(1) as f64 / scale_factor * PIN_MAX_SCREEN_RATIO;
    let max_height = monitor_height.max(1) as f64 / scale_factor * PIN_MAX_SCREEN_RATIO;
    let fit_scale = (max_width / logical_width)
        .min(max_height / logical_height)
        .clamp(PIN_MIN_ZOOM, 1.0);
    (
        (logical_width * fit_scale).min(max_width).max(1.0),
        (logical_height * fit_scale).min(max_height).max(1.0),
    )
}

pub(crate) fn sanitize_label(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' {
                character
            } else {
                '-'
            }
        })
        .collect()
}

fn urlencoding(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

fn center_on_cursor_monitor(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let cursor = app.cursor_position().map_err(|error| error.to_string())?;
    let monitor = app.monitor_from_point(cursor.x, cursor.y).ok().flatten();
    let scale = monitor
        .as_ref()
        .map(|value| value.scale_factor())
        .unwrap_or(1.0);
    let physical_width = width * scale;
    let physical_height = height * scale;

    if let Some(monitor) = monitor {
        let position = monitor.position();
        let size = monitor.size();
        let (x, y) = centered_position(
            position.x,
            position.y,
            size.width,
            size.height,
            physical_width,
            physical_height,
        );
        return window
            .set_position(PhysicalPosition::new(x, y))
            .map_err(|error| error.to_string());
    }

    window.center().map_err(|error| error.to_string())
}

fn centered_position(
    monitor_x: i32,
    monitor_y: i32,
    monitor_width: u32,
    monitor_height: u32,
    window_width: f64,
    window_height: f64,
) -> (i32, i32) {
    let x = monitor_x as f64 + (monitor_width as f64 - window_width).max(0.0) / 2.0;
    let y = monitor_y as f64 + (monitor_height as f64 - window_height).max(0.0) / 2.0;
    (x as i32, y as i32)
}

#[cfg(test)]
mod tests {
    use super::{centered_position, editor_window_size, pinned_window_size};

    #[test]
    fn centers_editor_on_monitor() {
        assert_eq!(
            centered_position(100, 50, 1920, 1080, 800.0, 600.0),
            (660, 290)
        );
    }

    #[test]
    fn keeps_oversized_editor_inside_monitor_origin() {
        assert_eq!(
            centered_position(-1200, 0, 1200, 800, 1400.0, 900.0),
            (-1200, 0)
        );
    }

    #[test]
    fn preserves_retina_capture_logical_size() {
        assert_eq!(
            pinned_window_size(1200, 800, 3456, 2234, 2.0),
            (600.0, 400.0)
        );
    }

    #[test]
    fn pin_follows_small_images_and_clips_only_the_long_axis() {
        assert_eq!(pinned_window_size(72, 52, 2560, 1440, 2.0), (36.0, 26.0));
        assert_eq!(
            pinned_window_size(1200, 32000, 2560, 1440, 2.0),
            (60.0, 576.0)
        );
    }

    #[test]
    fn fits_large_capture_inside_eighty_percent_of_monitor() {
        let (width, height) = pinned_window_size(6000, 4000, 2560, 1440, 1.0);
        assert!((width - 1728.0).abs() < 0.01);
        assert!((height - 1152.0).abs() < 0.01);
    }

    #[test]
    fn caps_tall_editor_window_and_leaves_image_scrollable() {
        assert_eq!(editor_window_size(1000, 5000), (960.0, 700.0));
        assert_eq!(editor_window_size(400, 4000), (400.0, 700.0));
    }

    #[test]
    fn keeps_short_editor_window_compact() {
        assert_eq!(editor_window_size(800, 600), (800.0, 700.0));
        assert_eq!(editor_window_size(300, 200), (360.0, 344.0));
    }
}

pub fn toggle_quick_panel(app: &AppHandle) {
    if let Some(panel) = app.get_webview_window("quick-panel") {
        let _ = panel.close();
        return;
    }
    if let Err(error) = open_quick_panel(app) {
        use tauri_plugin_dialog::DialogExt;
        app.dialog()
            .message(format!(
                "{} {error}",
                crate::settings::language(app).pick(
                    "打开剪贴板快速面板失败：",
                    "Could not open the clipboard panel."
                )
            ))
            .show(|_| {});
    }
}

fn open_quick_panel(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    let previous = objc2_app_kit::NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .map(|app| app.processIdentifier())
        .filter(|pid| *pid != std::process::id() as i32);
    *app.state::<PasteTarget>().0.lock().unwrap() = previous;
    let panel = WebviewWindowBuilder::new(
        app,
        "quick-panel",
        WebviewUrl::App("quick-panel.html".into()),
    )
    .title(crate::settings::language(app).pick("剪贴板快速面板", "Clipboard Panel"))
    .inner_size(610.0, 488.0)
    .min_inner_size(580., 390.)
    .visible(false)
    .decorations(false)
    .transparent(true)
    .shadow(true)
    .always_on_top(true)
    .resizable(true)
    .skip_taskbar(true)
    .accept_first_mouse(true)
    .visible_on_all_workspaces(true)
    .build()?;
    if let Some(monitor) = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
    {
        let area = monitor.work_area();
        let size = panel.outer_size()?;
        panel.set_position(PhysicalPosition::new(
            area.position.x + (area.size.width.saturating_sub(size.width) / 2) as i32,
            area.position.y + (area.size.height.saturating_sub(size.height) / 3) as i32,
        ))?;
    } else {
        panel.center()?;
    }
    let target = panel.clone();
    panel.on_window_event(move |event| match event {
        tauri::WindowEvent::Destroyed => {
            target
                .state::<crate::translation::TranslationTaskState>()
                .cancel_panel();
        }
        tauri::WindowEvent::Focused(false) => {
            let _ = target.destroy();
        }
        #[cfg(target_os = "macos")]
        tauri::WindowEvent::CloseRequested { .. } => {
            use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
            if let Some(app) =
                previous.and_then(NSRunningApplication::runningApplicationWithProcessIdentifier)
            {
                let _ = app.activateWithOptions(NSApplicationActivationOptions::empty());
            }
        }
        _ => {}
    });
    panel.show()?;
    panel.set_focus()
}

pub fn history_deleted(app: &AppHandle, ids: &[String]) {
    let _ = app.emit("history-deleted", ids);
    invalidate_windows(app, ids);
}
pub fn invalidate_capture(app: &AppHandle, id: &str) {
    invalidate_windows(app, &[id.into()]);
    let _ = app.emit("capture-completed", id);
}
fn invalidate_windows(app: &AppHandle, ids: &[String]) {
    for id in ids.iter().filter(|id| id.starts_with("gif-")) {
        if let Some(window) = app.get_webview_window(&format!("preview-{id}")) {
            let _ = window.destroy();
        }
    }
    let deleted: std::collections::HashSet<_> = ids.iter().map(String::as_str).collect();
    if let Some(tasks) = app.try_state::<crate::translation::TranslationTaskState>() {
        for id in ids {
            tasks.cancel_capture(id);
        }
    }
    let app = app.clone();
    let ids = deleted
        .into_iter()
        .map(str::to_owned)
        .collect::<std::collections::HashSet<_>>();
    let _ = app.clone().run_on_main_thread(move || {
        if let Some(state) = app.try_state::<OcrResultSession>() {
            let removed = state
                .0
                .lock()
                .unwrap()
                .take_if(|p| ids.contains(&p.capture_id));
            if removed.is_some() {
                if let Some(w) = app.get_webview_window("ocr-result") {
                    let _ = w.destroy();
                }
            }
        }
        if let Some(state) = app.try_state::<EditorSession>() {
            let removed = state.0.lock().unwrap().take_if(|p| ids.contains(&p.id));
            if removed.is_some() {
                if let Some(w) = app.get_webview_window("editor") {
                    let _ = w.destroy();
                }
            }
        }
        for (label, w) in app.webview_windows() {
            if label.starts_with("pin-")
                && ids
                    .iter()
                    .any(|id| label == format!("pin-{}", sanitize_label(id)))
            {
                let _ = w.destroy();
            }
        }
    });
}

#[derive(Default)]
pub struct PasteTarget(pub Mutex<Option<i32>>);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PasteOutcome {
    Scheduled,
    NeedsAccessibility,
}

#[tauri::command]
pub fn paste_previous(
    window: tauri::WebviewWindow,
    target: tauri::State<'_, PasteTarget>,
) -> Result<PasteOutcome, String> {
    use core_graphics::event::{CGEvent, CGEventFlags};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
    if window.label() != "quick-panel" || !window.is_focused().unwrap_or(false) {
        return Err("快速面板已失去焦点".into());
    }
    if unsafe { crate::settings::AXIsProcessTrusted() } == 0 {
        return Ok(PasteOutcome::NeedsAccessibility);
    }
    let pid = target
        .0
        .lock()
        .unwrap()
        .ok_or("已复制，请在目标应用中按 ⌘V")?;
    let app =
        NSRunningApplication::runningApplicationWithProcessIdentifier(pid).ok_or("原应用已关闭")?;
    let change = objc2_app_kit::NSPasteboard::generalPasteboard().changeCount();
    if !app.activateWithOptions(NSApplicationActivationOptions::empty()) {
        return Err("无法激活原应用，已保留剪贴板内容".into());
    }
    // 仅发送至打开面板之前的进程，焦点变化时不向其他应用粘贴。
    let owner = window.app_handle().clone();
    std::thread::Builder::new()
        .name("clipboard-paste".into())
        .spawn(move || {
            let send = || -> Result<(), String> {
                let src =
                    CGEventSource::new(CGEventSourceStateID::Private).map_err(|_| "粘贴不可用")?;
                let down =
                    CGEvent::new_keyboard_event(src.clone(), 9, true).map_err(|_| "粘贴不可用")?;
                let up = CGEvent::new_keyboard_event(src, 9, false).map_err(|_| "粘贴不可用")?;

                for _ in 0..15 {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    if objc2::rc::autoreleasepool(|_| {
                        objc2_app_kit::NSPasteboard::generalPasteboard().changeCount() == change
                            && objc2_app_kit::NSWorkspace::sharedWorkspace()
                                .frontmostApplication()
                                .is_some_and(|a| a.processIdentifier() == pid)
                    }) {
                        for event in [down, up] {
                            event.set_flags(CGEventFlags::CGEventFlagCommand);
                            event.post_to_pid(pid);
                        }
                        return Ok(());
                    }
                }
                Err("timeout".into())
            };
            if send().is_err() {
                let msg = crate::settings::language(&owner).pick(
                    "未自动粘贴，请确认剪贴板内容后按 ⌘V",
                    "Paste was skipped. Check the clipboard before pressing ⌘V.",
                );
                let _ = show_capture_toast(&owner, msg, "error", 4000, None, None);
            }
        })
        .map_err(|_| "已复制，请在目标应用中按 ⌘V")?;
    Ok(PasteOutcome::Scheduled)
}

pub fn refresh_titles(app: &AppHandle, lang: crate::settings::UiLanguage) {
    for (label, window) in app.webview_windows() {
        let title = match label.as_str() {
            "main" => lang.pick("柯基盒", "CorgiBox"),
            "editor" => lang.pick("截图标注", "Annotate Screenshot"),
            "quick-panel" => lang.pick("剪贴板快速面板", "Clipboard Panel"),
            "capture-toast" => lang.pick("柯基盒操作提示", "CorgiBox Notification"),
            "ocr-result" => {
                let translation = app
                    .state::<OcrResultSession>()
                    .0
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|p| p.result_mode == "translation");
                if translation {
                    lang.pick("截图翻译", "Screenshot Translation")
                } else {
                    lang.pick("OCR 结果", "OCR Results")
                }
            }
            id if id.starts_with("preview-gif-") => lang.pick("GIF 预览", "GIF Preview"),
            id if id.starts_with("pin-") => lang.pick("柯基盒贴图", "Pinned Image"),
            _ => continue,
        };
        let _ = window.set_title(title);
    }
}
