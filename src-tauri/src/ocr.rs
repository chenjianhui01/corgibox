use crate::logging::{LogLevel, LogStore};
use crate::storage::{Database, NewCapture, NewOcrDocument, OcrDocument};
use crate::windows::{OcrResultPayload, OcrResultSession};
use arboard::Clipboard;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const OCR_TIMEOUT: Duration = Duration::from_secs(12);
static REQUEST_COUNTER: AtomicU64 = AtomicU64::new(0);
#[derive(Clone, Default)]
pub struct OcrService(Arc<Mutex<Option<VisionWorker>>>);

struct VisionWorker {
    child: Child,
    stdin: ChildStdin,
    responses: Receiver<Result<String, String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct OcrOptions {
    pub languages: Option<Vec<String>>,
    pub level: Option<String>,
    pub language_correction: Option<bool>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub confidence: f64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SidecarRequest<'a> {
    id: &'a str,
    image_path: &'a str,
    languages: &'a [String],
    level: &'a str,
    language_correction: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SidecarResponse {
    lines: Option<Vec<OcrLine>>,
    language: Option<String>,
    engine: Option<String>,
    level: Option<String>,
    duration_ms: Option<u64>,
    error: Option<String>,
}

struct RecognizedOcr {
    text: String,
    lines: Vec<OcrLine>,
    language: Option<String>,
    engine: String,
    level: String,
    confidence: Option<f64>,
    duration_ms: u64,
    mode: String,
}

impl OcrService {
    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.0.lock() {
            stop_worker(guard.take());
        }
    }

    fn recognize(&self, image_path: &Path, options: &OcrOptions) -> Result<RecognizedOcr, String> {
        let id = format!(
            "ocr-{}-{}",
            Utc::now().timestamp_millis(),
            REQUEST_COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let languages = options
            .languages
            .clone()
            .filter(|items| !items.is_empty())
            .unwrap_or_else(default_languages);
        let code_mode = options.mode.as_deref() == Some("code");
        let level = options.level.as_deref().unwrap_or("accurate").to_string();
        let language_correction = options.language_correction.unwrap_or(!code_mode);
        let mode = options.mode.as_deref().unwrap_or("raw").to_string();
        let request = SidecarRequest {
            id: &id,
            image_path: &image_path.to_string_lossy(),
            languages: &languages,
            level: &level,
            language_correction,
        };
        let payload = serde_json::to_string(&request).map_err(|error| error.to_string())?;

        let mut guard = self.0.lock().unwrap();
        if guard.is_none() {
            *guard = Some(spawn_worker()?);
        }
        let worker = guard.as_mut().expect("worker just initialized");
        writeln!(worker.stdin, "{payload}")
            .and_then(|_| worker.stdin.flush())
            .map_err(|error| format!("无法向 OCR 服务发送请求：{error}"))?;
        let response = worker.responses.recv_timeout(OCR_TIMEOUT);
        let response = match response {
            Ok(Ok(line)) => line,
            Ok(Err(error)) => {
                stop_worker(guard.take());
                return Err(format!("OCR 服务中断：{error}"));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                stop_worker(guard.take());
                return Err("OCR 服务中断：响应通道已关闭".to_string());
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                stop_worker(guard.take());
                return Err("OCR 识别超时，请重试".to_string());
            }
        };
        let parsed: SidecarResponse =
            serde_json::from_str(&response).map_err(|error| format!("OCR 响应无效：{error}"))?;
        if let Some(error) = parsed.error {
            return Err(error);
        }

        let mut lines = parsed.lines.unwrap_or_default();
        lines.retain(|line| !line.text.trim().is_empty());
        let raw_text = sorted_lines(&lines)
            .iter()
            .map(|line| line.text.trim())
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let (text, mode) = match mode.as_str() {
            "raw" => (raw_text.clone(), "raw".to_string()),
            "code" => (raw_text.clone(), "code".to_string()),
            "translate" => {
                if looks_like_code_or_terminal(&lines) {
                    (raw_text.clone(), "code".to_string())
                } else {
                    (smart_paragraph(&lines), "paragraph".to_string())
                }
            }
            _ => (smart_paragraph(&lines), "paragraph".to_string()),
        };
        let confidence = if lines.is_empty() {
            None
        } else {
            Some(lines.iter().map(|line| line.confidence).sum::<f64>() / lines.len() as f64)
        };
        Ok(RecognizedOcr {
            text,
            lines,
            language: parsed.language,
            engine: parsed.engine.unwrap_or_else(|| "Apple Vision".to_string()),
            level: parsed.level.unwrap_or(level),
            confidence,
            duration_ms: parsed.duration_ms.unwrap_or_default(),
            mode,
        })
    }
}

fn spawn_worker() -> Result<VisionWorker, String> {
    let helper = find_helper()
        .ok_or_else(|| "找不到 OCR 服务，请先运行 scripts/build_vision_ocr.sh".to_string())?;
    let mut child = Command::new(&helper)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("无法启动 OCR 服务 {}：{error}", helper.display()))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "OCR 服务没有标准输入".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "OCR 服务没有标准输出".to_string())?;
    let (sender, responses) = mpsc::channel();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            match line {
                Ok(line) if !line.trim().is_empty() => {
                    if sender.send(Ok(line)).is_err() {
                        return;
                    }
                }
                Ok(_) => {}
                Err(error) => {
                    let _ = sender.send(Err(error.to_string()));
                    return;
                }
            }
        }
        let _ = sender.send(Err("OCR 服务已退出".to_string()));
    });
    Ok(VisionWorker {
        child,
        stdin,
        responses,
    })
}

