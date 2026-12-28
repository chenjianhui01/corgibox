use chrono::Utc;
use image::GenericImageView;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Sender as StdSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize};
use tauri_plugin_dialog::DialogExt;

use crate::capture::{self, CaptureRecord};
use crate::logging::{LogLevel, LogStore};
use crate::native_selection::{find_helper, NativeSelectionState};
use crate::source_app::{self, SourceApp};
use crate::storage::{Database, NewCapture};

const WINDOW_LABEL_PREFIX: &str = "capture-overlay-v2";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnifiedCaptureIntent {
    Region,
    Fullscreen,
    Long,
    Gif,
    Ocr,
    SilentOcr,
}

impl UnifiedCaptureIntent {
    pub fn from_mode(mode: &str) -> Result<Self, String> {
        match mode {
            "region" | "window" => Ok(Self::Region),
            "fullscreen" => Ok(Self::Fullscreen),
            "long" => Ok(Self::Long),
            "gif" => Ok(Self::Gif),
            "ocr" => Ok(Self::Ocr),
            "silent-ocr" => Ok(Self::SilentOcr),
            _ => Err(format!("不支持的统一截图模式：{mode}")),
        }
    }

    fn query_value(self) -> &'static str {
        match self {
            Self::Region => "region",
            Self::Fullscreen => "fullscreen",
            Self::Long => "long",
            Self::Gif => "gif",
            Self::Ocr => "ocr",
            Self::SilentOcr => "silent-ocr",
        }
    }

    fn record_mode(self) -> &'static str {
        match self {
            Self::Long => "long",
            _ => "region",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedCaptureOverlayPayload {
    pub id: String,
    pub display_id: u32,
    pub image_path: String,
    pub preview_path: String,
    pub frame_ready: bool,
    pub memory_backed: bool,
    pub intent: &'static str,
    #[serde(skip)]
    pixels: Option<(u32, u32)>,
    pub logical_width: f64,
    pub logical_height: f64,
    pub scale: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedCaptureSelection {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UnifiedCaptureAction {
    Copy,
    Edit,
    Long,
    Ocr,
    Pin,
    Save,
    #[serde(alias = "silentOcr")]
    SilentOcr,
    Translate,
}

impl UnifiedCaptureAction {
    fn parse(value: &str) -> Result<Self, String> {
        // 标注请求的动作来自 HTTP 头，和普通选区的 JSON 参数共用同一套名称。
        use serde::de::value::{Error, StrDeserializer};
        Self::deserialize(StrDeserializer::<Error>::new(value))
            .map_err(|_| format!("不支持的统一截图动作：{value}"))
    }
}

struct UnifiedCaptureOverlaySession {
    id: String,
    displays: Vec<UnifiedCaptureOverlayDisplay>,
    source_app: SourceApp,
    processing: bool,
    selected_display_id: Option<u32>,
    restore_main_window: bool,
    intent: UnifiedCaptureIntent,
}

#[derive(Clone)]
struct UnifiedCaptureOverlayDisplay {
    payload: UnifiedCaptureOverlayPayload,
    position_x: f64,
    position_y: f64,
    #[cfg(not(target_os = "macos"))]
    position: PhysicalPosition<i32>,
    #[cfg(not(target_os = "macos"))]
    size: PhysicalSize<u32>,
    appkit_frame: AppKitFrame,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct AppKitFrame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Default)]
pub struct UnifiedCaptureOverlayState(Arc<Mutex<Option<UnifiedCaptureOverlaySession>>>);

#[derive(Default)]
pub struct UnifiedCaptureOverlayPaintState(Arc<Mutex<Option<(String, StdSender<u32>)>>>);

struct ResidentFreezeHelper {
    child: Child,
    stdin: ChildStdin,
    responses: mpsc::Receiver<String>,
}

impl ResidentFreezeHelper {
    fn spawn(helper: &Path) -> Result<Self, String> {
        let mut child = Command::new(helper)
            .arg("--resident-freeze")
            .env("CORGIBOX_PARENT_PID", std::process::id().to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("无法启动常驻冻结抓帧：{error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "常驻冻结抓帧没有标准输入".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "常驻冻结抓帧没有标准输出".to_string())?;
        let (sender, responses) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if sender.send(line).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            responses,
        })
    }

    fn request(
        &mut self,
        request: &str,
        sender: &tauri::async_runtime::Sender<Result<FreezeHelperResponse, String>>,
    ) -> Result<(), String> {
        let first = self.exchange(request)?;
        let first_ready = first.ready || first.error.is_some();
        sender
            .blocking_send(Ok(first))
            .map_err(|_| "冻结抓帧接收端已关闭".to_string())?;
        if !first_ready {
            let result = self.read_response();
            if result.is_err() {
                // 预览已经送出，不能重抓。丢弃超时进程，避免迟到的响应污染后续请求。
                let _ = self.child.kill();
            }
            let _ = sender.blocking_send(result);
        }
        Ok(())
    }

    fn exchange(&mut self, request: &str) -> Result<FreezeHelperResponse, String> {
        writeln!(self.stdin, "{request}")
            .and_then(|_| self.stdin.flush())
            .map_err(|error| format!("发送冻结抓帧请求失败：{error}"))?;
        self.read_response()
    }

    fn read_response(&mut self) -> Result<FreezeHelperResponse, String> {
        let line = self
            .responses
            .recv_timeout(Duration::from_secs(8))
            .map_err(|error| format!("冻结抓帧进程超时或已退出：{error}"))?;
        serde_json::from_str(line.trim()).map_err(|error| format!("冻结抓帧响应无效：{error}"))
    }
}

impl Drop for ResidentFreezeHelper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct ResidentFreezeHelperState(Arc<Mutex<Option<ResidentFreezeHelper>>>);

impl UnifiedCaptureOverlayPaintState {
    fn register(&self, id: &str) -> mpsc::Receiver<u32> {
        let (sender, receiver) = mpsc::channel();
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((id.to_string(), sender));
        receiver
    }

    fn mark(&self, id: &str, display_id: u32) -> bool {
        let guard = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some((session_id, sender)) = guard.as_ref() else {
            return false;
        };
        if session_id != id {
            return false;
        }
        sender.send(display_id).is_ok()
    }

    fn clear(&self, id: &str) {
        let mut guard = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard
            .as_ref()
            .is_some_and(|(session_id, _)| session_id == id)
        {
            *guard = None;
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
struct PixelCrop {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

struct PreparedCapture {
    record: CaptureRecord,
    image: image::DynamicImage,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FreezeHelperDisplay {
    display_id: u32,
    image_path: String,
    #[serde(default)]
    preview_path: String,
    pixel_width: Option<u32>,
    pixel_height: Option<u32>,
    logical_width: f64,
    logical_height: f64,
    scale: f64,
    position_x: f64,
    position_y: f64,
    #[serde(rename = "appKitX")]
    appkit_x: f64,
    #[serde(rename = "appKitY")]
    appkit_y: f64,
    #[serde(rename = "appKitWidth")]
    appkit_width: f64,
    #[serde(rename = "appKitHeight")]
    appkit_height: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FreezeHelperResponse {
    sample: Option<String>,
    id: String,
    displays: Vec<FreezeHelperDisplay>,
    preferred_display_id: Option<u32>,
    duration_ms: u64,
    ready: bool,
    screen_duration_ms: Option<u64>,
    capture_duration_ms: Option<u64>,
    write_duration_ms: Option<u64>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OverlayFrameReadyEvent {
    id: String,
    display_id: u32,
}

fn start_freeze_helper(
    app: AppHandle,
    helper: PathBuf,
    request: String,
) -> tauri::async_runtime::Receiver<Result<FreezeHelperResponse, String>> {
    let (sender, receiver) = tauri::async_runtime::channel(4);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ResidentFreezeHelperState>();
        let mut guard = state
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let reused = guard.is_some();
        if let Some(store) = app.try_state::<LogStore>() {
            let _ = store.append(
                LogLevel::Info,
                "capture",
                &format!("overlay-v2 freeze helper reused={reused}"),
            );
        }
        if guard.is_none() {
            match ResidentFreezeHelper::spawn(&helper) {
                Ok(helper) => *guard = Some(helper),
                Err(error) => {
                    let _ = sender.blocking_send(Err(error));
                    return;
                }
            }
        }
        let first_result = guard
            .as_mut()
            .expect("resident freeze helper initialized")
            .request(&request, &sender);
        if first_result.is_ok() {
            return;
        }

        *guard = None;
        if let Some(store) = app.try_state::<LogStore>() {
            let _ = store.append(
                LogLevel::Warn,
                "capture",
                "overlay-v2 helper restarting before preview",
            );
        }
        let retry = ResidentFreezeHelper::spawn(&helper).and_then(|mut helper| {
            let result = helper.request(&request, &sender);
            *guard = Some(helper);
            result
        });
        if let Err(error) = retry {
            *guard = None;
            let _ = sender.blocking_send(Err(format!("常驻冻结抓帧失败：{error}")));
        }
    });
    receiver
}

fn wait_for_overlay_paint(
    receiver: mpsc::Receiver<u32>,
    expected: usize,
    timeout: Duration,
) -> HashSet<u32> {
    let deadline = Instant::now() + timeout;
    let mut painted = HashSet::with_capacity(expected);
    while painted.len() < expected {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match receiver.recv_timeout(remaining) {
            Ok(display_id) => {
                painted.insert(display_id);
            }
            Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => {
                break;
            }
        }
    }
    painted
}

pub fn start_background(app: AppHandle, intent: UnifiedCaptureIntent) {
    let started_at = Instant::now();
    let state = app.state::<NativeSelectionState>().inner().clone();
    let store = app.state::<LogStore>().inner().clone();
    if crate::gif_capture::handle_active(&app, intent == UnifiedCaptureIntent::Gif) {
        return;
    }
    if !state.try_begin() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            "duplicate screenshot shortcut ignored while overlay v2 is active",
        );
        return;
    }

    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "unified capture overlay v2 requested intent={}",
            intent.query_value()
        ),
    );
    note_activity(&app);
    crate::keep_awake::hide_notice_for_capture(&app);
    let restore_main_window = hide_main_window(&app);
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!("overlay-v2 main window hidden={restore_main_window}"),
    );
    tauri::async_runtime::spawn(async move {
        if let Err(error) = show_overlay(app.clone(), started_at, restore_main_window, intent).await
        {
            if let Some(store) = app.try_state::<LogStore>() {
                let _ = store.append(
                    LogLevel::Warn,
                    "capture",
                    &format!("unified capture overlay v2 failed: {error}"),
                );
            }
            cleanup_overlay(&app, false);
            if restore_main_window {
                show_main_window(&app);
            }
            state.finish();
        }
    });
}

// 预热和首个快捷键可能同时到达。仅在后台串行创建同名窗口，不阻塞主线程。
fn overlay_window(
    app: &AppHandle,
    display_id: u32,
    width: f64,
    height: f64,
) -> Result<(tauri::WebviewWindow, bool), String> {
    static CREATION: Mutex<()> = Mutex::new(());
    let _guard = CREATION.lock().unwrap_or_else(|e| e.into_inner());
    let label = overlay_window_label(display_id);
    if let Some(window) = app.get_webview_window(&label) {
        return Ok((window, true));
    }
    let url = format!("capture.html?window=capture-overlay-v2&displayId={display_id}");
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title(format!("CorgiBox Capture Overlay V2 Display {display_id}"))
        .inner_size(width, height)
        .decorations(false)
        .accept_first_mouse(true)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|e| e.to_string())?;
    Ok((window, false))
}

#[derive(Default)]
pub struct WarmResources(Mutex<Option<mpsc::Sender<()>>>);

fn low_power() -> bool {
    #[cfg(target_os = "macos")]
    {
        objc2_foundation::NSProcessInfo::processInfo().isLowPowerModeEnabled()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

// 每轮连续使用只创建一个超时任务，资源回收后不再唤醒。
pub fn note_activity(app: &AppHandle) {
    let resources = app.state::<WarmResources>();
    let mut sender = resources.0.lock().unwrap();
    if sender.as_ref().is_some_and(|s| s.send(()).is_ok()) {
        return;
    }
    let (tx, rx) = mpsc::channel();
    *sender = Some(tx);
    let app = app.clone();
    std::thread::spawn(move || loop {
        let warm = app
            .state::<crate::settings::SettingsStore>()
            .snapshot()
            .capture_prewarm;
        let delay = if !warm {
            15
        } else if low_power() {
            60
        } else {
            900
        };
        match rx.recv_timeout(Duration::from_secs(delay)) {
            Ok(()) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
            Err(mpsc::RecvTimeoutError::Timeout) => (),
        }
        let resources = app.state::<WarmResources>();
        let mut sender = resources.0.lock().unwrap();
        if rx.try_recv().is_ok() || app.state::<NativeSelectionState>().active() {
            continue;
        }
        *sender = None;
        drop(sender);
        let main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if main.state::<WarmResources>().0.lock().unwrap().is_some()
                || main.state::<NativeSelectionState>().active()
            {
                return;
            }
            if lock_session(&main.state::<UnifiedCaptureOverlayState>()).is_some() {
                return;
            }
            if let Ok(mut helper) = main.state::<ResidentFreezeHelperState>().0.try_lock() {
                if let Some(old) = helper.take() {
                    tauri::async_runtime::spawn_blocking(move || drop(old));
                }
            }
            for (label, window) in main.webview_windows() {
                if is_overlay_window_label(&label) && matches!(window.is_visible(), Ok(false)) {
                    let _ = window.destroy();
                }
            }
        });
        return;
    });
}

#[cfg(target_os = "macos")]
pub fn prewarm(app: AppHandle) {
    use core_graphics::display::CGDisplay;
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_secs(2));
        // 不触发录屏权限提示，不在后台采集画面。
        if low_power()
            || !app
                .state::<crate::settings::SettingsStore>()
                .snapshot()
                .capture_prewarm
            || !core_graphics::access::ScreenCaptureAccess.preflight()
        {
            return;
        }
        note_activity(&app);
        if let Some(helper) = find_helper() {
            let state = app.state::<ResidentFreezeHelperState>();
            let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_none() {
                *guard = ResidentFreezeHelper::spawn(&helper).ok();
            }
        }
        let displays = CGDisplay::active_displays().unwrap_or_default();
        for id in displays.into_iter().take(2) {
            if lock_session(&app.state::<UnifiedCaptureOverlayState>()).is_some() {
                break;
            }
            let size = CGDisplay::new(id).bounds().size;
            if let Err(e) = overlay_window(&app, id, size.width, size.height) {
                let _ = app.state::<LogStore>().append(
                    LogLevel::Warn,
                    "capture",
                    &format!("overlay prewarm skipped: {e}"),
                );
            }
        }
    });
}

