use crate::capture::{self, CaptureMode, CaptureRecord};
use crate::logging::{LogLevel, LogStore};
use crate::storage::{Database, NewCapture};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const RESIDENT_REQUEST_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Clone, Default)]
pub struct NativeSelectionState {
    running: Arc<AtomicBool>,
}

impl NativeSelectionState {
    pub(crate) fn try_begin(&self) -> bool {
        self.running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub(crate) fn finish(&self) {
        self.running.store(false, Ordering::Release);
    }
}

struct ResidentProcess {
    generation: u64,
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
struct ResidentSharedState {
    process: Option<ResidentProcess>,
    response: Option<SelectionResponse>,
    failure: Option<String>,
}

struct ResidentSelectionInner {
    helper: Option<PathBuf>,
    log: LogStore,
    generation: AtomicU64,
    state: Mutex<ResidentSharedState>,
    ready: Condvar,
}

fn terminate_process(state: &mut ResidentSharedState) {
    if let Some(mut process) = state.process.take() {
        let _ = process.child.kill();
        let _ = process.child.wait();
    }
}

#[derive(Clone)]
pub struct ResidentSelectionClient {
    inner: Arc<ResidentSelectionInner>,
}

impl ResidentSelectionClient {
    pub fn start(helper: Option<PathBuf>, log: LogStore) -> Self {
        let client = Self {
            inner: Arc::new(ResidentSelectionInner {
                helper,
                log,
                generation: AtomicU64::new(1),
                state: Mutex::new(ResidentSharedState::default()),
                ready: Condvar::new(),
            }),
        };
        if let Err(error) = client.ensure_process() {
            let _ = client.inner.log.append(
                LogLevel::Warn,
                "capture",
                &format!("resident selection helper unavailable: {error}"),
            );
        }
        client
    }

    fn ensure_process(&self) -> Result<(), String> {
        {
            let mut state = self.inner.state.lock().unwrap();
            if let Some(process) = state.process.as_mut() {
                match process.child.try_wait() {
                    Ok(None) => return Ok(()),
                    Ok(Some(status)) => {
                        let _ = self.inner.log.append(
                            LogLevel::Warn,
                            "capture",
                            &format!("resident selection helper exited status={status}"),
                        );
                        state.process = None;
                    }
                    Err(error) => {
                        state.process = None;
                        self.inner
                            .log
                            .append(
                                LogLevel::Warn,
                                "capture",
                                &format!("resident helper status check failed: {error}"),
                            )
                            .ok();
                    }
                }
            }
        }
        self.spawn_process()
    }

    pub fn shutdown(&self) {
        let mut state = self.inner.state.lock().unwrap();
        if state.process.is_some() {
            terminate_process(&mut state);
            let _ = self.inner.log.append(
                LogLevel::Info,
                "capture",
                "resident selection helper stopped",
            );
        }
        self.inner.ready.notify_all();
    }

    fn spawn_process(&self) -> Result<(), String> {
        let helper = self
            .inner
            .helper
            .as_ref()
            .ok_or_else(|| "找不到原生截图 helper".to_string())?;
        let mut child = Command::new(helper)
            .arg("--resident")
            .env("CORGIBOX_PARENT_PID", std::process::id().to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("无法启动常驻截图 helper：{error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "常驻截图 helper 缺少 stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "常驻截图 helper 缺少 stdout".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "常驻截图 helper 缺少 stderr".to_string())?;
        let generation = self.inner.generation.fetch_add(1, Ordering::AcqRel);
        {
            let mut state = self.inner.state.lock().unwrap();
            state.process = Some(ResidentProcess {
                generation,
                child,
                stdin,
            });
            state.response = None;
            state.failure = None;
        }

        let shared = self.inner.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                match line {
                    Ok(line) => match serde_json::from_str::<SelectionResponse>(&line) {
                        Ok(response) => {
                            let mut state = shared.state.lock().unwrap();
                            if state.process.as_ref().map(|process| process.generation)
                                == Some(generation)
                            {
                                state.response = Some(response);
                                shared.ready.notify_all();
                            }
                        }
                        Err(error) => {
                            let mut state = shared.state.lock().unwrap();
                            if state.process.as_ref().map(|process| process.generation)
                                == Some(generation)
                            {
                                state.failure = Some(format!("常驻截图 helper 响应无效：{error}"));
                                shared.ready.notify_all();
                            }
                        }
                    },
                    Err(error) => {
                        let mut state = shared.state.lock().unwrap();
                        if state.process.as_ref().map(|process| process.generation)
                            == Some(generation)
                        {
                            state.failure = Some(format!("读取截图 helper 输出失败：{error}"));
                            shared.ready.notify_all();
                        }
                        break;
                    }
                }
            }
            let mut state = shared.state.lock().unwrap();
            if state.process.as_ref().map(|process| process.generation) == Some(generation) {
                state
                    .failure
                    .get_or_insert_with(|| "常驻截图 helper 已退出".to_string());
                shared.ready.notify_all();
            }
        });

