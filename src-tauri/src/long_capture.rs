use crate::capture::{self, CaptureRecord};
use crate::logging::{LogLevel, LogStore};
use crate::native_selection::{find_helper, NativeSelectionState};
use crate::storage::{Database, NewCapture};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LongCaptureRequest {
    id: String,
    output_path: String,
    mode: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LongCaptureResponse {
    id: String,
    selection_path: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    error: Option<String>,
}

#[tauri::command]
pub fn start_long_capture(app: AppHandle) -> Result<(), String> {
    start_background(app);
    Ok(())
}

pub fn start_background(app: AppHandle) {
    let state = app.state::<NativeSelectionState>().inner().clone();
    let store = app.state::<LogStore>().inner().clone();
    if !state.try_begin() {
        let _ = store.append(
            LogLevel::Info,
            "long_capture",
            "duplicate long capture request ignored while another selection is active",
        );
        return;
    }

    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking({
            let app = app.clone();
            move || run_capture(&app)
        })
        .await;

        match result {
            Ok(Ok(record)) => {
                let _ = app.emit("capture-completed", record);
            }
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
        state.finish();
    });
}

fn run_capture(app: &AppHandle) -> Result<CaptureRecord, String> {
    if !capture::screen_capture_allowed() {
        return Err(
            "SCREEN_CAPTURE_DENIED:需要屏幕录制权限。授权后请完全退出并重新打开柯基盒".to_string(),
        );
    }
    let helper = find_helper().ok_or_else(|| {
        "找不到原生截图选区模块，请先运行 scripts/build_screen_capture_selection.sh".to_string()
    })?;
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
    let icon_dir = data_dir.join("assets").join("source-icons");
    let source_app_task =
        std::thread::spawn(move || crate::source_app::current_source_app(&icon_dir));

    let hidden_windows = ["main", "quick"]
        .iter()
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

    let request = LongCaptureRequest {
        id: id.clone(),
        output_path: output_path.display().to_string(),
        mode: "scroll".to_string(),
    };
    let payload = serde_json::to_string(&request).map_err(|error| error.to_string())?;
    let output = Command::new(&helper)
        .arg(payload)
        .output()
        .map_err(|error| format!("无法启动长截图选择器：{error}"))?;

    let store = app.state::<LogStore>();
    for line in String::from_utf8_lossy(&output.stderr).lines() {
        if !line.trim().is_empty() {
            let _ = store.append(LogLevel::Info, "long_capture", line);
        }
    }
    let source_app = source_app_task.join().unwrap_or_default();

    if !output.status.success() {
        restore_windows(&hidden_windows);
        return Err(format!(
            "长截图选择器退出异常：{}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let response: LongCaptureResponse = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("长截图响应无效：{error}"))?;
    if response.id != id {
        restore_windows(&hidden_windows);
        return Err("长截图响应 ID 不匹配".to_string());
    }
    if let Some(error) = response.error {
        restore_windows(&hidden_windows);
        return Err(error);
    }
    let selected_path = response
        .selection_path
        .ok_or_else(|| "长截图没有返回图片".to_string())?;
    let (width, height) = image::image_dimensions(&selected_path)
        .map_err(|error| format!("无法读取长截图：{error}"))?;
    let width = response.width.unwrap_or(width);
    let height = response.height.unwrap_or(height);
    let record = CaptureRecord {
        id: id.clone(),
        path: selected_path,
        mode: "long".to_string(),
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
        .map_err(|error| format!("保存长截图历史失败：{error}"))?;

    crate::windows::show_capture_editor(
        app,
        &record.id,
        &record.path,
        record.width,
        record.height,
    )?;
    let store = app.state::<LogStore>().inner().clone();
    let database = app.state::<Database>().inner().clone();
    let finalized = tauri::async_runtime::block_on(capture::finalize_capture_record(
        app.clone(),
        store,
        database,
        record,
    ))?;
    let _ = app.state::<LogStore>().append(
        LogLevel::Info,
        "long_capture",
        &format!(
            "long capture completed id={} width={} height={}",
            finalized.id, finalized.width, finalized.height
        ),
    );
    Ok(finalized)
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

#[cfg(test)]
mod tests {
    use super::LongCaptureRequest;

    #[test]
    fn serializes_scroll_mode_for_the_native_helper() {
        let value = serde_json::to_value(LongCaptureRequest {
            id: "capture-1".to_string(),
            output_path: "/tmp/long.png".to_string(),
            mode: "scroll".to_string(),
        })
        .unwrap();
        assert_eq!(value["mode"], "scroll");
        assert_eq!(value["outputPath"], "/tmp/long.png");
    }
}