async fn show_overlay(
    app: AppHandle,
    started_at: Instant,
    restore_main_window: bool,
    intent: UnifiedCaptureIntent,
) -> Result<(), String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("frozen-v2");
    fs::create_dir_all(&data_dir).map_err(|error| error.to_string())?;
    remove_files(&data_dir);
    let icon_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("assets")
        .join("source-icons");
    let source_app_task =
        tauri::async_runtime::spawn_blocking(move || source_app::current_source_app(&icon_dir));
    let id = format!("freeze-v2-{}", chrono::Utc::now().timestamp_millis());
    let helper = find_helper().ok_or_else(|| "找不到截图 helper".to_string())?;
    let request = serde_json::json!({
        "id": id,
        "outputDir": data_dir.display().to_string(),
        "command": "retain",
    })
    .to_string();
    let helper_started = Instant::now();
    let mut receiver = start_freeze_helper(app.clone(), helper, request);
    let response = receiver
        .recv()
        .await
        .ok_or_else(|| "冻结抓帧 helper 没有返回结果".to_string())?
        .map_err(|error| {
            remove_files(&data_dir);
            error
        })?;
    if let Some(error) = response.error {
        remove_files(&data_dir);
        return Err(error);
    }
    if response.id != id {
        remove_files(&data_dir);
        return Err("冻结抓帧响应 ID 不匹配".to_string());
    }
    let preferred_display_id = response.preferred_display_id;
    let initial_ready = response.ready;
    let mut displays = response
        .displays
        .into_iter()
        .map(|display| build_overlay_display(id.clone(), display, initial_ready))
        .collect::<Result<Vec<_>, _>>()?;
    if displays.is_empty() {
        remove_files(&data_dir);
        return Err("冻结抓帧没有返回显示器".to_string());
    }
    for display in &mut displays {
        display.payload.intent = intent.query_value();
    }
    let window_started = Instant::now();
    let paint_receiver = app.state::<UnifiedCaptureOverlayPaintState>().register(&id);
    let expected_paints = displays.len();
    if let Some(store) = app.try_state::<LogStore>() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "overlay-v2 captured displays={} backend_ms={} helper_ms={} helper_total_ms={} screen_ms={} capture_ms={} ready={} memory_backed={}",
                displays.len(),
                started_at.elapsed().as_millis(),
                helper_started.elapsed().as_millis(),
                response.duration_ms,
                response.screen_duration_ms.unwrap_or_default(),
                response.capture_duration_ms.unwrap_or_default(),
                initial_ready,
                displays[0].payload.memory_backed,
            ),
        );
    }
    hide_all_overlay_windows(&app);
    set_session(
        &app,
        id.clone(),
        displays.clone(),
        SourceApp::default(),
        restore_main_window,
        intent,
    );

    let source_owner = app.clone();
    let source_id = id.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(source) = source_app_task.await {
            let state = source_owner.state::<UnifiedCaptureOverlayState>();
            let mut guard = lock_session(&state);
            if let Some(session) = guard.as_mut().filter(|s| s.id == source_id) {
                session.source_app = source;
            }
        }
    });
    // 仅回收已断开显示器的隐藏窗口，避免显示器切换后累积 WebView。
    #[cfg(target_os = "macos")]
    if let Ok(ids) = core_graphics::display::CGDisplay::active_displays() {
        for (label, window) in app.webview_windows() {
            if is_overlay_window_label(&label)
                && !ids.iter().any(|id| overlay_window_label(*id) == label)
                && !displays
                    .iter()
                    .any(|d| overlay_window_label(d.payload.display_id) == label)
            {
                let _ = window.destroy();
            }
        }
    }
    let mut windows = Vec::with_capacity(displays.len());
    let mut reused_windows = 0;
    for display in &displays {
        let label = overlay_window_label(display.payload.display_id);
        let (window, reused) = overlay_window(
            &app,
            display.payload.display_id,
            display.payload.logical_width,
            display.payload.logical_height,
        )?;
        if reused {
            reused_windows += 1;
            let _ = app.emit_to(
                label.as_str(),
                "capture-overlay-v2-session",
                &display.payload,
            );
        }
        #[cfg(target_os = "macos")]
        configure_macos_window(&app, &window, display.appkit_frame)?;
        #[cfg(not(target_os = "macos"))]
        {
            window
                .set_position(display.position)
                .map_err(|error| error.to_string())?;
            window
                .set_size(display.size)
                .map_err(|error| error.to_string())?;
        }
        windows.push((display.payload.display_id, window));
    }

    #[cfg(target_os = "macos")]
    for (_, window) in &windows {
        set_overlay_window_alpha(&app, window, 0.0)?;
    }
    for (_, window) in &windows {
        window.show().map_err(|error| error.to_string())?;
    }
    let paint_wait_started = Instant::now();
    let setup_ms = paint_wait_started
        .duration_since(window_started)
        .as_millis();
    let mut painted = tauri::async_runtime::spawn_blocking(move || {
        wait_for_overlay_paint(paint_receiver, expected_paints, Duration::from_millis(650))
    })
    .await
    .map_err(|error| format!("等待覆盖层首帧绘制失败：{error}"))?;
    let mut reloads = 0;
    if painted.len() != expected_paints {
        let retry = app.state::<UnifiedCaptureOverlayPaintState>().register(&id);
        for (display_id, window) in &windows {
            if !painted.contains(display_id) {
                reloads += 1;
                window.reload().map_err(|error| error.to_string())?;
            }
        }
        painted.extend(
            tauri::async_runtime::spawn_blocking(move || {
                wait_for_overlay_paint(retry, reloads, Duration::from_secs(2))
            })
            .await
            .map_err(|error| error.to_string())?,
        );
    }
    app.state::<UnifiedCaptureOverlayPaintState>().clear(&id);
    if !windows
        .iter()
        .all(|(display_id, _)| painted.contains(display_id))
    {
        return Err("截图覆盖层首帧未就绪，请重试".into());
    }
    if !lock_session(&app.state::<UnifiedCaptureOverlayState>())
        .as_ref()
        .is_some_and(|session| session.id == id)
    {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    for (_, window) in &windows {
        set_overlay_window_alpha(&app, window, 1.0)?;
    }
    let focus_display_id = preferred_display_id
        .filter(|id| windows.iter().any(|(display_id, _)| display_id == id))
        .or_else(|| windows.first().map(|(display_id, _)| *display_id));
    if let Some((_, window)) = windows
        .iter()
        .find(|(display_id, _)| Some(*display_id) == focus_display_id)
    {
        window.set_focus().map_err(|error| error.to_string())?;
    }
    if let Some(store) = app.try_state::<LogStore>() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "overlay-v2 shown backend_ms={} displays={} reused_windows={} painted={} paint_wait_ms={} preferred={} reloads={reloads} window_setup_ms={setup_ms}",
                started_at.elapsed().as_millis(),
                windows.len(),
                reused_windows,
                painted.len(),
                paint_wait_started.elapsed().as_millis(),
                focus_display_id.unwrap_or_default(),
            ),
        );
    }
    if !initial_ready {
        tauri::async_runtime::spawn(handle_freeze_ready(
            app.clone(),
            id.clone(),
            receiver,
            helper_started,
            started_at,
        ));
    }
    Ok(())
}

