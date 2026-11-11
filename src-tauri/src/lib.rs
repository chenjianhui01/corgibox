mod capture;
mod clipboard;
mod commands;
mod logging;
mod menu;
mod ocr;
mod source_app;
mod storage;
mod window_picker;
mod windows;

use logging::LogStore;
use storage::Database;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(all(target_os = "macos", not(debug_assertions)))]
            app.handle()
                .set_activation_policy(tauri::ActivationPolicy::Accessory)?;

            let data_dir = app.path().app_data_dir()?;
            let store = LogStore::new(data_dir.join("logs"));
            let database = Database::open(data_dir.clone())
                .map_err(|error| format!("database initialization failed: {error}"))?;
            let _ = store.append(logging::LogLevel::Info, "app", "application started");
            for (accelerator, mode) in capture::DEFAULT_SHORTCUTS {
                let result =
                    app.global_shortcut()
                        .on_shortcut(accelerator, move |app, _shortcut, event| {
                            if event.state == ShortcutState::Pressed {
                                capture::start_background_capture(app.clone(), mode);
                            }
                        });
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
            for (accelerator, silent) in ocr::OCR_SHORTCUTS {
                let result =
                    app.global_shortcut()
                        .on_shortcut(accelerator, move |app, _shortcut, event| {
                            if event.state == ShortcutState::Pressed {
                                ocr::start_background_screenshot_ocr(app.clone(), silent);
                            }
                        });
                if let Err(error) = result {
                    let _ = store.append(
                        logging::LogLevel::Warn,
                        "permission",
                        &format!("OCR shortcut registration failed: {accelerator}: {error}"),
                    );
                } else {
                    let _ = store.append(
                        logging::LogLevel::Info,
                        "permission",
                        &format!("OCR shortcut registered: {accelerator}"),
                    );
                }
            }
            let clipboard_state =
                clipboard::start_monitor(app.handle().clone(), database.clone(), store.clone());
            app.manage(clipboard_state);
            app.manage(windows::EditorSession::default());
            app.manage(windows::OcrResultSession::default());
            app.manage(window_picker::WindowPickerSession::default());
            app.manage(ocr::OcrService::default());
            app.manage(database);
            app.manage(store);
            menu::setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::capture_screenshot,
            commands::request_screen_capture_permission,
            commands::open_screen_capture_settings,
            commands::latest_capture,
            commands::read_logs,
            commands::write_diagnostic_log,
            commands::list_activities,
            commands::toggle_activity_favorite,
            commands::toggle_activity_pinned,
            commands::delete_activity,
            commands::copy_activity,
            commands::get_capture_image,
            commands::save_capture_annotation,
            commands::copy_capture_data,
            commands::save_capture_copy,
            commands::open_capture_editor,
            commands::get_editor_session,
            commands::pin_capture,
            commands::pin_capture_snapshot,
            commands::set_clipboard_paused,
            commands::clear_logs,
            commands::open_logs_folder,
            commands::export_diagnostics,
            commands::show_window,
            commands::open_window_picker,
            commands::get_window_picker_session,
            commands::capture_selected_window,
            commands::cancel_window_picker,
            ocr::ocr_recognize_capture,
            ocr::ocr_get_session,
            ocr::ocr_update_text,
            ocr::ocr_copy_text,
            ocr::start_screenshot_ocr,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run CorgiBox");
}
