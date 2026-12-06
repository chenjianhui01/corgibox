use crate::clipboard::ClipboardMonitorState;
use crate::logging::{LogLevel, LogStore};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

pub const CLIPBOARD_INTERVAL_NORMAL_MS: u64 = 1_000;
pub const CLIPBOARD_INTERVAL_FREQUENT_MS: u64 = 500;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct ShortcutSettings {
    pub region_capture: String,
    pub region_capture_alt: String,
    pub window_capture: String,
    pub window_capture_alt: String,
    pub fullscreen_capture: String,
    pub long_capture: String,
    pub screenshot_ocr: String,
    pub silent_screenshot_ocr: String,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            region_capture: "F1".to_string(),
            region_capture_alt: "Control+Alt+A".to_string(),
            window_capture: "F2".to_string(),
            window_capture_alt: "Control+Alt+W".to_string(),
            fullscreen_capture: "Control+Alt+F".to_string(),
            long_capture: "Control+Alt+L".to_string(),
            screenshot_ocr: "Control+Alt+O".to_string(),
            silent_screenshot_ocr: "Control+Alt+Shift+O".to_string(),
        }
    }
}

impl ShortcutSettings {
    fn normalize(&self) -> Result<Self, String> {
        let mut normalized = self.clone();
        normalized.region_capture = normalized.region_capture.trim().to_string();
        normalized.region_capture_alt = normalized.region_capture_alt.trim().to_string();
        normalized.window_capture = normalized.window_capture.trim().to_string();
        normalized.window_capture_alt = normalized.window_capture_alt.trim().to_string();
        normalized.fullscreen_capture = normalized.fullscreen_capture.trim().to_string();
        normalized.long_capture = normalized.long_capture.trim().to_string();
        normalized.screenshot_ocr = normalized.screenshot_ocr.trim().to_string();
        normalized.silent_screenshot_ocr = normalized.silent_screenshot_ocr.trim().to_string();
        normalized.validate()?;
        Ok(normalized)
    }

    fn validate(&self) -> Result<(), String> {
        let mut used = HashSet::new();
        for (_action, label, accelerator) in self.bindings() {
            if accelerator.is_empty() {
                continue;
            }
            let parsed = Shortcut::from_str(accelerator)
                .map_err(|_| format!("{label}快捷键“{accelerator}”格式无效，请重新录入"))?;
            if parsed.mods.is_empty() && !is_function_key(parsed.key) {
                return Err(format!(
                    "{label}快捷键需要包含 Control、Alt、Shift 或 Command，或使用 F1-F24"
                ));
            }
            if !used.insert(parsed.id()) {
                return Err(format!(
                    "{label}与其他功能使用了相同的快捷键“{accelerator}”"
                ));
            }
        }
        Ok(())
    }

    fn bindings(&self) -> Vec<(ShortcutAction, &'static str, &str)> {
        vec![
            (
                ShortcutAction::RegionCapture,
                "区域截图",
                &self.region_capture,
            ),
            (
                ShortcutAction::RegionCapture,
                "区域截图备用",
                &self.region_capture_alt,
            ),
            (
                ShortcutAction::WindowCapture,
                "窗口截图",
                &self.window_capture,
            ),
            (
                ShortcutAction::WindowCapture,
                "窗口截图备用",
                &self.window_capture_alt,
            ),
            (
                ShortcutAction::FullscreenCapture,
                "全屏截图",
                &self.fullscreen_capture,
            ),
            (ShortcutAction::LongCapture, "长截图", &self.long_capture),
            (
                ShortcutAction::ScreenshotOcr,
                "截图 OCR",
                &self.screenshot_ocr,
            ),
            (
                ShortcutAction::SilentScreenshotOcr,
                "静默截图 OCR",
                &self.silent_screenshot_ocr,
            ),
        ]
    }
}