async fn handle_freeze_ready(
    app: AppHandle,
    id: String,
    mut receiver: tauri::async_runtime::Receiver<Result<FreezeHelperResponse, String>>,
    helper_started: Instant,
    started_at: Instant,
) {
    let response = match receiver.recv().await {
        Some(Ok(response)) => response,
        Some(Err(error)) => {
            fail_deferred_freeze(&app, &id, &error);
            return;
        }
        None => {
            fail_deferred_freeze(&app, &id, "冻结抓帧 helper 未返回完成结果");
            return;
        }
    };
    if let Some(error) = response.error {
        fail_deferred_freeze(&app, &id, &error);
        return;
    }
    if response.id != id {
        fail_deferred_freeze(&app, &id, "冻结抓帧完成响应 ID 不匹配");
        return;
    }
    if !response.ready {
        fail_deferred_freeze(&app, &id, "冻结抓帧完成响应状态无效");
        return;
    }

    let display_ids = if let Some(state) = app.try_state::<UnifiedCaptureOverlayState>() {
        let mut session = lock_session(&state);
        match session.as_mut().filter(|session| session.id == id) {
            Some(session) => {
                let mut display_ids = Vec::with_capacity(session.displays.len());
                for display in &mut session.displays {
                    display.payload.frame_ready = true;
                    display_ids.push(display.payload.display_id);
                }
                Some(display_ids)
            }
            None => None,
        }
    } else {
        None
    };

    let Some(display_ids) = display_ids else {
        for display in response.displays {
            remove_file(&display.image_path);
            remove_file(&display.preview_path);
        }
        return;
    };
    for display_id in &display_ids {
        let _ = app.emit_to(
            overlay_window_label(*display_id),
            "capture-overlay-v2-frame-ready",
            OverlayFrameReadyEvent {
                id: id.clone(),
                display_id: *display_id,
            },
        );
    }
    if let Some(store) = app.try_state::<LogStore>() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "overlay-v2 frame ready displays={} backend_ms={} helper_ms={} helper_total_ms={} write_ms={}",
                display_ids.len(),
                started_at.elapsed().as_millis(),
                helper_started.elapsed().as_millis(),
                response.duration_ms,
                response.write_duration_ms.unwrap_or_default(),
            ),
        );
    }
}

fn fail_deferred_freeze(app: &AppHandle, id: &str, error: &str) {
    // 预览阶段可直接取消。上一轮迟到的写盘错误不能关闭新会话。
    let state = app.state::<UnifiedCaptureOverlayState>();
    if !lock_session(&state).as_ref().is_some_and(|s| s.id == id) {
        return;
    }
    if let Some(store) = app.try_state::<LogStore>() {
        let _ = store.append(
            LogLevel::Warn,
            "capture",
            &format!("unified capture overlay v2 deferred failure id={id}: {error}"),
        );
    }
    cleanup_overlay(app, true);
    if let Some(state) = app.try_state::<NativeSelectionState>() {
        state.finish();
    }
}

