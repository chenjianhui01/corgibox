use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition};

const MIN_WINDOW_WIDTH: f64 = 80.0;
const MIN_WINDOW_HEIGHT: f64 = 50.0;
const SYSTEM_WINDOW_OWNERS: &[&str] = &[
    "Control Center",
    "CoreServicesUIAgent",
    "Dock",
    "loginwindow",
    "Notification Center",
    "Spotlight",
    "SystemUIServer",
    "Window Server",
    "WindowManager",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerWindow {
    pub id: u32,
    pub owner_pid: i32,
    pub owner_name: String,
    pub title: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowPickerPayload {
    pub windows: Vec<PickerWindow>,
    pub width: f64,
    pub height: f64,
    pub initial_window_id: Option<u32>,
}

#[derive(Debug, Clone, Default)]
struct PickerOrigin {
    main_visible: bool,
    main_focused: bool,
    quick_visible: bool,
    quick_focused: bool,
}

#[derive(Default)]
struct WindowPickerSessionState {
    payload: Option<WindowPickerPayload>,
    origin: Option<PickerOrigin>,
}

#[derive(Default)]
pub struct WindowPickerSession(Mutex<WindowPickerSessionState>);

pub fn open(app: &AppHandle) -> Result<(), String> {
    log(app, "window picker requested");
    let picker = app
        .get_webview_window("window-picker")
        .ok_or_else(|| "window picker not found".to_string())?;
    if picker.is_visible().unwrap_or(false) {
        return Ok(());
    }

    let cursor = app.cursor_position().map_err(|error| error.to_string())?;
    let monitor = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .find(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            point_in_monitor_bounds(
                cursor.x,
                cursor.y,
                position.x,
                position.y,
                size.width,
                size.height,
            )
        })
        .or_else(|| app.monitor_from_point(cursor.x, cursor.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or_else(|| "无法识别当前显示器".to_string())?;
    let position = monitor.position();
    let size = monitor.size();
    let scale = monitor.scale_factor();
    log(
        app,
        &format!(
            "window picker cursor=({:.1},{:.1}) monitor=({}, {}) {}x{} scale={:.1}",
            cursor.x, cursor.y, position.x, position.y, size.width, size.height, scale
        ),
    );
    let monitor_x = position.x as f64 / scale;
    let monitor_y = position.y as f64 / scale;
    let logical_width = size.width as f64 / scale;
    let logical_height = size.height as f64 / scale;

    let windows = enumerate_windows(monitor_x, monitor_y, logical_width, logical_height)?;
    if windows.is_empty() {
        log(
            app,
            &format!(
                "window picker found no app windows monitor={}x{}",
                logical_width, logical_height
            ),
        );
        return Err("当前屏幕上没有可选窗口".to_string());
    }

    let cursor_x = cursor.x / scale - monitor_x;
    let cursor_y = cursor.y / scale - monitor_y;
    let initial_window_id = windows
        .iter()
        .find(|window| {
            cursor_x >= window.x
                && cursor_x <= window.x + window.width
                && cursor_y >= window.y
                && cursor_y <= window.y + window.height
        })
        .map(|window| window.id);
    let payload = WindowPickerPayload {
        windows,
        width: logical_width,
        height: logical_height,
        initial_window_id,
    };

    let origin = PickerOrigin::capture(app);
    {
        let session = app.state::<WindowPickerSession>();
        let mut state = session.0.lock().unwrap();
        state.payload = Some(payload.clone());
        state.origin = Some(origin.clone());
    }

    let show_result = (|| {
        picker.set_position(PhysicalPosition::new(position.x, position.y))?;
        picker.set_size(LogicalSize::new(logical_width, logical_height))?;
        picker.show()?;
        picker.set_focus()?;
        app.emit_to("window-picker", "window-picker-prepare", payload.clone())
    })();
    if let Err(error) = show_result {
        let message = error.to_string();
        let _ = picker.hide();
        clear_session(app);
        restore_origin(app, &origin);
        log(app, &format!("window picker show failed: {message}"));
        return Err(message);
    }

    let window_names = payload
        .windows
        .iter()
        .take(8)
        .map(|window| window.owner_name.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    log(
        app,
        &format!(
            "window picker shown candidates={} initial={:?} monitor={}x{} owners=[{}]",
            payload.windows.len(),
            payload.initial_window_id,
            logical_width,
            logical_height,
            window_names
        ),
    );
    Ok(())
}

pub fn selected_window(app: &AppHandle, id: u32) -> Option<PickerWindow> {
    app.state::<WindowPickerSession>()
        .0
        .lock()
        .unwrap()
        .payload
        .as_ref()
        .and_then(|payload| {
            payload
                .windows
                .iter()
                .find(|window| window.id == id)
                .cloned()
        })
}

pub fn session_payload(session: &WindowPickerSession) -> Option<WindowPickerPayload> {
    session.0.lock().unwrap().payload.clone()
}

pub fn hide_for_capture(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("window-picker") {
        let _ = window.hide();
    }
}

pub fn finish_capture(app: &AppHandle) {
    clear_session(app);
}

pub fn cancel(app: &AppHandle) {
    let origin = {
        let session = app.state::<WindowPickerSession>();
        let mut state = session.0.lock().unwrap();
        state.payload = None;
        state.origin.take()
    };
    if let Some(window) = app.get_webview_window("window-picker") {
        let _ = window.hide();
    }
    if let Some(origin) = origin {
        restore_origin(app, &origin);
    }
    log(app, "window picker cancelled");
}

fn restore_origin(app: &AppHandle, origin: &PickerOrigin) {
    if origin.main_visible {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
        }
    }
    if origin.quick_visible {
        if let Some(window) = app.get_webview_window("quick") {
            let _ = window.show();
        }
    }

    let focused_label = if origin.quick_focused && origin.quick_visible {
        Some("quick")
    } else if origin.main_focused && origin.main_visible {
        Some("main")
    } else if origin.main_visible {
        Some("main")
    } else if origin.quick_visible {
        Some("quick")
    } else {
        None
    };
    if let Some(label) = focused_label {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.set_focus();
        }
    }
}

fn clear_session(app: &AppHandle) {
    let session = app.state::<WindowPickerSession>();
    let mut state = session.0.lock().unwrap();
    state.payload = None;
    state.origin = None;
}

impl PickerOrigin {
    fn capture(app: &AppHandle) -> Self {
        let (main_visible, main_focused) = window_state(app, "main");
        let (quick_visible, quick_focused) = window_state(app, "quick");
        Self {
            main_visible,
            main_focused,
            quick_visible,
            quick_focused,
        }
    }
}

fn window_state(app: &AppHandle, label: &str) -> (bool, bool) {
    app.get_webview_window(label)
        .map(|window| {
            (
                window.is_visible().unwrap_or(false),
                window.is_focused().unwrap_or(false),
            )
        })
        .unwrap_or((false, false))
}

fn log(app: &AppHandle, message: &str) {
    if let Some(store) = app.try_state::<crate::logging::LogStore>() {
        let _ = store.append(crate::logging::LogLevel::Info, "capture", message);
    }
}

fn is_selectable_window(
    owner_name: &str,
    pid: i32,
    layer: i32,
    width: f64,
    height: f64,
    alpha: f64,
) -> bool {
    let owner_name = owner_name.trim();
    !owner_name.is_empty()
        && pid > 0
        && layer == 0
        && alpha > 0.01
        && width >= MIN_WINDOW_WIDTH
        && height >= MIN_WINDOW_HEIGHT
        && !SYSTEM_WINDOW_OWNERS.contains(&owner_name)
}

#[cfg(target_os = "macos")]
fn enumerate_windows(
    monitor_x: f64,
    monitor_y: f64,
    monitor_width: f64,
    monitor_height: f64,
) -> Result<Vec<PickerWindow>, String> {
    use core_foundation::array::CFArray;
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use core_graphics::window::{
        copy_window_info, kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowIsOnscreen,
        kCGWindowLayer, kCGWindowListExcludeDesktopElements, kCGWindowListOptionOnScreenOnly,
        kCGWindowName, kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID,
    };

    let untyped = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )
    .ok_or_else(|| "无法读取窗口列表".to_string())?;
    let windows: CFArray<CFDictionary<CFString, CFType>> =
        unsafe { TCFType::wrap_under_get_rule(untyped.as_concrete_TypeRef()) };
    let key_number = unsafe { CFString::wrap_under_get_rule(kCGWindowNumber) };
    let key_layer = unsafe { CFString::wrap_under_get_rule(kCGWindowLayer) };
    let key_alpha = unsafe { CFString::wrap_under_get_rule(kCGWindowAlpha) };
    let key_onscreen = unsafe { CFString::wrap_under_get_rule(kCGWindowIsOnscreen) };
    let key_bounds = unsafe { CFString::wrap_under_get_rule(kCGWindowBounds) };
    let key_pid = unsafe { CFString::wrap_under_get_rule(kCGWindowOwnerPID) };
    let key_owner = unsafe { CFString::wrap_under_get_rule(kCGWindowOwnerName) };
    let key_name = unsafe { CFString::wrap_under_get_rule(kCGWindowName) };
    let key_x = CFString::from_static_string("X");
    let key_y = CFString::from_static_string("Y");
    let key_width = CFString::from_static_string("Width");
    let key_height = CFString::from_static_string("Height");
    let mut result = Vec::new();

    for entry in windows.iter() {
        let layer = entry
            .find(&key_layer)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_i32())
            .unwrap_or_default();
        let pid = entry
            .find(&key_pid)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_i32())
            .unwrap_or_default();
        let owner_name = entry
            .find(&key_owner)
            .and_then(|value| value.downcast::<CFString>())
            .map(|value| value.to_string())
            .unwrap_or_default();
        let alpha = entry
            .find(&key_alpha)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_f64())
            .unwrap_or(1.0);
        let on_screen = entry
            .find(&key_onscreen)
            .and_then(|value| value.downcast::<CFBoolean>())
            .map(bool::from)
            .unwrap_or(true);
        if !on_screen || pid <= 0 || owner_name.is_empty() {
            continue;
        }

        let Some(bounds_value) = entry
            .find(&key_bounds)
            .and_then(|value| value.downcast::<CFDictionary>())
        else {
            continue;
        };
        let bounds: CFDictionary<CFString, CFNumber> =
            unsafe { TCFType::wrap_under_get_rule(bounds_value.as_concrete_TypeRef()) };
        let window_x = bounds
            .find(&key_x)
            .and_then(|value| value.to_f64())
            .unwrap_or_default();
        let window_y = bounds
            .find(&key_y)
            .and_then(|value| value.to_f64())
            .unwrap_or_default();
        let window_width = bounds
            .find(&key_width)
            .and_then(|value| value.to_f64())
            .unwrap_or_default();
        let window_height = bounds
            .find(&key_height)
            .and_then(|value| value.to_f64())
            .unwrap_or_default();
        if !is_selectable_window(&owner_name, pid, layer, window_width, window_height, alpha) {
            continue;
        }

        let left = window_x.max(monitor_x);
        let top = window_y.max(monitor_y);
        let right = (window_x + window_width).min(monitor_x + monitor_width);
        let bottom = (window_y + window_height).min(monitor_y + monitor_height);
        if right - left < 48.0 || bottom - top < 36.0 {
            continue;
        }

        let id = entry
            .find(&key_number)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_i64())
            .unwrap_or_default() as u32;
        if id == 0 {
            continue;
        }
        let title = entry
            .find(&key_name)
            .and_then(|value| value.downcast::<CFString>())
            .map(|value| value.to_string())
            .unwrap_or_default();

        result.push(PickerWindow {
            id,
            owner_pid: pid,
            owner_name,
            title,
            x: left - monitor_x,
            y: top - monitor_y,
            width: right - left,
            height: bottom - top,
        });
    }

    Ok(result)
}

