use crate::clipboard::ClipboardMonitorState;
use crate::logging::{LogLevel, LogStore};
use crate::storage::Database;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

pub const CLIPBOARD_INTERVAL_NORMAL_MS: u64 = 1_000;
pub const CLIPBOARD_INTERVAL_FREQUENT_MS: u64 = 500;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct ShortcutSettings {
    pub keep_awake: String,
    pub quick_panel: String,
    pub region_capture: String,
    pub window_capture: String,
    pub window_capture_alt: String,
    pub fullscreen_capture: String,
    pub long_capture: String,
    pub gif_capture: String,
    pub screenshot_ocr: String,
    pub silent_screenshot_ocr: String,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            keep_awake: String::new(),
            quick_panel: "Control+Alt+Space".into(),
            region_capture: "F1".to_string(),
            window_capture: String::new(),
            window_capture_alt: String::new(),
            fullscreen_capture: "Control+Alt+F".to_string(),
            long_capture: "Control+Alt+L".to_string(),
            gif_capture: "Control+Alt+G".into(),
            screenshot_ocr: "Control+Alt+O".to_string(),
            silent_screenshot_ocr: "Control+Alt+Shift+O".to_string(),
        }
    }
}

impl ShortcutSettings {
    fn normalize(&self) -> Result<Self, String> {
        let mut normalized = self.clone();
        normalized.keep_awake = normalized.keep_awake.trim().to_string();
        normalized.quick_panel = normalized.quick_panel.trim().to_string();
        normalized.region_capture = normalized.region_capture.trim().to_string();
        normalized.window_capture = normalized.window_capture.trim().to_string();
        normalized.window_capture_alt = normalized.window_capture_alt.trim().to_string();
        // 旧版默认键不再占用，全局自定义键仍可在设置中修改或清除。
        if normalized.window_capture == "F2" {
            normalized.window_capture.clear();
        }
        if normalized.window_capture_alt == "Control+Alt+W" {
            normalized.window_capture_alt.clear();
        }
        normalized.fullscreen_capture = normalized.fullscreen_capture.trim().to_string();
        normalized.gif_capture = normalized.gif_capture.trim().to_string();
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
            (ShortcutAction::KeepAwake, "保持唤醒", &self.keep_awake),
            (ShortcutAction::RegionCapture, "截图", &self.region_capture),
            (
                ShortcutAction::RegionCapture,
                "截图旧快捷键",
                &self.window_capture,
            ),
            (
                ShortcutAction::RegionCapture,
                "截图旧备用键",
                &self.window_capture_alt,
            ),
            (
                ShortcutAction::FullscreenCapture,
                "全屏截图",
                &self.fullscreen_capture,
            ),
            (ShortcutAction::GifCapture, "GIF 录制", &self.gif_capture),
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
            (
                ShortcutAction::QuickPanel,
                "剪贴板快速面板",
                &self.quick_panel,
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

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum UiLanguage {
    #[default]
    #[serde(rename = "zh-CN")]
    Chinese,
    #[serde(rename = "system")]
    System,
    #[serde(rename = "en")]
    English,
}

impl UiLanguage {
    pub fn resolved(self) -> Self {
        if self != Self::System {
            return self;
        }
        #[cfg(target_os = "macos")]
        if objc2_foundation::NSLocale::preferredLanguages()
            .firstObject()
            .is_some_and(|l| l.to_string().starts_with("zh"))
        {
            return Self::Chinese;
        }
        Self::English
    }
    pub fn pick<'a>(self, zh: &'a str, en: &'a str) -> &'a str {
        match self.resolved() {
            Self::Chinese | Self::System => zh,
            Self::English => en,
        }
    }
}

pub fn language(app: &AppHandle) -> UiLanguage {
    app.state::<SettingsStore>()
        .snapshot()
        .ui_language
        .resolved()
}

#[tauri::command]
pub fn ui_language(app: AppHandle) -> UiLanguage {
    language(&app)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct AppSettings {
    pub gif: crate::gif_capture::Options,
    pub keep_awake: crate::keep_awake::Preferences,
    pub ui_language: UiLanguage,
    pub tray_click: TrayClick,
    pub tray_hidden_items: Vec<String>,
    pub clipboard_interval_ms: u64,
    pub capture_prewarm: bool,
    pub capture_copy: bool,
    pub ocr_copy: bool,
    pub record_ocr_copies: bool,
    pub window_snap: bool,
    pub monitor_text: bool,
    pub monitor_images: bool,
    pub clipboard_pause_until: Option<i64>,
    pub require_known_source: bool,
    pub filter_codes: bool,
    pub clipboard_paused: bool,
    pub clipboard_excluded_apps: Vec<String>,
    pub history_auto_cleanup_days: u64,
    pub history_storage_warning_bytes: u64,
    pub history_preserve_favorites: bool,
    pub history_preserve_pinned: bool,
    pub shortcuts: ShortcutSettings,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TrayClick {
    #[default]
    Main,
    Capture,
    QuickPanel,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            keep_awake: Default::default(),
            ui_language: UiLanguage::default(),
            tray_click: TrayClick::Main,
            tray_hidden_items: Vec::new(),
            clipboard_interval_ms: CLIPBOARD_INTERVAL_NORMAL_MS,
            capture_prewarm: true,
            gif: Default::default(),
            capture_copy: true,
            ocr_copy: true,
            record_ocr_copies: false,
            window_snap: true,
            monitor_text: true,
            monitor_images: true,
            clipboard_pause_until: None,
            require_known_source: false,
            filter_codes: false,
            clipboard_paused: false,
            clipboard_excluded_apps: Vec::new(),
            history_auto_cleanup_days: 0,
            history_storage_warning_bytes: 2 * 1024 * 1024 * 1024,
            history_preserve_favorites: true,
            history_preserve_pinned: true,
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
        if !matches!(self.history_auto_cleanup_days, 0 | 30 | 90 | 180 | 365) {
            return Err("自动清理历史仅支持关闭、30、90、180 或 365 天".to_string());
        }
        if !matches!(
            self.history_storage_warning_bytes,
            0 | 1_073_741_824 | 2_147_483_648 | 5_368_709_120
        ) {
            return Err("存储预警上限仅支持关闭、1GB、2GB 或 5GB".to_string());
        }
        Ok(Self {
            keep_awake: self.keep_awake.validated()?,
            ui_language: self.ui_language,
            tray_click: self.tray_click,
            tray_hidden_items: self.tray_hidden_items.clone(),
            clipboard_interval_ms: self.clipboard_interval_ms,
            capture_prewarm: self.capture_prewarm,
            gif: self.gif.validated()?,
            capture_copy: self.capture_copy,
            ocr_copy: self.ocr_copy,
            record_ocr_copies: self.record_ocr_copies,
            window_snap: self.window_snap,
            monitor_text: self.monitor_text,
            monitor_images: self.monitor_images,
            clipboard_pause_until: self.clipboard_pause_until,
            require_known_source: self.require_known_source,
            filter_codes: self.filter_codes,
            clipboard_paused: self.clipboard_paused,
            clipboard_excluded_apps: {
                let mut seen = std::collections::HashSet::new();
                self.clipboard_excluded_apps
                    .iter()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty() && seen.insert(s.to_lowercase()))
                    .map(str::to_owned)
                    .collect()
            },
            history_auto_cleanup_days: self.history_auto_cleanup_days,
            history_storage_warning_bytes: self.history_storage_warning_bytes,
            history_preserve_favorites: self.history_preserve_favorites,
            history_preserve_pinned: self.history_preserve_pinned,
            shortcuts: self.shortcuts.normalize()?,
        })
    }
}

#[derive(Clone)]
pub struct SettingsStore {
    changes: Arc<tauri::async_runtime::Mutex<()>>,
    cleanup_deferred: Arc<std::sync::atomic::AtomicBool>,
    pub recovered: bool,
    path: PathBuf,
    settings: Arc<Mutex<AppSettings>>,
}

impl SettingsStore {
    pub fn load(app_data_dir: PathBuf) -> Self {
        let path = app_data_dir.join("settings.json");
        let backup = path.with_extension("backup.json");
        let mut recovered = false;
        let mut settings = Self::read(&path).unwrap_or_else(|| {
            if !matches!(path.try_exists(), Ok(false)) || !matches!(backup.try_exists(), Ok(false))
            {
                recovered = true;
                let base = Self::read(&backup).unwrap_or_default();
                // 仅在 JSON 仍可解析时保留有效的单项修改。损坏字段沿用已验证的备份。
                if let Some(serde_json::Value::Object(fields)) = fs::read(&path)
                    .ok()
                    .and_then(|raw| serde_json::from_slice(&raw).ok())
                {
                    let mut merged = serde_json::to_value(&base).unwrap();
                    for (key, value) in fields {
                        if merged.get(&key).is_none() {
                            continue;
                        }
                        let mut attempt = merged.clone();
                        attempt[&key] = value;
                        if serde_json::from_value::<AppSettings>(attempt.clone())
                            .is_ok_and(|s| s.normalize().is_ok())
                        {
                            merged = attempt;
                        }
                    }
                    return serde_json::from_value::<AppSettings>(merged)
                        .ok()
                        .and_then(|s| s.normalize().ok())
                        .unwrap_or(base);
                }
                return base;
            }
            AppSettings::default()
        });
        if recovered {
            settings.clipboard_paused = true;
            settings.clipboard_pause_until = None;
            settings.history_auto_cleanup_days = 0;
        }
        Self {
            recovered,
            path,
            changes: Default::default(),
            cleanup_deferred: Default::default(),
            settings: Arc::new(Mutex::new(settings)),
        }
    }

    fn read(path: &std::path::Path) -> Option<AppSettings> {
        fs::read_to_string(path).ok().and_then(|bytes| {
            let json: serde_json::Value = serde_json::from_str(&bytes).ok()?;
            let legacy = json.get("keepAwake").is_none();
            let new_key = json.pointer("/shortcuts/gifCapture").is_none();
            let new_menu = json.get("gif").is_none();
            let mut value: AppSettings = serde_json::from_value(json).ok()?;
            // 老版本“全部隐藏”仍保持全部隐藏。
            if legacy && crate::menu::all_legacy_hidden(&value) {
                value.tray_hidden_items.push("awake".into());
            }
            if new_menu && crate::menu::all_legacy_hidden(&value) {
                value.tray_hidden_items.push("gif".into());
            }
            // 新增默认键与老用户的自定义键冲突时优先保留原配置。
            if new_key && value.shortcuts.normalize().is_err() {
                let mut old = value.shortcuts.clone();
                old.gif_capture.clear();
                if old.normalize().is_ok() {
                    value.shortcuts = old
                }
            }
            if value.shortcuts.normalize().is_err() {
                value.shortcuts.quick_panel.clear();
            }
            value.normalize().ok()
        })
    }
    fn atomic_write(path: &std::path::Path, value: &AppSettings) -> Result<(), String> {
        let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("设置目录无效")?)
            .map_err(|e| e.to_string())?;
        serde_json::to_writer_pretty(&mut file, value).map_err(|e| e.to_string())?;
        file.as_file().sync_all().map_err(|e| e.to_string())?;
        file.persist(path)
            .map_err(|e| format!("无法保存设置：{e}"))?;
        Ok(())
    }
    pub fn snapshot(&self) -> AppSettings {
        self.settings.lock().unwrap().clone()
    }

    fn apply(
        &self,
        app: &AppHandle,
        previous: &AppSettings,
        next: AppSettings,
    ) -> Result<(), String> {
        let menu_changed = previous.ui_language != next.ui_language
            || previous.tray_hidden_items != next.tray_hidden_items
            || previous.keep_awake != next.keep_awake
            || previous.shortcuts != next.shortcuts
            || previous.clipboard_paused != next.clipboard_paused
            || previous.monitor_images != next.monitor_images
            || previous.monitor_text != next.monitor_text;
        if menu_changed {
            crate::menu::refresh(app, &next)?;
        }
        if let Err(error) = self.commit(next) {
            if menu_changed {
                crate::menu::refresh(app, previous)
                    .map_err(|restore| format!("{error}，恢复菜单失败：{restore}"))?;
            }
            return Err(error);
        }
        Ok(())
    }

    fn commit(&self, settings: AppSettings) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let backup = self.path.with_extension("backup.json");
        if let Some(previous) = Self::read(&self.path) {
            Self::atomic_write(&backup, &previous)?;
        } else if !backup.exists() {
            Self::atomic_write(&backup, &settings)?;
        }
        Self::atomic_write(&self.path, &settings)?;
        let mut previous = self.settings.lock().unwrap();
        // 新策略必须经过下一次启动才生效。当前进程中已排队的旧策略一并取消。
        if previous.history_auto_cleanup_days != settings.history_auto_cleanup_days
            || previous.history_preserve_favorites != settings.history_preserve_favorites
            || previous.history_preserve_pinned != settings.history_preserve_pinned
        {
            self.cleanup_deferred
                .store(true, std::sync::atomic::Ordering::Release);
        }
        *previous = settings;
        Ok(())
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMaintenanceStatus {
    pub last_run_at: Option<String>,
    pub success: Option<bool>,
    pub deleted_activities: usize,
    pub released_bytes: u64,
    pub cutoff: Option<String>,
    pub message: Option<String>,
}

#[derive(Clone)]
pub struct HistoryMaintenanceStore {
    path: PathBuf,
    status: Arc<Mutex<HistoryMaintenanceStatus>>,
}

impl HistoryMaintenanceStore {
    pub fn load(app_data_dir: PathBuf) -> Self {
        let path = app_data_dir.join("history-maintenance.json");
        let status = fs::read_to_string(&path)
            .ok()
            .and_then(|value| serde_json::from_str::<HistoryMaintenanceStatus>(&value).ok())
            .unwrap_or_default();
        Self {
            path,
            status: Arc::new(Mutex::new(status)),
        }
    }

    pub fn snapshot(&self) -> HistoryMaintenanceStatus {
        self.status.lock().unwrap().clone()
    }

    fn record(&self, status: HistoryMaintenanceStatus) {
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(bytes) = serde_json::to_vec_pretty(&status) {
            let _ = fs::write(&self.path, bytes);
        }
        *self.status.lock().unwrap() = status;
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum ShortcutAction {
    KeepAwake,
    QuickPanel,
    RegionCapture,
    FullscreenCapture,
    LongCapture,
    GifCapture,
    ScreenshotOcr,
    SilentScreenshotOcr,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutDiagnostic {
    label: String,
    accelerator: String,
    registered: bool,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeDiagnostics {
    accessibility: bool,
    screen_recording: bool,
    translation_configured: Option<bool>,
    shortcuts: Vec<ShortcutDiagnostic>,
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    pub(crate) fn AXIsProcessTrusted() -> u8;
}

#[tauri::command]
pub async fn runtime_diagnostics(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    retry: bool,
) -> Result<RuntimeDiagnostics, String> {
    let _change = store.changes.lock().await;
    let saved = store.snapshot();
    tauri::async_runtime::spawn_blocking(move || {
        let mut shortcuts = Vec::new();
        for (action, label, accelerator) in saved.shortcuts.bindings() {
            if accelerator.is_empty() {
                continue;
            }
            let error = if retry && !app.global_shortcut().is_registered(accelerator) {
                register_shortcut(&app, action, label, accelerator).err()
            } else {
                None
            };
            shortcuts.push(ShortcutDiagnostic {
                label: label.into(),
                accelerator: accelerator.into(),
                registered: app.global_shortcut().is_registered(accelerator),
                error,
            });
        }
        RuntimeDiagnostics {
            translation_configured: app
                .state::<crate::storage::Database>()
                .get_translation_model_config()
                .ok()
                .map(|v| {
                    !v.api_key.is_empty()
                        && !v.base_url.trim().is_empty()
                        && !v.model.trim().is_empty()
                }),
            // 仅查询当前应用的权限，不弹出授权对话框。
            accessibility: unsafe { AXIsProcessTrusted() != 0 },
            screen_recording: core_graphics::access::ScreenCaptureAccess.preflight(),
            shortcuts,
        }
    })
    .await
    .map_err(|e| format!("诊断失败：{e}"))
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

pub(crate) fn execute_shortcut(app: &AppHandle, action: ShortcutAction) {
    match action {
        ShortcutAction::KeepAwake => {
            crate::keep_awake::trigger(app, crate::keep_awake::Action::Toggle)
        }
        ShortcutAction::QuickPanel => crate::windows::toggle_quick_panel(app),
        ShortcutAction::RegionCapture => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Region,
        ),
        ShortcutAction::FullscreenCapture => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Fullscreen,
        ),
        ShortcutAction::GifCapture => crate::unified_capture_overlay::start_background(
            app.clone(),
            crate::unified_capture_overlay::UnifiedCaptureIntent::Gif,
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
pub fn monitor_status(app: AppHandle) -> serde_json::Value {
    let store = app.state::<SettingsStore>();
    serde_json::json!({"health":app.state::<ClipboardMonitorState>().health(),"recovered":store.recovered,"until":store.snapshot().clipboard_pause_until})
}

#[tauri::command]
pub async fn pause_for(app: AppHandle, minutes: u32) -> Result<(), String> {
    if !matches!(minutes, 5 | 15 | 30) {
        return Err("不支持的暂停时间".into());
    }
    let store = app.state::<SettingsStore>();
    let _change = store.changes.lock().await;
    let previous = store.snapshot();
    if previous.clipboard_paused && previous.clipboard_pause_until.is_none() {
        return Err("已手动暂停监听，请先手动恢复".into());
    }
    if !previous.monitor_images && !previous.monitor_text {
        return Err("未启用监听".into());
    }
    let mut settings = previous.clone();
    let until = chrono::Utc::now().timestamp() + i64::from(minutes) * 60;
    settings.clipboard_paused = true;
    settings.clipboard_pause_until = Some(until);
    store.apply(&app, &previous, settings)?;
    app.state::<ClipboardMonitorState>()
        .set_paused(true, Some(until));
    let _ = app.emit("clipboard-paused", true);
    Ok(())
}

pub async fn resume_if_due(app: &AppHandle, until: i64) -> Result<(), String> {
    let store = app.try_state::<SettingsStore>().ok_or("starting")?;
    let _change = store.changes.lock().await;
    let previous = store.snapshot();
    if previous.clipboard_pause_until != Some(until)
        || !previous.clipboard_paused
        || chrono::Utc::now().timestamp() < until
    {
        return Ok(());
    }
    let mut settings = previous.clone();
    settings.clipboard_paused = false;
    settings.clipboard_pause_until = None;
    store.apply(app, &previous, settings)?;
    app.state::<ClipboardMonitorState>().set_paused(false, None);
    let _ = app.emit("clipboard-paused", false);
    Ok(())
}

#[tauri::command]
pub async fn toggle_clipboard_monitor(app: AppHandle) -> Result<bool, String> {
    let store = app.state::<SettingsStore>();
    let _change = store.changes.lock().await;
    let previous = store.snapshot();
    let paused = !previous.clipboard_paused;
    let mut settings = previous.clone();
    settings.clipboard_paused = paused;
    settings.clipboard_pause_until = None;
    store.apply(&app, &previous, settings)?;
    app.state::<ClipboardMonitorState>()
        .set_paused(paused, None);
    let _ = app.emit("clipboard-paused", paused);
    Ok(paused)
}

#[tauri::command]
pub async fn update_app_settings(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    clipboard: State<'_, ClipboardMonitorState>,
    log: State<'_, LogStore>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let _change = store.changes.lock().await;
    let previous = store.snapshot();
    let mut normalized = settings.normalize()?;
    // 监听状态由独立的即时操作维护，不能被尚未保存的表单覆盖。
    normalized.clipboard_paused = previous.clipboard_paused;
    normalized.clipboard_pause_until = previous.clipboard_pause_until;
    let shortcuts_changed = normalized.shortcuts != previous.shortcuts;
    let store = store.inner().clone();
    let clipboard = clipboard.inner().clone();
    let log = log.inner().clone();
    if shortcuts_changed {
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
    }
    if let Err(error) = store.apply(&app, &previous, normalized.clone()) {
        if shortcuts_changed {
            let _ = replace_shortcuts(&app, &previous, &normalized);
        }
        return Err(error);
    }

    if previous.ui_language != normalized.ui_language {
        let _ = app.emit("ui-language-changed", normalized.ui_language.resolved());
        crate::windows::refresh_titles(&app, normalized.ui_language.resolved());
    }
    if previous.keep_awake != normalized.keep_awake {
        let main = app.clone();
        let mode_changed = previous.keep_awake.mode != normalized.keep_awake.mode;
        app.run_on_main_thread(move || crate::keep_awake::preferences_changed(&main, mode_changed))
            .map_err(|e| format!("设置已保存，当前唤醒会话未能同步：{e}"))?;
    }
    if previous.capture_prewarm != normalized.capture_prewarm {
        if normalized.capture_prewarm {
            crate::unified_capture_overlay::prewarm(app.clone())
        } else {
            crate::unified_capture_overlay::note_activity(&app)
        }
    }
    clipboard.set_interval_ms(normalized.clipboard_interval_ms);
    if normalized.clipboard_excluded_apps != previous.clipboard_excluded_apps
        || normalized.filter_codes != previous.filter_codes
        || normalized.require_known_source != previous.require_known_source
        || normalized.monitor_text != previous.monitor_text
        || normalized.monitor_images != previous.monitor_images
    {
        clipboard.set_filters(&normalized);
        let _ = app.emit("monitor-health", clipboard.health());
    }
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

fn active_cleanup(store: &SettingsStore) -> Option<AppSettings> {
    let settings = store.snapshot();
    (settings.history_auto_cleanup_days > 0
        && !store
            .cleanup_deferred
            .load(std::sync::atomic::Ordering::Acquire))
    .then_some(settings)
}

pub fn schedule_automatic_cleanup(
    database: Database,
    store: SettingsStore,
    log: LogStore,
    maintenance: HistoryMaintenanceStore,
) {
    tauri::async_runtime::spawn(async move {
        let _guard = store.changes.lock().await;
        let Some(settings) = active_cleanup(&store) else {
            return;
        };
        let result = tauri::async_runtime::spawn_blocking(move || {
            database.cleanup_history_before(
                settings.history_auto_cleanup_days as u32,
                settings.history_preserve_favorites,
                settings.history_preserve_pinned,
            )
        })
        .await;
        let run_at = chrono::Utc::now().to_rfc3339();
        match result {
            Ok(Ok(result)) => {
                maintenance.record(HistoryMaintenanceStatus {
                    last_run_at: Some(run_at),
                    success: Some(true),
                    deleted_activities: result.deleted_activities,
                    released_bytes: result.released_bytes,
                    cutoff: Some(result.cutoff.clone()),
                    message: None,
                });
                if result.deleted_activities > 0 {
                    let _ = log.append(
                        LogLevel::Info,
                        "storage",
                        &format!(
                            "automatic history cleanup deleted={} released_bytes={} cutoff={}",
                            result.deleted_activities, result.released_bytes, result.cutoff
                        ),
                    );
                }
            }
            Ok(Err(error)) => {
                maintenance.record(HistoryMaintenanceStatus {
                    last_run_at: Some(run_at),
                    success: Some(false),
                    message: Some(error.clone()),
                    ..Default::default()
                });
                let _ = log.append(
                    LogLevel::Warn,
                    "storage",
                    &format!("automatic history cleanup failed: {error}"),
                );
            }
            Err(error) => {
                let message = error.to_string();
                maintenance.record(HistoryMaintenanceStatus {
                    last_run_at: Some(run_at),
                    success: Some(false),
                    message: Some(message.clone()),
                    ..Default::default()
                });
                let _ = log.append(
                    LogLevel::Warn,
                    "storage",
                    &format!("automatic history cleanup task failed: {message}"),
                );
            }
        }
    });
}

pub fn start_automatic_cleanup_scheduler(
    settings: SettingsStore,
    database: Database,
    log: LogStore,
    maintenance: HistoryMaintenanceStore,
) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(24 * 60 * 60));
        schedule_automatic_cleanup(
            database.clone(),
            settings.clone(),
            log.clone(),
            maintenance.clone(),
        );
    });
}

#[tauri::command]
pub fn get_history_maintenance_status(
    maintenance: State<'_, HistoryMaintenanceStore>,
) -> HistoryMaintenanceStatus {
    maintenance.snapshot()
}

#[tauri::command]
pub fn get_autostart_enabled(app: AppHandle) -> Result<bool, String> {
    app.autolaunch()
        .is_enabled()
        .map_err(|error| format!("读取开机自启状态失败：{error}"))
}

#[tauri::command]
pub fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    if enabled {
        manager
            .enable()
            .map_err(|error| format!("开启开机自启失败：{error}"))?;
    } else {
        manager
            .disable()
            .map_err(|error| format!("关闭开机自启失败：{error}"))?;
    }
    manager
        .is_enabled()
        .map_err(|error| format!("更新后读取开机自启状态失败：{error}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn invalid_interval_preserves_exclusions_and_language() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("settings.json"),
            r#"{"uiLanguage":"en","clipboardIntervalMs":3,"clipboardExcludedApps":["Demo"]}"#,
        )
        .unwrap();
        let restored = SettingsStore::load(dir.path().into()).snapshot();
        assert!(restored.clipboard_paused);
        assert_eq!(restored.ui_language, UiLanguage::English);
        assert_eq!(restored.clipboard_excluded_apps, ["Demo"]);
    }
    #[test]
    fn damaged_settings_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::load(dir.path().into());
        assert!(!store.recovered);
        let mut prefs = store.snapshot();
        prefs.clipboard_excluded_apps.push("Private".into());
        prefs.history_auto_cleanup_days = 30;
        store.commit(prefs).unwrap();
        fs::write(&store.path, "{").unwrap();
        let restored = SettingsStore::load(dir.path().into());
        assert!(restored.recovered && restored.snapshot().clipboard_paused);
        assert_eq!(restored.snapshot().history_auto_cleanup_days, 0);
        assert_eq!(restored.snapshot().clipboard_excluded_apps, ["Private"]);
        fs::remove_file(store.path.with_extension("backup.json")).unwrap();
        assert!(
            SettingsStore::load(dir.path().into())
                .snapshot()
                .clipboard_paused
        );
    }
    #[test]
    fn language_defaults_and_round_trips() {
        let mut settings: AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.ui_language, UiLanguage::Chinese);
        settings.ui_language = UiLanguage::English;
        let value = serde_json::to_value(settings.normalize().unwrap()).unwrap();
        assert_eq!(value["uiLanguage"], "en");
        assert_eq!(
            serde_json::from_value::<AppSettings>(value)
                .unwrap()
                .ui_language,
            UiLanguage::English
        );
    }

    #[test]
    fn changed_cleanup_policy_waits_for_restart() {
        let dir = tempfile::tempdir().unwrap();
        let load = || SettingsStore::load(dir.path().to_owned());
        let store = load();
        let mut prefs = store.snapshot();
        prefs.history_auto_cleanup_days = 30;
        store.commit(prefs.clone()).unwrap();
        assert!(active_cleanup(&store).is_none());
        let store = load();
        assert_eq!(
            active_cleanup(&store).unwrap().history_auto_cleanup_days,
            30
        );
        prefs.capture_copy = !prefs.capture_copy;
        store.commit(prefs.clone()).unwrap();
        assert!(active_cleanup(&store).is_some());
        prefs.history_preserve_pinned = false;
        store.commit(prefs.clone()).unwrap();
        assert!(active_cleanup(&store).is_none());
        let store = load();
        prefs.history_auto_cleanup_days = 0;
        store.commit(prefs).unwrap();
        assert!(active_cleanup(&store).is_none());
        assert!(active_cleanup(&load()).is_none());
    }
    use super::*;

    #[test]
    fn normalizes_and_persists_excluded_apps() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::load(dir.path().into());
        let settings = AppSettings {
            clipboard_excluded_apps: vec![
                " Safari ".into(),
                "safari".into(),
                "".into(),
                "com.example.Test".into(),
            ],
            ..Default::default()
        };
        store.commit(settings.normalize().unwrap()).unwrap();
        assert_eq!(
            SettingsStore::load(dir.path().into())
                .snapshot()
                .clipboard_excluded_apps,
            ["Safari", "com.example.Test"]
        );
    }
    #[test]
    fn defaults_match_the_expected_shortcuts_and_interval() {
        let settings = AppSettings::default();
        assert_eq!(settings.clipboard_interval_ms, 1_000);
        assert_eq!(settings.shortcuts.region_capture, "F1");
        assert!(settings.shortcuts.window_capture.is_empty());
        assert_eq!(settings.shortcuts.long_capture, "Control+Alt+L");
        assert!(!settings.clipboard_paused);
        assert_eq!(settings.history_auto_cleanup_days, 0);
        assert_eq!(
            settings.history_storage_warning_bytes,
            2 * 1024 * 1024 * 1024
        );
        assert!(settings.history_preserve_favorites);
        assert!(settings.history_preserve_pinned);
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
    fn rejects_unknown_automatic_history_retention() {
        let settings = AppSettings {
            history_auto_cleanup_days: 7,
            ..Default::default()
        };
        assert!(settings.normalize().is_err());
    }

    #[test]
    fn rejects_unknown_storage_warning_limit() {
        let settings = AppSettings {
            history_storage_warning_bytes: 1234,
            ..Default::default()
        };
        assert!(settings.normalize().is_err());
    }

    #[test]
    fn persists_last_automatic_cleanup_status() {
        let dir = tempfile::tempdir().unwrap();
        let store = HistoryMaintenanceStore::load(dir.path().to_path_buf());
        store.record(HistoryMaintenanceStatus {
            last_run_at: Some("2026-12-07T01:00:00Z".to_string()),
            success: Some(true),
            deleted_activities: 8,
            released_bytes: 1024,
            cutoff: Some("2026-09-08T00:00:00Z".to_string()),
            message: None,
        });

        let reloaded = HistoryMaintenanceStore::load(dir.path().to_path_buf());
        let status = reloaded.snapshot();
        assert_eq!(status.deleted_activities, 8);
        assert_eq!(status.released_bytes, 1024);
        assert_eq!(status.success, Some(true));
    }

    #[test]
    fn ignores_retired_capture_shortcut_and_preserves_custom_primary() {
        let shortcuts: ShortcutSettings = serde_json::from_str(
            r#"{"regionCapture":"F8","regionCaptureAlt":"F9","longCapture":"F9"}"#,
        )
        .unwrap();
        let shortcuts = shortcuts.normalize().unwrap();
        let capture_keys: Vec<_> = shortcuts
            .bindings()
            .into_iter()
            .filter_map(|(action, _, key)| {
                (matches!(action, ShortcutAction::RegionCapture) && !key.is_empty()).then_some(key)
            })
            .collect();
        assert_eq!(capture_keys, ["F8"]);
        assert_eq!(shortcuts.long_capture, "F9");
        let saved = serde_json::to_value(&shortcuts).unwrap();
        assert!(saved.get("regionCaptureAlt").is_none());
    }

    #[test]
    fn rejects_duplicate_shortcuts() {
        let mut settings = AppSettings::default();
        settings.shortcuts.fullscreen_capture = "F1".to_string();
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
            tray_hidden_items: vec!["long".into(), "pause".into()],
            clipboard_interval_ms: 500,
            clipboard_paused: true,
            shortcuts: ShortcutSettings {
                region_capture: "Control+Shift+1".to_string(),
                ..Default::default()
            },
            ..Default::default()
        };
        store.commit(next.clone()).unwrap();

        let reloaded = SettingsStore::load(dir.path().to_path_buf());
        assert_eq!(reloaded.snapshot(), next);
        assert!(dir.path().join("settings.json").exists());
    }

    #[test]
    fn new_default_never_replaces_an_existing_custom_binding() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("settings.json"),
            r#"{"clipboardPaused":true,"shortcuts":{"regionCapture":"Control+Alt+Space"}}"#,
        )
        .unwrap();
        let loaded = SettingsStore::load(dir.path().to_path_buf()).snapshot();
        assert!(loaded.clipboard_paused);
        assert_eq!(loaded.shortcuts.region_capture, "Control+Alt+Space");
        assert_eq!(loaded.shortcuts.quick_panel, "");
        assert_eq!(loaded.tray_click, TrayClick::Main);
        assert!(loaded.tray_hidden_items.is_empty());
    }