fn build_overlay_display(
    id: String,
    display: FreezeHelperDisplay,
    frame_ready: bool,
) -> Result<UnifiedCaptureOverlayDisplay, String> {
    if !display.position_x.is_finite()
        || !display.position_y.is_finite()
        || !display.logical_width.is_finite()
        || !display.logical_height.is_finite()
        || !display.appkit_x.is_finite()
        || !display.appkit_y.is_finite()
        || !display.appkit_width.is_finite()
        || !display.appkit_height.is_finite()
        || display.logical_width <= 0.0
        || display.logical_height <= 0.0
        || display.appkit_width <= 0.0
        || display.appkit_height <= 0.0
    {
        remove_file(&display.image_path);
        remove_file(&display.preview_path);
        return Err(format!("显示器 {} 的冻结尺寸无效", display.display_id));
    }
    #[cfg(not(target_os = "macos"))]
    let scale = display.scale.max(0.1);
    Ok(UnifiedCaptureOverlayDisplay {
        payload: UnifiedCaptureOverlayPayload {
            id,
            display_id: display.display_id,
            image_path: display.image_path,
            preview_path: display.preview_path,
            frame_ready,
            intent: "region",
            memory_backed: display.pixel_width.is_some() && display.pixel_height.is_some(),
            pixels: display.pixel_width.zip(display.pixel_height),
            logical_width: display.logical_width,
            logical_height: display.logical_height,
            scale: display.scale,
        },
        position_x: display.position_x,
        position_y: display.position_y,
        #[cfg(not(target_os = "macos"))]
        position: PhysicalPosition::new(
            (display.position_x * scale).round() as i32,
            (display.position_y * scale).round() as i32,
        ),
        #[cfg(not(target_os = "macos"))]
        size: PhysicalSize::new(
            (display.logical_width * scale).round() as u32,
            (display.logical_height * scale).round() as u32,
        ),
        appkit_frame: AppKitFrame {
            x: display.appkit_x,
            y: display.appkit_y,
            width: display.appkit_width,
            height: display.appkit_height,
        },
    })
}

fn overlay_window_label(display_id: u32) -> String {
    format!("{WINDOW_LABEL_PREFIX}-{display_id}")
}

pub fn is_overlay_window_label(label: &str) -> bool {
    label == WINDOW_LABEL_PREFIX
        || label
            .strip_prefix(WINDOW_LABEL_PREFIX)
            .and_then(|suffix| suffix.strip_prefix('-'))
            .is_some_and(|display_id| {
                !display_id.is_empty() && display_id.bytes().all(|byte| byte.is_ascii_digit())
            })
}

#[cfg(target_os = "macos")]
fn configure_macos_window(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    frame: AppKitFrame,
) -> Result<(), String> {
    use objc2_app_kit::{
        NSScreenSaverWindowLevel, NSWindow, NSWindowAnimationBehavior, NSWindowCollectionBehavior,
        NSWindowSharingType,
    };
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    let window_ptr = window.ns_window().map_err(|error| error.to_string())? as usize;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let ns_window = unsafe { &*(window_ptr as *const NSWindow) };
        ns_window.setFrame_display(
            NSRect::new(
                NSPoint::new(frame.x, frame.y),
                NSSize::new(frame.width, frame.height),
            ),
            false,
        );
        ns_window.setLevel(NSScreenSaverWindowLevel);
        ns_window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::FullScreenDisallowsTiling,
        );
        ns_window.setSharingType(NSWindowSharingType::None);
        ns_window.setAnimationBehavior(NSWindowAnimationBehavior::None);
        ns_window.setMovable(false);
        ns_window.setHasShadow(false);
        ns_window.setOpaque(false);
        ns_window.setAcceptsMouseMovedEvents(true);
        ns_window.setIgnoresMouseEvents(false);
        let _ = sender.send(());
    })
    .map_err(|error| error.to_string())?;
    receiver
        .recv_timeout(Duration::from_secs(2))
        .map_err(|error| format!("配置覆盖层原生窗口超时：{error}"))
}

#[cfg(target_os = "macos")]
fn set_overlay_window_alpha(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    alpha: f64,
) -> Result<(), String> {
    use objc2_app_kit::NSWindow;

    let window_ptr = window.ns_window().map_err(|error| error.to_string())? as usize;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let ns_window = unsafe { &*(window_ptr as *const NSWindow) };
        ns_window.setAlphaValue(alpha);
        let _ = sender.send(());
    })
    .map_err(|error| error.to_string())?;
    receiver
        .recv_timeout(Duration::from_secs(2))
        .map_err(|error| format!("设置覆盖层透明度超时：{error}"))
}

async fn complete_selection_inner(
    app: AppHandle,
    payload: UnifiedCaptureOverlayPayload,
    source_app: SourceApp,
    mode: String,
    selection: UnifiedCaptureSelection,
    action: UnifiedCaptureAction,
) -> Result<CaptureRecord, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    let worker = app.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        create_selection_capture(&worker, &data_dir, &payload, &mode, &selection)
    })
    .await
    .map_err(|error| format!("保存统一截图选区任务异常：{error}"))??;
    complete_prepared_capture(app, source_app, action, prepared).await
}

async fn complete_prepared_capture(
    app: AppHandle,
    source_app: SourceApp,
    action: UnifiedCaptureAction,
    prepared: PreparedCapture,
) -> Result<CaptureRecord, String> {
    let PreparedCapture { mut record, image } = prepared;
    let store = app.state::<LogStore>().inner().clone();
    let database = app.state::<Database>().inner().clone();

    if matches!(
        action,
        UnifiedCaptureAction::Copy | UnifiedCaptureAction::Pin
    ) {
        let copy_started = Instant::now();
        let copied = (matches!(action, UnifiedCaptureAction::Copy)
            || app
                .state::<crate::settings::SettingsStore>()
                .snapshot()
                .capture_copy)
            && (fs::read(&record.path).is_ok_and(|png| {
                app.state::<crate::clipboard::ClipboardMonitorState>()
                    .copy_png(png)
            }) || capture::copy_capture_image_to_clipboard(&app, &store, &image));
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "overlay-v2 clipboard success={copied} duration_ms={}",
                copy_started.elapsed().as_millis()
            ),
        );
        record.copied_to_clipboard = Some(copied);

        // 等待历史事务提交，缩略图仍在后台生成。失败时不再误报已保存。
        insert_capture_history(&app, &database, &record, &source_app).await?;
        let history_app = app.clone();
        let history_record = record.clone();
        let history_store = store.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = database.save_capture_preview(&history_record.id, &image) {
                let _ = history_store.append(
                    LogLevel::Warn,
                    "capture",
                    &format!("preview pending: {error}"),
                );
            }
            let _ = history_app.emit("capture-completed", &history_record);
        });

        dispatch_action(&app, action, &record)?;
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "overlay-v2 action applied action={:?} capture={} width={} height={} history=committed",
                action, record.id, record.width, record.height
            ),
        );
        return Ok(record);
    }

    insert_capture_history(&app, &database, &record, &source_app).await?;
    // 静默 OCR 只应复制识别到的文字，不能提前用截图覆盖剪贴板。
    let copy_image = !matches!(action, UnifiedCaptureAction::SilentOcr)
        && app
            .state::<crate::settings::SettingsStore>()
            .snapshot()
            .capture_copy;
    let finalized = capture::finalize_capture_record_with_image(
        app.clone(),
        store.clone(),
        database,
        record,
        image,
        copy_image,
    )
    .await?;
    dispatch_action(&app, action, &finalized)?;
    let _ = app.emit("capture-completed", &finalized);
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "overlay-v2 action applied action={:?} capture={} width={} height={}",
            action, finalized.id, finalized.width, finalized.height
        ),
    );
    Ok(finalized)
}

fn history_item(record: &CaptureRecord, source_app: &SourceApp) -> NewCapture {
    NewCapture {
        id: record.id.clone(),
        path: record.path.clone(),
        mode: record.mode.clone(),
        width: record.width,
        height: record.height,
        copied_to_clipboard: record.copied_to_clipboard.unwrap_or(false),
        created_at: record.captured_at.clone(),
        source_app_name: source_app.name.clone(),
        source_app_bundle_id: source_app.bundle_id.clone(),
        source_app_icon_path: source_app.icon_path.clone(),
    }
}

async fn insert_capture_history(
    app: &AppHandle,
    database: &Database,
    record: &CaptureRecord,
    source_app: &SourceApp,
) -> Result<(), String> {
    let item = history_item(record, source_app);
    let db = database.clone();
    let owner = app.clone();
    tauri::async_runtime::spawn_blocking(move || capture::commit_captures(&owner, &db, &[item]))
        .await
        .map_err(|_| "截图历史保存任务异常，请重试".to_string())?
}