        let log = self.inner.log.clone();
        let shared = self.inner.clone();
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else {
                    break;
                };
                if !line.trim().is_empty() {
                    let _ = log.append(LogLevel::Info, "capture", &line);
                }
            }
            let _ = shared;
        });
        let _ = self.inner.log.append(
            LogLevel::Info,
            "capture",
            &format!("resident selection helper started generation={generation}"),
        );
        Ok(())
    }

    fn request(&self, request: &SelectionRequest) -> Result<SelectionResponse, String> {
        self.ensure_process()?;
        let payload = serde_json::to_string(request).map_err(|error| error.to_string())?;
        let mut state = self.inner.state.lock().unwrap();
        state.response = None;
        state.failure = None;
        {
            let write_result = state
                .process
                .as_mut()
                .ok_or_else(|| "常驻截图 helper 未启动".to_string())
                .and_then(|process| {
                    writeln!(process.stdin, "{payload}")
                        .and_then(|_| process.stdin.flush())
                        .map_err(|error| error.to_string())
                });
            if let Err(error) = write_result {
                terminate_process(&mut state);
                return Err(format!("发送截图请求失败：{error}"));
            }
        }

        let deadline = Instant::now() + RESIDENT_REQUEST_TIMEOUT;
        loop {
            if let Some(response) = state.response.take() {
                if response.id == request.id {
                    return Ok(response);
                }
                state.failure = Some("截图 helper 返回了不匹配的请求 ID".to_string());
            }
            if let Some(error) = state.failure.take() {
                terminate_process(&mut state);
                return Err(error);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                terminate_process(&mut state);
                return Err("截图 helper 响应超时，已准备下一次重启".to_string());
            }
            let (next_state, wait) = self
                .inner
                .ready
                .wait_timeout(state, remaining)
                .map_err(|_| "截图 helper 等待锁失败".to_string())?;
            state = next_state;
            if wait.timed_out() {
                terminate_process(&mut state);
                return Err("截图 helper 响应超时，已准备下一次重启".to_string());
            }
        }
    }
}

