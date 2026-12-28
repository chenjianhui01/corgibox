use crate::keep_awake::{self, Action, Mode};
use crate::settings::UiLanguage;
use crate::settings::{execute_shortcut, AppSettings, SettingsStore, ShortcutAction, TrayClick};
use std::sync::{Mutex, OnceLock};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Wry,
};

// 菜单项按原顺序分组，过滤后只在非空分组之间插入分隔线。
type Entry<'a> = (&'static str, &'static str, &'a str);

fn visible_groups(settings: &AppSettings) -> Vec<Vec<Entry<'_>>> {
    let lang = settings.ui_language.resolved();
    let keys = &settings.shortcuts;
    let pause = if settings.clipboard_paused {
        lang.pick("恢复剪贴板监听", "Resume Clipboard History")
    } else {
        lang.pick("暂停剪贴板监听", "Pause Clipboard History")
    };
    let mut groups: Vec<Vec<Entry<'_>>> = vec![
        vec![("show", lang.pick("打开柯基盒", "Open CorgiBox"), "")],
        vec![
            (
                "capture",
                lang.pick("截图", "Screenshot"),
                &keys.region_capture,
            ),
            (
                "full",
                lang.pick("全屏截图", "Full Screen"),
                &keys.fullscreen_capture,
            ),
            (
                "long",
                lang.pick("长截图", "Scrolling Screenshot"),
                &keys.long_capture,
            ),
            (
                "gif",
                lang.pick("GIF 录制", "Record GIF"),
                &keys.gif_capture,
            ),
            (
                "ocr",
                lang.pick("截图 OCR", "Capture Text (OCR)"),
                &keys.screenshot_ocr,
            ),
            (
                "silent",
                lang.pick("静默截图 OCR", "Silent OCR"),
                &keys.silent_screenshot_ocr,
            ),
            (
                "screenshots",
                lang.pick("查看截图记录", "Screenshot History"),
                "",
            ),
            ("pins", lang.pick("桌面贴图", "Pinned Images"), ""),
        ],
        vec![
            (
                "quick",
                lang.pick("剪贴板快速面板", "Clipboard Panel"),
                &keys.quick_panel,
            ),
            ("pause", pause, ""),
        ],
        vec![(
            "awake",
            lang.pick("保持唤醒", "Keep Awake"),
            &keys.keep_awake,
        )],
        vec![
            ("settings", lang.pick("设置…", "Settings…"), ""),
            ("logs", lang.pick("日志与诊断", "Logs & Diagnostics"), ""),
            ("about", lang.pick("关于柯基盒", "About CorgiBox"), ""),
            ("quit", lang.pick("退出柯基盒", "Quit CorgiBox"), ""),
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

#[derive(Clone)]
struct AwakeMenu {
    menu: Submenu<Wry>,
    end: Option<MenuItem<Wry>>,
    mode: Option<Mode>,
    selected: Mode,
    title: String,
    until: Option<String>,
}
#[derive(Default)]
struct TrayState {
    awake: Mutex<Option<AwakeMenu>>,
    icon: Mutex<Option<Mode>>,
    tooltip: Mutex<String>,
}

fn build_menu(
    app: &AppHandle,
    settings: &AppSettings,
    status: &keep_awake::Status,
) -> tauri::Result<(Menu<Wry>, Option<AwakeMenu>)> {
    let lang = settings.ui_language.resolved();
    let mut awake = None;
    let menu = Menu::new(app)?;
    for (index, group) in visible_groups(settings).into_iter().enumerate() {
        if index > 0 {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        for (id, name, key) in group {
            if id == "awake" {
                let section = awake_menu(app, settings, status)?;
                menu.append(&section.menu)?;
                awake = Some(section);
                continue;
            }
            if id == "pins" {
                let pins = Submenu::new(app, name, true)?;
                for (action, label) in [
                    ("pins-show", lang.pick("显示全部贴图", "Show All")),
                    ("pins-hide", lang.pick("隐藏全部贴图", "Hide All")),
                    ("pins-close", lang.pick("关闭全部贴图", "Close All")),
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
            let name = if id == "pause" && !settings.clipboard_paused {
                use crate::clipboard::Health;
                if !settings.monitor_images && !settings.monitor_text {
                    lang.pick("未启用监听", "History disabled")
                } else {
                    match app
                        .try_state::<crate::clipboard::ClipboardMonitorState>()
                        .map(|v| v.health())
                    {
                        Some(Health::Recovering) => {
                            lang.pick("正在恢复 · 暂停监听", "Recovering · Pause")
                        }
                        Some(Health::Failed) => {
                            lang.pick("监听异常 · 暂停监听", "History error · Pause")
                        }
                        _ => name,
                    }
                }
            } else {
                name
            };
            let title = if key.is_empty() {
                name.to_owned()
            } else {
                let hint = key
                    .replace("Control+", "⌃")
                    .replace("Alt+", "⌥")
                    .replace("Shift+", "⇧")
                    .replace("Command+", "⌘")
                    .replace("Space", lang.pick("空格", "Space"));
                format!("{name}    {hint}")
            };
            let title = if id == "pause" && settings.clipboard_paused {
                if let Some(deadline) = settings
                    .clipboard_pause_until
                    .and_then(chrono::DateTime::from_timestamp_secs)
                {
                    format!(
                        "{} · {}",
                        title,
                        deadline.with_timezone(&chrono::Local).format("%H:%M")
                    )
                } else {
                    title
                }
            } else {
                title
            };
            menu.append(&MenuItem::with_id(
                app,
                id,
                title,
                id != "pause"
                    || settings.clipboard_paused
                    || settings.monitor_text
                    || settings.monitor_images,
                accelerator,
            )?)?;
        }
    }
    Ok((menu, awake))
}

fn awake_tooltip(lang: UiLanguage, status: &keep_awake::Status) -> String {
    if status.error.is_some() {
        return lang
            .pick("柯基盒 · 正在重试结束保持唤醒", "CorgiBox · Retrying stop")
            .into();
    }
    let title = awake_title(lang, status);
    match &status.until {
        Some(end) if lang == UiLanguage::English => format!("CorgiBox · {title} · Ends at {end}"),
        Some(end) => format!("柯基盒 · {title} · {end} 结束"),
        None => format!("{} · {title}", lang.pick("柯基盒", "CorgiBox")),
    }
}

fn update_indicator(
    app: &AppHandle,
    settings: &AppSettings,
    status: &keep_awake::Status,
) -> Result<(), String> {
    let mode = status.mode.filter(|_| settings.keep_awake.indicator);
    let cache = app.state::<TrayState>();
    let text = awake_tooltip(settings.ui_language.resolved(), status);
    if *cache.tooltip.lock().unwrap() != text {
        app.tray_by_id("main-tray")
            .ok_or("菜单栏图标不可用")?
            .set_tooltip(Some(&text))
            .map_err(|e| e.to_string())?;
        *cache.tooltip.lock().unwrap() = text;
    }
    if *cache.icon.lock().unwrap() != mode {
        let tray = app.tray_by_id("main-tray").ok_or("菜单栏图标不可用")?;
        tray.set_icon(Some(tray_icon(mode).map_err(|e| e.to_string())?))
            .map_err(|e| e.to_string())?;
        *cache.icon.lock().unwrap() = mode;
    }
    Ok(())
}

pub fn refresh(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let tray = app.tray_by_id("main-tray").ok_or("菜单栏图标不可用")?;
    let status = keep_awake::status(app, &settings.keep_awake);
    let (menu, awake) =
        build_menu(app, settings, &status).map_err(|e| format!("无法创建菜单：{e}"))?;
    tray.set_menu(Some(menu))
        .map_err(|e| format!("无法更新菜单：{e}"))?;
    *app.state::<TrayState>().awake.lock().unwrap() = awake;
    update_indicator(app, settings, &status)
}

// 只在模式或菜单结构变化时重建。跨线程调用原生菜单时不持有锁。
pub fn update_awake(
    app: &AppHandle,
    settings: &AppSettings,
    status: &keep_awake::Status,
) -> Result<(), String> {
    let cache = app.state::<TrayState>();
    let section = cache.awake.lock().unwrap().clone();
    if let Some(mut section) = section {
        if section.mode != status.mode
            || section.selected != status.selected
            || section.end.is_some() != status.until.is_some()
        {
            return refresh(app, settings);
        }
        let title = awake_title(settings.ui_language.resolved(), status);
        if section.title != title {
            section.menu.set_text(&title).map_err(|e| e.to_string())?;
            section.title = title;
        }
        if section.until != status.until {
            if let (Some(item), Some(time)) = (&section.end, &status.until) {
                item.set_text(end_label(settings.ui_language.resolved(), time))
                    .map_err(|e| e.to_string())?;
            }
            section.until = status.until.clone();
        }
        let mut current = cache.awake.lock().unwrap();
        if let Some(old) = current
            .as_mut()
            .filter(|old| old.menu.id() == section.menu.id())
        {
            old.title = section.title;
            old.until = section.until;
        }
    }
    update_indicator(app, settings, status)
}

fn dispatch(app: &AppHandle, id: &str) {
    match id {
        "awake-custom" | "awake-until" => {
            let result = crate::windows::show_application_window(app, "main").and_then(|_| {
                app.emit_to("main", "navigate", id)
                    .map_err(|e| e.to_string())
            });
            if let Err(e) = result {
                use tauri_plugin_dialog::DialogExt;
                app.dialog().message(e).show(|_| {});
            }
        }
        key if key.starts_with("awake-") => {
            let prefs = app.state::<SettingsStore>().snapshot().keep_awake;
            let selected = keep_awake::status(app, &prefs).selected;
            let action = match key {
                "awake-display" => Action::Select {
                    mode: Mode::Display,
                },
                "awake-system" => Action::Select { mode: Mode::System },
                "awake-switch" => Action::Switch,
                "awake-stop" => Action::Stop,
                "awake-forever" => Action::Forever,
                "awake-add30" => Action::Extend { minutes: 30 },
                "awake-add60" => Action::Extend { minutes: 60 },
                _ => {
                    let Some(minutes) = key
                        .strip_prefix("awake-start-")
                        .and_then(|n| n.parse().ok())
                    else {
                        return;
                    };
                    Action::Start {
                        mode: selected,
                        minutes,
                    }
                }
            };
            keep_awake::trigger(app, action);
        }
        "show" | "settings" | "logs" | "about" | "screenshots" => {
            let _ = crate::windows::show_application_window(app, "main");
            if id != "show" {
                let _ = app.emit_to("main", "navigate", id);
            }
        }
        "capture" => execute_shortcut(app, ShortcutAction::RegionCapture),
        "full" => execute_shortcut(app, ShortcutAction::FullscreenCapture),
        "gif" => execute_shortcut(app, ShortcutAction::GifCapture),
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
    let settings = app.state::<SettingsStore>().snapshot();
    let status = keep_awake::status(app, &settings.keep_awake);
    let (menu, awake) = build_menu(app, &settings, &status)?;
    app.manage(TrayState {
        awake: Mutex::new(awake),
        tooltip: Mutex::new(awake_tooltip(settings.ui_language.resolved(), &status)),
        ..Default::default()
    });
    TrayIconBuilder::with_id("main-tray")
        .tooltip(awake_tooltip(settings.ui_language.resolved(), &status))
        .menu(&menu)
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
        .icon(tray_icon(None)?)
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
    fn cached_icons_and_countdown_boundary() {
        let base = tray_icon(None).unwrap();
        let display = tray_icon(Some(Mode::Display)).unwrap();
        let system = tray_icon(Some(Mode::System)).unwrap();
        assert_ne!(base.rgba(), display.rgba());
        assert_ne!(display.rgba(), system.rgba());
        assert_eq!(
            display.rgba(),
            tray_icon(Some(Mode::Display)).unwrap().rgba()
        );
        let mut status = keep_awake::Status {
            mode: Some(Mode::Display),
            selected: Mode::Display,
            seconds_left: Some(61),
            until: Some("10:15".into()),
            choice: None,
            battery_warning: false,
            last_end: None,
            error: None,
        };
        assert!(awake_title(UiLanguage::Chinese, &status).ends_with("2 分钟"));
        assert!(awake_tooltip(UiLanguage::Chinese, &status).contains("剩余 2 分钟 · 10:15 结束"));
        assert!(awake_tooltip(UiLanguage::Chinese, &status).contains("屏幕常亮"));
        status.seconds_left = Some(60);
        assert!(awake_title(UiLanguage::Chinese, &status).ends_with("1 分钟"));
    }
    #[test]
    fn awake_durations_use_hours_and_minutes() {
        assert_eq!(duration_label(UiLanguage::Chinese, 0), "直到手动结束");
        assert_eq!(duration_label(UiLanguage::Chinese, 1), "1 分钟");
        assert_eq!(duration_label(UiLanguage::Chinese, 60), "1 小时");
        assert_eq!(duration_label(UiLanguage::Chinese, 90), "1 小时 30 分钟");
        assert_eq!(duration_label(UiLanguage::Chinese, 1440), "24 小时");
    }

    #[test]
    fn english_keeps_menu_actions_and_shortcuts() {
        let mut settings = AppSettings::default();
        let original: Vec<_> = visible_groups(&settings)
            .into_iter()
            .flatten()
            .map(|(id, _, key)| (id, key.to_owned()))
            .collect();
        settings.ui_language = UiLanguage::English;
        let items: Vec<_> = visible_groups(&settings).into_iter().flatten().collect();
        assert!(items.iter().any(|item| item.1 == "Screenshot"));
        assert!(items
            .iter()
            .all(|item| item.1.trim_end_matches('…').is_ascii()));
        assert_eq!(
            items
                .into_iter()
                .map(|(id, _, key)| (id, key.to_owned()))
                .collect::<Vec<_>>(),
            original
        );
        assert_eq!(
            duration_label(settings.ui_language.resolved(), 90),
            "1 h 30 min"
        );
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
                    "gif",
                    "ocr",
                    "silent",
                    "screenshots",
                    "pins"
                ],
                vec!["quick", "pause"],
                vec!["awake"],
                vec!["settings", "logs", "about", "quit"],
            ]
        );
        settings.tray_hidden_items = ["show", "full", "pins", "quick", "pause", "awake", "about"]
            .map(String::from)
            .to_vec();
        assert_eq!(
            ids(&settings),
            vec![
                vec!["capture", "long", "gif", "ocr", "silent", "screenshots"],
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

pub fn all_legacy_hidden(settings: &AppSettings) -> bool {
    visible_groups(settings)
        .iter()
        .flatten()
        .all(|(id, _, _)| matches!(*id, "settings" | "quit" | "awake" | "gif"))
}

fn end_label(lang: UiLanguage, time: &str) -> String {
    match lang.resolved() {
        UiLanguage::Chinese | UiLanguage::System => format!("将于 {time} 结束"),
        UiLanguage::English => format!("Ends at {time}"),
    }
}

fn mode_label(lang: UiLanguage, mode: Mode) -> &'static str {
    lang.pick(
        mode.label(),
        match mode {
            Mode::Display => "Keep display on",
            Mode::System => "Keep Mac awake",
        },
    )
}

fn duration_label(lang: UiLanguage, minutes: u32) -> String {
    if lang == UiLanguage::English {
        return match minutes {
            0 => "Until stopped".into(),
            1..=59 => format!("{minutes} min"),
            _ if minutes % 60 == 0 => format!("{} h", minutes / 60),
            _ => format!("{} h {} min", minutes / 60, minutes % 60),
        };
    }
    match minutes {
        0 => "直到手动结束".into(),
        1..=59 => format!("{minutes} 分钟"),
        _ if minutes % 60 == 0 => format!("{} 小时", minutes / 60),
        _ => format!("{} 小时 {} 分钟", minutes / 60, minutes % 60),
    }
}

fn awake_title(lang: UiLanguage, state: &keep_awake::Status) -> String {
    if lang == UiLanguage::English {
        return match (state.mode, state.seconds_left) {
            (None, _) => "Keep Awake    Off".into(),
            (Some(mode), None) => format!("{}    Until stopped", mode_label(lang, mode)),
            (Some(mode), Some(left)) => format!(
                "{}    {} left",
                mode_label(lang, mode),
                duration_label(lang, ((left + 59) / 60).max(1) as u32)
            ),
        };
    }
    match (state.mode, state.seconds_left) {
        (None, _) => "保持唤醒    已关闭".into(),
        (Some(mode), None) => format!("{}    直到手动结束", mode.label()),
        (Some(mode), Some(left)) => format!(
            "{}    剩余 {}",
            mode.label(),
            duration_label(lang, ((left + 59) / 60).max(1) as u32)
        ),
    }
}

fn awake_menu(
    app: &AppHandle,
    settings: &AppSettings,
    state: &keep_awake::Status,
) -> tauri::Result<AwakeMenu> {
    let prefs = &settings.keep_awake;
    let lang = settings.ui_language.resolved();
    let title = awake_title(lang, state);
    let mut end = None;
    let menu = Submenu::new(app, &title, true)?;
    let item = |id: &str, label: &str| {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)
    };
    let separator = || menu.append(&PredefinedMenuItem::separator(app)?);
    if let Some(mode) = state.mode {
        if let Some(time) = &state.until {
            let deadline = MenuItem::with_id(
                app,
                "awake-end",
                &end_label(lang, time),
                false,
                None::<&str>,
            )?;
            menu.append(&deadline)?;
            end = Some(deadline);
            item(
                "awake-add30",
                lang.pick("延长 30 分钟", "Extend by 30 Minutes"),
            )?;
            item("awake-add60", lang.pick("延长 1 小时", "Extend by 1 Hour"))?;
            item(
                "awake-forever",
                lang.pick("改为直到手动结束", "Keep On Until Stopped"),
            )?;
        }
        item(
            "awake-switch",
            &format!(
                "{}{}",
                lang.pick("切换为", "Switch to "),
                mode_label(lang, mode.other())
            ),
        )?;
    } else {
        item(
            &format!("awake-start-{}", prefs.minutes),
            &format!(
                "{}{} · {}",
                lang.pick("开启", "Start "),
                mode_label(lang, state.selected),
                duration_label(lang, prefs.minutes)
            ),
        )?;
        separator()?;
        for (id, mode) in [
            ("awake-display", Mode::Display),
            ("awake-system", Mode::System),
        ] {
            menu.append(&tauri::menu::CheckMenuItem::with_id(
                app,
                id,
                mode_label(lang, mode),
                true,
                state.selected == mode,
                None::<&str>,
            )?)?;
        }
        separator()?;
        for minutes in [15, 30, 60, 120, 0] {
            if minutes != prefs.minutes {
                item(
                    &format!("awake-start-{minutes}"),
                    &duration_label(lang, minutes),
                )?;
            }
        }
    }
    separator()?;
    item("awake-custom", lang.pick("自定义时长…", "Custom Duration…"))?;
    item("awake-until", lang.pick("指定结束时间…", "Set End Time…"))?;
    if state.mode.is_some() {
        separator()?;
        item(
            "awake-stop",
            lang.pick("结束保持唤醒", "Stop Keeping Awake"),
        )?;
    }
    Ok(AwakeMenu {
        menu,
        end,
        title,
        selected: state.selected,
        mode: state.mode,
        until: state.until.clone(),
    })
}

// 在原图标右下角绘制带轮廓的实点或太阳，兼容深浅两种菜单栏背景。
fn tray_icon(mode: Option<Mode>) -> tauri::Result<tauri::image::Image<'static>> {
    type Icon = tauri::image::Image<'static>;
    static BASE: OnceLock<Icon> = OnceLock::new();
    static DISPLAY: OnceLock<Icon> = OnceLock::new();
    static SYSTEM: OnceLock<Icon> = OnceLock::new();
    let cache = match mode {
        None => &BASE,
        Some(Mode::Display) => &DISPLAY,
        Some(Mode::System) => &SYSTEM,
    };
    if let Some(icon) = cache.get() {
        return Ok(icon.clone());
    }
    let icon = if mode.is_none() {
        Icon::from_bytes(include_bytes!("../icons/tray-icon.png"))?
    } else {
        draw_indicator(tray_icon(None)?, mode)?
    };
    Ok(cache.get_or_init(|| icon).clone())
}

fn draw_indicator(
    icon: tauri::image::Image<'static>,
    mode: Option<Mode>,
) -> tauri::Result<tauri::image::Image<'static>> {
    let Some(mode) = mode else { return Ok(icon) };
    let (w, h) = (icon.width(), icon.height());
    let mut pixels = icon.rgba().to_vec();
    for (i, rgba) in pixels.chunks_exact_mut(4).enumerate() {
        let x = (i as u32 % w) as i32 - w as i32 + 10;
        let y = (i as u32 / w) as i32 - h as i32 + 10;
        let d = x * x + y * y;
        let ray = mode == Mode::Display
            && (x == 0 || y == 0 || x.abs() == y.abs())
            && (36..=81).contains(&d);
        if d <= 100 {
            rgba.copy_from_slice(if ray || d <= 16 {
                &[255, 203, 69, 255]
            } else if d <= 36 || mode == Mode::Display {
                &[44, 39, 34, 255]
            } else {
                &[0, 0, 0, 0]
            });
        }
    }
    Ok(tauri::image::Image::new_owned(pixels, w, h))
}