fn dispatch_action(
    app: &AppHandle,
    action: UnifiedCaptureAction,
    record: &CaptureRecord,
) -> Result<(), String> {
    if !matches!(action, UnifiedCaptureAction::Copy) {
        set_overlay_visible(app, false);
    }
    let result = match action {
        UnifiedCaptureAction::Edit => crate::windows::show_capture_editor(
            app,
            &record.id,
            &record.path,
            record.width,
            record.height,
        ),
        UnifiedCaptureAction::Long => Err("长截图需要使用统一长截图入口".to_string()),
        UnifiedCaptureAction::Copy => {
            if record.copied_to_clipboard == Some(false) {
                Err("复制截图到剪贴板失败；截图已保留在历史记录".to_string())
            } else {
                Ok(())
            }
        }
        UnifiedCaptureAction::Ocr => {
            crate::ocr::start_background_capture_ocr(app.clone(), record.id.clone(), false);
            Ok(())
        }
        UnifiedCaptureAction::Pin => {
            crate::windows::show_pinned_capture(app, &record.id, record.width, record.height)
                .map_err(|error| format!("贴图失败：{error}；截图已保留在历史记录"))
        }
        UnifiedCaptureAction::Save => save_capture_file(app, record),
        UnifiedCaptureAction::SilentOcr => {
            crate::ocr::start_background_capture_ocr_silent(app.clone(), record.id.clone());
            Ok(())
        }
        UnifiedCaptureAction::Translate => {
            crate::ocr::start_background_capture_ocr(app.clone(), record.id.clone(), true);
            Ok(())
        }
    };
    if result.is_err() && !matches!(action, UnifiedCaptureAction::Copy) {
        set_overlay_visible(app, true);
    }
    result
}

fn save_capture_file(app: &AppHandle, record: &CaptureRecord) -> Result<(), String> {
    let file_name = Path::new(&record.path)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Screenshot.png");
    #[cfg(target_os = "macos")]
    app.show().map_err(|error| error.to_string())?;
    let Some(path) = app
        .dialog()
        .file()
        .set_title(crate::settings::language(app).pick("另存截图", "Save Screenshot As"))
        .set_file_name(file_name)
        .add_filter(
            crate::settings::language(app).pick("PNG 图片", "PNG Image"),
            &["png"],
        )
        .blocking_save_file()
    else {
        return Ok(());
    };
    let mut path = path
        .into_path()
        .map_err(|error| format!("另存截图失败：{error}；截图已保留在历史记录"))?;
    if path.extension().is_none() {
        path.set_extension("png");
    }
    fs::copy(&record.path, path)
        .map(|_| ())
        .map_err(|error| format!("另存截图失败：{error}；截图已保留在历史记录"))
}

fn set_overlay_visible(app: &AppHandle, visible: bool) {
    let Some(state) = app.try_state::<UnifiedCaptureOverlayState>() else {
        return;
    };
    let display_ids = lock_session(&state)
        .as_ref()
        .map(|session| {
            session
                .displays
                .iter()
                .map(|display| display.payload.display_id)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    for display_id in display_ids {
        let Some(window) = app.get_webview_window(&overlay_window_label(display_id)) else {
            continue;
        };
        if visible {
            let _ = window.show();
        } else {
            let _ = window.hide();
        }
    }
    if visible {
        if let Some(window) = lock_session(&state).as_ref().and_then(|session| {
            session
                .selected_display_id
                .map(|display_id| app.get_webview_window(&overlay_window_label(display_id)))?
        }) {
            let _ = window.set_focus();
        }
    }
}

fn begin_completion(
    app: &AppHandle,
    id: &str,
    display_id: u32,
) -> Result<
    (
        UnifiedCaptureOverlayPayload,
        SourceApp,
        UnifiedCaptureIntent,
    ),
    String,
> {
    let state = app.state::<UnifiedCaptureOverlayState>();
    let mut session = lock_session(&state);
    let session = session
        .as_mut()
        .ok_or_else(|| "截图覆盖层已经关闭".to_string())?;
    if session.id != id {
        return Err("截图覆盖层请求已失效".to_string());
    }
    if session.processing {
        return Err("截图正在处理中，请稍候".to_string());
    }
    if let Some(selected) = session.selected_display_id {
        if selected != display_id {
            return Err("选区已在另一个显示器上开始".to_string());
        }
    }
    let payload = session
        .displays
        .iter()
        .find(|display| display.payload.display_id == display_id)
        .map(|display| display.payload.clone())
        .ok_or_else(|| "截图显示器已经失效".to_string())?;
    if !payload.frame_ready {
        return Err("无损截图尚未就绪".into());
    }
    session.processing = true;
    session.selected_display_id = Some(display_id);
    Ok((payload, session.source_app.clone(), session.intent))
}

fn end_completion(app: &AppHandle) {
    if let Some(state) = app.try_state::<UnifiedCaptureOverlayState>() {
        if let Some(session) = lock_session(&state).as_mut() {
            session.processing = false;
        }
    }
}

// 内存帧绑定生成它的进程，不允许在重启后的进程里重新截屏替代原图。
fn frame_command(
    app: &AppHandle,
    id: &str,
    command: serde_json::Value,
) -> Result<FreezeHelperResponse, String> {
    let state = app.state::<ResidentFreezeHelperState>();
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let helper = guard.as_mut().ok_or("冻结原图已失效，请重新截图")?;
    let response = match helper.exchange(&command.to_string()) {
        Ok(response) if response.id == id => response,
        result => {
            *guard = None;
            return Err(result
                .err()
                .unwrap_or_else(|| "冻结原图响应 ID 不匹配".into()));
        }
    };
    if let Some(error) = response.error {
        return Err(error);
    }
    if !response.ready {
        return Err("冻结原图未就绪".into());
    }
    Ok(response)
}

fn write_native_crop(
    app: &AppHandle,
    payload: &UnifiedCaptureOverlayPayload,
    crop: Option<&PixelCrop>,
    path: &Path,
) -> Result<u64, String> {
    frame_command(
        app,
        &payload.id,
        serde_json::json!({
            "command": "crop", "id": payload.id, "displayId": payload.display_id,
            "outputDir": path.parent(), "outputPath": path, "crop": crop
        }),
    )
    .map(|response| response.duration_ms)
}

// 成功走原生路径时只产生选区 PNG，标注直接使用文件，复制时只解码这张小图。
fn save_selection(
    app: &AppHandle,
    payload: &UnifiedCaptureOverlayPayload,
    selection: &UnifiedCaptureSelection,
    output: &Path,
) -> Result<Option<image::DynamicImage>, String> {
    let started = Instant::now();
    let log = app.state::<LogStore>();
    if let Some((width, height)) = payload.pixels {
        let crop = calculate_pixel_crop(
            selection,
            width,
            height,
            payload.logical_width,
            payload.logical_height,
        )?;
        match write_native_crop(app, payload, Some(&crop), output) {
            Ok(native_ms)
                if image::image_dimensions(output).ok() == Some((crop.width, crop.height)) =>
            {
                let _ = log.append(LogLevel::Info, "capture", &format!(
                    "overlay-v2 crop mode=memory width={} height={} native_ms={native_ms} elapsed_ms={}",
                    crop.width, crop.height, started.elapsed().as_millis()
                ));
                return Ok(None);
            }
            result => {
                let _ = fs::remove_file(output);
                let _ = log.append(
                    LogLevel::Warn,
                    "capture",
                    &format!(
                        "overlay-v2 native crop fallback: {}",
                        result.err().unwrap_or_else(|| "选区尺寸不符".into())
                    ),
                );
                write_native_crop(app, payload, None, Path::new(&payload.image_path))
                    .map_err(|_| "冻结原图已失效，请重新截图".to_string())?;
            }
        }
    }
    let image =
        image::open(&payload.image_path).map_err(|error| format!("无法读取冻结截图：{error}"))?;
    let crop = calculate_pixel_crop(
        selection,
        image.width(),
        image.height(),
        payload.logical_width,
        payload.logical_height,
    )?;
    let cropped = image.crop_imm(crop.x, crop.y, crop.width, crop.height);
    cropped
        .save(output)
        .map_err(|error| format!("保存选区截图失败：{error}"))?;
    let _ = log.append(
        LogLevel::Info,
        "capture",
        &format!(
            "overlay-v2 crop mode=file elapsed_ms={}",
            started.elapsed().as_millis()
        ),
    );
    Ok(Some(cropped))
}

#[derive(Serialize)]
pub struct SelectionImage {
    path: String,
    width: u32,
    height: u32,
}

#[tauri::command]
pub async fn prepare_overlay_image(
    app: AppHandle,
    id: String,
    display_id: u32,
    selection: UnifiedCaptureSelection,
) -> Result<SelectionImage, String> {
    let payload = get_unified_capture_overlay(app.state(), display_id)
        .filter(|p| p.id == id && p.frame_ready && p.memory_backed)
        .ok_or("截图会话已失效")?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&payload.image_path).with_file_name(format!(
            "{}-{display_id}-edit-{}.png",
            payload.id,
            Utc::now().timestamp_micros()
        ));
        save_selection(&app, &payload, &selection, &path)?;
        let (width, height) = image::image_dimensions(&path).map_err(|e| e.to_string())?;
        Ok(SelectionImage {
            path: path.display().to_string(),
            width,
            height,
        })
    })
    .await
    .map_err(|error| format!("准备截图编辑选区失败：{error}"))?
}

