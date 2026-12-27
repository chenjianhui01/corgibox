use crate::{clipboard::ClipboardMonitorState, storage::Database};
use image::{DynamicImage, RgbaImage};
use std::{
    fs,
    io::{BufReader, Write},
    path::Path,
    sync::Mutex,
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Emitter, Manager, State,
};
use tempfile::NamedTempFile;

#[derive(Default)]
pub struct Exports(Mutex<Option<Pending>>);

struct Pending {
    token: String,
    id: String,
    version: i64,
    file: NamedTempFile,
    written: usize,
}

#[tauri::command]
pub fn begin_long_export(app: AppHandle, id: String, version: i64) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("editor/snapshots");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    let token = format!("{:032x}", rand::random::<u128>());
    // 只有一个编辑器。新任务替代已中断的旧任务，旧请求不能写入新文件。
    *app.state::<Exports>().0.lock().unwrap() = Some(Pending {
        token: token.clone(),
        id,
        version,
        file,
        written: 0,
    });
    Ok(token)
}

#[tauri::command]
pub async fn append_long_export(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let token = request
        .headers()
        .get("x-export-id")
        .and_then(|h| h.to_str().ok())
        .ok_or("缺少导出标识")?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("长图数据格式错误".into());
    };
    let state = app.state::<Exports>();
    let mut slot = state.0.lock().unwrap();
    let job = slot
        .as_mut()
        .filter(|v| v.token == token)
        .ok_or("导出任务已取消")?;
    if data.is_empty() || data.len() > 512 * 1024 || job.written + data.len() > 384 * 1024 * 1024 {
        return Err("长图数据超出限制".into());
    }
    job.file
        .write_all(data)
        .map_err(|e| format!("写入长图失败：{e}"))?;
    job.written += data.len();
    Ok(())
}

#[tauri::command]
pub fn abort_long_export(exports: State<'_, Exports>, token: String) {
    let mut slot = exports.0.lock().unwrap();
    if slot.as_ref().is_some_and(|v| v.token == token) {
        slot.take();
    }
}

// 校验完整数据流并逐行采样缩略图，内存与图高无关。
fn checked_preview(path: &Path, width: u32, height: u32) -> Result<DynamicImage, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    stream_preview(BufReader::new(file), width, height)
}

pub(crate) fn stream_preview(
    input: impl std::io::BufRead + std::io::Seek,
    width: u32,
    height: u32,
) -> Result<DynamicImage, String> {
    sample_png(input, Some((width, height)))
}

pub(crate) fn thumbnail(path: &Path) -> Result<DynamicImage, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    sample_png(BufReader::new(file), None)
}
fn sample_png(
    input: impl std::io::BufRead + std::io::Seek,
    expected: Option<(u32, u32)>,
) -> Result<DynamicImage, String> {
    let mut reader = png::Decoder::new(input)
        .read_info()
        .map_err(|e| e.to_string())?;
    let info = reader.info();
    let (width, height) = (info.width, info.height);
    let channels = match info.color_type {
        png::ColorType::Rgba => 4,
        png::ColorType::Rgb if expected.is_none() => 3,
        _ => return Err("长图尺寸或像素格式不匹配".into()),
    };
    if expected.is_some_and(|v| v != (width, height))
        || info.interlaced
        || info.animation_control.is_some()
        || info.bit_depth != png::BitDepth::Eight
        || width > 1_000_000
    {
        return Err("长图尺寸或像素格式不匹配".into());
    }
    let step = width.div_ceil(320).max(height.div_ceil(240));
    let mut preview = RgbaImage::new(width.div_ceil(step), height.div_ceil(step));
    for y in 0..height {
        let row = reader
            .next_row()
            .map_err(|e| e.to_string())?
            .ok_or("长图数据不完整")?;
        if y % step == 0 {
            for (x, pixel) in row
                .data()
                .chunks_exact(channels)
                .step_by(step as usize)
                .enumerate()
            {
                preview.put_pixel(
                    x as u32,
                    y / step,
                    image::Rgba([
                        pixel[0],
                        pixel[1],
                        pixel[2],
                        pixel.get(3).copied().unwrap_or(255),
                    ]),
                );
            }
        }
    }
    reader.finish().map_err(|e| e.to_string())?;
    Ok(DynamicImage::ImageRgba8(preview))
}

#[tauri::command]
pub async fn finish_long_export(
    app: AppHandle,
    token: String,
    copy: bool,
) -> Result<String, String> {
    let job = {
        let state = app.state::<Exports>();
        let mut slot = state.0.lock().unwrap();
        slot.take_if(|job| job.token == token)
            .ok_or("导出任务已取消")?
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Pending {
            id, version, file, ..
        } = job;
        let db = app.state::<Database>();
        let src = db.editor_source(&id)?;
        let preview = checked_preview(file.path(), src.width, src.height)?;
        let rendered = db.publish_render_with(&id, version, |path| {
            file.persist_noclobber(path)
                .map(|_| ())
                .map_err(|e| e.to_string())
        })?;
        let _ = db.save_version_preview(&id, &preview, version);
        let _ = app.emit("capture-completed", &id);
        if copy {
            app.state::<ClipboardMonitorState>()
                .copy_png_file(&rendered.path)
                .map_err(|_| "长图已保存，复制失败，请重试")?;
        }
        Ok(rendered.path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rgb_thumbnail_sampling_does_not_accept_rgb_as_editor_output() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rgb.png");
        image::RgbImage::from_pixel(640, 480, image::Rgb([2, 3, 4]))
            .save(&path)
            .unwrap();
        let small = thumbnail(&path).unwrap().to_rgba8();
        assert_eq!(small.dimensions(), (320, 240));
        assert_eq!(small.get_pixel(319, 239).0, [2, 3, 4, 255]);
        assert!(checked_preview(&path, 640, 480).is_err());
    }
    #[test]
    fn verifies_entire_stream_without_decoding_full_image() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.png");
        let img = RgbaImage::from_pixel(40, 30000, image::Rgba([12, 34, 56, 255]));
        img.save(&path).unwrap();
        let preview = checked_preview(&path, 40, 30000).unwrap();
        assert_eq!(preview.height(), 240);
        assert_eq!(preview.to_rgba8().get_pixel(0, 239).0, [12, 34, 56, 255]);
        assert!(checked_preview(&path, 41, 30000).is_err());
        let f = fs::OpenOptions::new().write(true).open(&path).unwrap();
        f.set_len(f.metadata().unwrap().len() / 2).unwrap();
        assert!(checked_preview(&path, 40, 30000).is_err());
    }
}
