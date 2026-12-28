use super::*;
use std::io::Write;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

impl Database {
    pub fn favorite_records(&self, ids: &[String], value: bool) -> Result<usize, String> {
        let conn = self.connection.lock().unwrap();
        conn.execute(
            "UPDATE activities SET favorite=?1 WHERE id IN (SELECT value FROM json_each(?2))",
            params![value, serde_json::json!(ids).to_string()],
        )
        .map_err(|e| e.to_string())
    }

    fn export_one(&self, id: &str, folder: &Path, index: usize) -> Result<(), String> {
        // Never share an editable original or fall back when a mask is still rendering.
        let conn = self.read_connection.lock().unwrap();
        let mut stmt = conn
            .prepare_cached(
                "SELECT CASE WHEN a.kind='capture' THEN
            CASE WHEN c.rendered_version=c.content_version THEN COALESCE(c.annotated_path,
            CASE WHEN c.annotations_json='[]' THEN COALESCE(c.editor_base_path,c.path) END) END
            ELSE b.path END, b.text_content, c.mode
            FROM activities a LEFT JOIN capture_details c ON a.id=c.activity_id
            LEFT JOIN clipboard_details b ON a.id=b.activity_id WHERE a.id=?1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([id]).map_err(|e| e.to_string())?;
        let row = rows
            .next()
            .map_err(|e| e.to_string())?
            .ok_or("记录不存在")?;
        let mut out = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
        let ext = if let Some(path) = row.get::<_, Option<String>>(0).map_err(|e| e.to_string())? {
            let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
            std::io::copy(&mut file, &mut out).map_err(|e| e.to_string())?;
            if row
                .get::<_, Option<String>>(2)
                .map_err(|e| e.to_string())?
                .as_deref()
                == Some("gif")
            {
                "gif"
            } else {
                "png"
            }
        } else {
            let bytes = row
                .get_ref(1)
                .map_err(|e| e.to_string())?
                .as_str()
                .map_err(|_| "标注待渲染")?;
            out.write_all(bytes.as_bytes()).map_err(|e| e.to_string())?;
            "txt"
        };
        let dest = folder.join(format!("{index:04}.{ext}"));
        out.persist_noclobber(dest).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
pub async fn merge_preview(
    app: AppHandle,
    ids: Vec<String>,
) -> Result<Vec<(String, bool)>, String> {
    tauri::async_runtime::spawn_blocking(move||{
        let db=app.state::<Database>();
        let conn=db.read_connection.lock().unwrap();
        let mut stmt=conn.prepare_cached("SELECT substr(text_content,1,?2) FROM clipboard_details WHERE activity_id=?1 AND content_type='text'").map_err(|e|e.to_string())?;
        let mut remaining=16384usize;
        let mut rows=Vec::new();
        for id in ids {
            // Leave enough of each item to identify it when arranging long selections.
            let limit=remaining.max(96);
            let mut text=stmt.query_row(params![id,limit+1],|r|r.get::<_,String>(0)).map_err(|_|"记录已变化，请刷新")?;
            let truncated=if let Some((end,_))=text.char_indices().nth(limit){text.truncate(end);true}else{false};
            remaining=remaining.saturating_sub(text.chars().count());
            rows.push((text,truncated));
        }
        Ok(rows)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn favorite_records(
    app: AppHandle,
    ids: Vec<String>,
    value: bool,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let n = app.state::<Database>().favorite_records(&ids, value)?;
        Ok(n)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_records(app: AppHandle, ids: Vec<String>) -> Result<Option<usize>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = app.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let root = folder.into_path().map_err(|e| e.to_string())?;
        let dir = root.join(format!(
            "CorgiBox-{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S-%3f")
        ));
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
        let db = app.state::<Database>();
        let mut count = 0;
        for (i, id) in ids.iter().enumerate() {
            if db.export_one(id, &dir, i + 1).is_ok() {
                count += 1;
            }
        }
        if count == 0 {
            let _ = fs::remove_dir(&dir);
        }
        Ok(Some(count))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[test]
fn batch_export_uses_only_current_render_and_never_overwrites() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open_in_memory(dir.path().into()).unwrap();
    let old = dir.path().join("private.png");
    fs::write(&old, b"original").unwrap();
    let id = "export";
    db.insert_capture(NewCapture {
        id: id.into(),
        path: old.to_string_lossy().into(),
        mode: "region".into(),
        width: 4,
        height: 3,
        copied_to_clipboard: false,
        created_at: "2026".into(),
        source_app_name: None,
        source_app_bundle_id: None,
        source_app_icon_path: None,
    })
    .unwrap();
    db.favorite_records(&[id.into()], true).unwrap();
    assert!(db.get_activity(id).unwrap().favorite);
    let version = db
        .save_capture_annotations(id, &serde_json::json!([{"tool":"redact"}]))
        .unwrap();
    assert!(db.export_one(id, dir.path(), 1).is_err());
    db.publish_render(id, version, b"masked").unwrap();
    db.export_one(id, dir.path(), 1).unwrap();
    assert!(db.export_one(id, dir.path(), 1).is_err());
    assert_eq!(fs::read(dir.path().join("0001.png")).unwrap(), b"masked");
}

#[test]
fn gif_history_preserves_metadata_and_exports_original_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open_in_memory(dir.path().into()).unwrap();
    fs::create_dir_all(dir.path().join("captures")).unwrap();
    let original = dir.path().join("captures/record.gif");
    let bytes = b"GIF89a...;";
    fs::write(&original, bytes).unwrap();
    let id = "gif-test";
    let meta = crate::gif_capture::Meta {
        duration: 1250,
        fps: 8,
        bytes: bytes.len() as u64,
    };
    db.insert_with_meta(
        &[NewCapture {
            id: id.into(),
            path: original.to_string_lossy().into(),
            mode: "gif".into(),
            width: 4,
            height: 3,
            copied_to_clipboard: false,
            created_at: "2026".into(),
            source_app_name: None,
            source_app_bundle_id: None,
            source_app_icon_path: None,
        }],
        Some(&meta),
    )
    .unwrap();
    let records = db
        .list_activities(ActivityQuery {
            content_type: Some("gif".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].gif.as_ref().unwrap().duration, 1250);
    db.favorite_records(&[id.into()], true).unwrap();
    assert!(db.get_activity(id).unwrap().favorite);
    db.export_one(id, dir.path(), 1).unwrap();
    assert_eq!(fs::read(dir.path().join("0001.gif")).unwrap(), bytes);
    db.delete_activity(id).unwrap();
    assert!(db.get_activity(id).is_err());
    assert!(!original.exists());
}