fn create_selection_capture(
    app: &AppHandle,
    data_dir: &Path,
    payload: &UnifiedCaptureOverlayPayload,
    mode: &str,
    selection: &UnifiedCaptureSelection,
) -> Result<PreparedCapture, String> {
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let captures_dir = data_dir.join("captures");
    fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    let output_path = captures_dir.join(format!("Screenshot-region-{id}.png"));
    let cropped = match save_selection(app, payload, selection, &output_path)? {
        Some(image) => image,
        None => {
            let started = Instant::now();
            let image =
                image::open(&output_path).map_err(|error| format!("无法读取选区：{error}"))?;
            let _ = app.state::<LogStore>().append(
                LogLevel::Info,
                "capture",
                &format!(
                    "overlay-v2 decode selection_ms={}",
                    started.elapsed().as_millis()
                ),
            );
            image
        }
    };
    let record = CaptureRecord {
        id,
        path: output_path.display().to_string(),
        mode: mode.to_string(),
        captured_at: timestamp.to_rfc3339(),
        width: cropped.width(),
        height: cropped.height(),
        copied_to_clipboard: None,
        preview_data_url: String::new(),
    };
    Ok(PreparedCapture {
        record,
        image: cropped,
    })
}

fn calculate_pixel_crop(
    selection: &UnifiedCaptureSelection,
    image_width: u32,
    image_height: u32,
    logical_width: f64,
    logical_height: f64,
) -> Result<PixelCrop, String> {
    if !selection.x.is_finite()
        || !selection.y.is_finite()
        || !selection.width.is_finite()
        || !selection.height.is_finite()
        || selection.width <= 0.0
        || selection.height <= 0.0
    {
        return Err("截图选区无效".to_string());
    }
    if logical_width <= 0.0 || logical_height <= 0.0 {
        return Err("截图显示器尺寸无效".to_string());
    }
    let scale_x = image_width as f64 / logical_width;
    let scale_y = image_height as f64 / logical_height;
    let edge = |value: f64, scale: f64, maximum: u32| {
        (value * scale).round().clamp(0.0, maximum as f64) as u32
    };
    let left = edge(selection.x, scale_x, image_width);
    let top = edge(selection.y, scale_y, image_height);
    let right = edge(selection.x + selection.width, scale_x, image_width);
    let bottom = edge(selection.y + selection.height, scale_y, image_height);
    if right <= left || bottom <= top {
        return Err("截图选区小于一个像素".to_string());
    }
    Ok(PixelCrop {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    })
}

#[tauri::command]
pub fn get_unified_capture_overlay(
    state: tauri::State<'_, UnifiedCaptureOverlayState>,
    display_id: u32,
) -> Option<UnifiedCaptureOverlayPayload> {
    lock_session(&state).as_ref().and_then(|session| {
        session
            .displays
            .iter()
            .find(|display| display.payload.display_id == display_id)
            .map(|display| display.payload.clone())
    })
}

