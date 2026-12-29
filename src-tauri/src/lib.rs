mod capture;
mod clipboard;
mod commands;
mod gif_capture;
mod keep_awake;
mod languages;
mod logging;
mod long_capture;
mod long_export;
mod menu;
mod native_selection;
mod ocr;
#[cfg(target_os = "macos")]
mod pin;
mod settings;
mod source_app;
mod storage;
mod translation;
mod unified_capture_overlay;
mod updates;
mod window_picker;
mod windows;

use logging::LogStore;
use std::time::{Duration, Instant, SystemTime};
use storage::Database;
use tauri::{Emitter, Manager};

const AUTOSTART_ARGUMENT: &str = "--autostart";

use std::sync::atomic::{AtomicBool, Ordering};
static UNSAVED: AtomicBool = AtomicBool::new(false);
static ASKING: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn settings_dirty(window: tauri::WebviewWindow, dirty: bool) {
    if window.label() == "main" {
        UNSAVED.store(dirty, Ordering::Release);
    }
}

fn launched_for_autostart(args: &[String]) -> bool {
    args.iter().any(|argument| argument == AUTOSTART_ARGUMENT)
}

fn schedule_startup_maintenance(
    app: tauri::AppHandle,
    database: Database,
    settings: settings::SettingsStore,
    store: LogStore,
    maintenance: settings::HistoryMaintenanceStore,
    before: SystemTime,
) {
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_secs(2));
        let started = Instant::now();
        unified_capture_overlay::cleanup_stale_previews(&app, before);
        if !matches!(database.retry_pending_deletions(), Ok(0)) {
            let _ = store.append(logging::LogLevel::Warn, "storage", "部分历史文件仍待清理");
        }
        match database.cleanup_startup_files_before(before) {
            Ok(removed) if removed > 0 => {
                let _ = store.append(
                    logging::LogLevel::Info,
                    "storage",
                    &format!("removed {removed} startup orphaned files"),
                );
            }
            Ok(_) => {}
            Err(error) => {
                let _ = store.append(
                    logging::LogLevel::Warn,
                    "storage",
                    &format!("startup file cleanup failed: {error}"),
                );
            }
        }
        let pace = || {
            if unified_capture_overlay::is_capturing(&app)
                || ocr::background_busy()
                || app.state::<translation::TranslationTaskState>().busy()
            {
                return Duration::from_millis(1200);
            }
            match keep_awake::power::battery().ok().and_then(|s| s.level()) {
                Some(0..=20) => Duration::from_millis(900),
                Some(_) => Duration::from_millis(350),
                None => Duration::from_millis(120),
            }
        };
        match database.backfill_when_idle(500, pace) {
            Ok(generated) if generated > 0 => {
                let _ = store.append(
                    logging::LogLevel::Info,
                    "storage",
                    &format!("generated {generated} missing preview images"),
                );
            }
            Ok(_) => {}
            Err(error) => {
                let _ = store.append(
                    logging::LogLevel::Warn,
                    "storage",
                    &format!("preview backfill failed: {error}"),
                );
            }
        }
        settings::schedule_automatic_cleanup(
            database.clone(),
            settings,
            store.clone(),
            maintenance,
        );
        if let Err(error) = database.backfill_words_paced(|| pace() / 24) {
            let _ = store.append(
                logging::LogLevel::Warn,
                "storage",
                &format!("short search index pending: {error}"),
            );
        }
        let _ = store.append(
            logging::LogLevel::Info,
            "storage",
            &format!(
                "startup maintenance completed duration_ms={}",
                started.elapsed().as_millis()
            ),
        );
    });
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let store = app.try_state::<LogStore>();
            if launched_for_autostart(&args) {
                if let Some(store) = store {
                    let _ = store.append(
                        logging::LogLevel::Info,
                        "app",
                        "secondary autostart launch ignored while CorgiBox is running",
                    );
                }
                return;
            }
            if let Some(store) = store {
                let _ = store.append(
                    logging::LogLevel::Info,
                    "app",
                    "secondary launch requested; showing existing main window",
                );
            }
            let _ = windows::show_application_window(app, "main");
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARGUMENT]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            } else if unified_capture_overlay::is_overlay_window_label(window.label())
                && matches!(event, tauri::WindowEvent::Destroyed)
            {
                unified_capture_overlay::cleanup_after_window_destroyed(
                    window.app_handle(),
                    window.label(),
                );
            }
        })
        .setup(|app| {
            let startup_cutoff = SystemTime::now();
            let launch_args = std::env::args().collect::<Vec<_>>();
            let autostart_launch = launched_for_autostart(&launch_args);
            #[cfg(target_os = "macos")]
            app.handle()
                .set_activation_policy(tauri::ActivationPolicy::Accessory)?;

            let data_dir = app.path().app_data_dir()?;
            let store = LogStore::new(data_dir.join("logs"));
            let mut database = Database::open(data_dir.clone())
                .map_err(|error| format!("database initialization failed: {error}"))?;
            let owner = app.handle().clone();
            database.on_delete = Some(std::sync::Arc::new(move |ids| {
                windows::history_deleted(&owner, ids)
            }));
            let settings = settings::SettingsStore::load(data_dir.clone());
            let awake = keep_awake::Service::load(&data_dir);
            let history_maintenance = settings::HistoryMaintenanceStore::load(data_dir);
            let _ = store.append(logging::LogLevel::Info, "app", "application started");
            let current_settings = settings.snapshot();
            settings::start_automatic_cleanup_scheduler(
                settings.clone(),
                database.clone(),
                store.clone(),
                history_maintenance.clone(),
            );
            let maintenance_database = database.clone();
            let maintenance_store = store.clone();
            let maintenance_settings = settings.clone();
            let maintenance_history = history_maintenance.clone();
            if let Err(error) = settings::install_shortcuts(app.handle(), &current_settings) {
                let _ = store.append(logging::LogLevel::Warn, "permission", &error);
            } else {
                let _ = store.append(
                    logging::LogLevel::Info,
                    "permission",
                    "global shortcuts registered from settings",
                );
            }
            let clipboard_state = clipboard::start_monitor(
                app.handle().clone(),
                database.clone(),
                store.clone(),
                &current_settings,
            );
            app.manage(clipboard_state);
            app.manage(windows::PasteTarget::default());
            app.manage(windows::EditorSession::default());
            app.manage(long_export::Exports::default());
            app.manage(windows::CaptureToastSession::default());
            app.manage(windows::OcrResultSession::default());
            app.manage(ocr::OcrService::default());
            app.manage(translation::TranslationService::new()?);
            app.manage(translation::TranslationTaskState::default());
            app.manage(native_selection::NativeSelectionState::default());
            app.manage(gif_capture::State::default());
            gif_capture::cleanup(app.handle());
            app.manage(unified_capture_overlay::UnifiedCaptureOverlayState::default());
            app.manage(unified_capture_overlay::UnifiedCaptureOverlayPaintState::default());
            app.manage(unified_capture_overlay::WarmResources::default());
            app.manage(unified_capture_overlay::ResidentFreezeHelperState::default());
            app.manage(settings);
            windows::refresh_titles(app.handle(), settings::language(app.handle()));
            app.manage(history_maintenance);
            app.manage(database);
            app.manage(store);
            app.manage(awake);
            menu::setup(app.handle())?;
            #[cfg(target_os = "macos")]
            if current_settings.capture_prewarm {
                unified_capture_overlay::prewarm(app.handle().clone());
            }
            if autostart_launch {
                if let Some(store) = app.try_state::<LogStore>() {
                    let _ = store.append(
                        logging::LogLevel::Info,
                        "app",
                        "autostart launch: main window kept hidden",
                    );
                }
            } else if let Err(error) = windows::show_application_window(app.handle(), "main") {
                if let Some(store) = app.try_state::<LogStore>() {
                    let _ = store.append(
                        logging::LogLevel::Warn,
                        "app",
                        &format!("failed to show main window on normal launch: {error}"),
                    );
                }
            }
            schedule_startup_maintenance(
                app.handle().clone(),
                maintenance_database,
                maintenance_settings,
                maintenance_store,
                maintenance_history,
                startup_cutoff,
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            windows::paste_previous,
            ocr::clipboard_ocr,
            translation::clipboard_translate,
            commands::copy_merged_text,
            commands::app_info,
            updates::check_for_updates,
            updates::open_about_link,
            updates::open_license_notices,
            settings::runtime_diagnostics,
            commands::request_screen_capture_permission,
            commands::open_screen_capture_settings,
            commands::read_logs,
            commands::read_log_page,
            commands::release_log_query,
            commands::write_diagnostic_log,
            commands::activity_sources,
            commands::list_activities,
            commands::list_activity_page,
            commands::toggle_activity_favorite,
            commands::toggle_activity_pinned,
            commands::retry_pending_deletions,
            commands::delete_activity,
            storage::selection::export_records,
            storage::selection::favorite_records,
            storage::selection::merge_preview,
            settings_dirty,
            commands::delete_activities,
            commands::get_storage_summary,
            commands::optimize_storage,
            commands::repair_clipboard_history,
            commands::preview_history_cleanup,
            commands::cleanup_history_before,
            commands::cleanup_storage_orphans,
            commands::open_data_folder,
            commands::copy_activity,
            commands::copy_clipboard_selection,
            commands::get_clipboard_preview,
            commands::get_capture_image,
            commands::get_capture_annotations,
            commands::store_editor_snapshot,
            long_export::begin_long_export,
            long_export::append_long_export,
            long_export::finish_long_export,
            long_export::abort_long_export,
            commands::save_capture_annotations,
            commands::flatten_redaction,
            commands::copy_capture_file,
            commands::save_capture_copy_from_file,
            commands::open_capture_editor,
            gif_capture::gif_session,
            gif_capture::gif_chunk,
            gif_capture::gif_file_action,
            gif_capture::copy_gif,
            commands::get_editor_session,
            windows::get_capture_toast,
            commands::pin_capture,
            #[cfg(target_os = "macos")]
            pin::load_pin_image,
            #[cfg(target_os = "macos")]
            pin::pin_viewport,
            #[cfg(target_os = "macos")]
            pin::pin_notice,
            commands::clear_logs,
            commands::open_logs_folder,
            commands::export_diagnostics,
            commands::show_window,
            native_selection::start_unified_capture,
            unified_capture_overlay::get_unified_capture_overlay,
            unified_capture_overlay::prepare_overlay_image,
            unified_capture_overlay::notify_unified_capture_overlay_painted,
            unified_capture_overlay::overlay_pointer,
            unified_capture_overlay::sample_overlay_pixels,
            unified_capture_overlay::copy_overlay_color,
            unified_capture_overlay::get_unified_window_candidates,
            unified_capture_overlay::claim_unified_capture_overlay,
            unified_capture_overlay::release_unified_capture_overlay,
            unified_capture_overlay::complete_unified_capture_selection,
            unified_capture_overlay::start_unified_long_capture,
            unified_capture_overlay::complete_unified_annotated_capture,
            unified_capture_overlay::close_unified_capture_overlay,
            ocr::ocr_recognize_capture,
            ocr::ocr_get_session,
            ocr::ocr_update_text,
            ocr::ocr_copy_text,
            ocr::start_screenshot_ocr,
            translation::translation_get_config,
            translation::translation_update_config,
            translation::translation_translate_document,
            translation::translation_cancel,
            translation::translation_test_connection,
            translation::translation_clear_cache,
            translation::translation_copy_text,
            clipboard::reconnect_clipboard,
            settings::monitor_status,
            settings::pause_for,
            settings::toggle_clipboard_monitor,
            keep_awake::awake_action,
            keep_awake::awake_status,
            settings::ui_language,
            settings::get_app_settings,
            settings::update_app_settings,
            settings::get_history_maintenance_status,
            settings::get_autostart_enabled,
            settings::set_autostart_enabled,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build CorgiBox")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if UNSAVED.load(Ordering::Acquire) {
                    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
                    api.prevent_exit();
                    if !ASKING.swap(true, Ordering::AcqRel) {
                        let owner = app_handle.clone();
                        let lang = settings::language(&owner);
                        app_handle
                            .dialog()
                            .message(lang.pick(
                                "设置中有未保存的修改，确定放弃并退出？",
                                "Discard unsaved settings and quit?",
                            ))
                            .buttons(MessageDialogButtons::OkCancelCustom(
                                lang.pick("放弃并退出", "Discard and quit").into(),
                                lang.pick("取消", "Cancel").into(),
                            ))
                            .show(move |ok| {
                                ASKING.store(false, Ordering::Release);
                                if ok {
                                    UNSAVED.store(false, Ordering::Release);
                                    owner.exit(0);
                                } else {
                                    let _ = windows::show_application_window(&owner, "main");
                                    let _ = owner.emit_to("main", "review-settings", ());
                                }
                            });
                    }
                    return;
                }
            }
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                if let Some(service) = app_handle.try_state::<ocr::OcrService>() {
                    service.shutdown();
                }
                keep_awake::shutdown(app_handle);
                unified_capture_overlay::cleanup_on_exit(app_handle);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{launched_for_autostart, AUTOSTART_ARGUMENT};

    #[test]
    fn detects_silent_autostart_argument() {
        assert!(launched_for_autostart(&[
            "/Applications/CorgiBox.app/Contents/MacOS/corgibox".to_string(),
            AUTOSTART_ARGUMENT.to_string(),
        ]));
    }

    #[test]
    fn normal_launch_shows_main_window() {
        assert!(!launched_for_autostart(&[
            "/Applications/CorgiBox.app/Contents/MacOS/corgibox".to_string(),
        ]));
    }
}
