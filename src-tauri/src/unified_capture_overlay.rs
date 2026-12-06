use chrono::Utc;
use image::GenericImageView;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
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
    Window,
    Fullscreen,
    Long,
    Ocr,
    SilentOcr,
}

impl UnifiedCaptureIntent {
    pub fn from_mode(mode: &str) -> Result<Self, String> {
        match mode {
            "region" => Ok(Self::Region),
            "window" => Ok(Self::Window),
            "fullscreen" => Ok(Self::Fullscreen),
            "long" => Ok(Self::Long),
            "ocr" => Ok(Self::Ocr),
            "silent-ocr" => Ok(Self::SilentOcr),
            _ => Err(format!("不支持的统一截图模式：{mode}")),
        }
    }

    fn query_value(self) -> &'static str {
        match self {
            Self::Region => "region",
            Self::Window => "window",
            Self::Fullscreen => "fullscreen",
            Self::Long => "long",
            Self::Ocr => "ocr",
            Self::SilentOcr => "silent-ocr",
        }
    }

    fn record_mode(self) -> &'static str {
        match self {
            Self::Window => "window",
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
#[serde(rename_all = "camelCase")]
pub enum UnifiedCaptureAction {
    Copy,
    Edit,
    Long,
    Ocr,
    Pin,
    Save,
    SilentOcr,
    Translate,
}

impl UnifiedCaptureAction {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "copy" => Ok(Self::Copy),
            "edit" => Ok(Self::Edit),
            "long" => Ok(Self::Long),
            "ocr" => Ok(Self::Ocr),
            "pin" => Ok(Self::Pin),
            "save" => Ok(Self::Save),
            "silent-ocr" => Ok(Self::SilentOcr),
            "translate" => Ok(Self::Translate),
            _ => Err(format!("不支持的统一截图动作：{value}")),
        }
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

#[derive(Debug, PartialEq, Eq)]
struct PixelCrop {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FreezeHelperDisplay {
    display_id: u32,
    image_path: String,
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
    id: String,
    displays: Vec<FreezeHelperDisplay>,
    preferred_display_id: Option<u32>,
    duration_ms: u64,
    screen_duration_ms: Option<u64>,
    capture_duration_ms: Option<u64>,
    write_duration_ms: Option<u64>,
    error: Option<String>,
}

pub fn start_background(app: AppHandle, intent: UnifiedCaptureIntent) {
    let state = app.state::<NativeSelectionState>().inner().clone();
    let store = app.state::<LogStore>().inner().clone();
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
    let restore_main_window = hide_main_window(&app);
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!("overlay-v2 main window hidden={restore_main_window}"),
    );
    let started_at = Instant::now();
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
    })
    .to_string();
    let helper_started = Instant::now();
    let helper_result = tauri::async_runtime::spawn_blocking(move || {
        Command::new(helper)
            .arg("--freeze-preview")
            .arg(request)
            .output()
    })
    .await
    .map_err(|error| format!("冻结抓帧任务异常：{error}"))?
    .map_err(|error| format!("无法启动冻结抓帧：{error}"));
    let output = match helper_result {
        Ok(output) if output.status.success() => output,
        Ok(output) => {
            remove_files(&data_dir);
            return Err(format!(
                "冻结抓帧 helper 退出异常：{}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        Err(error) => {
            remove_files(&data_dir);
            return Err(error);
        }
    };
    let response: FreezeHelperResponse = match serde_json::from_slice(&output.stdout) {
        Ok(response) => response,
        Err(error) => {
            remove_files(&data_dir);
            return Err(format!("冻结抓帧响应无效：{error}"));
        }
    };
    if let Some(error) = response.error {
        remove_files(&data_dir);
        return Err(error);
    }
    if response.id != id {
        remove_files(&data_dir);
        return Err("冻结抓帧响应 ID 不匹配".to_string());
    }
    let displays = response
        .displays
        .into_iter()
        .map(|display| build_overlay_display(id.clone(), display))
        .collect::<Result<Vec<_>, _>>()?;
    if displays.is_empty() {
        remove_files(&data_dir);
        return Err("冻结抓帧没有返回显示器".to_string());
    }
    let source_app = source_app_task
        .await
        .map_err(|error| format!("读取截图来源应用失败：{error}"))?;
    if let Some(store) = app.try_state::<LogStore>() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "overlay-v2 frozen displays={} backend_ms={} helper_ms={} helper_total_ms={} screen_ms={} capture_ms={} write_ms={}",
                displays.len(),
                started_at.elapsed().as_millis(),
                helper_started.elapsed().as_millis(),
                response.duration_ms,
                response.screen_duration_ms.unwrap_or_default(),
                response.capture_duration_ms.unwrap_or_default(),
                response.write_duration_ms.unwrap_or_default()
            ),
        );
        let _ = store.append(
            LogLevel::Info,
            "capture",
            &format!(
                "overlay-v2 source app={} bundle={}",
                source_app.name.as_deref().unwrap_or("unknown"),
                source_app.bundle_id.as_deref().unwrap_or("unknown")
            ),
        );
    }
    close_all_overlay_windows(&app);
    set_session(
        &app,
        id.clone(),
        displays.clone(),
        source_app,
        restore_main_window,
        intent,
    );

    let mut windows = Vec::with_capacity(displays.len());
    for display in &displays {
        let label = overlay_window_label(display.payload.display_id);
        let url = format!(
            "index.html?window=capture-overlay-v2&displayId={}&intent={}",
            display.payload.display_id,
            intent.query_value()
        );
        let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
            .title(format!(
                "CorgiBox Capture Overlay V2 Display {}",
                display.payload.display_id
            ))
            .inner_size(
                display.payload.logical_width,
                display.payload.logical_height,
            )
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .build()
            .map_err(|error| error.to_string())?;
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

    for (_, window) in &windows {
        window.show().map_err(|error| error.to_string())?;
    }
    let focus_display_id = response
        .preferred_display_id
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
                "overlay-v2 shown backend_ms={} displays={} preferred={}",
                started_at.elapsed().as_millis(),
                windows.len(),
                focus_display_id.unwrap_or_default(),
            ),
        );
    }
    Ok(())
}