fn stop_worker(worker: Option<VisionWorker>) {
    if let Some(mut worker) = worker {
        let _ = worker.child.kill();
        let _ = worker.child.wait();
    }
}

fn find_helper() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("CORGIBOX_OCR_HELPER") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }

    let names = [
        "vision-ocr",
        "vision-ocr-aarch64-apple-darwin",
        "vision-ocr-x86_64-apple-darwin",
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

fn default_languages() -> Vec<String> {
    vec![
        "zh-Hans".to_string(),
        "zh-Hant".to_string(),
        "en-US".to_string(),
    ]
}

fn sorted_lines(lines: &[OcrLine]) -> Vec<OcrLine> {
    let mut sorted = lines.to_vec();
    sorted.sort_by(|left, right| {
        left.y
            .total_cmp(&right.y)
            .then_with(|| left.x.total_cmp(&right.x))
    });
    sorted
}

fn smart_paragraph(lines: &[OcrLine]) -> String {
    let sorted = sorted_lines(lines);
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut previous: Option<&OcrLine> = None;

    for line in &sorted {
        let text = line.text.trim();
        if text.is_empty() {
            continue;
        }
        if current.is_empty() {
            current.push_str(text);
            previous = Some(line);
            continue;
        }
        if previous
            .map(|value| should_break(value, line))
            .unwrap_or(true)
        {
            paragraphs.push(current.trim().to_string());
            current = text.to_string();
        } else {
            let left = current.chars().last();
            let right = text.chars().next();
            if left
                .zip(right)
                .map(|(left, right)| needs_space(left, right))
                .unwrap_or(false)
            {
                current.push(' ');
            }
            current.push_str(text);
        }
        previous = Some(line);
    }
    if !current.trim().is_empty() {
        paragraphs.push(current.trim().to_string());
    }
    paragraphs.join("\n\n")
}

fn looks_like_code_or_terminal(lines: &[OcrLine]) -> bool {
    let mut score = 0_u32;
    let mut meaningful_lines = 0_u32;
    for line in lines {
        let text = line.text.trim();
        if text.is_empty() {
            continue;
        }
        meaningful_lines += 1;
        let raw = line.text.as_str();
        let trimmed = raw.trim_start();
        if raw.len() > trimmed.len() + 1 || raw.starts_with('\t') {
            score += 2;
        }
        if trimmed.starts_with("$ ")
            || trimmed.starts_with("> ")
            || trimmed.starts_with("PS ")
            || trimmed.starts_with(">>> ")
            || trimmed.starts_with("npm ")
            || trimmed.starts_with("pnpm ")
            || trimmed.starts_with("cargo ")
            || trimmed.starts_with("git ")
        {
            score += 2;
        }
        for marker in [
            "=>",
            "::",
            "();",
            "{}",
            "</",
            "#include",
            "Exception",
            "Traceback",
            "error:",
            "warning:",
            "panic:",
        ] {
            if text.contains(marker) {
                score += 2;
                break;
            }
        }
        if text.ends_with(';') || text.ends_with('{') || text.ends_with('}') {
            score += 1;
        }
    }
    meaningful_lines > 0 && score >= 2 && score * 3 >= meaningful_lines
}

fn should_break(previous: &OcrLine, current: &OcrLine) -> bool {
    let gap = current.y - (previous.y + previous.height);
    let max_height = previous.height.max(current.height).max(0.001);
    if gap > max_height * 0.8 + 0.004 {
        return true;
    }
    let previous_right = previous.x + previous.width;
    let current_right = current.x + current.width;
    let overlap = previous_right.min(current_right) - previous.x.max(current.x);
    let overlap_ratio = overlap.max(0.0) / previous.width.min(current.width).max(0.001);
    if (current.x - previous.x).abs() > 0.08 && overlap_ratio < 0.25 {
        return true;
    }
    previous
        .text
        .trim_end()
        .chars()
        .last()
        .map(|character| "。！？.!?;；:：".contains(character))
        .unwrap_or(false)
}

fn needs_space(left: char, right: char) -> bool {
    !left.is_whitespace()
        && !right.is_whitespace()
        && !is_cjk(left)
        && !is_cjk(right)
        && !",.;:!?)]}，。；：！？）】".contains(left)
        && !",.;:!?)]}，。；：！？）】".contains(right)
}

fn is_cjk(character: char) -> bool {
    matches!(
        character as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x3040..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

pub fn start_background_screenshot_ocr(app: AppHandle, silent: bool) {
    let intent = if silent {
        crate::unified_capture_overlay::UnifiedCaptureIntent::SilentOcr
    } else {
        crate::unified_capture_overlay::UnifiedCaptureIntent::Ocr
    };
    crate::unified_capture_overlay::start_background(app, intent);
}

#[tauri::command]
pub fn start_screenshot_ocr(app: AppHandle, silent: Option<bool>) {
    start_background_screenshot_ocr(app, silent.unwrap_or(false));
}

#[allow(dead_code)]
fn run_screenshot_ocr(
    app: &AppHandle,
    store: &LogStore,
    database: &Database,
    service: &OcrService,
    silent: bool,
) -> Result<(), String> {
    if !crate::capture::screen_capture_allowed() {
        return Err(
            "SCREEN_CAPTURE_DENIED:需要屏幕录制权限。授权后请完全退出并重新打开柯基盒".to_string(),
        );
    }
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法读取应用数据目录：{error}"))?;
    let captures_dir = data_dir.join("captures");
    std::fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    let source_app =
        crate::source_app::current_source_app(&data_dir.join("assets").join("source-icons"));
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let path = captures_dir.join(format!("Screenshot-region-ocr-{id}.png"));

    let hidden_windows = ["main"]
        .into_iter()
        .filter_map(|label| {
            app.get_webview_window(label).map(|window| {
                let was_visible = window.is_visible().unwrap_or(false);
                if was_visible {
                    let _ = window.hide();
                }
                (window, was_visible)
            })
        })
        .collect::<Vec<_>>();
    std::thread::sleep(Duration::from_millis(140));

    let status = Command::new("/usr/sbin/screencapture")
        .args(["-x", "-i"])
        .arg(&path)
        .status()
        .map_err(|error| format!("无法启动截图 OCR：{error}"))?;
    if !status.success() || !path.is_file() {
        restore_windows(&hidden_windows);
        return Err("截图已取消".to_string());
    }
    let (width, height) =
        image::image_dimensions(&path).map_err(|error| format!("无法读取截图：{error}"))?;
    database
        .insert_capture(NewCapture {
            id: id.clone(),
            path: path.display().to_string(),
            mode: "region".to_string(),
            width,
            height,
            copied_to_clipboard: false,
            created_at: timestamp.to_rfc3339(),
            source_app_name: source_app.name,
            source_app_bundle_id: source_app.bundle_id,
            source_app_icon_path: source_app.icon_path,
        })
        .map_err(|error| format!("保存 OCR 截图失败：{error}"))?;
    let _ = app.emit("capture-completed", ());

    let started = Instant::now();
    let recognized = match service.recognize(&path, &OcrOptions::default()) {
        Ok(result) => result,
        Err(error) => {
            restore_windows(&hidden_windows);
            return Err(error);
        }
    };
    let document_id = format!(
        "ocr-doc-{}-{}",
        Utc::now().format("%Y%m%d-%H%M%S"),
        Utc::now().timestamp_millis() % 1000
    );
    let document = database.insert_ocr_document(NewOcrDocument {
        id: document_id,
        capture_id: id.clone(),
        text: recognized.text.clone(),
        language: recognized.language.clone(),
        engine: recognized.engine.clone(),
        recognition_level: recognized.level.clone(),
        confidence: recognized.confidence,
        mode: recognized.mode.clone(),
        blocks_json: serde_json::to_string(&recognized.lines).map_err(|error| error.to_string())?,
        duration_ms: recognized.duration_ms,
        created_at: Utc::now().to_rfc3339(),
    })?;
    let copied = !recognized.text.trim().is_empty() && copy_text(&recognized.text).is_ok();
    let _ = store.append(
        LogLevel::Info,
        "ocr",
        &format!(
            "screenshot ocr completed silent={} capture={} lines={} duration_ms={} total_ms={} copied={}",
            silent,
            id,
            recognized.lines.len(),
            recognized.duration_ms,
            started.elapsed().as_millis(),
            copied
        ),
    );
    if silent {
        restore_windows(&hidden_windows);
        let _ = app.emit("ocr-completed", &document.id);
        return Ok(());
    }

    let payload = build_payload(
        &document,
        &path.display().to_string(),
        width,
        height,
        copied,
        false,
    );
    crate::windows::show_ocr_result(app, payload).map(|_| ())
}

fn restore_windows(windows: &[(tauri::WebviewWindow, bool)]) {
    for (window, was_visible) in windows {
        if *was_visible {
            let _ = window.show();
            if window.label() == "main" {
                let _ = window.set_focus();
            }
        }
    }
}

#[tauri::command]
pub async fn ocr_recognize_capture(
    app: AppHandle,
    store: State<'_, LogStore>,
    database: State<'_, Database>,
    service: State<'_, OcrService>,
    capture_id: String,
    image_path: Option<String>,
    image_data_url: Option<String>,
    options: Option<OcrOptions>,
    force: Option<bool>,
    auto_translate: Option<bool>,
    silent: Option<bool>,
) -> Result<OcrResultPayload, String> {
    recognize_capture(
        app,
        store.inner().clone(),
        database.inner().clone(),
        service.inner().clone(),
        capture_id,
        image_path,
        image_data_url,
        options,
        force,
        auto_translate,
        silent,
    )
    .await
}

pub fn start_background_capture_ocr(app: AppHandle, capture_id: String, auto_translate: bool) {
    tauri::async_runtime::spawn(async move {
        let store = app.state::<LogStore>().inner().clone();
        let database = app.state::<Database>().inner().clone();
        let service = app.state::<OcrService>().inner().clone();
        let result = recognize_capture(
            app.clone(),
            store.clone(),
            database,
            service,
            capture_id.clone(),
            None,
            None,
            None,
            Some(true),
            Some(auto_translate),
            Some(false),
        )
        .await;
        if let Err(error) = result {
            let _ = store.append(LogLevel::Warn, "ocr", &error);
            let _ = crate::windows::show_capture_toast(
                &app,
                format!("OCR 识别失败：{error}；截图已保留在历史记录"),
                "error",
                5_200,
                Some("打开历史"),
                Some("openHistory"),
            );
            let _ = app.emit("capture-failed", error);
        }
    });
}

async fn recognize_capture(
    app: AppHandle,
    store: LogStore,
    database: Database,
    service: OcrService,
    capture_id: String,
    image_path: Option<String>,
    image_data_url: Option<String>,
    options: Option<OcrOptions>,
    force: Option<bool>,
    auto_translate: Option<bool>,
    silent: Option<bool>,
) -> Result<OcrResultPayload, String> {
    let capture = database.get_capture_image(&capture_id)?;
    if !force.unwrap_or(false) && image_path.is_none() && image_data_url.is_none() {
        if let Some(document) = database.latest_ocr_document_for_capture(&capture_id)? {
            let payload = build_payload(
                &document,
                &capture.path,
                capture.width,
                capture.height,
                false,
                false,
            );
            return present_ocr_result(&app, payload, silent.unwrap_or(false));
        }
    }

    let input_path = if let Some(path) = image_path {
        PathBuf::from(path)
    } else if let Some(data_url) = image_data_url {
        save_canvas_input(&app, &capture_id, &data_url)?
    } else {
        PathBuf::from(&capture.path)
    };
    let options = options.unwrap_or_default();
    let input_for_task = input_path.clone();
    let started = Instant::now();
    let result =
        tauri::async_runtime::spawn_blocking(move || service.recognize(&input_for_task, &options))
            .await
            .map_err(|error| format!("OCR 任务异常：{error}"))??;

    let document_id = format!(
        "ocr-doc-{}-{}",
        Utc::now().format("%Y%m%d-%H%M%S"),
        Utc::now().timestamp_millis() % 1000
    );
    let document = database.insert_ocr_document(NewOcrDocument {
        id: document_id,
        capture_id: capture_id.clone(),
        text: result.text.clone(),
        language: result.language.clone(),
        engine: result.engine.clone(),
        recognition_level: result.level.clone(),
        confidence: result.confidence,
        mode: result.mode.clone(),
        blocks_json: serde_json::to_string(&result.lines).map_err(|error| error.to_string())?,
        duration_ms: result.duration_ms,
        created_at: Utc::now().to_rfc3339(),
    })?;
    let copied = copy_text(&result.text).is_ok();
    let _ = store.append(
        LogLevel::Info,
        "ocr",
        &format!(
            "ocr completed capture={} engine={} language={} level={} lines={} confidence={:.3} duration_ms={} total_ms={} copied={}",
            capture_id,
            result.engine,
            result.language.as_deref().unwrap_or("unknown"),
            result.level,
            result.lines.len(),
            result.confidence.unwrap_or_default(),
            result.duration_ms,
            started.elapsed().as_millis(),
            copied
        ),
    );
    let payload = build_payload(
        &document,
        &input_path.display().to_string(),
        capture.width,
        capture.height,
        copied,
        auto_translate.unwrap_or(false),
    );
    present_ocr_result(&app, payload, silent.unwrap_or(false))
}

fn present_ocr_result(
    app: &AppHandle,
    mut payload: crate::windows::OcrResultPayload,
    silent: bool,
) -> Result<crate::windows::OcrResultPayload, String> {
    if silent {
        payload.copied_to_clipboard =
            !payload.text.trim().is_empty() && copy_text(&payload.text).is_ok();
        let _ = app.emit("ocr-completed", &payload.document_id);
        Ok(payload)
    } else {
        crate::windows::show_ocr_result(app, payload)
    }
}

pub fn start_background_capture_ocr_silent(app: AppHandle, capture_id: String) {
    tauri::async_runtime::spawn(async move {
        let store = app.state::<LogStore>().inner().clone();
        let database = app.state::<Database>().inner().clone();
        let service = app.state::<OcrService>().inner().clone();
        let result = recognize_capture(
            app.clone(),
            store.clone(),
            database,
            service,
            capture_id,
            None,
            None,
            None,
            Some(true),
            Some(false),
            Some(true),
        )
        .await;
        if let Err(error) = result {
            let _ = store.append(LogLevel::Warn, "ocr", &error);
            let _ = app.emit("capture-failed", error);
        }
    });
}

#[tauri::command]
pub fn ocr_get_session(state: State<'_, OcrResultSession>) -> Option<OcrResultPayload> {
    state.0.lock().unwrap().clone()
}

#[tauri::command]
pub fn ocr_update_text(
    database: State<'_, Database>,
    document_id: String,
    text: String,
) -> Result<(), String> {
    database.update_ocr_text(&document_id, &text)?;
    Ok(())
}

#[tauri::command]
pub fn ocr_copy_text(database: State<'_, Database>, document_id: String) -> Result<(), String> {
    let document = database.get_ocr_document(&document_id)?;
    copy_text(document.display_text())
}

fn build_payload(
    document: &OcrDocument,
    path: &str,
    width: u32,
    height: u32,
    copied_to_clipboard: bool,
    auto_translate: bool,
) -> OcrResultPayload {
    OcrResultPayload {
        document_id: document.id.clone(),
        capture_id: document.capture_id.clone(),
        result_mode: if auto_translate {
            "translation".to_string()
        } else {
            "ocr".to_string()
        },
        path: path.to_string(),
        text: document.display_text().to_string(),
        original_text: document.text.clone(),
        language: document.language.clone(),
        engine: document.engine.clone(),
        recognition_level: document.recognition_level.clone(),
        confidence: document.confidence,
        mode: document.mode.clone(),
        duration_ms: document.duration_ms,
        capture_width: width,
        capture_height: height,
        copied_to_clipboard,
        auto_translate,
        translation: None,
    }
}

fn copy_text(text: &str) -> Result<(), String> {
    let mut clipboard = Clipboard::new().map_err(|error| error.to_string())?;
    clipboard.set_text(text).map_err(|error| error.to_string())
}

fn save_canvas_input(app: &AppHandle, capture_id: &str, data_url: &str) -> Result<PathBuf, String> {
    let encoded = data_url
        .split_once(',')
        .map(|(_, data)| data)
        .ok_or_else(|| "画布图片格式无效".to_string())?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|error| format!("无法解析画布图片：{error}"))?;
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("ocr")
        .join("inputs");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join(format!(
        "{}-{}.png",
        capture_id,
        Utc::now().timestamp_millis()
    ));
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::{is_cjk, looks_like_code_or_terminal, needs_space, smart_paragraph, OcrLine};

    fn line(text: &str, x: f64, y: f64, width: f64, height: f64) -> OcrLine {
        OcrLine {
            text: text.to_string(),
            confidence: 1.0,
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn merges_wrapped_english_lines_with_spaces() {
        let text = smart_paragraph(&[
            line("This is a wrapped", 0.1, 0.1, 0.5, 0.04),
            line("line of text.", 0.1, 0.145, 0.5, 0.04),
        ]);
        assert_eq!(text, "This is a wrapped line of text.");
    }

    #[test]
    fn merges_cjk_lines_without_spaces() {
        let text = smart_paragraph(&[
            line("这是一个需要换行显示", 0.1, 0.1, 0.5, 0.04),
            line("的中文段落", 0.1, 0.145, 0.5, 0.04),
        ]);
        assert_eq!(text, "这是一个需要换行显示的中文段落");
    }

    #[test]
    fn separates_columns_and_paragraphs() {
        let text = smart_paragraph(&[
            line("左侧标题", 0.1, 0.1, 0.2, 0.04),
            line("右侧标题", 0.7, 0.1, 0.2, 0.04),
            line("下一段", 0.1, 0.2, 0.2, 0.04),
        ]);
        assert_eq!(text, "左侧标题\n\n右侧标题\n\n下一段");
    }

    #[test]
    fn cjk_space_rules() {
        assert!(!needs_space('中', '文'));
        assert!(needs_space('a', 'b'));
        assert!(is_cjk('中'));
    }

    #[test]
    fn detects_code_and_terminal_layouts() {
        assert!(looks_like_code_or_terminal(&[
            line("fn main() {", 0.1, 0.1, 0.3, 0.04),
            line("    println!(\"hello\");", 0.1, 0.15, 0.4, 0.04),
            line("}", 0.1, 0.2, 0.05, 0.04),
        ]));
        assert!(looks_like_code_or_terminal(&[
            line("$ pnpm test", 0.1, 0.1, 0.3, 0.04),
            line("error: test failed", 0.1, 0.15, 0.4, 0.04),
        ]));
    }

    #[test]
    fn keeps_natural_language_in_paragraph_mode() {
        assert!(!looks_like_code_or_terminal(&[
            line("This is a normal paragraph.", 0.1, 0.1, 0.5, 0.04),
            line("It contains ordinary prose.", 0.1, 0.15, 0.5, 0.04),
        ]));
    }
}