    #[test]
    fn existing_custom_shortcut_takes_priority_over_new_gif_default() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, r#"{"shortcuts":{"regionCapture":"Control+Alt+G"}}"#).unwrap();
        let s = SettingsStore::read(&path).unwrap();
        assert_eq!(s.shortcuts.region_capture, "Control+Alt+G");
        assert!(s.shortcuts.gif_capture.is_empty());
        assert_eq!(s.gif, Default::default());
    }

    #[test]
    fn loads_legacy_settings_without_pause() {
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
        assert!(
            loaded.capture_copy
                && loaded.ocr_copy
                && loaded.window_snap
                && loaded.monitor_text
                && loaded.monitor_images
        );
        assert_eq!(loaded.shortcuts.region_capture, "F1");
        assert!(loaded.shortcuts.window_capture.is_empty());
        assert!(loaded.shortcuts.window_capture_alt.is_empty());
        let mut custom = loaded.shortcuts;
        custom.window_capture = "F9".into();
        let custom = custom.normalize().unwrap();
        assert!(custom
            .bindings()
            .iter()
            .any(
                |(action, _, key)| matches!(action, ShortcutAction::RegionCapture) && *key == "F9"
            ));
    }

    #[test]
    fn awake_legacy_settings_and_shortcuts() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"),
            r#"{"trayHiddenItems":["show","capture","full","long","ocr","silent","screenshots","pins","quick","pause","logs","about"]}"#).unwrap();
        let s = SettingsStore::load(dir.path().to_owned()).snapshot();
        assert!(s.tray_hidden_items.iter().any(|id| id == "awake"));
        assert!(s.shortcuts.keep_awake.is_empty());
        assert_eq!(s.keep_awake.minutes, 60);
        let mut shortcuts = s.shortcuts;
        shortcuts.keep_awake = "F1".into();
        assert!(shortcuts.normalize().is_err());
        shortcuts.keep_awake = "Control+Alt+K".into();
        assert!(shortcuts.normalize().is_ok());
    }
}
