use crate::clipboard::ClipboardMonitorState;
use crate::logging::{LogLevel, LogStore};
use crate::storage::{Database, NewOcrDocument, OcrDocument};
use crate::windows::{OcrResultPayload, OcrResultSession};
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
static BACKGROUND_JOBS: AtomicU64 = AtomicU64::new(0);
pub(crate) fn background_busy() -> bool {
    BACKGROUND_JOBS.load(Ordering::Acquire) != 0
}
struct BackgroundJob;
impl BackgroundJob {
    fn begin() -> Self {
        BACKGROUND_JOBS.fetch_add(1, Ordering::AcqRel);
        Self
    }
}
impl Drop for BackgroundJob {
    fn drop(&mut self) {
        BACKGROUND_JOBS.fetch_sub(1, Ordering::AcqRel);
    }
}

static REQUEST_COUNTER: AtomicU64 = AtomicU64::new(0);
#[derive(Clone, Default)]
pub struct OcrService(Arc<Mutex<Option<VisionWorker>>>);

struct VisionWorker {
    last_used: Instant,
    child: Child,
    stdin: ChildStdin,
    responses: Receiver<Result<String, String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct OcrOptions {
    pub languages: Option<Vec<String>>,
    pub retry_document_id: Option<String>,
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
        self.recognize_until(image_path, options, None)
    }
    fn recognize_until(
        &self,
        image_path: &Path,
        options: &OcrOptions,
        cancelled: Option<&dyn Fn() -> bool>,
    ) -> Result<RecognizedOcr, String> {
        let id = format!(
            "ocr-{}-{}",
            Utc::now().timestamp_millis(),
            REQUEST_COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let languages = crate::languages::vision_languages(options.languages.as_deref())?;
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
        if cancelled.is_some_and(|f| f()) {
            return Err("识别已取消".into());
        }
        if guard.is_none() {
            let worker = spawn_worker()?;
            let pid = worker.child.id();
            *guard = Some(worker);
            // 只在识别进程存活期间等待，识别持有同一把锁，回收不会中断在途请求。
            let service = Arc::downgrade(&self.0);
            std::thread::spawn(move || {
                const IDLE: Duration = Duration::from_secs(180);
                let mut wait = IDLE;
                loop {
                    std::thread::sleep(wait);
                    let Some(service) = service.upgrade() else {
                        break;
                    };
                    let Ok(mut guard) = service.lock() else { break };
                    let Some(worker) = guard.as_ref().filter(|w| w.child.id() == pid) else {
                        break;
                    };
                    wait = IDLE.saturating_sub(worker.last_used.elapsed());
                    if wait.is_zero() {
                        stop_worker(guard.take());
                        break;
                    }
                }
            });
        }
        let worker = guard.as_mut().expect("worker just initialized");
        worker.last_used = Instant::now();
        writeln!(worker.stdin, "{payload}")
            .and_then(|_| worker.stdin.flush())
            .map_err(|error| format!("无法向 OCR 服务发送请求：{error}"))?;
        let response = if let Some(check) = cancelled {
            let deadline = Instant::now() + OCR_TIMEOUT;
            loop {
                if check() {
                    stop_worker(guard.take());
                    return Err("识别已取消".into());
                }
                match worker.responses.recv_timeout(Duration::from_millis(100)) {
                    Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < deadline => continue,
                    res => break res,
                }
            }
        } else {
            worker.responses.recv_timeout(OCR_TIMEOUT)
        };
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
        worker.last_used = Instant::now();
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
        last_used: Instant::now(),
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
        #[cfg(target_arch = "aarch64")]
        "vision-ocr-aarch64-apple-darwin",
        #[cfg(target_arch = "x86_64")]
        "vision-ocr-x86_64-apple-darwin",
        "vision-ocr",
    ];
    let mut candidates = Vec::new();
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            candidates.extend(names.iter().map(|name| directory.join(name)));
        }
    }
    // 仅调试版允许回退到源码目录，避免发布产物嵌入本机路径。
    #[cfg(debug_assertions)]
    {
        let directory = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        candidates.extend(names.iter().map(|name| directory.join(name)));
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn options_key(options: &OcrOptions) -> Result<String, String> {
    let mode = options.mode.as_deref().unwrap_or("raw");
    Ok(serde_json::json!([
        "vision-multilingual-v1",
        mode,
        options.level.as_deref().unwrap_or("accurate"),
        options.language_correction.unwrap_or(mode != "code"),
        crate::languages::vision_languages(options.languages.as_deref())?
    ])
    .to_string())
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
    // 韩语分词使用空格，合并自然换行时保留词边界。
    if matches!(left, '가'..='힣') && matches!(right, '가'..='힣') {
        return true;
    }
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

#[tauri::command]
pub async fn ocr_recognize_capture(
    app: AppHandle,
    store: State<'_, LogStore>,
    database: State<'_, Database>,
    service: State<'_, OcrService>,
    capture_id: String,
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
        options,
        force,
        auto_translate,
        silent,
    )
    .await
}

pub fn start_background_capture_ocr(app: AppHandle, capture_id: String, auto_translate: bool) {
    let job = BackgroundJob::begin();
    tauri::async_runtime::spawn(async move {
        let _job = job;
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
            Some(true),
            Some(auto_translate),
            Some(false),
        )
        .await;
        if let Err(error) = result {
            let _ = store.append(LogLevel::Warn, "ocr", &error);
            let _ = crate::windows::show_capture_toast(
                &app,
                if crate::settings::language(&app) == crate::settings::UiLanguage::English {
                    format!("OCR failed. Screenshot saved in History. {error}")
                } else {
                    format!("OCR 识别失败：{error}；截图已保留在历史记录")
                },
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
    options: Option<OcrOptions>,
    force: Option<bool>,
    auto_translate: Option<bool>,
    silent: Option<bool>,
) -> Result<OcrResultPayload, String> {
    let capture = database.rendered_image(&capture_id)?;
    let options = options.unwrap_or_default();
    let options_key = options_key(&options)?;
    let retry = options.retry_document_id.clone();
    if retry.is_none() && !force.unwrap_or(false) {
        if let Some(document) =
            database.latest_ocr_document_for_capture(&capture_id, capture.version, &options_key)?
        {
            let payload = build_payload(
                &document,
                &capture.path,
                capture.width,
                capture.height,
                false,
                auto_translate.unwrap_or(false),
            );
            return present_ocr_result(&app, payload, silent.unwrap_or(false));
        }
    }
    let input_path = PathBuf::from(&capture.path);
    let input_for_task = input_path.clone();
    let started = Instant::now();
    let result =
        tauri::async_runtime::spawn_blocking(move || service.recognize(&input_for_task, &options))
            .await
            .map_err(|error| format!("OCR 任务异常：{error}"))??;

    if let Some(id) = &retry {
        if !app
            .state::<OcrResultSession>()
            .0
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|v| &v.document_id == id && v.capture_id == capture_id)
        {
            return Err("当前截图已切换".into());
        }
    }
    if silent.unwrap_or(false) && result.text.trim().is_empty() {
        return Err(SILENT_EMPTY.into());
    }
    let document_id = format!(
        "ocr-doc-{}-{}",
        Utc::now().format("%Y%m%d-%H%M%S"),
        Utc::now().timestamp_millis() % 1000
    );
    let document = database.insert_ocr_document(NewOcrDocument {
        version: capture.version,
        options_key,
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
    let _ = app.emit("ocr-updated", &capture_id);
    let copied = !silent.unwrap_or(false)
        && app
            .state::<crate::settings::SettingsStore>()
            .snapshot()
            .ocr_copy
        && !result.text.trim().is_empty()
        && copy_text(&app, &result.text).is_ok();
    let payload = build_payload(
        &document,
        &input_path.display().to_string(),
        capture.width,
        capture.height,
        copied,
        auto_translate.unwrap_or(false),
    );
    // 窗口内重识别通过命令返回更新，避免再次发送 prepare 事件重置用户选择。
    let payload = if let Some(id) = retry {
        let session = app.state::<OcrResultSession>();
        let mut guard = session.0.lock().unwrap();
        if !guard.as_ref().is_some_and(|v| v.document_id == id) {
            return Err("当前截图已切换".into());
        }
        *guard = Some(payload.clone());
        payload
    } else {
        present_ocr_result(&app, payload, silent.unwrap_or(false))?
    };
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
            payload.copied_to_clipboard
        ),
    );
    Ok(payload)
}

fn present_ocr_result(
    app: &AppHandle,
    mut payload: crate::windows::OcrResultPayload,
    silent: bool,
) -> Result<crate::windows::OcrResultPayload, String> {
    if silent {
        copy_silent_result(&payload.text, |text| copy_text(app, text))?;
        payload.copied_to_clipboard = true;
        let _ = app.emit("ocr-completed", &payload.document_id);
        Ok(payload)
    } else {
        crate::windows::show_ocr_result(app, payload)
    }
}

pub fn start_background_capture_ocr_silent(app: AppHandle, capture_id: String) {
    let job = BackgroundJob::begin();
    tauri::async_runtime::spawn(async move {
        let _job = job;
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
            Some(true),
            Some(false),
            Some(true),
        )
        .await;
        if let Err(error) = result {
            let message = match error.as_str() {
                SILENT_EMPTY | SILENT_COPY_FAILED => error.as_str(),
                _ => "静默 OCR 识别失败，请打开历史重试",
            };
            let _ = store.append(LogLevel::Warn, "ocr", &error);
            let _ = crate::windows::show_capture_toast(
                &app,
                message,
                "error",
                5200,
                Some("打开历史"),
                Some("openHistory"),
            );
            let _ = app.emit("capture-failed", message);
        }
    });
}

#[tauri::command]
pub fn ocr_get_session(
    state: State<'_, OcrResultSession>,
    database: State<'_, Database>,
) -> Option<OcrResultPayload> {
    state
        .0
        .lock()
        .unwrap()
        .clone()
        .filter(|item| database.get_ocr_document(&item.document_id).is_ok())
}

#[tauri::command]
pub fn ocr_update_text(
    app: AppHandle,
    database: State<'_, Database>,
    document_id: String,
    text: String,
) -> Result<(), String> {
    let document = database.update_ocr_text(&document_id, &text)?;
    app.state::<crate::translation::TranslationTaskState>()
        .cancel_capture(&document.capture_id);
    if let Some(current) = app
        .state::<OcrResultSession>()
        .0
        .lock()
        .unwrap()
        .as_mut()
        .filter(|v| v.document_id == document_id)
    {
        current.text = text;
        current.translation = None;
        current.auto_translate = false;
    }
    let _ = app.emit("ocr-updated", document.capture_id);
    Ok(())
}

#[tauri::command]
pub fn ocr_copy_text(
    app: AppHandle,
    database: State<'_, Database>,
    document_id: String,
) -> Result<(), String> {
    let document = database.get_ocr_document(&document_id)?;
    copy_text(&app, document.display_text())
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
        lookup_layout: None,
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
        language: crate::translation::classifier::detect(
            document.display_text(),
            if document.display_text() == document.text {
                document.language.as_deref()
            } else {
                None
            },
        )
        .map(str::to_owned),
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

const SILENT_EMPTY: &str = "未识别到文字，请重新框选";
const SILENT_COPY_FAILED: &str = "识别成功，但复制失败，请打开历史查看";

fn copy_silent_result(
    text: &str,
    copy: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err(SILENT_EMPTY.into());
    }
    copy(text).map_err(|_| SILENT_COPY_FAILED.to_string())
}

fn copy_text(app: &AppHandle, text: &str) -> Result<(), String> {
    let record = app
        .state::<crate::settings::SettingsStore>()
        .snapshot()
        .record_ocr_copies;
    app.state::<ClipboardMonitorState>().copy_text(text, record)
}

#[cfg(test)]
mod tests {
    use super::copy_silent_result;
    #[test]
    fn silent_copy_distinguishes_empty_from_clipboard_failure() {
        assert!(
            copy_silent_result("  ", |_| panic!("empty result must not change clipboard"))
                .unwrap_err()
                .contains("未识别")
        );
        assert!(copy_silent_result("text", |_| Err("busy".into()))
            .unwrap_err()
            .contains("复制失败"));
        assert!(copy_silent_result("text", |_| Ok(())).is_ok());
    }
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
    fn multilingual_cache_distinguishes_manual_recognition() {
        let mut options = super::OcrOptions::default();
        let auto = super::options_key(&options).unwrap();
        assert!(auto.contains("ja-JP") && auto.contains("ko-KR"));
        options.languages = Some(vec!["ja".into()]);
        let ja = super::options_key(&options).unwrap();
        assert_ne!(auto, ja);
        options.languages = Some(vec!["ja-JP".into()]);
        assert_eq!(ja, super::options_key(&options).unwrap());
        options.languages = Some(vec!["ko".into()]);
        assert_ne!(ja, super::options_key(&options).unwrap());
        options.languages = Some(vec!["invalid".into()]);
        assert!(super::options_key(&options).is_err());
        assert!(needs_space('을', '변'));
        assert!(!needs_space('を', '変'));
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

#[tauri::command]
pub async fn clipboard_ocr(
    app: AppHandle,
    id: String,
    request_id: String,
) -> Result<String, String> {
    let tasks = app
        .state::<crate::translation::TranslationTaskState>()
        .inner()
        .clone();
    let _registration = tasks.begin(&request_id, &id);
    let token = request_id.clone();
    let state = tasks.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let db = app.state::<Database>();
        let path = db
            .get_clipboard_preview(&id, 0)?
            .image_path
            .ok_or("仅支持剪贴板图片")?;
        let result = app.state::<OcrService>().recognize_until(
            Path::new(&path),
            &OcrOptions::default(),
            Some(&|| state.cancelled(&token)),
        )?;
        db.get_clipboard_preview(&id, 0)?;
        if result.text.trim().is_empty() {
            return Err("未识别到文字".into());
        }
        Ok(result.text)
    })
    .await;
    if !tasks.finish(&request_id) {
        return Err("识别已取消".into());
    }
    result.map_err(|e| e.to_string())?
}
