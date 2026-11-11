use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Database {
    connection: Arc<Mutex<Connection>>,
    assets_dir: PathBuf,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct ActivityQuery {
    pub kind: Option<String>,
    pub favorite_only: bool,
    pub query: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub start_at: Option<String>,
    pub end_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewCapture {
    pub id: String,
    pub path: String,
    pub mode: String,
    pub width: u32,
    pub height: u32,
    pub copied_to_clipboard: bool,
    pub created_at: String,
    pub source_app_name: Option<String>,
    pub source_app_bundle_id: Option<String>,
    pub source_app_icon_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewClipboardText {
    pub id: String,
    pub text: String,
    pub content_hash: String,
    pub created_at: String,
    pub source_app_name: Option<String>,
    pub source_app_bundle_id: Option<String>,
    pub source_app_icon_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewClipboardImage {
    pub id: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub content_hash: String,
    pub created_at: String,
    pub source_app_name: Option<String>,
    pub source_app_bundle_id: Option<String>,
    pub source_app_icon_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRecord {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub created_at: String,
    pub favorite: bool,
    pub pinned: bool,
    pub mode: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub text: Option<String>,
    pub path: Option<String>,
    pub preview_data_url: Option<String>,
    pub source_app_name: Option<String>,
    pub source_app_bundle_id: Option<String>,
    pub source_app_icon_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityPage {
    pub items: Vec<ActivityRecord>,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureImage {
    pub id: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub data_url: String,
}

#[derive(Debug, Clone)]
pub struct NewOcrDocument {
    pub id: String,
    pub capture_id: String,
    pub text: String,
    pub language: Option<String>,
    pub engine: String,
    pub recognition_level: String,
    pub confidence: Option<f64>,
    pub mode: String,
    pub blocks_json: String,
    pub duration_ms: u64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrDocument {
    pub id: String,
    pub capture_id: String,
    pub text: String,
    pub edited_text: Option<String>,
    pub language: Option<String>,
    pub engine: String,
    pub recognition_level: String,
    pub confidence: Option<f64>,
    pub mode: String,
    pub blocks_json: String,
    pub duration_ms: u64,
    pub created_at: String,
    pub updated_at: String,
}

impl OcrDocument {
    pub fn display_text(&self) -> &str {
        self.edited_text.as_deref().unwrap_or(&self.text)
    }
}

impl Database {
    pub fn open(app_data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&app_data_dir).map_err(|error| error.to_string())?;
        let connection =
            Connection::open(app_data_dir.join("history.db")).map_err(|error| error.to_string())?;
        let db = Self {
            connection: Arc::new(Mutex::new(connection)),
            assets_dir: app_data_dir.join("assets"),
        };
        db.initialize()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory(assets_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&assets_dir).map_err(|error| error.to_string())?;
        let db = Self {
            connection: Arc::new(Mutex::new(
                Connection::open_in_memory().map_err(|error| error.to_string())?,
            )),
            assets_dir,
        };
        db.initialize()?;
        Ok(db)
    }

    fn initialize(&self) -> Result<(), String> {
        let connection = self.connection.lock().unwrap();
        connection
            .execute_batch(
                "
                PRAGMA foreign_keys = ON;
                PRAGMA journal_mode = WAL;
                CREATE TABLE IF NOT EXISTS activities (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    search_text TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    favorite INTEGER NOT NULL DEFAULT 0,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    source_app_name TEXT,
                    source_app_bundle_id TEXT,
                    source_app_icon_path TEXT
                );
                CREATE TABLE IF NOT EXISTS capture_details (
                    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
                    path TEXT NOT NULL,
                    annotated_path TEXT,
                    mode TEXT NOT NULL,
                    width INTEGER NOT NULL,
                    height INTEGER NOT NULL,
                    copied_to_clipboard INTEGER
                );
                CREATE TABLE IF NOT EXISTS clipboard_details (
                    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
                    content_type TEXT NOT NULL,
                    text_content TEXT,
                    path TEXT,
                    width INTEGER,
                    height INTEGER,
                    content_hash TEXT NOT NULL UNIQUE
                );
                CREATE TABLE IF NOT EXISTS ocr_documents (
                    id TEXT PRIMARY KEY,
                    capture_id TEXT NOT NULL REFERENCES capture_details(activity_id) ON DELETE CASCADE,
                    text TEXT NOT NULL,
                    edited_text TEXT,
                    language TEXT,
                    engine TEXT NOT NULL,
                    recognition_level TEXT NOT NULL,
                    confidence REAL,
                    mode TEXT NOT NULL,
                    blocks_json TEXT NOT NULL DEFAULT '[]',
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_activities_created_at
                    ON activities(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_activities_kind
                    ON activities(kind);
                CREATE INDEX IF NOT EXISTS idx_ocr_documents_capture
                    ON ocr_documents(capture_id, created_at DESC);
                ",
            )
            .map_err(|error| error.to_string())?;
        ensure_column(&connection, "activities", "source_app_name", "TEXT")?;
        ensure_column(&connection, "activities", "source_app_bundle_id", "TEXT")?;
        ensure_column(&connection, "activities", "source_app_icon_path", "TEXT")?;
        Ok(())
    }

    pub fn insert_capture(&self, capture: NewCapture) -> Result<ActivityRecord, String> {
        let title = capture_title(&capture.mode).to_string();
        let search_text = format!(
            "{} {} {}",
            title,
            capture.mode,
            capture.source_app_name.as_deref().unwrap_or_default()
        );
        {
            let mut connection = self.connection.lock().unwrap();
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO activities
                     (id, kind, title, search_text, created_at, favorite, pinned,
                      source_app_name, source_app_bundle_id, source_app_icon_path)
                     VALUES (?1, 'capture', ?2, ?3, ?4, 0, 0, ?5, ?6, ?7)",
                    params![
                        capture.id,
                        title,
                        search_text,
                        capture.created_at,
                        capture.source_app_name,
                        capture.source_app_bundle_id,
                        capture.source_app_icon_path
                    ],
                )
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO capture_details
                     (activity_id, path, mode, width, height, copied_to_clipboard)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        capture.id,
                        capture.path,
                        capture.mode,
                        capture.width,
                        capture.height,
                        capture.copied_to_clipboard as i64
                    ],
                )
                .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())?;
        }
        self.get_activity(&capture.id)
    }

    pub fn set_capture_copied_to_clipboard(
        &self,
        id: &str,
        copied_to_clipboard: bool,
    ) -> Result<(), String> {
        let connection = self.connection.lock().unwrap();
        let updated = connection
            .execute(
                "UPDATE capture_details
                 SET copied_to_clipboard = ?1
                 WHERE activity_id = ?2",
                params![copied_to_clipboard as i64, id],
            )
            .map_err(|error| error.to_string())?;
        if updated == 0 {
            return Err(format!("截图记录不存在：{id}"));
        }
        Ok(())
    }

    pub fn insert_clipboard_text(&self, item: NewClipboardText) -> Result<ActivityRecord, String> {
        if let Some(existing) = self.find_clipboard_by_hash(&item.content_hash)? {
            return self.get_activity(&existing);
        }

        let search_text = format!(
            "{} {}",
            item.source_app_name.as_deref().unwrap_or_default(),
            item.text
        );
        {
            let mut connection = self.connection.lock().unwrap();
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO activities
                     (id, kind, title, search_text, created_at, favorite, pinned,
                      source_app_name, source_app_bundle_id, source_app_icon_path)
                     VALUES (?1, 'clipboard', '剪贴板文本', ?2, ?3, 0, 0, ?4, ?5, ?6)",
                    params![
                        item.id,
                        search_text,
                        item.created_at,
                        item.source_app_name,
                        item.source_app_bundle_id,
                        item.source_app_icon_path
                    ],
                )
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO clipboard_details
                     (activity_id, content_type, text_content, content_hash)
                     VALUES (?1, 'text', ?2, ?3)",
                    params![item.id, item.text, item.content_hash],
                )
                .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())?;
        }
        self.get_activity(&item.id)
    }

    pub fn insert_clipboard_image(
        &self,
        item: NewClipboardImage,
    ) -> Result<ActivityRecord, String> {
        if let Some(existing) = self.find_clipboard_by_hash(&item.content_hash)? {
            return self.get_activity(&existing);
        }

        let search_text = format!(
            "剪贴板图片 {}",
            item.source_app_name.as_deref().unwrap_or_default()
        );
        {
            let mut connection = self.connection.lock().unwrap();
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO activities
                     (id, kind, title, search_text, created_at, favorite, pinned,
                      source_app_name, source_app_bundle_id, source_app_icon_path)
                     VALUES (?1, 'clipboard', '剪贴板图片', ?2, ?3, 0, 0, ?4, ?5, ?6)",
                    params![
                        item.id,
                        search_text,
                        item.created_at,
                        item.source_app_name,
                        item.source_app_bundle_id,
                        item.source_app_icon_path
                    ],
                )
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO clipboard_details
                     (activity_id, content_type, path, width, height, content_hash)
                     VALUES (?1, 'image', ?2, ?3, ?4, ?5)",
                    params![
                        item.id,
                        item.path,
                        item.width,
                        item.height,
                        item.content_hash
                    ],
                )
                .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())?;
        }
        self.get_activity(&item.id)
    }

    pub fn list_activities(&self, query: ActivityQuery) -> Result<Vec<ActivityRecord>, String> {
        let connection = self.connection.lock().unwrap();
        let mut statement = connection
            .prepare(
                "
                SELECT
                    a.id, a.kind, a.title, a.created_at, a.favorite, a.pinned,
                    c.mode, COALESCE(c.width, b.width), COALESCE(c.height, b.height),
                    b.text_content,
                    CASE
                        WHEN c.annotated_path IS NOT NULL THEN c.annotated_path
                        ELSE COALESCE(c.path, b.path)
                    END,
                    a.source_app_name, a.source_app_bundle_id, a.source_app_icon_path
                FROM activities a
                LEFT JOIN capture_details c ON c.activity_id = a.id
                LEFT JOIN clipboard_details b ON b.activity_id = a.id
                WHERE (?1 IS NULL OR a.kind = ?1)
                  AND (?2 = 0 OR a.favorite = 1)
                  AND (
                    ?3 = ''
                    OR a.title LIKE '%' || ?3 || '%'
                    OR a.search_text LIKE '%' || ?3 || '%'
                  )
                  AND (?5 IS NULL OR a.created_at >= ?5)
                  AND (?6 IS NULL OR a.created_at < ?6)
                ORDER BY a.pinned DESC, a.created_at DESC
                LIMIT ?4 OFFSET ?7
                ",
            )
            .map_err(|error| error.to_string())?;

        let ActivityQuery {
            kind,
            favorite_only,
            query,
            limit,
            offset,
            start_at,
            end_at,
        } = query;
        let keyword = query.unwrap_or_default();
        let limit = limit.unwrap_or(100).clamp(1, 500) as i64;
        let offset = offset.unwrap_or_default() as i64;
        let rows = statement
            .query_map(
                params![
                    kind,
                    favorite_only as i64,
                    keyword,
                    limit,
                    start_at,
                    end_at,
                    offset
                ],
                activity_from_row,
            )
            .map_err(|error| error.to_string())?;

        rows.map(|row| row.map_err(|error| error.to_string()))
            .collect()
    }

    pub fn activity_page(&self, query: ActivityQuery) -> Result<ActivityPage, String> {
        let total = self.count_activities(query.clone())?;
        let items = self.list_activities(query)?;
        Ok(ActivityPage { items, total })
    }

    fn count_activities(&self, query: ActivityQuery) -> Result<usize, String> {
        let connection = self.connection.lock().unwrap();
        let ActivityQuery {
            kind,
            favorite_only,
            query,
            start_at,
            end_at,
            ..
        } = query;
        let keyword = query.unwrap_or_default();
        connection
            .query_row(
                "
                SELECT COUNT(*)
                FROM activities a
                WHERE (?1 IS NULL OR a.kind = ?1)
                  AND (?2 = 0 OR a.favorite = 1)
                  AND (
                    ?3 = ''
                    OR a.title LIKE '%' || ?3 || '%'
                    OR a.search_text LIKE '%' || ?3 || '%'
                  )
                  AND (?4 IS NULL OR a.created_at >= ?4)
                  AND (?5 IS NULL OR a.created_at < ?5)
                ",
                params![kind, favorite_only as i64, keyword, start_at, end_at],
                |row| row.get::<_, i64>(0),
            )
            .map(|count| count.max(0) as usize)
            .map_err(|error| error.to_string())
    }

    pub fn get_activity(&self, id: &str) -> Result<ActivityRecord, String> {
        let connection = self.connection.lock().unwrap();
        connection
            .query_row(
                "
                SELECT
                    a.id, a.kind, a.title, a.created_at, a.favorite, a.pinned,
                    c.mode, COALESCE(c.width, b.width), COALESCE(c.height, b.height),
                    b.text_content,
                    CASE
                        WHEN c.annotated_path IS NOT NULL THEN c.annotated_path
                        ELSE COALESCE(c.path, b.path)
                    END,
                    a.source_app_name, a.source_app_bundle_id, a.source_app_icon_path
                FROM activities a
                LEFT JOIN capture_details c ON c.activity_id = a.id
                LEFT JOIN clipboard_details b ON b.activity_id = a.id
                WHERE a.id = ?1
                ",
                params![id],
                activity_from_row,
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("活动不存在：{id}"))
    }

    pub fn get_capture_image(&self, id: &str) -> Result<CaptureImage, String> {
        let connection = self.connection.lock().unwrap();
        let row = connection
            .query_row(
                "
                SELECT
                    a.id,
                    CASE WHEN c.annotated_path IS NOT NULL THEN c.annotated_path ELSE c.path END,
                    c.width,
                    c.height
                FROM activities a
                JOIN capture_details c ON c.activity_id = a.id
                WHERE a.id = ?1
                ",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u32>(2)?,
                        row.get::<_, u32>(3)?,
                    ))
                },
            )
            .map_err(|error| error.to_string())?;
        drop(connection);

        let bytes = fs::read(&row.1).map_err(|error| error.to_string())?;
        Ok(CaptureImage {
            id: row.0,
            path: row.1,
            width: row.2,
            height: row.3,
            data_url: format!("data:image/png;base64,{}", STANDARD.encode(bytes)),
        })
    }

    pub fn insert_ocr_document(&self, document: NewOcrDocument) -> Result<OcrDocument, String> {
        {
            let mut connection = self.connection.lock().unwrap();
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT INTO ocr_documents
                     (id, capture_id, text, language, engine, recognition_level,
                      confidence, mode, blocks_json, duration_ms, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
                    params![
                        document.id,
                        document.capture_id.clone(),
                        document.text,
                        document.language,
                        document.engine,
                        document.recognition_level,
                        document.confidence,
                        document.mode,
                        document.blocks_json,
                        document.duration_ms as i64,
                        document.created_at
                    ],
                )
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "UPDATE activities
                     SET search_text = trim(search_text || ' ' || ?1)
                     WHERE id = ?2",
                    params![document.text, document.capture_id],
                )
                .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())?;
        }
        self.get_ocr_document(&document.id)
    }

    pub fn get_ocr_document(&self, id: &str) -> Result<OcrDocument, String> {
        let connection = self.connection.lock().unwrap();
        connection
            .query_row(
                "SELECT id, capture_id, text, edited_text, language, engine,
                        recognition_level, confidence, mode, blocks_json,
                        duration_ms, created_at, updated_at
                 FROM ocr_documents
                 WHERE id = ?1",
                params![id],
                ocr_document_from_row,
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("OCR 记录不存在：{id}"))
    }

    pub fn latest_ocr_document_for_capture(
        &self,
        capture_id: &str,
    ) -> Result<Option<OcrDocument>, String> {
        let connection = self.connection.lock().unwrap();
        connection
            .query_row(
                "SELECT id, capture_id, text, edited_text, language, engine,
                        recognition_level, confidence, mode, blocks_json,
                        duration_ms, created_at, updated_at
                 FROM ocr_documents
                 WHERE capture_id = ?1
                 ORDER BY created_at DESC
                 LIMIT 1",
                params![capture_id],
                ocr_document_from_row,
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub fn update_ocr_text(&self, id: &str, text: &str) -> Result<OcrDocument, String> {
        let connection = self.connection.lock().unwrap();
        let updated = connection
            .execute(
                "UPDATE ocr_documents
                 SET edited_text = ?1, updated_at = ?2
                 WHERE id = ?3",
                params![text, chrono::Utc::now().to_rfc3339(), id],
            )
            .map_err(|error| error.to_string())?;
        if updated == 0 {
            return Err(format!("OCR 记录不存在：{id}"));
        }
        drop(connection);
        self.get_ocr_document(id)
    }

    pub fn save_clipboard_image(
        &self,
        id: &str,
        image: &image::DynamicImage,
    ) -> Result<String, String> {
        let directory = self.assets_dir.join("clipboard");
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let path = directory.join(format!("{id}.png"));
        image.save(&path).map_err(|error| error.to_string())?;
        Ok(path.display().to_string())
    }

    pub fn save_annotation(&self, id: &str, data_url: &str) -> Result<CaptureImage, String> {
        let encoded = data_url
            .strip_prefix("data:image/png;base64,")
            .ok_or_else(|| "标注图片格式无效".to_string())?;
        let bytes = STANDARD
            .decode(encoded)
            .map_err(|error| format!("无法解析标注图片：{error}"))?;
        let annotations_dir = self.assets_dir.join("annotations");
        fs::create_dir_all(&annotations_dir).map_err(|error| error.to_string())?;
        let path = annotations_dir.join(format!("{id}-annotated.png"));
        fs::write(&path, bytes).map_err(|error| error.to_string())?;

        let connection = self.connection.lock().unwrap();
        connection
            .execute(
                "UPDATE capture_details SET annotated_path = ?1 WHERE activity_id = ?2",
                params![path.display().to_string(), id],
            )
            .map_err(|error| error.to_string())?;
        drop(connection);
        self.get_capture_image(id)
    }

    pub fn toggle_favorite(&self, id: &str) -> Result<bool, String> {
        self.toggle_flag(id, "favorite")
    }

    pub fn toggle_pinned(&self, id: &str) -> Result<bool, String> {
        self.toggle_flag(id, "pinned")
    }

    fn toggle_flag(&self, id: &str, column: &str) -> Result<bool, String> {
        let connection = self.connection.lock().unwrap();
        let current = connection
            .query_row(
                &format!("SELECT {column} FROM activities WHERE id = ?1"),
                params![id],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("活动不存在：{id}"))?;
        let next = if current == 0 { 1 } else { 0 };
        connection
            .execute(
                &format!("UPDATE activities SET {column} = ?1 WHERE id = ?2"),
                params![next, id],
            )
            .map_err(|error| error.to_string())?;
        Ok(next == 1)
    }

    pub fn delete_activity(&self, id: &str) -> Result<(), String> {
        let connection = self.connection.lock().unwrap();
        connection
            .execute("DELETE FROM activities WHERE id = ?1", params![id])
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn copy_content_to_clipboard(&self, id: &str) -> Result<Option<String>, String> {
        let activity = self.get_activity(id)?;
        let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
        if let Some(text) = activity.text {
            let hash = blake3::hash(text.as_bytes()).to_hex().to_string();
            clipboard
                .set_text(text)
                .map_err(|error| error.to_string())?;
            Ok(Some(hash))
        } else if let Some(path) = activity.path {
            let image = image::open(path).map_err(|error| error.to_string())?;
            let rgba = image.to_rgba8();
            let (width, height) = rgba.dimensions();
            let raw = rgba.into_raw();
            let hash = blake3::hash(&raw).to_hex().to_string();
            clipboard
                .set_image(arboard::ImageData {
                    width: width as usize,
                    height: height as usize,
                    bytes: raw.into(),
                })
                .map_err(|error| error.to_string())?;
            Ok(Some(hash))
        } else {
            Err("该记录没有可复制内容".to_string())
        }
    }

    fn find_clipboard_by_hash(&self, hash: &str) -> Result<Option<String>, String> {
        let connection = self.connection.lock().unwrap();
        connection
            .query_row(
                "SELECT activity_id FROM clipboard_details WHERE content_hash = ?1",
                params![hash],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())
    }
}

fn activity_from_row(row: &Row<'_>) -> rusqlite::Result<ActivityRecord> {
    Ok(ActivityRecord {
        id: row.get(0)?,
        kind: row.get(1)?,
        title: row.get(2)?,
        created_at: row.get(3)?,
        favorite: row.get::<_, i64>(4)? != 0,
        pinned: row.get::<_, i64>(5)? != 0,
        mode: row.get(6)?,
        width: row.get(7)?,
        height: row.get(8)?,
        text: row.get(9)?,
        path: row.get(10)?,
        preview_data_url: None,
        source_app_name: row.get(11)?,
        source_app_bundle_id: row.get(12)?,
        source_app_icon_path: row.get(13)?,
    })
}

fn ocr_document_from_row(row: &Row<'_>) -> rusqlite::Result<OcrDocument> {
    Ok(OcrDocument {
        id: row.get(0)?,
        capture_id: row.get(1)?,
        text: row.get(2)?,
        edited_text: row.get(3)?,
        language: row.get(4)?,
        engine: row.get(5)?,
        recognition_level: row.get(6)?,
        confidence: row.get(7)?,
        mode: row.get(8)?,
        blocks_json: row.get(9)?,
        duration_ms: row.get::<_, i64>(10)? as u64,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn ensure_column(
    connection: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), String> {
    let mut statement = connection
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|error| error.to_string())?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| error.to_string())?;
    let exists = columns
        .filter_map(Result::ok)
        .any(|existing| existing == column);
    drop(statement);
    if !exists {
        connection
            .execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
                [],
            )
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn capture_title(mode: &str) -> &'static str {
    match mode {
        "window" => "窗口截图",
        "fullscreen" => "全屏截图",
        "repeat" => "重复上次区域",
        _ => "区域截图",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn create_test_png(dir: &Path) -> String {
        let path = dir.join("capture.png");
        image::RgbaImage::from_pixel(4, 3, image::Rgba([220, 120, 60, 255]))
            .save(&path)
            .unwrap();
        path.display().to_string()
    }

    #[test]
    fn stores_and_lists_capture_history() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());

        db.insert_capture(NewCapture {
            id: "capture-1".into(),
            path,
            mode: "region".into(),
            width: 4,
            height: 3,
            copied_to_clipboard: true,
            created_at: "2026-11-11T04:00:00Z".into(),
            source_app_name: Some("Safari".into()),
            source_app_bundle_id: Some("com.apple.Safari".into()),
            source_app_icon_path: Some("/tmp/safari.png".into()),
        })
        .unwrap();

        let items = db.list_activities(ActivityQuery::default()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, "capture");
        assert_eq!(items[0].title, "区域截图");
        assert_eq!(items[0].width, Some(4));
        assert_eq!(items[0].height, Some(3));
        assert!(items[0].path.is_some());
        assert!(items[0].preview_data_url.is_none());
        assert_eq!(items[0].source_app_name.as_deref(), Some("Safari"));

        let activity = db.get_activity("capture-1").unwrap();
        assert_eq!(activity.id, "capture-1");
        assert!(activity.preview_data_url.is_none());
    }

    #[test]
    fn searches_clipboard_text_and_toggles_favorite() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let item = db
            .insert_clipboard_text(NewClipboardText {
                id: "clip-1".into(),
                text: "CorgiBox 截图 OCR 文本".into(),
                content_hash: "hash-1".into(),
                created_at: "2026-11-11T04:01:00Z".into(),
                source_app_name: Some("Google Chrome".into()),
                source_app_bundle_id: Some("com.google.Chrome".into()),
                source_app_icon_path: None,
            })
            .unwrap();

        let items = db
            .list_activities(ActivityQuery {
                query: Some("OCR".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].text.as_deref(), Some("CorgiBox 截图 OCR 文本"));
        assert_eq!(items[0].source_app_name.as_deref(), Some("Google Chrome"));

        let source_items = db
            .list_activities(ActivityQuery {
                query: Some("Google Chrome".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(source_items.len(), 1);

        db.toggle_favorite(&item.id).unwrap();
        let favorites = db
            .list_activities(ActivityQuery {
                favorite_only: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(favorites.len(), 1);
        assert!(favorites[0].favorite);
    }

    #[test]
    fn stores_and_searches_ocr_documents() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());
        db.insert_capture(NewCapture {
            id: "capture-ocr".into(),
            path,
            mode: "region".into(),
            width: 4,
            height: 3,
            copied_to_clipboard: false,
            created_at: "2026-11-11T05:00:00Z".into(),
            source_app_name: Some("Finder".into()),
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();

        let document = db
            .insert_ocr_document(NewOcrDocument {
                id: "ocr-1".into(),
                capture_id: "capture-ocr".into(),
                text: "柯基盒 OCR 搜索文本".into(),
                language: Some("zh-Hans".into()),
                engine: "Apple Vision".into(),
                recognition_level: "accurate".into(),
                confidence: Some(0.92),
                mode: "paragraph".into(),
                blocks_json: "[]".into(),
                duration_ms: 650,
                created_at: "2026-11-11T05:01:00Z".into(),
            })
            .unwrap();
        assert_eq!(document.capture_id, "capture-ocr");

        let items = db
            .list_activities(ActivityQuery {
                query: Some("搜索文本".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "capture-ocr");

        let updated = db.update_ocr_text("ocr-1", "人工校对后的文字").unwrap();
        assert_eq!(updated.display_text(), "人工校对后的文字");
        assert_eq!(
            db.latest_ocr_document_for_capture("capture-ocr")
                .unwrap()
                .unwrap()
                .id,
            "ocr-1"
        );
    }

    #[test]
    fn paginates_and_filters_activities_by_time() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());

        for (id, created_at) in [
            ("capture-old", "2026-11-11T04:00:00Z"),
            ("capture-middle", "2026-11-11T06:00:00Z"),
            ("capture-new", "2026-11-11T08:00:00Z"),
        ] {
            db.insert_capture(NewCapture {
                id: id.into(),
                path: path.clone(),
                mode: "region".into(),
                width: 4,
                height: 3,
                copied_to_clipboard: false,
                created_at: created_at.into(),
                source_app_name: None,
                source_app_bundle_id: None,
                source_app_icon_path: None,
            })
            .unwrap();
        }

        let first_page = db
            .activity_page(ActivityQuery {
                limit: Some(1),
                offset: Some(0),
                start_at: Some("2026-11-11T05:00:00Z".into()),
                end_at: Some("2026-11-11T09:00:00Z".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(first_page.total, 2);
        assert_eq!(first_page.items.len(), 1);
        assert_eq!(first_page.items[0].id, "capture-new");

        let second_page = db
            .activity_page(ActivityQuery {
                limit: Some(1),
                offset: Some(1),
                start_at: Some("2026-11-11T05:00:00Z".into()),
                end_at: Some("2026-11-11T09:00:00Z".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(second_page.total, 2);
        assert_eq!(second_page.items[0].id, "capture-middle");
    }

    #[test]
    fn activity_query_defaults_missing_filters() {
        let query: ActivityQuery =
            serde_json::from_str(r#"{"limit":8}"#).expect("query should deserialize");
        assert_eq!(query.kind, None);
        assert!(!query.favorite_only);
        assert_eq!(query.query, None);
        assert_eq!(query.limit, Some(8));
        assert_eq!(query.offset, None);
        assert_eq!(query.start_at, None);
        assert_eq!(query.end_at, None);
    }
}
