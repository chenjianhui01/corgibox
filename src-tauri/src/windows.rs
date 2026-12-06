use serde::Serialize;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, WebviewUrl,
    WebviewWindowBuilder,
};

const EDITOR_TOOLBAR_HEIGHT: f64 = 58.0;
const EDITOR_TOOLBAR_WRAP_HEIGHT: f64 = 104.0;
const EDITOR_MAX_WIDTH: f64 = 960.0;
const EDITOR_MAX_HEIGHT: f64 = 700.0;
const EDITOR_MIN_WIDTH: f64 = 360.0;
const PIN_MIN_WIDTH: f64 = 180.0;
const PIN_MIN_HEIGHT: f64 = 120.0;
const PIN_MAX_SCREEN_RATIO: f64 = 0.8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorPayload {
    pub id: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub inline: bool,
    pub toolbar_above: bool,
    pub toolbar_inside: bool,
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
            .title("柯基盒")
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
    let window = app
        .get_webview_window("editor")
        .ok_or_else(|| "editor window not found".to_string())?;
    if window.is_visible().unwrap_or(false) {
        window.hide().map_err(|error| error.to_string())?;
    }

    let image_scale = (EDITOR_MAX_WIDTH / width.max(1) as f64)
        .min((EDITOR_MAX_HEIGHT - EDITOR_TOOLBAR_WRAP_HEIGHT) / height.max(1) as f64)
        .min(1.0);
    let display_width = (width as f64 * image_scale).max(EDITOR_MIN_WIDTH);
    let toolbar_height = if display_width < 720.0 {
        EDITOR_TOOLBAR_WRAP_HEIGHT
    } else {
        EDITOR_TOOLBAR_HEIGHT
    };
    let display_height = (height as f64 * image_scale).max(150.0) + toolbar_height;
    window
        .set_size(LogicalSize::new(display_width, display_height))
        .map_err(|error| error.to_string())?;

    center_on_cursor_monitor(app, &window, display_width, display_height)?;
    let payload = EditorPayload {
        id: id.to_string(),
        path: path.to_string(),
        width,
        height,
        inline: false,
        toolbar_above: false,
        toolbar_inside: false,
    };
    *app.state::<EditorSession>().0.lock().unwrap() = Some(payload.clone());
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    app.emit_to("editor", "editor-prepare", payload)
        .map_err(|error| error.to_string())
}

pub fn show_capture_editor_inline(
    app: &AppHandle,
    id: &str,
    path: &str,
    width: u32,
    height: u32,
    x: f64,
    y: f64,
    logical_width: f64,
    logical_height: f64,
    screen_visible_top: f64,
    screen_visible_bottom: f64,
) -> Result<(), String> {
    let (window_y, window_height, toolbar_above, toolbar_inside) = inline_editor_placement(
        y,
        logical_width,
        logical_height,
        screen_visible_top,
        screen_visible_bottom,
    )?;
    let window = app
        .get_webview_window("editor")
        .ok_or_else(|| "editor window not found".to_string())?;
    if window.is_visible().unwrap_or(false) {
        window.hide().map_err(|error| error.to_string())?;
    }
    window
        .set_size(LogicalSize::new(logical_width, window_height))
        .map_err(|error| error.to_string())?;
    window
        .set_position(LogicalPosition::new(x, window_y))
        .map_err(|error| error.to_string())?;
    let payload = EditorPayload {
        id: id.to_string(),
        path: path.to_string(),
        width,
        height,
        inline: true,
        toolbar_above,
        toolbar_inside,
    };
    *app.state::<EditorSession>().0.lock().unwrap() = Some(payload.clone());
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    app.emit_to("editor", "editor-prepare", payload)
        .map_err(|error| error.to_string())
}

