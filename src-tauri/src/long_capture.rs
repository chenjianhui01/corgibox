use crate::capture::CaptureRecord;
use crate::logging::{LogLevel, LogStore};
use crate::native_selection::{find_helper, NativeSelectionState};
use crate::storage::{Database, NewCapture};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LongCaptureResponse {
    id: String,
    #[serde(default)]
    cancelled: bool,
    parts: Option<Vec<ScrollPart>>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ScrollPart {
    path: String,
    width: u32,
    height: u32,
    preview: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct LongCaptureRegion {
    pub display_id: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScrollRegionRequest {
    id: String,
    output_path: String,
    display_id: u32,
    selection_x: f64,
    selection_y: f64,
    selection_width: f64,
    selection_height: f64,
}

pub fn start_background_from_region(
    app: AppHandle,
    region: LongCaptureRegion,
    source_app: crate::source_app::SourceApp,
    restore_main_window: bool,
) {
    let store = app.state::<LogStore>().inner().clone();
    tauri::async_runtime::spawn(async move {
        let task_app = app.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            run_capture_from_region(&task_app, region, source_app)
        })
        .await;
        if let Some(state) = app.try_state::<NativeSelectionState>() {
            state.finish();
        }
        if restore_main_window && !matches!(result, Ok(Ok(Some(_)))) {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }
        }
        match result {
            Ok(Ok(Some(record))) => {
                let _ = app.emit("capture-completed", record);
            }
            Ok(Ok(None)) => {} // 用户取消，不触发失败提示或写入历史。
            Ok(Err(error)) => {
                let _ = store.append(LogLevel::Warn, "long_capture", &error);
                let _ = app.emit("capture-failed", error);
            }
            Err(error) => {
                let message = format!("长截图任务异常：{error}");
                let _ = store.append(LogLevel::Error, "long_capture", &message);
                let _ = app.emit("capture-failed", message);
            }
        }
    });
}