#[tauri::command]
pub fn notify_unified_capture_overlay_painted(
    state: State<'_, UnifiedCaptureOverlayPaintState>,
    id: String,
    display_id: u32,
) -> Result<(), String> {
    if state.mark(&id, display_id) {
        Ok(())
    } else {
        Err("截图覆盖层首帧通知已失效".to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayPointer {
    display_id: u32,
    x: f64,
    y: f64,
}

// 按键到达的是焦点窗口，鼠标可能已经移到了另一块屏幕。
#[tauri::command]
pub fn overlay_pointer(
    state: State<'_, UnifiedCaptureOverlayState>,
    id: String,
) -> Option<OverlayPointer> {
    #[cfg(target_os = "macos")]
    {
        use core_graphics::{
            event::CGEvent,
            event_source::{CGEventSource, CGEventSourceStateID},
        };
        let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState).ok()?;
        let point = CGEvent::new(source).ok()?.location();
        let guard = lock_session(&state);
        let session = guard.as_ref().filter(|s| {
            s.id == id
                && matches!(
                    s.intent,
                    UnifiedCaptureIntent::Region | UnifiedCaptureIntent::Gif
                )
        })?;
        session.displays.iter().find_map(|d| {
            let x = point.x - d.position_x;
            let y = point.y - d.position_y;
            ((0.0..d.payload.logical_width).contains(&x)
                && (0.0..d.payload.logical_height).contains(&y))
            .then_some(OverlayPointer {
                display_id: d.payload.display_id,
                x,
                y,
            })
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[tauri::command]
pub async fn sample_overlay_pixels(
    app: AppHandle,
    id: String,
    display_id: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
) -> Result<String, String> {
    let (w, h) = get_unified_capture_overlay(app.state(), display_id)
        .filter(|p| p.id == id && p.intent == "region" && p.frame_ready)
        .and_then(|p| p.pixels)
        .ok_or("冻结原图已失效")?;
    if x >= w || y >= h || !(1..=33).contains(&width) || !(1..=33).contains(&height) {
        return Err("取色区域无效".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let response = frame_command(
            &app,
            &id,
            serde_json::json!({
                "command":"sample", "id":id, "displayId":display_id, "outputDir":"",
                "crop": PixelCrop { x, y, width, height }
            }),
        )?;
        response.sample.ok_or_else(|| "未收到取色结果".to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn copy_overlay_color(app: AppHandle, id: String, color: String) -> Result<(), String> {
    if color.len() != 7
        || !color.starts_with('#')
        || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("颜色格式无效".into());
    }
    {
        let state = app.state::<UnifiedCaptureOverlayState>();
        let guard = lock_session(&state);
        guard
            .as_ref()
            .filter(|s| {
                s.id == id
                    && matches!(
                        s.intent,
                        UnifiedCaptureIntent::Region | UnifiedCaptureIntent::Gif
                    )
                    && !s.processing
                    && s.selected_display_id.is_none()
            })
            .ok_or("取色会话已结束")?;
        arboard::Clipboard::new()
            .and_then(|mut clipboard| clipboard.set_text(color))
            .map_err(|error| error.to_string())?;
    }
    close_unified_capture_overlay(app, id)
}

#[tauri::command]
pub async fn get_unified_window_candidates(
    app: AppHandle,
    id: String,
    display_id: u32,
) -> Result<Vec<crate::window_picker::PickerWindow>, String> {
    let state = app.state::<UnifiedCaptureOverlayState>();
    let display = {
        let session = lock_session(&state);
        let session = session
            .as_ref()
            .ok_or_else(|| "截图覆盖层已经关闭".to_string())?;
        if session.id != id {
            return Err("截图覆盖层请求已失效".to_string());
        }
        if !matches!(
            session.intent,
            UnifiedCaptureIntent::Region | UnifiedCaptureIntent::Gif
        ) {
            return Err("当前模式不支持窗口识别".to_string());
        }
        session
            .displays
            .iter()
            .find(|display| display.payload.display_id == display_id)
            .cloned()
            .ok_or_else(|| "截图显示器已经失效".to_string())?
    };
    if !app
        .state::<crate::settings::SettingsStore>()
        .snapshot()
        .window_snap
    {
        return Ok(vec![]);
    }
    tauri::async_runtime::spawn_blocking(move || {
        crate::window_picker::unified_windows(
            display.position_x,
            display.position_y,
            display.payload.logical_width,
            display.payload.logical_height,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn release_unified_capture_overlay(
    app: AppHandle,
    id: String,
    display_id: u32,
) -> Result<(), String> {
    let state = app.state::<UnifiedCaptureOverlayState>();
    let mut guard = lock_session(&state);
    let session = guard
        .as_mut()
        .filter(|s| s.id == id && !s.processing && s.selected_display_id == Some(display_id))
        .ok_or("当前选区已失效")?;
    app.emit(
        "capture-overlay-v2-selected",
        serde_json::json!({ "id": id, "displayId": null }),
    )
    .map_err(|error| error.to_string())?;
    session.selected_display_id = None;
    Ok(())
}

#[tauri::command]
pub fn claim_unified_capture_overlay(
    app: AppHandle,
    id: String,
    display_id: u32,
) -> Result<bool, String> {
    let state = app.state::<UnifiedCaptureOverlayState>();
    let claimed = {
        let mut session = lock_session(&state);
        let session = session
            .as_mut()
            .ok_or_else(|| "截图覆盖层已经关闭".to_string())?;
        if session.id != id {
            return Err("截图覆盖层请求已失效".to_string());
        }
        if session.processing {
            return Ok(false);
        }
        if !session
            .displays
            .iter()
            .any(|display| display.payload.display_id == display_id)
        {
            return Err("截图显示器已经失效".to_string());
        }
        match session.selected_display_id {
            Some(selected) if selected != display_id => false,
            Some(_) => true,
            None => {
                session.selected_display_id = Some(display_id);
                true
            }
        }
    };
    if claimed {
        app.emit(
            "capture-overlay-v2-selected",
            OverlayFrameReadyEvent { id, display_id },
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(claimed)
}

#[tauri::command]
pub async fn complete_unified_capture_selection(
    app: AppHandle,
    id: String,
    display_id: u32,
    selection: UnifiedCaptureSelection,
    action: UnifiedCaptureAction,
) -> Result<CaptureRecord, String> {
    let (payload, source_app, intent) = begin_completion(&app, &id, display_id)?;
    let result = complete_selection_inner(
        app.clone(),
        payload,
        source_app,
        intent.record_mode().to_string(),
        selection,
        action,
    )
    .await;
    if result.is_err() {
        end_completion(&app);
    }
    result
}

#[tauri::command]
pub fn start_unified_long_capture(
    app: AppHandle,
    gif: Option<bool>,
    gif_start: Option<crate::gif_capture::Start>,
    id: String,
    display_id: u32,
    selection: UnifiedCaptureSelection,
) -> Result<(), String> {
    let state = app.state::<UnifiedCaptureOverlayState>();
    let restore_main_window = {
        let session = lock_session(&state);
        let session = session
            .as_ref()
            .ok_or_else(|| "截图覆盖层已经关闭".to_string())?;
        if session.id != id {
            return Err("截图覆盖层请求已失效".to_string());
        }
        if session.processing {
            return Err("截图正在处理中，请稍候".to_string());
        }
        session.restore_main_window
    };
    let (_, source_app, _) = begin_completion(&app, &id, display_id)?;
    cleanup_overlay(&app, false);
    if gif.unwrap_or(false) {
        crate::gif_capture::launch(
            app,
            display_id,
            selection,
            source_app,
            restore_main_window,
            gif_start,
        );
        return Ok(());
    }
    crate::long_capture::start_background_from_region(
        app,
        crate::long_capture::LongCaptureRegion {
            display_id,
            x: selection.x,
            y: selection.y,
            width: selection.width,
            height: selection.height,
        },
        source_app,
        restore_main_window,
    );
    Ok(())
}

#[tauri::command]
pub async fn complete_unified_annotated_capture(
    app: AppHandle,
    request: Request<'_>,
) -> Result<CaptureRecord, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("标注截图数据格式无效".to_string());
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let id = header("x-capture-id").ok_or_else(|| "缺少覆盖层截图 ID".to_string())?;
    let display_id = header("x-display-id")
        .ok_or_else(|| "缺少覆盖层显示器 ID".to_string())?
        .parse::<u32>()
        .map_err(|error| format!("覆盖层显示器 ID 无效：{error}"))?;
    let action = UnifiedCaptureAction::parse(
        &header("x-capture-action").ok_or_else(|| "缺少覆盖层截图动作".to_string())?,
    )?;
    let bytes = bytes.clone();
    let (_, source_app, intent) = begin_completion(&app, &id, display_id)?;
    let result = complete_annotated_capture_inner(
        app.clone(),
        source_app,
        intent.record_mode().to_string(),
        action,
        bytes,
    )
    .await;
    if result.is_err() {
        end_completion(&app);
    }
    result
}

async fn complete_annotated_capture_inner(
    app: AppHandle,
    source_app: SourceApp,
    mode: String,
    action: UnifiedCaptureAction,
    bytes: Vec<u8>,
) -> Result<CaptureRecord, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        create_annotated_capture(&data_dir, &mode, bytes)
    })
    .await
    .map_err(|error| format!("保存标注截图任务异常：{error}"))??;
    complete_prepared_capture(app, source_app, action, prepared).await
}

fn create_annotated_capture(
    data_dir: &Path,
    mode: &str,
    bytes: Vec<u8>,
) -> Result<PreparedCapture, String> {
    let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
        .map_err(|error| format!("标注截图格式无效：{error}"))?;
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return Err("标注截图尺寸无效".to_string());
    }
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let captures_dir = data_dir.join("captures");
    fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    let output_path = captures_dir.join(format!("Screenshot-region-{id}.png"));
    fs::write(&output_path, bytes).map_err(|error| format!("保存标注截图失败：{error}"))?;
    let record = CaptureRecord {
        id,
        path: output_path.display().to_string(),
        mode: mode.to_string(),
        captured_at: timestamp.to_rfc3339(),
        width,
        height,
        copied_to_clipboard: None,
        preview_data_url: String::new(),
    };
    Ok(PreparedCapture { record, image })
}

#[tauri::command]
pub fn close_unified_capture_overlay(app: AppHandle, id: String) -> Result<(), String> {
    if !lock_session(&app.state::<UnifiedCaptureOverlayState>())
        .as_ref()
        .is_some_and(|session| session.id == id)
    {
        return Ok(());
    }
    cleanup_overlay(&app, true);
    if let Some(state) = app.try_state::<NativeSelectionState>() {
        state.finish();
    }
    if let Some(store) = app.try_state::<LogStore>() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            "unified capture overlay v2 closed",
        );
    }
    Ok(())
}

pub fn cleanup_on_exit(app: &AppHandle) {
    shutdown_resident_freeze_helper(app);
    cleanup_overlay(app, false);
    if let Some(state) = app.try_state::<NativeSelectionState>() {
        state.finish();
    }
}

fn shutdown_resident_freeze_helper(app: &AppHandle) {
    if let Some(state) = app.try_state::<ResidentFreezeHelperState>() {
        *state
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

pub fn cleanup_after_window_destroyed(app: &AppHandle, label: &str) {
    if !lock_session(&app.state::<UnifiedCaptureOverlayState>())
        .as_ref()
        .is_some_and(|s| {
            s.displays
                .iter()
                .any(|d| overlay_window_label(d.payload.display_id) == label)
        })
    {
        return;
    }
    cleanup_overlay(app, true);
    if let Some(state) = app.try_state::<NativeSelectionState>() {
        state.finish();
    }
}

pub fn cleanup_stale_previews(app: &AppHandle, before: SystemTime) {
    let Ok(data_dir) = app.path().app_data_dir() else {
        return;
    };
    let preview_dir = data_dir.join("frozen-v2");
    let Ok(entries) = fs::read_dir(&preview_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let stale = fs::symlink_metadata(&path)
            .and_then(|metadata| metadata.modified())
            .map(|modified| modified < before)
            .unwrap_or(false);
        if !stale {
            continue;
        }
        let result = if path.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        if let Err(error) = result {
            if let Some(store) = app.try_state::<LogStore>() {
                let _ = store.append(
                    LogLevel::Warn,
                    "capture",
                    &format!(
                        "stale overlay-v2 preview cleanup failed path={}: {error}",
                        path.display()
                    ),
                );
            }
        }
    }
}

fn set_session(
    app: &AppHandle,
    id: String,
    displays: Vec<UnifiedCaptureOverlayDisplay>,
    source_app: SourceApp,
    restore_main_window: bool,
    intent: UnifiedCaptureIntent,
) {
    let state = app.state::<UnifiedCaptureOverlayState>();
    *lock_session(&state) = Some(UnifiedCaptureOverlaySession {
        id,
        displays,
        source_app,
        processing: false,
        selected_display_id: None,
        restore_main_window,
        intent,
    });
}

fn cleanup_overlay(app: &AppHandle, restore_main_requested: bool) {
    let mut display_ids = Vec::new();
    let mut restore_main_window = false;
    if let Some(state) = app.try_state::<UnifiedCaptureOverlayState>() {
        if let Some(session) = lock_session(&state).take() {
            restore_main_window = restore_main_requested && session.restore_main_window;
            if session.displays.iter().any(|d| d.payload.memory_backed) {
                let id = session.id.clone();
                let worker = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = frame_command(
                        &worker,
                        &id,
                        serde_json::json!({
                            "id": id, "command": "release", "outputDir": ""
                        }),
                    );
                });
            }
            let _ = app.emit("capture-overlay-v2-ended", &session.id);
            display_ids = session
                .displays
                .iter()
                .map(|display| display.payload.display_id)
                .collect();
            for display in session.displays {
                remove_file(&display.payload.image_path);
            }
        }
    }
    close_overlay_windows(app, &display_ids);
    close_all_overlay_windows(app);
    if let Ok(data_dir) = app.path().app_data_dir() {
        let preview_dir = data_dir.join("frozen-v2");
        if preview_dir.exists() {
            let _ = fs::remove_dir_all(preview_dir);
        }
    }
    if restore_main_window {
        show_main_window(app);
    }
}

fn hide_main_window(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let visible = window.is_visible().unwrap_or(false);
    if visible {
        let _ = window.hide();
    }
    visible
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
    }
}

fn close_overlay_windows(app: &AppHandle, display_ids: &[u32]) {
    for display_id in display_ids {
        if let Some(window) = app.get_webview_window(&overlay_window_label(*display_id)) {
            let _ = window.hide();
        }
    }
}

fn close_all_overlay_windows(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if is_overlay_window_label(&label) {
            let _ = window.hide();
        }
    }
}

fn hide_all_overlay_windows(app: &AppHandle) {
    close_all_overlay_windows(app);
}

fn remove_files(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            let _ = fs::remove_file(path);
        }
    }
}

fn remove_file(path: &str) {
    let _ = fs::remove_file(PathBuf::from(path));
}

pub(crate) fn is_capturing(app: &AppHandle) -> bool {
    app.state::<NativeSelectionState>().active()
        || lock_session(&app.state::<UnifiedCaptureOverlayState>()).is_some()
}
fn lock_session<'a>(
    state: &'a tauri::State<'_, UnifiedCaptureOverlayState>,
) -> std::sync::MutexGuard<'a, Option<UnifiedCaptureOverlaySession>> {
    state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::ImageFormat;
    use std::io::Cursor;

    #[test]
    fn converts_retina_selection_to_pixel_crop() {
        let selection = UnifiedCaptureSelection {
            x: 10.0,
            y: 20.0,
            width: 300.0,
            height: 200.0,
        };

        assert_eq!(
            calculate_pixel_crop(&selection, 4000, 2000, 2000.0, 1000.0).unwrap(),
            PixelCrop {
                x: 20,
                y: 40,
                width: 600,
                height: 400,
            }
        );
    }

    #[test]
    fn clamps_selection_to_frozen_image_bounds() {
        let selection = UnifiedCaptureSelection {
            x: 40.0,
            y: 40.0,
            width: 40.0,
            height: 40.0,
        };

        assert_eq!(
            calculate_pixel_crop(&selection, 100, 100, 50.0, 50.0).unwrap(),
            PixelCrop {
                x: 80,
                y: 80,
                width: 20,
                height: 20,
            }
        );
    }

    #[test]
    fn rejects_subpixel_or_invalid_selection() {
        let selection = UnifiedCaptureSelection {
            x: 0.0,
            y: 0.0,
            width: 0.1,
            height: 10.0,
        };
        assert!(calculate_pixel_crop(&selection, 100, 100, 100.0, 100.0).is_err());

        let invalid = UnifiedCaptureSelection {
            x: f64::NAN,
            y: 0.0,
            width: 10.0,
            height: 10.0,
        };
        assert!(calculate_pixel_crop(&invalid, 100, 100, 100.0, 100.0).is_err());
    }

    #[test]
    fn builds_overlay_geometry_for_retina_and_offset_displays() {
        let display = build_overlay_display(
            "freeze-1".to_string(),
            FreezeHelperDisplay {
                display_id: 2,
                image_path: "/tmp/display-2.png".to_string(),
                preview_path: "/tmp/display-2-preview.png".to_string(),
                pixel_width: None,
                pixel_height: None,
                logical_width: 1280.0,
                logical_height: 720.0,
                scale: 2.0,
                position_x: -123.0,
                position_y: 456.0,
                appkit_x: -123.0,
                appkit_y: 1776.0,
                appkit_width: 1280.0,
                appkit_height: 720.0,
            },
            true,
        )
        .unwrap();

        assert!(!display.payload.memory_backed);
        assert_eq!(display.payload.id, "freeze-1");
        assert_eq!(display.payload.display_id, 2);
        assert_eq!(
            display.appkit_frame,
            AppKitFrame {
                x: -123.0,
                y: 1776.0,
                width: 1280.0,
                height: 720.0,
            }
        );
    }

    #[test]
    fn recognizes_only_overlay_window_labels() {
        assert!(is_overlay_window_label("capture-overlay-v2"));
        assert!(is_overlay_window_label("capture-overlay-v2-2"));
        assert!(!is_overlay_window_label("main"));
        assert!(!is_overlay_window_label("capture-overlay-v2-extra"));
    }

    #[test]
    fn parses_all_unified_capture_intents() {
        assert_eq!(
            UnifiedCaptureIntent::from_mode("region").unwrap(),
            UnifiedCaptureIntent::Region
        );
        assert_eq!(
            UnifiedCaptureIntent::from_mode("window").unwrap(),
            UnifiedCaptureIntent::Region
        );
        assert_eq!(
            UnifiedCaptureIntent::from_mode("fullscreen").unwrap(),
            UnifiedCaptureIntent::Fullscreen
        );
        assert_eq!(
            UnifiedCaptureIntent::from_mode("long").unwrap(),
            UnifiedCaptureIntent::Long
        );
        assert_eq!(
            UnifiedCaptureIntent::from_mode("ocr").unwrap(),
            UnifiedCaptureIntent::Ocr
        );
        assert_eq!(
            UnifiedCaptureIntent::from_mode("silent-ocr").unwrap(),
            UnifiedCaptureIntent::SilentOcr
        );
    }

    #[test]
    fn silent_ocr_action_accepts_the_overlay_intent_and_legacy_spelling() {
        let intent = UnifiedCaptureIntent::SilentOcr.query_value();
        assert_eq!(intent, "silent-ocr");
        for name in [intent, "silentOcr"] {
            let action = serde_json::from_value::<UnifiedCaptureAction>(serde_json::json!(name));
            assert!(
                matches!(action, Ok(UnifiedCaptureAction::SilentOcr)),
                "{action:?}"
            );
            assert!(matches!(
                UnifiedCaptureAction::parse(name),
                Ok(UnifiedCaptureAction::SilentOcr)
            ));
        }
        assert!(UnifiedCaptureAction::parse("invalid").is_err());
    }

    #[test]
    fn deserializes_appkit_frame_keys_from_helper() {
        let display: FreezeHelperDisplay = serde_json::from_value(serde_json::json!({
            "displayId": 2,
            "imagePath": "/tmp/display-2.png",
            "pixelWidth": 2560,
            "pixelHeight": 1440,
            "logicalWidth": 1280.0,
            "logicalHeight": 720.0,
            "scale": 2.0,
            "positionX": -123.0,
            "positionY": 456.0,
            "appKitX": -123.0,
            "appKitY": 1776.0,
            "appKitWidth": 1280.0,
            "appKitHeight": 720.0
        }))
        .unwrap();

        assert_eq!(display.appkit_x, -123.0);
        assert_eq!(display.appkit_y, 1776.0);
        assert_eq!(display.appkit_width, 1280.0);
        assert_eq!(display.appkit_height, 720.0);
        let payload = build_overlay_display("freeze-a".into(), display, true)
            .unwrap()
            .payload;
        assert_eq!(payload.pixels, Some((2560, 1440)));
        let json = serde_json::to_value(payload).unwrap();
        assert_eq!(json["memoryBacked"], true);
        assert!(json.get("pixels").is_none());
    }

    #[test]
    fn late_paint_from_previous_page_cannot_unlock_new_session() {
        let paints = UnifiedCaptureOverlayPaintState::default();
        let _old = paints.register("old");
        let receiver = paints.register("new");
        assert!(!paints.mark("old", 1));
        assert!(paints.mark("new", 1));
        assert!(paints.mark("new", 1));
        assert!(paints.mark("new", 2));
        assert_eq!(
            wait_for_overlay_paint(receiver, 2, Duration::from_millis(100)),
            HashSet::from([1, 2])
        );
        paints.clear("new");
        assert!(!paints.mark("new", 1));
    }

    #[test]
    fn stores_and_records_annotated_capture_png() {
        let directory = tempfile::tempdir().unwrap();
        let database = Database::open_in_memory(directory.path().join("assets")).unwrap();
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(12, 8)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();

        let prepared =
            create_annotated_capture(directory.path(), "region", bytes.into_inner()).unwrap();
        let record = prepared.record;
        database
            .insert_capture_batch(&[history_item(&record, &SourceApp::default())])
            .unwrap();
        database
            .save_capture_preview(&record.id, &prepared.image)
            .unwrap();

        assert_eq!((record.width, record.height), (12, 8));
        assert!(Path::new(&record.path).is_file());
        assert!(database
            .get_activity(&record.id)
            .unwrap()
            .preview_path
            .is_some());
    }
}