fn is_function_key(key: Code) -> bool {
    matches!(
        key,
        Code::F1
            | Code::F2
            | Code::F3
            | Code::F4
            | Code::F5
            | Code::F6
            | Code::F7
            | Code::F8
            | Code::F9
            | Code::F10
            | Code::F11
            | Code::F12
            | Code::F13
            | Code::F14
            | Code::F15
            | Code::F16
            | Code::F17
            | Code::F18
            | Code::F19
            | Code::F20
            | Code::F21
            | Code::F22
            | Code::F23
            | Code::F24
    )
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct AppSettings {
    pub clipboard_interval_ms: u64,
    pub clipboard_paused: bool,
    pub shortcuts: ShortcutSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            clipboard_interval_ms: CLIPBOARD_INTERVAL_NORMAL_MS,
            clipboard_paused: false,
            shortcuts: ShortcutSettings::default(),
        }
    }
}

impl AppSettings {
    fn normalize(&self) -> Result<Self, String> {
        if !matches!(
            self.clipboard_interval_ms,
            CLIPBOARD_INTERVAL_NORMAL_MS | CLIPBOARD_INTERVAL_FREQUENT_MS
        ) {
            return Err("剪贴板监控间隔仅支持 1000 毫秒或 500 毫秒".to_string());
        }
        Ok(Self {
            clipboard_interval_ms: self.clipboard_interval_ms,
            clipboard_paused: self.clipboard_paused,
            shortcuts: self.shortcuts.normalize()?,
        })
    }
}

#[derive(Clone)]
pub struct SettingsStore {
    path: PathBuf,
    settings: Arc<Mutex<AppSettings>>,
}

impl SettingsStore {
    pub fn load(app_data_dir: PathBuf) -> Self {
        let path = app_data_dir.join("settings.json");
        let settings = fs::read_to_string(&path)
            .ok()
            .and_then(|value| serde_json::from_str::<AppSettings>(&value).ok())
            .and_then(|value| value.normalize().ok())
            .unwrap_or_default();
        Self {
            path,
            settings: Arc::new(Mutex::new(settings)),
        }
    }

    pub fn snapshot(&self) -> AppSettings {
        self.settings.lock().unwrap().clone()
    }

    fn commit(&self, settings: AppSettings) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let bytes = serde_json::to_vec_pretty(&settings).map_err(|error| error.to_string())?;
        fs::write(&self.path, bytes).map_err(|error| format!("无法保存设置：{error}"))?;
        *self.settings.lock().unwrap() = settings;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy)]
enum ShortcutAction {
    RegionCapture,
    WindowCapture,
    FullscreenCapture,
    LongCapture,
    ScreenshotOcr,
    SilentScreenshotOcr,
}

pub fn install_shortcuts(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    if let Err(error) = app.global_shortcut().unregister_all() {
        return Err(format!("无法更新全局快捷键：{error}"));
    }
    let mut first_error = None;
    for (action, label, accelerator) in settings.shortcuts.bindings() {
        if let Err(error) = register_shortcut(app, action, label, accelerator) {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

fn replace_shortcuts(
    app: &AppHandle,
    next: &AppSettings,
    previous: &AppSettings,
) -> Result<(), String> {
    if let Err(error) = app.global_shortcut().unregister_all() {
        return Err(format!("无法更新全局快捷键：{error}"));
    }
    match register_shortcuts(app, next) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = app.global_shortcut().unregister_all();
            let _ = register_shortcuts(app, previous);
            Err(error)
        }
    }
}

fn register_shortcuts(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    for (action, label, accelerator) in settings.shortcuts.bindings() {
        register_shortcut(app, action, label, accelerator)?;
    }
    Ok(())
}

fn register_shortcut(
    app: &AppHandle,
    action: ShortcutAction,
    label: &str,
    accelerator: &str,
) -> Result<(), String> {
    if accelerator.is_empty() {
        return Ok(());
    }
    app.global_shortcut()
        .on_shortcut(accelerator, move |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                execute_shortcut(app, action);
            }
        })
        .map_err(|error| format!("{label}快捷键“{accelerator}”注册失败：{error}"))
}

fn execute_shortcut(app: &AppHandle, action: ShortcutAction) {
    match action {
        ShortcutAction::RegionCapture => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Region,
        ),
        ShortcutAction::WindowCapture => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Window,
        ),
        ShortcutAction::FullscreenCapture => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Fullscreen,
        ),
        ShortcutAction::LongCapture => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Long,
        ),
        ShortcutAction::ScreenshotOcr => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Ocr,
        ),
        ShortcutAction::SilentScreenshotOcr => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::SilentOcr,
        ),
    }
}

