use serde::Serialize;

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

pub fn unified_windows(
    monitor_x: f64,
    monitor_y: f64,
    monitor_width: f64,
    monitor_height: f64,
) -> Result<Vec<PickerWindow>, String> {
    enumerate_windows(monitor_x, monitor_y, monitor_width, monitor_height)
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
    use super::{is_selectable_window, SYSTEM_WINDOW_OWNERS};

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
}