impl Drop for ResidentSelectionInner {
    fn drop(&mut self) {
        if let Ok(state) = self.state.get_mut() {
            if let Some(mut process) = state.process.take() {
                let _ = process.child.kill();
                let _ = process.child.wait();
            }
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SelectionRequest {
    id: String,
    output_dir: String,
    output_path: String,
    started_at_ms: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectionResponse {
    id: String,
    selection_path: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    selection_x: Option<f64>,
    selection_y: Option<f64>,
    selection_width: Option<f64>,
    selection_height: Option<f64>,
    screen_visible_top: Option<f64>,
    screen_visible_bottom: Option<f64>,
    action: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone, Copy)]
struct SelectionGeometry {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    screen_visible_top: f64,
    screen_visible_bottom: f64,
}

impl SelectionGeometry {
    fn from_response(response: &SelectionResponse) -> Option<Self> {
        let geometry = Self {
            x: response.selection_x?,
            y: response.selection_y?,
            width: response.selection_width?,
            height: response.selection_height?,
            screen_visible_top: response.screen_visible_top?,
            screen_visible_bottom: response.screen_visible_bottom?,
        };
        (geometry.width > 0.0 && geometry.height > 0.0).then_some(geometry)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SelectionAction {
    Annotate,
    Copy,
    Save,
    Pin,
    Ocr,
    Translate,
    Long,
}

impl SelectionAction {
    fn parse(value: Option<&str>) -> Result<Self, String> {
        match value.unwrap_or("annotate") {
            "annotate" => Ok(Self::Annotate),
            "copy" => Ok(Self::Copy),
            "save" => Ok(Self::Save),
            "pin" => Ok(Self::Pin),
            "ocr" => Ok(Self::Ocr),
            "translate" => Ok(Self::Translate),
            "long" => Ok(Self::Long),
            other => Err(format!("不支持的截图工具条动作：{other}")),
        }
    }

    fn opens_editor(self) -> bool {
        matches!(self, Self::Annotate | Self::Long)
    }
}

#[tauri::command]
pub fn start_native_selection(app: AppHandle, mode: String) -> Result<(), String> {
    let mode = CaptureMode::parse(&mode)?;
    if mode == CaptureMode::Window {
        return Err("窗口截图仍使用窗口选择器".to_string());
    }
    start_background(app, mode);
    Ok(())
}

pub fn start_background(app: AppHandle, mode: CaptureMode) {
    let state = app.state::<NativeSelectionState>().inner().clone();
    let store = app.state::<LogStore>().inner().clone();
    if !state.try_begin() {
        let _ = store.append(
            LogLevel::Info,
            "capture",
            "duplicate screenshot shortcut ignored while selection is active",
        );
        notify(
            &app,
            "已有截图选区正在进行，请先完成或取消当前选区",
            "info",
            2_400,
        );
        return;
    }

    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking({
            let app = app.clone();
            move || run_selection(&app, mode)
        })
        .await;

        match result {
            Ok(Ok(record)) => {
                let _ = app.emit("capture-completed", record);
            }
            Ok(Err(error)) => {
                let _ = store.append(LogLevel::Warn, "capture", &error);
                show_capture_failure(&app, &error);
                let _ = app.emit("capture-failed", error);
            }
            Err(error) => {
                let message = format!("原生选区任务异常：{error}");
                let _ = store.append(LogLevel::Error, "capture", &message);
                notify(&app, "截图任务异常，请重新尝试", "error", 5_200);
                let _ = app.emit("capture-failed", message);
            }
        }
        state.finish();
    });
}

fn run_selection(app: &AppHandle, mode: CaptureMode) -> Result<CaptureRecord, String> {
    let trigger_started = Instant::now();
    let request_started_at_ms = Utc::now().timestamp_millis();
    if !capture::screen_capture_allowed() {
        return Err(
            "SCREEN_CAPTURE_DENIED:需要屏幕录制权限。授权后请完全退出并重新打开柯基盒".to_string(),
        );
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let mode_slug = mode.slug();
    let captures_dir = data_dir.join("captures");
    let frozen_dir = data_dir.join("frozen").join(&id);
    fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    fs::create_dir_all(&frozen_dir).map_err(|error| error.to_string())?;
    let output_path = captures_dir.join(format!("Screenshot-{mode_slug}-{id}.png"));

    let icon_dir = data_dir.join("assets").join("source-icons");
    let source_app_task =
        std::thread::spawn(move || crate::source_app::current_source_app(&icon_dir));
    let hidden_windows = ["main", "quick"]
        .into_iter()
        .filter_map(|label| {
            app.get_webview_window(label).map(|window| {
                let visible = window.is_visible().unwrap_or(false);
                if visible {
                    let _ = window.hide();
                }
                (window, visible)
            })
        })
        .collect::<Vec<_>>();
    let request_ready_ms = trigger_started.elapsed().as_millis();
    let request = SelectionRequest {
        id: id.clone(),
        output_dir: frozen_dir.display().to_string(),
        output_path: output_path.display().to_string(),
        started_at_ms: request_started_at_ms,
    };
    let resident_started = Instant::now();
    let client = app.state::<ResidentSelectionClient>().inner().clone();
    let response = match client.request(&request) {
        Ok(response) => response,
        Err(error) => {
            restore_windows(&hidden_windows);
            return Err(error);
        }
    };
    let resident_request_ms = resident_started.elapsed().as_millis();
    let store = app.state::<LogStore>();
    let source_app = source_app_task.join().unwrap_or_default();
    let _ = store.append(
        LogLevel::Info,
        "capture",
        &format!(
            "resident selection completed request_ready_ms={} resident_request_ms={} source_app={}",
            request_ready_ms,
            resident_request_ms,
            source_app.name.as_deref().unwrap_or("unknown")
        ),
    );
    if response.id != id {
        restore_windows(&hidden_windows);
        return Err("原生截图选区响应 ID 不匹配".to_string());
    }
    if let Some(error) = response.error {
        restore_windows(&hidden_windows);
        return Err(error);
    }
    let selection_geometry = SelectionGeometry::from_response(&response);
    let result = (|| -> Result<CaptureRecord, String> {
        let action = SelectionAction::parse(response.action.as_deref())?;
        let selected_path = response
            .selection_path
            .ok_or_else(|| "原生截图选区没有返回图片".to_string())?;
        let (width, height) = image::image_dimensions(&selected_path)
            .map_err(|error| format!("无法读取截图：{error}"))?;
        let width = response.width.unwrap_or(width);
        let height = response.height.unwrap_or(height);

        let record = CaptureRecord {
            id: id.clone(),
            path: selected_path,
            mode: if action == SelectionAction::Long {
                "long".to_string()
            } else {
                mode_slug.to_string()
            },
            captured_at: timestamp.to_rfc3339(),
            width,
            height,
            copied_to_clipboard: None,
            preview_data_url: String::new(),
        };
        let database = app.state::<Database>();
        database
            .insert_capture(NewCapture {
                id: record.id.clone(),
                path: record.path.clone(),
                mode: record.mode.clone(),
                width: record.width,
                height: record.height,
                copied_to_clipboard: false,
                created_at: record.captured_at.clone(),
                source_app_name: source_app.name,
                source_app_bundle_id: source_app.bundle_id,
                source_app_icon_path: source_app.icon_path,
            })
            .map_err(|error| format!("保存截图历史失败：{error}"))?;

        if action == SelectionAction::Annotate {
            let inline_result = selection_geometry
                .map(|geometry| {
                    crate::windows::show_capture_editor_inline(
                        app,
                        &record.id,
                        &record.path,
                        record.width,
                        record.height,
                        geometry.x,
                        geometry.y,
                        geometry.width,
                        geometry.height,
                        geometry.screen_visible_top,
                        geometry.screen_visible_bottom,
                    )
                })
                .unwrap_or_else(|| Err("缺少选区位置，无法原位打开编辑器".to_string()));
            if inline_result.is_err() {
                crate::windows::show_capture_editor(
                    app,
                    &record.id,
                    &record.path,
                    record.width,
                    record.height,
                )?;
            }
        } else if action.opens_editor() {
            crate::windows::show_capture_editor(
                app,
                &record.id,
                &record.path,
                record.width,
                record.height,
            )?;
        }
        let store = app.state::<LogStore>().inner().clone();
        let database = app.state::<Database>().inner().clone();
        let finalized = tauri::async_runtime::block_on(capture::finalize_capture_record(
            app.clone(),
            store,
            database,
            record,
        ))?;
        apply_action(app, action, &finalized)?;
        let _ = app.state::<LogStore>().append(
            LogLevel::Info,
            "capture",
            &format!(
                "selection action dispatched action={:?} capture={} width={} height={}",
                action, finalized.id, finalized.width, finalized.height
            ),
        );
        Ok(finalized)
    })();
    if result.is_err() {
        restore_windows(&hidden_windows);
    }
    result
}

fn restore_windows(windows: &[(tauri::WebviewWindow, bool)]) {
    for (window, visible) in windows {
        if *visible {
            let _ = window.show();
            if window.label() == "quick" {
                let _ = window.center();
                let _ = window.set_focus();
            }
        }
    }
}

fn apply_action(
    app: &AppHandle,
    action: SelectionAction,
    record: &CaptureRecord,
) -> Result<(), String> {
    match action {
        SelectionAction::Annotate | SelectionAction::Long => Ok(()),
        SelectionAction::Copy => {
            if record.copied_to_clipboard == Some(false) {
                return Err("复制截图到剪贴板失败；截图已保留在历史记录".to_string());
            }
            Ok(())
        }
        SelectionAction::Save => save_capture_as(app, record),
        SelectionAction::Pin => {
            crate::windows::show_pinned_capture(
                app,
                &record.id,
                &record.path,
                record.width,
                record.height,
            )
            .map_err(|error| format!("贴图失败：{error}；截图已保留在历史记录"))?;
            Ok(())
        }
        SelectionAction::Ocr => {
            notify(app, "正在识别截图文字，结果窗口会自动打开", "info", 2_800);
            crate::ocr::start_background_capture_ocr(app.clone(), record.id.clone(), false);
            Ok(())
        }
        SelectionAction::Translate => {
            notify(app, "正在识别截图文字并准备翻译", "info", 3_200);
            crate::ocr::start_background_capture_ocr(app.clone(), record.id.clone(), true);
            Ok(())
        }
    }
}

fn save_capture_as(app: &AppHandle, record: &CaptureRecord) -> Result<(), String> {
    let file_name = Path::new(&record.path)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Screenshot.png");
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let Some(path) = app
        .dialog()
        .file()
        .set_title("另存截图")
        .set_file_name(file_name)
        .add_filter("PNG 图片", &["png"])
        .blocking_save_file()
    else {
        notify_with_action(
            app,
            "已取消保存，截图仍保留在历史记录",
            "info",
            3_200,
            "打开历史",
            "openHistory",
        );
        return Ok(());
    };
    let mut path = path
        .into_path()
        .map_err(|error| format!("另存截图失败：{error}；截图已保留在历史记录"))?;
    if path.extension().is_none() {
        path.set_extension("png");
    }
    fs::copy(&record.path, &path)
        .map_err(|error| format!("另存截图失败：{error}；截图已保留在历史记录"))?;
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("截图");
    notify(app, format!("已保存 {name}"), "success", 2_600);
    Ok(())
}

fn notify(app: &AppHandle, message: impl Into<String>, tone: &str, duration_ms: u64) {
    notify_with_action(app, message, tone, duration_ms, "", "");
}

fn notify_with_action(
    app: &AppHandle,
    message: impl Into<String>,
    tone: &str,
    duration_ms: u64,
    action_label: &str,
    action: &str,
) {
    let _ = crate::windows::show_capture_toast(
        app,
        message,
        tone,
        duration_ms,
        (!action_label.is_empty()).then_some(action_label),
        (!action.is_empty()).then_some(action),
    );
}

fn show_capture_failure(app: &AppHandle, error: &str) {
    let Some(message) = capture_failure_message(error) else {
        return;
    };
    let is_permission_error = error.starts_with("SCREEN_CAPTURE_DENIED:");
    notify_with_action(
        app,
        message,
        "error",
        5_200,
        if is_permission_error {
            "打开权限设置"
        } else {
            "打开历史"
        },
        if is_permission_error {
            "openScreenCaptureSettings"
        } else {
            "openHistory"
        },
    );
}

fn capture_failure_message(error: &str) -> Option<String> {
    if error == "截图已取消" {
        return None;
    }
    Some(
        error
            .strip_prefix("SCREEN_CAPTURE_DENIED:")
            .map(str::to_string)
            .unwrap_or_else(|| format!("截图操作失败：{error}")),
    )
}

pub(crate) fn find_helper() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("CORGIBOX_SCREEN_CAPTURE_SELECTION_HELPER") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let names = [
        "screen-capture-selection",
        "screen-capture-selection-aarch64-apple-darwin",
        "screen-capture-selection-x86_64-apple-darwin",
    ];
    let mut candidates = Vec::new();
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            candidates.extend(names.iter().map(|name| directory.join(name)));
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.extend(
        names
            .iter()
            .map(|name| manifest.join("binaries").join(name)),
    );
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(test)]
mod tests {
    use super::{
        capture_failure_message, NativeSelectionState, SelectionAction, SelectionGeometry,
        SelectionResponse,
    };

    #[test]
    fn allows_only_one_active_selection() {
        let state = NativeSelectionState::default();
        assert!(state.try_begin());
        assert!(!state.try_begin());
        state.finish();
        assert!(state.try_begin());
    }

    #[test]
    fn selection_action_defaults_to_annotate() {
        assert_eq!(
            SelectionAction::parse(None).unwrap(),
            SelectionAction::Annotate
        );
        assert!(SelectionAction::Annotate.opens_editor());
    }

    #[test]
    fn selection_action_accepts_quick_actions() {
        assert_eq!(
            SelectionAction::parse(Some("copy")).unwrap(),
            SelectionAction::Copy
        );
        assert_eq!(
            SelectionAction::parse(Some("translate")).unwrap(),
            SelectionAction::Translate
        );
        assert_eq!(
            SelectionAction::parse(Some("long")).unwrap(),
            SelectionAction::Long
        );
        assert!(SelectionAction::Long.opens_editor());
    }

    #[test]
    fn selection_action_rejects_unknown_values() {
        assert!(SelectionAction::parse(Some("shell")).is_err());
    }

    #[test]
    fn parses_inline_editor_geometry() {
        let response = SelectionResponse {
            id: "capture-1".into(),
            selection_path: Some("/tmp/capture.png".into()),
            width: Some(800),
            height: Some(600),
            selection_x: Some(120.0),
            selection_y: Some(80.0),
            selection_width: Some(400.0),
            selection_height: Some(300.0),
            screen_visible_top: Some(25.0),
            screen_visible_bottom: Some(1055.0),
            action: Some("annotate".into()),
            error: None,
        };
        let geometry = SelectionGeometry::from_response(&response).unwrap();
        assert_eq!(geometry.x, 120.0);
        assert_eq!(geometry.y, 80.0);
        assert_eq!(geometry.width, 400.0);
        assert_eq!(geometry.height, 300.0);
        assert_eq!(geometry.screen_visible_top, 25.0);
        assert_eq!(geometry.screen_visible_bottom, 1055.0);
    }

    #[test]
    fn formats_capture_failure_feedback() {
        assert_eq!(capture_failure_message("截图已取消"), None);
        assert_eq!(
            capture_failure_message("SCREEN_CAPTURE_DENIED:需要屏幕录制权限"),
            Some("需要屏幕录制权限".to_string())
        );
        assert_eq!(
            capture_failure_message("磁盘已满"),
            Some("截图操作失败：磁盘已满".to_string())
        );
    }
}