fn build_overlay_display(
    id: String,
    display: FreezeHelperDisplay,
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
        return Err(format!("显示器 {} 的冻结尺寸无效", display.display_id));
    }
    #[cfg(not(target_os = "macos"))]
    let scale = display.scale.max(0.1);
    Ok(UnifiedCaptureOverlayDisplay {
        payload: UnifiedCaptureOverlayPayload {
            id,
            display_id: display.display_id,
            image_path: display.image_path,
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
    let database = app.state::<Database>().inner().clone();
    let record = tauri::async_runtime::spawn_blocking(move || {
        create_selection_capture(
            &data_dir,
            &payload,
            &mode,
            &selection,
            &source_app,
            &database,
        )
    })
    .await
    .map_err(|error| format!("保存统一截图选区任务异常：{error}"))??;

    let store = app.state::<LogStore>().inner().clone();
    let database = app.state::<Database>().inner().clone();
    let finalized =
        capture::finalize_capture_record(app.clone(), store.clone(), database, record).await?;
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
        UnifiedCaptureAction::Pin => crate::windows::show_pinned_capture(
            app,
            &record.id,
            &record.path,
            record.width,
            record.height,
        )
        .map_err(|error| format!("贴图失败：{error}；截图已保留在历史记录")),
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
        .set_title("另存截图")
        .set_file_name(file_name)
        .add_filter("PNG 图片", &["png"])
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

fn create_selection_capture(
    data_dir: &Path,
    payload: &UnifiedCaptureOverlayPayload,
    mode: &str,
    selection: &UnifiedCaptureSelection,
    source_app: &SourceApp,
    database: &Database,
) -> Result<CaptureRecord, String> {
    let image =
        image::open(&payload.image_path).map_err(|error| format!("无法读取冻结截图：{error}"))?;
    let crop = calculate_pixel_crop(
        selection,
        image.width(),
        image.height(),
        payload.logical_width,
        payload.logical_height,
    )?;
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let captures_dir = data_dir.join("captures");
    fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    let output_path = captures_dir.join(format!("Screenshot-region-{id}.png"));
    image
        .crop_imm(crop.x, crop.y, crop.width, crop.height)
        .save(&output_path)
        .map_err(|error| format!("保存选区截图失败：{error}"))?;
    let record = CaptureRecord {
        id,
        path: output_path.display().to_string(),
        mode: mode.to_string(),
        captured_at: timestamp.to_rfc3339(),
        width: crop.width,
        height: crop.height,
        copied_to_clipboard: None,
        preview_data_url: String::new(),
    };
    if let Err(error) = database.insert_capture(NewCapture {
        id: record.id.clone(),
        path: record.path.clone(),
        mode: record.mode.clone(),
        width: record.width,
        height: record.height,
        copied_to_clipboard: false,
        created_at: record.captured_at.clone(),
        source_app_name: source_app.name.clone(),
        source_app_bundle_id: source_app.bundle_id.clone(),
        source_app_icon_path: source_app.icon_path.clone(),
    }) {
        let _ = fs::remove_file(&output_path);
        return Err(format!("保存截图历史失败：{error}"));
    }
    Ok(record)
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
pub fn get_unified_window_candidates(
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
        if session.intent != UnifiedCaptureIntent::Window {
            return Err("当前不是窗口截图模式".to_string());
        }
        session
            .displays
            .iter()
            .find(|display| display.payload.display_id == display_id)
            .cloned()
            .ok_or_else(|| "截图显示器已经失效".to_string())?
    };
    crate::window_picker::unified_windows(
        display.position_x,
        display.position_y,
        display.payload.logical_width,
        display.payload.logical_height,
    )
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
        app.emit("capture-overlay-v2-selected", display_id)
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
    let database = app.state::<Database>().inner().clone();
    let record = tauri::async_runtime::spawn_blocking(move || {
        create_annotated_capture(&data_dir, &source_app, &mode, &database, bytes)
    })
    .await
    .map_err(|error| format!("保存标注截图任务异常：{error}"))??;

    let store = app.state::<LogStore>().inner().clone();
    let database = app.state::<Database>().inner().clone();
    let finalized =
        capture::finalize_capture_record(app.clone(), store.clone(), database, record).await?;
    dispatch_action(&app, action, &finalized)?;
    let _ = app.emit("capture-completed", &finalized);
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "overlay-v2 annotated action applied action={:?} capture={} width={} height={}",
            action, finalized.id, finalized.width, finalized.height
        ),
    );
    Ok(finalized)
}

fn create_annotated_capture(
    data_dir: &Path,
    source_app: &SourceApp,
    mode: &str,
    database: &Database,
    bytes: Vec<u8>,
) -> Result<CaptureRecord, String> {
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
    if let Err(error) = database.insert_capture(NewCapture {
        id: record.id.clone(),
        path: record.path.clone(),
        mode: record.mode.clone(),
        width: record.width,
        height: record.height,
        copied_to_clipboard: false,
        created_at: record.captured_at.clone(),
        source_app_name: source_app.name.clone(),
        source_app_bundle_id: source_app.bundle_id.clone(),
        source_app_icon_path: source_app.icon_path.clone(),
    }) {
        let _ = fs::remove_file(&output_path);
        return Err(format!("保存截图历史失败：{error}"));
    }
    Ok(record)
}

#[tauri::command]
pub fn close_unified_capture_overlay(app: AppHandle) -> Result<(), String> {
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
    cleanup_overlay(app, false);
    if let Some(state) = app.try_state::<NativeSelectionState>() {
        state.finish();
    }
}

pub fn cleanup_after_window_destroyed(app: &AppHandle) {
    cleanup_overlay(app, true);
    if let Some(state) = app.try_state::<NativeSelectionState>() {
        state.finish();
    }
}

pub fn cleanup_stale_previews(app: &AppHandle) {
    let Ok(data_dir) = app.path().app_data_dir() else {
        return;
    };
    let preview_dir = data_dir.join("frozen-v2");
    if preview_dir.exists() {
        if let Err(error) = fs::remove_dir_all(&preview_dir) {
            if let Some(store) = app.try_state::<LogStore>() {
                let _ = store.append(
                    LogLevel::Warn,
                    "capture",
                    &format!("stale overlay-v2 preview cleanup failed: {error}"),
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
            let _ = window.close();
        }
    }
}

fn close_all_overlay_windows(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if is_overlay_window_label(&label) {
            let _ = window.hide();
            let _ = window.close();
        }
    }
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
        )
        .unwrap();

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
            UnifiedCaptureIntent::Window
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
    fn deserializes_appkit_frame_keys_from_helper() {
        let display: FreezeHelperDisplay = serde_json::from_value(serde_json::json!({
            "displayId": 2,
            "imagePath": "/tmp/display-2.png",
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
    }

    #[test]
    fn stores_and_records_annotated_capture_png() {
        let directory = tempfile::tempdir().unwrap();
        let database = Database::open_in_memory(directory.path().join("assets")).unwrap();
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(12, 8)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();

        let record = create_annotated_capture(
            directory.path(),
            &SourceApp::default(),
            "region",
            &database,
            bytes.into_inner(),
        )
        .unwrap();

        assert_eq!((record.width, record.height), (12, 8));
        assert!(Path::new(&record.path).is_file());
        assert!(database.get_activity(&record.id).is_ok());
    }
}