pub fn show_capture_toast(
    app: &AppHandle,
    message: impl Into<String>,
    tone: &str,
    duration_ms: u64,
    action_label: Option<&str>,
    action: Option<&str>,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window("capture-toast") else {
        return Ok(());
    };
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

fn inline_editor_placement(
    selection_y: f64,
    logical_width: f64,
    logical_height: f64,
    screen_visible_top: f64,
    screen_visible_bottom: f64,
) -> Result<(f64, f64, bool, bool), String> {
    let toolbar_height = if logical_width < 720.0 { 104.0 } else { 64.0 };
    let gap = 6.0;
    let required_space = toolbar_height + gap;
    let space_below = screen_visible_bottom - (selection_y + logical_height);
    let space_above = selection_y - screen_visible_top;
    let window_height = logical_height + required_space;
    if space_below >= required_space {
        Ok((selection_y, window_height, false, false))
    } else if space_above >= required_space {
        Ok((selection_y - required_space, window_height, true, false))
    } else {
        Ok((selection_y, logical_height, false, true))
    }
}

pub fn show_ocr_result(
    app: &AppHandle,
    payload: OcrResultPayload,
) -> Result<OcrResultPayload, String> {
    let window = app
        .get_webview_window("ocr-result")
        .ok_or_else(|| "ocr result window not found".to_string())?;
    let was_visible = window.is_visible().unwrap_or(false);
    let translation_mode = payload.result_mode == "translation";
    let (display_width, display_height, title) = if translation_mode {
        (1040.0, 700.0, "截图翻译")
    } else {
        (820.0, 620.0, "OCR 结果")
    };

    *app.state::<OcrResultSession>().0.lock().unwrap() = Some(payload.clone());
    app.emit_to("ocr-result", "ocr-result-prepare", payload.clone())
        .map_err(|error| error.to_string())?;
    window.set_title(title).map_err(|error| error.to_string())?;
    window
        .set_size(LogicalSize::new(display_width, display_height))
        .map_err(|error| error.to_string())?;
    if !was_visible {
        center_on_cursor_monitor(app, &window, display_width, display_height)?;
    }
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
    path: &str,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let label = format!("pin-{}", sanitize_label(id));
    if let Some(window) = app.get_webview_window(&label) {
        window.show().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }

    let url = format!(
        "index.html?window=pin&id={}&path={}&width={}&height={}",
        urlencoding(id),
        urlencoding(path),
        width,
        height
    );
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
        .title("柯基盒贴图")
        .inner_size(pin_width, pin_height)
        .min_inner_size(PIN_MIN_WIDTH, PIN_MIN_HEIGHT)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .resizable(true)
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
        .min(1.0);
    (
        (logical_width * fit_scale).max(PIN_MIN_WIDTH),
        (logical_height * fit_scale).max(PIN_MIN_HEIGHT),
    )
}

fn sanitize_label(value: &str) -> String {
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
    use super::{centered_position, inline_editor_placement, pinned_window_size};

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
    fn fits_large_capture_inside_eighty_percent_of_monitor() {
        let (width, height) = pinned_window_size(6000, 4000, 2560, 1440, 1.0);
        assert!((width - 1728.0).abs() < 0.01);
        assert!((height - 1152.0).abs() < 0.01);
    }

    #[test]
    fn places_inline_toolbar_below_without_covering_image() {
        let (window_y, window_height, toolbar_above, toolbar_inside) =
            inline_editor_placement(100.0, 800.0, 400.0, 25.0, 1055.0).unwrap();
        assert_eq!(window_y, 100.0);
        assert_eq!(window_height, 470.0);
        assert!(!toolbar_above);
        assert!(!toolbar_inside);
    }

    #[test]
    fn moves_inline_toolbar_above_when_bottom_space_is_short() {
        let (window_y, window_height, toolbar_above, toolbar_inside) =
            inline_editor_placement(900.0, 800.0, 100.0, 25.0, 1055.0).unwrap();
        assert_eq!(window_y, 830.0);
        assert_eq!(window_height, 170.0);
        assert!(toolbar_above);
        assert!(!toolbar_inside);
    }

    #[test]
    fn places_toolbar_inside_when_outer_space_is_unavailable() {
        let (window_y, window_height, toolbar_above, toolbar_inside) =
            inline_editor_placement(25.0, 800.0, 1030.0, 25.0, 1055.0).unwrap();
        assert_eq!(window_y, 25.0);
        assert_eq!(window_height, 1030.0);
        assert!(!toolbar_above);
        assert!(toolbar_inside);
    }
}