#[tauri::command]
pub fn get_app_settings(store: State<'_, SettingsStore>) -> AppSettings {
    store.snapshot()
}

#[tauri::command]
pub async fn update_app_settings(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    clipboard: State<'_, ClipboardMonitorState>,
    log: State<'_, LogStore>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let normalized = settings.normalize()?;
    let previous = store.snapshot();
    let store = store.inner().clone();
    let clipboard = clipboard.inner().clone();
    let log = log.inner().clone();
    let register_app = app.clone();
    let next_for_registration = normalized.clone();
    let previous_for_registration = previous.clone();

    tauri::async_runtime::spawn_blocking(move || {
        replace_shortcuts(
            &register_app,
            &next_for_registration,
            &previous_for_registration,
        )
    })
    .await
    .map_err(|error| format!("快捷键更新任务异常：{error}"))??;

    if let Err(error) = store.commit(normalized.clone()) {
        let _ = replace_shortcuts(&app, &previous, &normalized);
        return Err(error);
    }

    clipboard.set_interval_ms(normalized.clipboard_interval_ms);
    clipboard.set_paused(normalized.clipboard_paused);
    let _ = log.append(
        LogLevel::Info,
        "settings",
        &format!(
            "settings updated clipboard_interval_ms={} clipboard_paused={}",
            normalized.clipboard_interval_ms, normalized.clipboard_paused
        ),
    );
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_the_expected_shortcuts_and_interval() {
        let settings = AppSettings::default();
        assert_eq!(settings.clipboard_interval_ms, 1_000);
        assert_eq!(settings.shortcuts.region_capture, "F1");
        assert_eq!(settings.shortcuts.window_capture, "F2");
        assert_eq!(settings.shortcuts.long_capture, "Control+Alt+L");
        assert!(!settings.clipboard_paused);
    }

    #[test]
    fn accepts_supported_clipboard_intervals() {
        for interval in [500, 1_000] {
            let settings = AppSettings {
                clipboard_interval_ms: interval,
                ..Default::default()
            };
            assert!(settings.normalize().is_ok());
        }
    }

    #[test]
    fn rejects_unknown_clipboard_interval() {
        let settings = AppSettings {
            clipboard_interval_ms: 220,
            ..Default::default()
        };
        assert!(settings.normalize().is_err());
    }

    #[test]
    fn rejects_duplicate_shortcuts() {
        let mut settings = AppSettings::default();
        settings.shortcuts.region_capture_alt = "F1".to_string();
        assert!(settings.normalize().is_err());
    }

    #[test]
    fn rejects_unsafe_single_key_shortcuts() {
        let mut settings = AppSettings::default();
        settings.shortcuts.region_capture = "A".to_string();
        assert!(settings.normalize().is_err());
    }

    #[test]
    fn persists_and_reloads_settings() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::load(dir.path().to_path_buf());
        let next = AppSettings {
            clipboard_interval_ms: 500,
            clipboard_paused: true,
            shortcuts: ShortcutSettings {
                region_capture: "Control+Shift+1".to_string(),
                ..Default::default()
            },
        };
        store.commit(next.clone()).unwrap();

        let reloaded = SettingsStore::load(dir.path().to_path_buf());
        assert_eq!(reloaded.snapshot(), next);
        assert!(dir.path().join("settings.json").exists());
    }

    #[test]
    fn loads_legacy_settings_without_quick_panel_or_pause() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("settings.json"),
            r#"{
              "clipboardIntervalMs": 500,
              "shortcuts": {
                "quickPanel": "Control+Alt+Space",
                "regionCapture": "F1",
                "regionCaptureAlt": "Control+Alt+A",
                "windowCapture": "F2",
                "windowCaptureAlt": "Control+Alt+W",
                "fullscreenCapture": "Control+Alt+F",
                "longCapture": "Control+Alt+L",
                "screenshotOcr": "Control+Alt+O",
                "silentScreenshotOcr": "Control+Alt+Shift+O"
              }
            }"#,
        )
        .unwrap();

        let store = SettingsStore::load(dir.path().to_path_buf());
        let loaded = store.snapshot();
        assert_eq!(loaded.clipboard_interval_ms, 500);
        assert!(!loaded.clipboard_paused);
        assert_eq!(loaded.shortcuts.region_capture, "F1");
    }
}
