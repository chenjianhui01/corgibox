use crate::settings::{execute_shortcut, SettingsStore, ShortcutAction, TrayClick};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Wry,
};

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let settings = app.state::<SettingsStore>().snapshot();
    let keys = settings.shortcuts;
    let menu = Menu::new(app)?;
    let add = |id: &str, name: &str, key: &str| -> tauri::Result<()> {
        // 全局快捷键已注册，仅展示键位，避免菜单重复触发同一操作。
        let hint = key
            .replace("Control+", "⌃")
            .replace("Alt+", "⌥")
            .replace("Shift+", "⇧")
            .replace("Command+", "⌘")
            .replace("Space", "空格");
        let title = if hint.is_empty() {
            name.to_owned()
        } else {
            format!("{name}    {hint}")
        };
        menu.append(&MenuItem::with_id(app, id, title, true, None::<&str>)?)
    };
    let separator = || menu.append(&PredefinedMenuItem::separator(app)?);
    add("show", "打开柯基盒", "")?;
    separator()?;
    add("capture", "截图", &keys.region_capture)?;
    add("full", "全屏截图", &keys.fullscreen_capture)?;
    add("long", "长截图", &keys.long_capture)?;
    add("ocr", "截图 OCR", &keys.screenshot_ocr)?;
    add("silent", "静默截图 OCR", &keys.silent_screenshot_ocr)?;
    add("screenshots", "查看截图记录", "")?;
    let pins = Submenu::new(app, "桌面贴图", true)?;
    for (id, label) in [
        ("pins-show", "显示全部贴图"),
        ("pins-hide", "隐藏全部贴图"),
        ("pins-close", "关闭全部贴图"),
    ] {
        pins.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    menu.append(&pins)?;
    separator()?;
    add("quick", "剪贴板快速面板", &keys.quick_panel)?;
    add(
        "pause",
        if settings.clipboard_paused {
            "恢复剪贴板监听"
        } else {
            "暂停剪贴板监听"
        },
        "",
    )?;
    separator()?;
    menu.append(&MenuItem::with_id(
        app,
        "settings",
        "设置…",
        true,
        Some("Command+,"),
    )?)?;
    add("logs", "日志与诊断", "")?;
    add("about", "关于柯基盒", "")?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "退出柯基盒",
        true,
        Some("Command+Q"),
    )?)?;
    Ok(menu)
}

pub fn refresh(app: AppHandle) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_menu(&app) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn dispatch(app: &AppHandle, id: &str) {
    match id {
        "show" | "settings" | "logs" | "about" | "screenshots" => {
            let _ = crate::windows::show_application_window(app, "main");
            if id != "show" {
                let _ = app.emit_to("main", "navigate", id);
            }
        }
        "capture" => execute_shortcut(app, ShortcutAction::RegionCapture),
        "full" => execute_shortcut(app, ShortcutAction::FullscreenCapture),
        "long" => execute_shortcut(app, ShortcutAction::LongCapture),
        "ocr" => execute_shortcut(app, ShortcutAction::ScreenshotOcr),
        "silent" => execute_shortcut(app, ShortcutAction::SilentScreenshotOcr),
        "quick" => execute_shortcut(app, ShortcutAction::QuickPanel),
        "pause" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = crate::settings::toggle_clipboard_monitor(app.clone()).await {
                    use tauri_plugin_dialog::DialogExt;
                    app.dialog().message(error).show(|_| {});
                }
            });
        }
        "pins-hide" | "pins-show" | "pins-close" => {
            for (label, window) in app.webview_windows() {
                if label.starts_with("pin-") {
                    let _ = match id {
                        "pins-show" => window.show(),
                        "pins-hide" => window.hide(),
                        _ => window.close(),
                    };
                }
            }
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    TrayIconBuilder::with_id("main-tray")
        .menu(&build_menu(app)?)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                let action = app.state::<SettingsStore>().snapshot().tray_click;
                dispatch(
                    app,
                    match action {
                        TrayClick::Main => "show",
                        TrayClick::Capture => "capture",
                        TrayClick::QuickPanel => "quick",
                    },
                );
            }
        })
        .on_menu_event(|app, event| dispatch(app, event.id().as_ref()))
        .icon(tauri::image::Image::from_bytes(include_bytes!(
            "../icons/tray-icon.png"
        ))?)
        .build(app)?;
    Ok(())
}
