//! A single, short-lived native recorder. Pixel buffers never cross IPC.
use crate::{
    clipboard::ClipboardMonitorState,
    logging::{LogLevel, LogStore},
    native_selection::{find_helper, NativeSelectionState},
    settings::{language, SettingsStore},
    source_app::SourceApp,
    storage::{Database, NewCapture},
    unified_capture_overlay::UnifiedCaptureSelection,
};
#[cfg(test)]
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    process::{ChildStdin, Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tempfile::Builder;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub fps: u32,
    pub max_edge: u32,
    pub seconds: u32,
    pub cursor: bool,
    pub countdown: u32,
    pub preview: bool,
    pub copy: bool,
    pub history: bool,
    pub max_mi_b: u32,
    pub pause_key: String,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            fps: 8,
            max_edge: 960,
            seconds: 30,
            cursor: true,
            countdown: 3,
            preview: true,
            copy: false,
            history: true,
            max_mi_b: 0,
            pause_key: "Control+Alt+P".into(),
        }
    }
}
impl Options {
    pub fn validated(&self) -> Result<Self, String> {
        if !matches!(self.max_mi_b, 0 | 5 | 10 | 20 | 50)
            || !matches!(
                self.pause_key.as_str(),
                "" | "Control+Alt+P" | "Control+Shift+P" | "Command+Alt+P"
            )
            || !matches!(self.fps, 5 | 8 | 10)
            || !matches!(self.max_edge, 640 | 960 | 1280)
            || !matches!(self.seconds, 10 | 15 | 30)
            || !matches!(self.countdown, 0 | 3 | 5)
        {
            return Err("GIF 录制参数无效".into());
        }
        let mut opts = self.clone();
        if !opts.history {
            opts.preview = true
        }
        Ok(opts)
    }
}

#[derive(Deserialize)]
pub struct Start {
    fps: u32,
    cursor: bool,
}