fn run_capture_from_region(
    app: &AppHandle,
    region: LongCaptureRegion,
    source_app: crate::source_app::SourceApp,
) -> Result<Option<CaptureRecord>, String> {
    let helper = find_helper().ok_or_else(|| "找不到长截图引擎".to_string())?;
    let timestamp = Utc::now();
    let id = format!(
        "capture-{}-{}",
        timestamp.format("%Y%m%d-%H%M%S"),
        timestamp.timestamp_millis() % 1000
    );
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法读取应用数据目录：{error}"))?;
    let captures_dir = data_dir.join("captures");
    fs::create_dir_all(&captures_dir).map_err(|error| error.to_string())?;
    let output_path = captures_dir.join(format!("Screenshot-long-{id}.png"));
    let request = ScrollRegionRequest {
        id: id.clone(),
        output_path: output_path.display().to_string(),
        display_id: region.display_id,
        selection_x: region.x,
        selection_y: region.y,
        selection_width: region.width,
        selection_height: region.height,
    };
    let payload = serde_json::to_string(&request).map_err(|error| error.to_string())?;
    let output = Command::new(helper)
        .env(
            "CORGIBOX_UI_LANGUAGE",
            crate::settings::language(app).pick("zh-CN", "en"),
        )
        .env("CORGIBOX_PARENT_PID", std::process::id().to_string())
        .arg("--scroll-region")
        .arg(payload)
        .output()
        .map_err(|error| format!("无法启动长截图：{error}"))?;
    if let Some(store) = app.try_state::<LogStore>() {
        for line in String::from_utf8_lossy(&output.stderr).lines() {
            if !line.trim().is_empty() {
                let _ = store.append(LogLevel::Info, "long_capture", line);
            }
        }
    }
    if !output.status.success() {
        return Err(format!(
            "长截图引擎退出异常：{}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let Some(parts) = parse_scroll_response(&output.stdout, &id)? else {
        return Ok(None);
    };
    let mut captures = Vec::with_capacity(parts.len());
    for (index, part) in parts.iter().enumerate() {
        let expected = if index == 0 {
            output_path.clone()
        } else {
            output_path.with_extension(format!("part-{}.png", index + 1))
        };
        if expected != std::path::Path::new(&part.path)
            || image::image_dimensions(&expected).ok() != Some((part.width, part.height))
            || part.height > 30_000
            || u64::from(part.width) * u64::from(part.height) > 72_000_000
        {
            return Err("长截图分段校验失败".into());
        }
        captures.push(NewCapture {
            id: if parts.len() == 1 {
                id.clone()
            } else {
                format!("{id}-part-{}-of-{}", index + 1, parts.len())
            },
            path: part.path.clone(),
            mode: "long".into(),
            width: part.width,
            height: part.height,
            copied_to_clipboard: false,
            created_at: (timestamp - chrono::Duration::milliseconds(index as i64))
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            source_app_name: source_app.name.clone(),
            source_app_bundle_id: source_app.bundle_id.clone(),
            source_app_icon_path: source_app.icon_path.clone(),
        });
    }
    let database = app.state::<Database>();
    crate::capture::commit_captures(app, &database, &captures)?;
    let store = app.state::<LogStore>();
    for (item, part) in captures.iter().zip(&parts) {
        // 只解码原生端提供的缩略图。预览失败不影响原图和编辑器。
        let thumb = part
            .preview
            .as_ref()
            .and_then(|text| STANDARD.decode(text).ok())
            .and_then(|bytes| image::load_from_memory(&bytes).ok());
        if thumb
            .and_then(|image| database.save_capture_preview(&item.id, &image).ok())
            .is_none()
        {
            let _ = store.append(LogLevel::Warn, "long_capture", "长截图缩略图待补建");
        }
    }
    let first = &captures[0];
    let copied = parts.len() == 1
        && app
            .state::<crate::settings::SettingsStore>()
            .snapshot()
            .capture_copy
        && fs::read(&first.path).is_ok_and(|bytes| {
            app.state::<crate::clipboard::ClipboardMonitorState>()
                .copy_png(bytes)
        });
    if copied {
        database.set_capture_copied_to_clipboard(&first.id, true)?;
    }
    crate::windows::show_capture_editor(app, &first.id, &first.path, first.width, first.height)?;
    Ok(Some(CaptureRecord {
        id: first.id.clone(),
        path: first.path.clone(),
        mode: first.mode.clone(),
        captured_at: first.created_at.clone(),
        width: first.width,
        height: first.height,
        copied_to_clipboard: Some(copied),
        preview_data_url: String::new(),
    }))
}

fn parse_scroll_response(data: &[u8], id: &str) -> Result<Option<Vec<ScrollPart>>, String> {
    let response: LongCaptureResponse =
        serde_json::from_slice(data).map_err(|error| format!("长截图响应无效：{error}"))?;
    if response.id != id {
        return Err("长截图响应 ID 不匹配".to_string());
    }
    if response.cancelled {
        return Ok(None);
    }
    if let Some(error) = response.error {
        return Err(error);
    }
    let parts = response
        .parts
        .filter(|v| (1..=8).contains(&v.len()))
        .ok_or_else(|| "长截图没有返回有效分段".to_string())?;
    Ok(Some(parts))
}

#[cfg(test)]
mod tests {
    use super::parse_scroll_response;

    #[test]
    fn cancel_is_not_a_capture_or_failure() {
        let response = br#"{"id":"test","cancelled":true}"#;
        assert!(parse_scroll_response(response, "test").unwrap().is_none());
        assert!(parse_scroll_response(response, "stale").is_err());
        assert!(parse_scroll_response(br#"{"id":"test","parts":[]}"#, "test").is_err());
        assert!(parse_scroll_response(br#"{"id":"test","error":"screen"}"#, "test").is_err());
        let success = br#"{"id":"test","parts":[{"path":"img.png","width":320,"height":450}]}"#;
        assert_eq!(
            parse_scroll_response(success, "test")
                .unwrap()
                .unwrap()
                .len(),
            1
        );
    }
}