fn point_in_monitor_bounds(
    point_x: f64,
    point_y: f64,
    monitor_x: i32,
    monitor_y: i32,
    monitor_width: u32,
    monitor_height: u32,
) -> bool {
    let left = monitor_x as f64;
    let top = monitor_y as f64;
    let right = left + monitor_width as f64;
    let bottom = top + monitor_height as f64;
    point_x >= left && point_x < right && point_y >= top && point_y < bottom
}

#[cfg(not(target_os = "macos"))]
fn enumerate_windows(
    _monitor_x: f64,
    _monitor_y: f64,
    _monitor_width: f64,
    _monitor_height: f64,
) -> Result<Vec<PickerWindow>, String> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::{is_selectable_window, point_in_monitor_bounds, SYSTEM_WINDOW_OWNERS};

    #[test]
    fn accepts_regular_app_windows() {
        assert!(is_selectable_window(
            "Google Chrome",
            120,
            0,
            1280.0,
            720.0,
            1.0
        ));
    }

    #[test]
    fn rejects_system_windows_and_accepts_corgibox() {
        for owner in SYSTEM_WINDOW_OWNERS {
            assert!(!is_selectable_window(owner, 120, 0, 500.0, 400.0, 1.0));
        }
        assert!(is_selectable_window("CorgiBox", 99, 0, 900.0, 700.0, 1.0));
    }

    #[test]
    fn rejects_tiny_or_invisible_windows() {
        assert!(!is_selectable_window("Finder", 120, 0, 64.0, 64.0, 1.0));
        assert!(!is_selectable_window("Finder", 120, 0, 500.0, 400.0, 0.0));
        assert!(!is_selectable_window("Finder", 120, 25, 500.0, 400.0, 1.0));
    }

    #[test]
    fn matches_cursor_to_monitor_bounds() {
        assert!(point_in_monitor_bounds(120.0, 80.0, 0, 0, 1920, 1080));
        assert!(point_in_monitor_bounds(-1200.0, 40.0, -1200, 0, 1200, 800));
        assert!(!point_in_monitor_bounds(-1300.0, 40.0, -1200, 0, 1200, 800));
        assert!(!point_in_monitor_bounds(120.0, 1080.0, 0, 0, 1920, 1080));
    }
}