#[derive(Default)]
pub struct State {
    control: Mutex<Option<ChildStdin>>,
    previews: Mutex<HashMap<String, Preview>>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Meta {
    pub duration: u32,
    pub fps: u32,
    pub bytes: u64,
}

#[derive(Clone, Serialize)]
pub struct Preview {
    id: String,
    path: String,
    width: u32,
    height: u32,
    meta: Meta,
    temporary: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Response {
    cancelled: bool,
    error: Option<String>,
    reason: String,
    width: u32,
    height: u32,
    duration: u32,
    fps: u32,
    stats: std::collections::BTreeMap<String, u64>,
}

pub fn cleanup(app: &AppHandle) {
    // Single instance already acquired. Never touch history or files outside this directory.
    if let Ok(root) = app.path().app_data_dir() {
        let work = root.join("gif-work");
        if work.is_symlink() {
            return;
        }
        if let Ok(entries) = fs::read_dir(work) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with("record-")
                    && (name.ends_with(".gif.part")
                        || name.ends_with(".cover.png")
                        || name.ends_with(".gif"))
                {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}
fn alert(app: &AppHandle, text: &str) {
    let _ = crate::windows::show_capture_toast(app, text, "error", 4200, None, None);
}
pub fn handle_active(app: &AppHandle, finish: bool) -> bool {
    let Some(state) = app.try_state::<State>() else {
        return false;
    };
    let mut guard = state.control.lock().unwrap();
    let Some(pipe) = guard.as_mut() else {
        return false;
    };
    if finish {
        let _ = pipe.write_all(b"finish\n");
    } else {
        drop(guard);
        alert(
            app,
            language(app).pick("请先结束 GIF 录制", "Finish GIF recording first"),
        )
    }
    true
}

pub fn launch(
    app: AppHandle,
    display_id: u32,
    selection: UnifiedCaptureSelection,
    source: SourceApp,
    restore: bool,
    overrides: Option<Start>,
) {
    tauri::async_runtime::spawn(async move {
        let worker = app.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            record(&worker, display_id, selection, source, overrides)
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        app.state::<State>().control.lock().unwrap().take();
        app.state::<NativeSelectionState>().finish();
        if restore {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
            }
        }
        let result = result.and_then(|record| {
            if let Some((p, preview)) = record {
                if !p.temporary {
                    let _ = app.emit("capture-completed", serde_json::json!({"id":p.id}));
                }
                if preview {
                    open(&app, p)?
                } else {
                    let msg = language(&app).pick("GIF 已保存到历史记录", "GIF saved to history");
                    let _ = crate::windows::show_capture_toast(
                        &app,
                        msg,
                        "success",
                        3000,
                        Some(language(&app).pick("查看历史", "History")),
                        Some("openHistory"),
                    );
                }
            }
            Ok(())
        });
        if let Err(e) = result {
            let _ = app
                .state::<LogStore>()
                .append(LogLevel::Error, "gif_capture", &e);
            let _ = app.emit("capture-failed", &e);
            alert(&app, &format!("GIF · {e}"));
        }
    });
}

fn validate(file: &mut fs::File, r: &Response, opts: &Options) -> Result<Meta, String> {
    let bytes = file.metadata().map_err(|e| e.to_string())?.len();
    let mut head = [0; 10];
    let mut end = [0u8];
    if bytes < 26
        || !(1..=opts.max_edge).contains(&r.width)
        || !(1..=opts.max_edge).contains(&r.height)
        || r.duration > opts.seconds * 1000
        || !matches!(r.fps, 5 | 8 | 10)
        || file.read_exact(&mut head).is_err()
        || &head[..6] != b"GIF89a"
        || u16::from_le_bytes([head[6], head[7]]) as u32 != r.width
        || u16::from_le_bytes([head[8], head[9]]) as u32 != r.height
        || file.seek(SeekFrom::End(-1)).is_err()
        || file.read_exact(&mut end).is_err()
        || end[0] != 0x3b
    {
        return Err("Invalid GIF output".into());
    }
    Ok(Meta {
        duration: r.duration,
        fps: r.fps,
        bytes,
    })
}

fn record(
    app: &AppHandle,
    display_id: u32,
    region: UnifiedCaptureSelection,
    source: SourceApp,
    overrides: Option<Start>,
) -> Result<Option<(Preview, bool)>, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let work = root.join("gif-work");
    use std::os::unix::fs::DirBuilderExt;
    if work.is_symlink() {
        return Err("Invalid GIF directory".into());
    }
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&work)
        .map_err(|e| e.to_string())?;
    let mut opts = app.state::<SettingsStore>().snapshot().gif.validated()?;
    if let Some(start) = &overrides {
        opts.fps = start.fps;
        opts.cursor = start.cursor;
        opts = opts.validated()?;
    }
    let mut part = Builder::new()
        .prefix("record-")
        .suffix(".gif.part")
        .tempfile_in(&work)
        .map_err(|e| e.to_string())?;
    let cover = opts
        .history
        .then(|| {
            Builder::new()
                .prefix("record-")
                .suffix(".cover.png")
                .tempfile_in(&work)
        })
        .transpose()
        .map_err(|e| e.to_string())?;
    let req = serde_json::json!({"coverPath":cover.as_ref().map(|f|f.path()),"autoStart":overrides.is_some(),"displayId":display_id,"x":region.x,"y":region.y,"width":region.width,"height":region.height,"options":opts,"path":part.path()});
    let mut child = Command::new(find_helper().ok_or("GIF helper unavailable")?)
        .env("CORGIBOX_UI_LANGUAGE", language(app).pick("zh-CN", "en"))
        .env("CORGIBOX_PARENT_PID", std::process::id().to_string())
        .arg("--gif-region")
        .arg(req.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let state = app.state::<State>();
    *state.control.lock().unwrap() = child.stdin.take();
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    state.control.lock().unwrap().take();
    if !output.status.success() {
        return Err(language(app)
            .pick("GIF 录制进程异常退出", "GIF recorder exited unexpectedly")
            .into());
    }
    let result: Response = serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    if result.cancelled {
        return Ok(None);
    }
    if let Some(error) = result.error {
        return Err(error);
    }
    let meta = validate(part.as_file_mut(), &result, &opts)?;
    let _ = app.state::<LogStore>().append(
        LogLevel::Info,
        "gif_capture",
        &format!(
            "{}x{} {}ms {}B {:?}",
            result.width, result.height, result.duration, meta.bytes, result.stats
        ),
    );
    if !result.reason.is_empty() {
        alert(app, &result.reason);
    }
    let stamp = chrono::Utc::now();
    let id = format!(
        "gif-{}-{:08x}",
        stamp.timestamp_millis(),
        rand::random::<u32>()
    );
    let dest = if opts.history {
        root.join("captures").join(format!("{id}.gif"))
    } else {
        work.join(format!("record-{id}.gif"))
    };
    fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
    part.persist_noclobber(&dest).map_err(|e| e.to_string())?;
    let path = dest.to_string_lossy().into_owned();
    let db = app.state::<Database>();
    if opts.history {
        let item = NewCapture {
            id: id.clone(),
            path: path.clone(),
            mode: "gif".into(),
            width: result.width,
            height: result.height,
            copied_to_clipboard: false,
            created_at: stamp.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            source_app_name: source.name,
            source_app_bundle_id: source.bundle_id,
            source_app_icon_path: source.icon_path,
        };
        crate::capture::commit_with_meta(app, &db, &[item], Some(&meta))?;
        if let Some(cover) = cover {
            if db.save_gif_cover(&id, cover.into_temp_path()).is_err() {
                let _ = app.state::<LogStore>().append(
                    LogLevel::Warn,
                    "gif_capture",
                    "GIF cover unavailable",
                );
            }
        }
    }
    let mut preview = opts.preview || !result.reason.is_empty();
    if opts.copy {
        match app.state::<ClipboardMonitorState>().copy_gif(&path, false) {
            Err(_) => {
                preview = true;
                alert(
                    app,
                    language(app).pick(
                        "GIF 复制失败，请另存为文件",
                        "Copy failed. Save the GIF instead.",
                    ),
                )
            }
            Ok(_) if opts.history => {
                let _ = db.set_capture_copied_to_clipboard(&id, true);
            }
            _ => (),
        }
    }
    Ok(Some((
        Preview {
            id,
            path,
            width: result.width,
            height: result.height,
            meta,
            temporary: !opts.history,
        },
        preview,
    )))
}

pub fn open(app: &AppHandle, p: Preview) -> Result<(), String> {
    let key = format!("preview-{}", p.id);
    if let Some(win) = app.get_webview_window(&key) {
        win.show().map_err(|e| e.to_string())?;
        return win.set_focus().map_err(|e| e.to_string());
    }
    let state = app.state::<State>();
    state
        .previews
        .lock()
        .unwrap()
        .insert(key.clone(), p.clone());
    let win = WebviewWindowBuilder::new(app, &key, WebviewUrl::App("index.html?window=gif".into()))
        .title(language(app).pick("GIF 预览", "GIF Preview"))
        .inner_size(820., 560.)
        .min_inner_size(540., 320.)
        .center()
        .build()
        .map_err(|e| {
            state.previews.lock().unwrap().remove(&key);
            if p.temporary {
                use tauri_plugin_dialog::DialogExt;
                // History is off. Give the owner a save dialog before removing the sole copy.
                loop {
                    let out = app
                        .dialog()
                        .file()
                        .set_file_name(format!("{}.gif", p.id))
                        .add_filter("GIF", &["gif"])
                        .blocking_save_file();
                    let Some(path) = out.and_then(|v| v.into_path().ok()) else {
                        break;
                    };
                    match crate::commands::save_capture_copy_blocking(
                        p.path.clone(),
                        path.to_string_lossy().into_owned(),
                    ) {
                        Ok(_) => break,
                        Err(_) => alert(
                            app,
                            language(app).pick(
                                "保存失败，请重新选择位置",
                                "Save failed. Choose another location.",
                            ),
                        ),
                    }
                }
                let _ = fs::remove_file(&p.path);
            }
            e.to_string()
        })?;
    let app = app.clone();
    win.on_window_event(move |e| {
        if matches!(e, tauri::WindowEvent::Destroyed) {
            app.state::<State>().previews.lock().unwrap().remove(&key);
            if p.temporary {
                let _ = fs::remove_file(&p.path);
            }
        }
    });
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub fn gif_session(window: WebviewWindow) -> Result<Preview, String> {
    window
        .state::<State>()
        .previews
        .lock()
        .unwrap()
        .get(window.label())
        .cloned()
        .ok_or("GIF unavailable".into())
}
#[tauri::command]
pub async fn copy_gif(window: WebviewWindow, file: bool) -> Result<(), String> {
    let p = gif_session(window.clone())?;
    if file && p.temporary {
        return Err("Save the GIF before copying a file reference".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<ClipboardMonitorState>()
            .copy_gif(&p.path, file)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn existing(app: &AppHandle, item: crate::storage::ActivityRecord) -> Result<(), String> {
    let path = item.path.ok_or("GIF unavailable")?;
    if !Path::new(&path).is_file() {
        return Err("GIF unavailable".into());
    }
    open(
        app,
        Preview {
            id: item.id,
            path,
            width: item.width.unwrap_or_default(),
            height: item.height.unwrap_or_default(),
            meta: item.gif.ok_or("GIF metadata unavailable")?,
            temporary: false,
        },
    )
}

// Only serve a recording owned by the calling preview, or a saved GIF from history.
fn gif_path(window: &WebviewWindow, id: &str, allow_temporary: bool) -> Result<String, String> {
    if let Some(p) = window
        .state::<State>()
        .previews
        .lock()
        .unwrap()
        .get(window.label())
    {
        if p.id != id || (!allow_temporary && p.temporary) {
            return Err("GIF unavailable".into());
        }
        return Ok(p.path.clone());
    }
    if !id.starts_with("gif-") {
        return Err("GIF unavailable".into());
    }
    let record = window.state::<Database>().get_activity(id)?;
    record
        .path
        .filter(|s| record.mode.as_deref() == Some("gif") && s.ends_with(".gif"))
        .ok_or("GIF unavailable".into())
}

#[tauri::command]
pub async fn gif_chunk(
    window: WebviewWindow,
    id: String,
    offset: u64,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut file = fs::File::open(gif_path(&window, &id, true)?).map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        let mut bytes = Vec::with_capacity(512 * 1024);
        Read::by_ref(&mut file)
            .take(512 * 1024)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn gif_file_action(
    window: WebviewWindow,
    id: String,
    action: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = gif_path(&window, &id, false)?;
        match action.as_str() {
            "copy" => window
                .state::<ClipboardMonitorState>()
                .copy_gif(&path, true),
            "reveal" => Command::new("/usr/bin/open")
                .arg("-R")
                .arg(&path)
                .status()
                .map_err(|e| e.to_string())?
                .success()
                .then_some(())
                .ok_or("GIF unavailable".into()),
            "drag" => drag_file(window, path),
            _ => Err("Invalid GIF action".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn drag_file(window: WebviewWindow, path: String) -> Result<(), String> {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::{NSRect, NSSize, NSString};
    let (tx, rx) = std::sync::mpsc::channel();
    let app = window.app_handle().clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            let handle = window.ns_window().map_err(|e| e.to_string())?;
            // AppKit owns the window and view for the duration of this main-thread call.
            let native =
                unsafe { (handle as *const NSWindow).as_ref() }.ok_or("GIF unavailable")?;
            let view = native.contentView().ok_or("GIF unavailable")?;
            let event = native.currentEvent().ok_or("Drag unavailable")?;
            let origin = native.mouseLocationOutsideOfEventStream();
            // NSView supplies a file URL and copy semantics to external applications.
            #[allow(deprecated)]
            let ok = view.dragFile_fromRect_slideBack_event(
                &NSString::from_str(&path),
                NSRect::new(origin, NSSize::new(32., 32.)),
                true,
                &event,
            );
            if ok {
                Ok(())
            } else {
                Err(String::from("Drag cancelled"))
            }
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_options_keep_quality_and_default_new_fields() {
        let opts: Options = serde_json::from_str(r#"{"fps":10,"maxEdge":1280}"#).unwrap();
        assert_eq!(opts.validated().unwrap().fps, 10);
        assert_eq!(serde_json::to_value(&opts).unwrap()["maxMiB"], 0);
        assert!(Options {
            max_mi_b: 7,
            ..opts
        }
        .validated()
        .is_err());
    }

    #[test]
    fn preview_required_for_ephemeral_capture() {
        let mut opts = Options {
            history: false,
            preview: false,
            ..Default::default()
        };
        assert!(opts.validated().unwrap().preview);
        opts.seconds = 31;
        assert!(opts.validated().is_err());
        opts.seconds = 10;
        opts.max_edge = 4096;
        assert!(opts.validated().is_err());
    }

    #[test]
    fn rejects_partial_file_or_mismatched_metadata() {
        let mut file = tempfile::tempfile().unwrap();
        let mut r = Response {
            width: 1,
            height: 1,
            fps: 8,
            duration: 500,
            ..Default::default()
        };
        let opts = Options::default();
        file.write_all(
            &STANDARD
                .decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")
                .unwrap(),
        )
        .unwrap();
        file.rewind().unwrap();
        assert_eq!(validate(&mut file, &r, &opts).unwrap().duration, 500);
        r.width = 2;
        file.rewind().unwrap();
        assert!(validate(&mut file, &r, &opts).is_err());
        r.width = 1;
        file.set_len(file.metadata().unwrap().len() - 1).unwrap();
        file.rewind().unwrap();
        assert!(validate(&mut file, &r, &opts).is_err());
    }
}
