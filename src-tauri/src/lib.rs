mod commands;
mod capture;
mod logging;
mod menu;

use logging::LogStore;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(all(target_os = "macos", not(debug_assertions)))]
            app.handle()
                .set_activation_policy(tauri::ActivationPolicy::Accessory)?;

            let data_dir = app.path().app_data_dir()?;
            let store = LogStore::new(data_dir.join("logs"));
            let _ = store.append(
                logging::LogLevel::Info,
                "app",
                "application started",
            );
            for (accelerator, mode) in capture::DEFAULT_SHORTCUTS {
                let result = app.global_shortcut().on_shortcut(
                    accelerator,
                    move |app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            capture::start_background_capture(app.clone(), mode);
                        }
                    },
                );
                if let Err(error) = result {
                    let _ = store.append(
                        logging::LogLevel::Warn,
                        "permission",
                        &format!("global shortcut registration failed: {accelerator}: {error}"),
                    );
                } else {
                    let _ = store.append(
                        logging::LogLevel::Info,
                        "permission",
                        &format!("global shortcut registered: {accelerator}"),
                    );
                }
            }
            app.manage(store);
            menu::setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::capture_screenshot,
            commands::latest_capture,
            commands::read_logs,
            commands::write_diagnostic_log,
            commands::clear_logs,
            commands::open_logs_folder,
            commands::export_diagnostics,
            commands::show_window,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run CorgiBox");
}
