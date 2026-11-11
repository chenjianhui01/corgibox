use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl,
    WebviewWindowBuilder,
};
use serde::Serialize;
use std::sync::Mutex;

const EDITOR_TOOLBAR_HEIGHT: f64 = 58.0;
const EDITOR_TOOLBAR_WRAP_HEIGHT: f64 = 104.0;
const EDITOR_MAX_WIDTH: f64 = 960.0;
const EDITOR_MAX_HEIGHT: f64 = 700.0;
const EDITOR_MIN_WIDTH: f64 = 360.0;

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
    let display_height =
        (height as f64 * image_scale).max(150.0) + toolbar_height;
    window
        .set_size(LogicalSize::new(display_width, display_height))
        .map_err(|error| error.to_string())?;

    position_near_cursor(app, &window, display_width, display_height)?;
    let payload = EditorPayload {
        id: id.to_string(),
        path: path.to_string(),
        width,
        height,
    };
    *app.state::<EditorSession>().0.lock().unwrap() = Some(payload.clone());
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    app.emit_to("editor", "editor-prepare", payload)
        .map_err(|error| error.to_string())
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
    let scale = (520.0 / width.max(1) as f64)
        .min(360.0 / height.max(1) as f64)
        .min(1.0);
    let pin_width = (width.max(1) as f64 * scale).max(180.0);
    let pin_height = (height.max(1) as f64 * scale).max(120.0);
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title("柯基盒贴图")
        .inner_size(pin_width, pin_height)
        .min_inner_size(180.0, 120.0)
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

fn position_near_cursor(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let cursor = app.cursor_position().map_err(|error| error.to_string())?;
    let monitor = app
        .monitor_from_point(cursor.x, cursor.y)
        .ok()
        .flatten();
    let scale = monitor
        .as_ref()
        .map(|value| value.scale_factor())
        .unwrap_or(1.0);
    let physical_width = width * scale;
    let physical_height = height * scale;
    let mut x = cursor.x - physical_width / 2.0;
    let mut y = cursor.y + 18.0;

    if let Some(monitor) = monitor {
        let position = monitor.position();
        let size = monitor.size();
        let min_x = position.x as f64 + 8.0;
        let min_y = position.y as f64 + 8.0;
        let max_x =
            position.x as f64 + size.width as f64 - physical_width - 8.0;
        let max_y =
            position.y as f64 + size.height as f64 - physical_height - 8.0;
        x = x.clamp(min_x, max_x.max(min_x));
        y = y.clamp(min_y, max_y.max(min_y));
    }

    window
        .set_position(PhysicalPosition::new(x as i32, y as i32))
        .map_err(|error| error.to_string())
}

