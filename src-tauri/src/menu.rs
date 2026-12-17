use crate::settings::{execute_shortcut, AppSettings, SettingsStore, ShortcutAction, TrayClick};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Wry,
};

// 菜单项按原顺序分组，过滤后只在非空分组之间插入分隔线。
type Entry<'a> = (&'static str, &'static str, &'a str);

fn visible_groups(settings: &AppSettings) -> Vec<Vec<Entry<'_>>> {
    let keys = &settings.shortcuts;
    let pause = if settings.clipboard_paused {
        "恢复剪贴板监听"
    } else {
        "暂停剪贴板监听"
    };
    let mut groups: Vec<Vec<Entry<'_>>> = vec![
        vec![("show", "打开柯基盒", "")],
        vec![
            ("capture", "截图", &keys.region_capture),
            ("full", "全屏截图", &keys.fullscreen_capture),
            ("long", "长截图", &keys.long_capture),
            ("ocr", "截图 OCR", &keys.screenshot_ocr),
            ("silent", "静默截图 OCR", &keys.silent_screenshot_ocr),
            ("screenshots", "查看截图记录", ""),
            ("pins", "桌面贴图", ""),
        ],
        vec![
            ("quick", "剪贴板快速面板", &keys.quick_panel),
            ("pause", pause, ""),
        ],
        vec![
            ("settings", "设置…", ""),
            ("logs", "日志与诊断", ""),
            ("about", "关于柯基盒", ""),
            ("quit", "退出柯基盒", ""),
        ],
    ];
    for group in &mut groups {
        group.retain(|(id, _, _)| {
            matches!(*id, "settings" | "quit")
                || !settings.tray_hidden_items.iter().any(|hidden| hidden == id)
        });
    }
    groups.retain(|group| !group.is_empty());
    groups
}

fn build_menu(app: &AppHandle, settings: &AppSettings) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    for (index, group) in visible_groups(settings).into_iter().enumerate() {
        if index > 0 {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        for (id, name, key) in group {
            if id == "pins" {
                let pins = Submenu::new(app, name, true)?;
                for (action, label) in [
                    ("pins-show", "显示全部贴图"),
                    ("pins-hide", "隐藏全部贴图"),
                    ("pins-close", "关闭全部贴图"),
                ] {
                    pins.append(&MenuItem::with_id(app, action, label, true, None::<&str>)?)?;
                }
                menu.append(&pins)?;
                continue;
            }
            let accelerator = match id {
                "settings" => Some("Command+,"),
                "quit" => Some("Command+Q"),
                _ => None,
            };
            // 已注册的全局快捷键仅展示键位，避免重复触发。
            let title = if key.is_empty() {
                name.to_owned()
            } else {
                let hint = key
                    .replace("Control+", "⌃")
                    .replace("Alt+", "⌥")
                    .replace("Shift+", "⇧")
                    .replace("Command+", "⌘")
                    .replace("Space", "空格");
                format!("{name}    {hint}")
            };
            menu.append(&MenuItem::with_id(app, id, title, true, accelerator)?)?;
        }
    }
    Ok(menu)
}

pub fn refresh(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let tray = app.tray_by_id("main-tray").ok_or("菜单栏图标不可用")?;
    let menu = build_menu(app, settings).map_err(|e| format!("无法创建菜单：{e}"))?;
    tray.set_menu(Some(menu))
        .map_err(|e| format!("无法更新菜单：{e}"))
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
        .menu(&build_menu(app, &app.state::<SettingsStore>().snapshot())?)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(settings: &AppSettings) -> Vec<Vec<&'static str>> {
        visible_groups(settings)
            .into_iter()
            .map(|group| group.into_iter().map(|entry| entry.0).collect())
            .collect()
    }

    #[test]
    fn default_order_and_hidden_groups() {
        let mut settings = AppSettings::default();
        assert_eq!(
            ids(&settings),
            vec![
                vec!["show"],
                vec![
                    "capture",
                    "full",
                    "long",
                    "ocr",
                    "silent",
                    "screenshots",
                    "pins"
                ],
                vec!["quick", "pause"],
                vec!["settings", "logs", "about", "quit"],
            ]
        );
        settings.tray_hidden_items = ["show", "full", "pins", "quick", "pause", "about"]
            .map(String::from)
            .to_vec();
        assert_eq!(
            ids(&settings),
            vec![
                vec!["capture", "long", "ocr", "silent", "screenshots"],
                vec!["settings", "logs", "quit"],
            ]
        );
        settings.tray_hidden_items = ids(&AppSettings::default())
            .into_iter()
            .flatten()
            .map(String::from)
            .collect();
        assert_eq!(ids(&settings), vec![vec!["settings", "quit"]]);
    }

    #[test]
    fn pause_title_and_shortcut_hints_follow_current_settings() {
        let mut settings = AppSettings::default();
        assert_eq!(visible_groups(&settings)[2][1].1, "暂停剪贴板监听");
        settings.clipboard_paused = true;
        settings.shortcuts.quick_panel = "F9".into();
        let groups = visible_groups(&settings);
        assert_eq!(
            groups[2],
            vec![
                ("quick", "剪贴板快速面板", "F9"),
                ("pause", "恢复剪贴板监听", "")
            ]
        );
        settings.tray_hidden_items = vec!["pause".into()];
        assert_eq!(ids(&settings)[2], ["quick"]);
    }
}
