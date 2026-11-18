use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter,
};

fn show_window(app: &tauri::AppHandle, label: &str) {
    let _ = crate::windows::show_application_window(app, label);
}

pub fn setup(app: &tauri::AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "打开柯基盒", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "quick", "打开快速面板", true, None::<&str>)?;
    let long_capture = MenuItem::with_id(app, "long", "长截图", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "logs", "日志与诊断", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出柯基盒", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quick, &long_capture, &logs, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_window(tray.app_handle(), "quick");
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_window(app, "main"),
            "quick" => show_window(app, "quick"),
            "long" => crate::long_capture::start_background(app.clone()),
            "logs" => {
                show_window(app, "main");
                let _ = app.emit("navigate", "logs");
            }
            "quit" => app.exit(0),
            _ => {}
        });

    let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-icon.png"))?;
    builder = builder.icon(tray_icon);

    builder.build(app)?;
    Ok(())
}
