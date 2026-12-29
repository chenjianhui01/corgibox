mod deletion;
mod history;
pub(crate) mod selection;
mod short_words;
type DeleteListener = Arc<dyn Fn(&[String]) + Send + Sync>;
mod text_pages;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::{Duration as ChronoDuration, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

const PREVIEW_MAX_WIDTH: u32 = 320;
const PREVIEW_MAX_HEIGHT: u32 = 240;

#[derive(Clone)]
pub struct Database {
    pub(crate) on_delete: Option<DeleteListener>,
    connection: Arc<Mutex<Connection>>,
    read_connection: Arc<Mutex<Connection>>,
    assets_dir: PathBuf,
    maintenance: Arc<Mutex<()>>,
    count_cache: Arc<Mutex<Option<history::CachedCount>>>,
    history_reader: Arc<Mutex<Connection>>,
    panel_reader: Arc<Mutex<Connection>>,
    size_cache: Arc<Mutex<DirectoryCache>>,
    page_cursor: Arc<Mutex<Option<history::PageCursor>>>,
    generations: Arc<[std::sync::atomic::AtomicU64; 2]>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct ActivityQuery {
    pub kind: Option<String>,
    pub favorite_only: bool,
    pub clipboard_type: Option<String>,
    pub source_app: Option<String>,
    pub content_type: Option<String>,
    pub retained_ids: Vec<String>,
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
    pub preview_path: Option<String>,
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
    #[serde(default)]
    pub gif: Option<crate::gif_capture::Meta>,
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
    pub preview_path: Option<String>,
    pub preview_data_url: Option<String>,
    pub match_preview: Option<String>,
    #[serde(default)]
    pub preview_truncated: bool,
    pub source_app_name: Option<String>,
    pub source_app_bundle_id: Option<String>,
    pub source_app_icon_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityPage {
    pub items: Vec<ActivityRecord>,
    pub order: Vec<String>,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPreview {
    pub match_offset: Option<usize>,
    pub match_start: usize,
    pub match_end: usize,
    pub page: usize,
    pub page_count: usize,
    pub search: String,
    pub first_line: usize,
    pub lines: usize,
    pub characters: usize,
    pub id: String,
    pub content_type: String,
    pub text: Option<String>,
    pub image_path: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub created_at: String,
    pub source_app_name: Option<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSummary {
    pub total_bytes: u64,
    pub database_bytes: u64,
    pub capture_bytes: u64,
    pub clipboard_bytes: u64,
    pub annotation_bytes: u64,
    pub preview_bytes: u64,
    pub log_bytes: u64,
    pub transient_bytes: u64,
    pub other_bytes: u64,
    pub activity_count: u64,
    pub capture_count: u64,
    pub clipboard_count: u64,
    pub ocr_count: u64,
    pub orphan_clipboard_count: u64,
    pub backup_bytes: u64,
    pub pending_deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCleanupPreview {
    pub confirmation: String,
    pub activity_count: usize,
    pub capture_count: usize,
    pub clipboard_count: usize,
    pub estimated_bytes: u64,
    pub cutoff: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCleanupResult {
    pub skipped: usize,
    pub deleted_activities: usize,
    pub deleted_captures: usize,
    pub deleted_clipboard_items: usize,
    pub released_bytes: u64,
    pub cutoff: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanCleanupResult {
    pub removed_files: usize,
    pub released_bytes: u64,
}

#[derive(Debug)]
struct CleanupGuard<'a> {
    cutoff: &'a str,
    favorites: bool,
    pinned: bool,
    kind: Option<&'a str>,
}
#[derive(Debug)]
struct CleanupCandidates {
    ids: Vec<String>,
    capture_count: usize,
    clipboard_count: usize,
    estimated_bytes: u64,
    cutoff: String,
}

#[derive(Debug, Clone)]
pub struct SavedClipboardImage {
    pub path: String,
    pub preview_path: String,
}

#[derive(Debug, Clone)]
pub struct RenderedImage {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub version: i64,
}

#[derive(Debug, Clone)]
pub struct NewOcrDocument {
    pub version: i64,
    pub options_key: String,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationModelConfig {
    pub base_url: String,
    pub model: String,
    pub target_language: String,
    pub chinese_target: String,
    pub foreign_target: String,
    pub glossary: String,
    pub translation_mode: String,
    pub dictionary_detail: String,
    pub explanation_language: String,
    pub api_key: String,
    pub updated_at: String,
}

impl Default for TranslationModelConfig {
    fn default() -> Self {
        Self {
            base_url: "https://api.deepseek.com/anthropic".to_string(),
            model: "deepseek-flash".to_string(),
            target_language: "auto".to_string(),
            chinese_target: "en".into(),
            foreign_target: "zh-Hans".into(),
            glossary: String::new(),
            translation_mode: "smart".into(),
            dictionary_detail: "standard".into(),
            explanation_language: "interface".into(),
            api_key: String::new(),
            updated_at: String::new(),
        }
    }
}

impl OcrDocument {
    pub fn display_text(&self) -> &str {
        self.edited_text.as_deref().unwrap_or(&self.text)
    }
}

impl Database {
    pub fn open(app_data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&app_data_dir).map_err(|error| error.to_string())?;
        let database_path = app_data_dir.join("history.db");
        let connection = Connection::open(&database_path).map_err(|error| error.to_string())?;
        let connection = Arc::new(Mutex::new(connection));
        let initializer = Self {
            connection: connection.clone(),
            panel_reader: connection.clone(),
            size_cache: Default::default(),
            history_reader: connection.clone(),
            read_connection: connection.clone(),
            assets_dir: app_data_dir.join("assets"),
            maintenance: Arc::new(Mutex::new(())),
            count_cache: Default::default(),
            page_cursor: Default::default(),
            generations: Default::default(),
            on_delete: None,
        };
        initializer.initialize()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&database_path, fs::Permissions::from_mode(0o600))
                .map_err(|error| format!("无法限制数据库权限：{error}"))?;
        }

        let open_reader = || {
            Connection::open_with_flags(
                &database_path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(|error| error.to_string())
        };
        let read_connection = open_reader()?;
        read_connection
            .busy_timeout(Duration::from_secs(2))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            connection,
            read_connection: Arc::new(Mutex::new(read_connection)),
            panel_reader: Arc::new(Mutex::new(open_reader()?)),
            size_cache: Default::default(),
            history_reader: Arc::new(Mutex::new(open_reader()?)),
            assets_dir: app_data_dir.join("assets"),
            maintenance: initializer.maintenance,
            count_cache: Default::default(),
            page_cursor: Default::default(),
            generations: Default::default(),
            on_delete: None,
        })
    }

    #[cfg(test)]
    pub fn open_in_memory(assets_dir: PathBuf) -> Result<Self, String> {
        let assets_dir = assets_dir.join("assets");
        fs::create_dir_all(&assets_dir).map_err(|error| error.to_string())?;
        let connection = Arc::new(Mutex::new(
            Connection::open_in_memory().map_err(|error| error.to_string())?,
        ));
        let db = Self {
            connection: connection.clone(),
            panel_reader: connection.clone(),
            size_cache: Default::default(),
            history_reader: connection.clone(),
            read_connection: connection,
            assets_dir,
            maintenance: Arc::new(Mutex::new(())),
            count_cache: Default::default(),
            page_cursor: Default::default(),
            generations: Default::default(),
            on_delete: None,
        };
        db.initialize()?;
        Ok(db)
    }

    fn initialize(&self) -> Result<(), String> {
        let mut connection = self.connection.lock().unwrap();
        connection
            .execute_batch(
                "
                PRAGMA foreign_keys = ON;
                PRAGMA journal_mode = WAL;
                PRAGMA busy_timeout = 2000;
                CREATE TABLE IF NOT EXISTS pending_deletions(path TEXT PRIMARY KEY);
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
                    preview_path TEXT,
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
                    preview_path TEXT,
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
                DROP TABLE IF EXISTS ocr_translations;
                CREATE TABLE IF NOT EXISTS translation_model_config (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    base_url TEXT NOT NULL,
                    model TEXT NOT NULL,
                    target_language TEXT NOT NULL,
                    glossary TEXT NOT NULL DEFAULT '',
                    api_key TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_activities_created_at
                    ON activities(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_activities_kind
                    ON activities(kind);
                CREATE INDEX IF NOT EXISTS idx_history_order ON activities(pinned,created_at);
                CREATE INDEX IF NOT EXISTS idx_history_favorites ON activities(pinned,created_at) WHERE favorite=1;
                CREATE INDEX IF NOT EXISTS idx_history_kind_order ON activities(kind,pinned,created_at);
                DROP INDEX IF EXISTS idx_activities_pinned_created;
                DROP INDEX IF EXISTS idx_activities_kind_pinned_created;
                CREATE INDEX IF NOT EXISTS idx_ocr_documents_capture
                    ON ocr_documents(capture_id, created_at DESC);
                CREATE TRIGGER IF NOT EXISTS activities_fts_insert
                AFTER INSERT ON activities BEGIN
                    INSERT INTO activities_fts(rowid, title, search_text)
                    VALUES (new.rowid, new.title, new.search_text);
                END;
                CREATE TRIGGER IF NOT EXISTS activities_fts_delete
                AFTER DELETE ON activities BEGIN
                    INSERT INTO activities_fts(activities_fts, rowid, title, search_text)
                    VALUES ('delete', old.rowid, old.title, old.search_text);
                END;
                CREATE TRIGGER IF NOT EXISTS activities_fts_update
                AFTER UPDATE OF title, search_text ON activities BEGIN
                    INSERT INTO activities_fts(activities_fts, rowid, title, search_text)
                    VALUES ('delete', old.rowid, old.title, old.search_text);
                    INSERT INTO activities_fts(rowid, title, search_text)
                    VALUES (new.rowid, new.title, new.search_text);
                END;
                ",
            )
            .map_err(|error| error.to_string())?;
        ensure_column(
            &connection,
            "translation_model_config",
            "chinese_target",
            "TEXT NOT NULL DEFAULT 'en'",
        )?;
        ensure_column(
            &connection,
            "translation_model_config",
            "foreign_target",
            "TEXT NOT NULL DEFAULT 'zh-Hans'",
        )?;
        ensure_column(&connection, "activities", "source_app_name", "TEXT")?;
        ensure_column(&connection, "activities", "source_app_bundle_id", "TEXT")?;
        ensure_column(&connection, "activities", "source_app_icon_path", "TEXT")?;
        ensure_column(&connection, "capture_details", "preview_path", "TEXT")?;
        ensure_column(&connection, "capture_details", "gif_info", "TEXT")?;
        ensure_column(
            &connection,
            "capture_details",
            "annotations_json",
            "TEXT NOT NULL DEFAULT '[]'",
        )?;
        ensure_column(&connection, "capture_details", "editor_base_path", "TEXT")?;
        connection
            .execute(
                "UPDATE capture_details
                 SET editor_base_path = CASE
                     WHEN annotations_json = '[]' AND annotated_path IS NOT NULL
                         THEN annotated_path
                     ELSE path
                 END
                 WHERE editor_base_path IS NULL",
                [],
            )
            .map_err(|error| error.to_string())?;
        ensure_column(
            &connection,
            "translation_model_config",
            "translation_mode",
            "TEXT NOT NULL DEFAULT 'smart'",
        )?;
        ensure_column(
            &connection,
            "translation_model_config",
            "dictionary_detail",
            "TEXT NOT NULL DEFAULT 'standard'",
        )?;
        ensure_column(
            &connection,
            "translation_model_config",
            "explanation_language",
            "TEXT NOT NULL DEFAULT 'interface'",
        )?;
        ensure_column(&connection, "clipboard_details", "preview_path", "TEXT")?;
        ensure_column(&connection, "clipboard_details", "preview_index", "TEXT")?;
        ensure_column(
            &connection,
            "translation_model_config",
            "glossary",
            "TEXT NOT NULL DEFAULT ''",
        )?;
        connection
            .execute_batch(
                "CREATE INDEX IF NOT EXISTS idx_history_source_order ON activities(source_app_name,pinned,created_at); DROP INDEX IF EXISTS idx_activities_source; CREATE INDEX IF NOT EXISTS idx_clipboard_files ON clipboard_details(path,preview_path) WHERE path IS NOT NULL OR preview_path IS NOT NULL;",
            )
            .map_err(|e| e.to_string())?;
        let schema_version = connection
            .query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
            .map_err(|error| error.to_string())?;
        // 只替换派生索引。重建和版本更新处于同一事务，失败时仍可使用原索引。
        let tx = connection.transaction().map_err(|e| e.to_string())?;
        if schema_version < 4 {
            tx.execute_batch(
                "UPDATE clipboard_details SET content_hash =
                'rgba8:' || width || 'x' || height || ':' || content_hash
                WHERE content_type='image' AND width>0 AND height>0 AND length(content_hash)=64;
                CREATE TABLE IF NOT EXISTS clipboard_initial_source (
                  activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
                  name TEXT, bundle_id TEXT);",
            )
            .map_err(|e| e.to_string())?;
        }
        if schema_version < 3 {
            tx.execute_batch(
                "
                DROP TABLE IF EXISTS activities_fts;
                CREATE VIRTUAL TABLE activities_fts USING fts5(
                    title, search_text, content='activities', content_rowid='rowid',
                    tokenize='trigram'
                );
                INSERT INTO activities_fts(activities_fts) VALUES('rebuild');
                PRAGMA user_version=3;
            ",
            )
            .map_err(|e| e.to_string())?;
        }
        if schema_version < 2 {
            tx.execute_batch(
                "
                ALTER TABLE capture_details ADD COLUMN content_version INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE capture_details ADD COLUMN rendered_version INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE ocr_documents ADD COLUMN content_version INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE ocr_documents ADD COLUMN options_key TEXT NOT NULL DEFAULT '';
                -- 旧遮挡无法证明渲染图和草稿一致，重新渲染前禁止输出。
                UPDATE capture_details SET content_version=1,
                    rendered_version=CASE WHEN annotations_json LIKE '%redact%' OR
                    (annotations_json <> '[]' AND annotated_path IS NULL) THEN 0 ELSE 1 END,
                    preview_path=NULL
                    WHERE annotated_path IS NOT NULL OR annotations_json <> '[]';

            ",
            )
            .map_err(|e| e.to_string())?;
            // 只重建截图索引，保留旧识别记录供迁移回滚。
            tx.execute(&format!("UPDATE activities SET search_text=COALESCE(({SEARCH_CONTENT}),title) WHERE kind='capture'"),[])
                .map_err(|e|e.to_string())?;
        }
        short_words::initialize(&tx, schema_version < 5).map_err(|e| e.to_string())?;
        if schema_version < 5 {
            tx.pragma_update(None, "user_version", 5)
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    #[cfg(test)]
    pub fn insert_capture(&self, capture: NewCapture) -> Result<ActivityRecord, String> {
        self.insert_capture_batch(std::slice::from_ref(&capture))?;
        self.get_activity(&capture.id)
    }

    fn account_file(&self, path: &Path) {
        let Some(parent) = path.parent() else { return };
        let Ok(mut cache) = self.size_cache.try_lock() else {
            return;
        };
        if let Some((stamp, _, bytes, scanned)) = cache.get_mut(parent) {
            // 可能在提交前已被统计到，无法确认时交由下次扫描校准。
            if !fs::metadata(path)
                .and_then(|m| m.created())
                .is_ok_and(|time| time > *scanned)
            {
                cache.remove(parent);
                return;
            }
            if let Ok(current) = fs::metadata(parent).and_then(|m| m.modified()) {
                *stamp = current;
                *bytes = bytes.saturating_add(file_size(path));
            }
        }
    }

    #[cfg(test)]
    pub fn insert_capture_batch(&self, items: &[NewCapture]) -> Result<(), String> {
        self.insert_with_meta(items, None)
    }
    pub fn insert_with_meta(
        &self,
        items: &[NewCapture],
        meta: Option<&crate::gif_capture::Meta>,
    ) -> Result<(), String> {
        let gif_info = meta
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| e.to_string())?;
        let mut connection = self.connection.lock().unwrap();
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        for (index, capture) in items.iter().enumerate() {
            let title = if items.len() > 1 {
                format!("长截图（{}/{}）", index + 1, items.len())
            } else {
                capture_title(&capture.mode).to_string()
            };
            let search_text = format!(
                "{} {} {}",
                title,
                capture.mode,
                capture.source_app_name.as_deref().unwrap_or_default()
            );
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
                     (activity_id, path, mode, width, height, copied_to_clipboard,gif_info)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        capture.id,
                        capture.path,
                        capture.mode,
                        capture.width,
                        capture.height,
                        capture.copied_to_clipboard as i64,
                        gif_info
                    ],
                )
                .map_err(|error| error.to_string())?;
        }
        for item in items {
            short_words::refresh(&transaction, &item.id)?;
        }
        transaction.commit().map_err(|error| error.to_string())?;
        drop(connection);
        for item in items {
            self.account_file(Path::new(&item.path));
        }
        Ok(())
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

    #[cfg(test)]
    pub fn insert_clipboard_text(&self, item: NewClipboardText) -> Result<ActivityRecord, String> {
        self.get_activity(&self.record_clipboard_text(item)?)
    }

    pub fn record_clipboard_text(&self, item: NewClipboardText) -> Result<String, String> {
        if let Some(existing) = self.refresh_clipboard_hash(
            &item.content_hash,
            &item.created_at,
            item.source_app_name.as_deref(),
            item.source_app_bundle_id.as_deref(),
            item.source_app_icon_path.as_deref(),
        )? {
            return Ok(existing);
        }

        let preview_index = text_pages::PageIndex::for_insert(&item.text)?;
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
            let changed = transaction
                .execute(
                    "INSERT INTO clipboard_details
                     (activity_id, content_type, text_content, content_hash, preview_index)
                     VALUES (?1, 'text', ?2, ?3, ?4)
                     ON CONFLICT(content_hash) DO UPDATE SET
                         activity_id = excluded.activity_id, content_type = excluded.content_type, preview_index = excluded.preview_index,
                         text_content = excluded.text_content, path = excluded.path,
                         preview_path = excluded.preview_path, width = excluded.width, height = excluded.height
                     WHERE NOT EXISTS (SELECT 1 FROM activities WHERE id = clipboard_details.activity_id)",
                    params![item.id, item.text, item.content_hash,preview_index],
                )
                .map_err(|error| error.to_string())?;
            if changed != 1 {
                return Err("剪贴板记录已更新，请稍后重试".into());
            }
            short_words::refresh(&transaction, &item.id)?;
            transaction.commit().map_err(|error| error.to_string())?;
        }
        Ok(item.id)
    }

    fn insert_clipboard_image(&self, item: NewClipboardImage) -> Result<(), String> {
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
            let changed = transaction
                .execute(
                    "INSERT INTO clipboard_details
                     (activity_id, content_type, path, preview_path, width, height, content_hash)
                     VALUES (?1, 'image', ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(content_hash) DO UPDATE SET
                         activity_id = excluded.activity_id, content_type = excluded.content_type, preview_index = excluded.preview_index,
                         text_content = excluded.text_content, path = excluded.path,
                         preview_path = excluded.preview_path, width = excluded.width, height = excluded.height
                     WHERE NOT EXISTS (SELECT 1 FROM activities WHERE id = clipboard_details.activity_id)",
                    params![
                        item.id,
                        item.path,
                        item.preview_path,
                        item.width,
                        item.height,
                        item.content_hash
                    ],
                )
                .map_err(|error| error.to_string())?;
            if changed != 1 {
                return Err("剪贴板记录已更新，请稍后重试".into());
            }
            short_words::refresh(&transaction, &item.id)?;
            transaction.commit().map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    pub fn get_activity(&self, id: &str) -> Result<ActivityRecord, String> {
        let connection = self.read_connection.lock().unwrap();
        connection
            .query_row(
                "
                SELECT
                    a.id, a.kind, a.title, a.created_at, a.favorite, a.pinned,
                    c.mode, COALESCE(c.width, b.width), COALESCE(c.height, b.height),
                    b.text_content,
                    CASE
                        WHEN c.content_version <> c.rendered_version THEN NULL
                        WHEN c.annotated_path IS NOT NULL THEN c.annotated_path
                        ELSE COALESCE(c.editor_base_path,c.path, b.path)
                    END,
                    COALESCE(c.preview_path, b.preview_path),
                    a.source_app_name, a.source_app_bundle_id, a.source_app_icon_path,c.gif_info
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

    fn validate_clipboard_image_path(&self, value: &str) -> Result<PathBuf, String> {
        let clipboard_dir = self.assets_dir.join("clipboard");
        let root = fs::canonicalize(&clipboard_dir)
            .map_err(|error| format!("剪贴板图片目录不可用：{error}"))?;
        let path = fs::canonicalize(value).map_err(|_| "剪贴板图片文件已不存在".to_string())?;
        if !path.starts_with(&root) || !path.is_file() {
            return Err("剪贴板图片路径无效".to_string());
        }
        Ok(path)
    }

    pub fn get_capture_image(&self, id: &str) -> Result<CaptureImage, String> {
        let mut image = self.editor_source(id)?;
        let bytes = fs::read(&image.path).map_err(|e| e.to_string())?;
        image.data_url = format!("data:image/png;base64,{}", STANDARD.encode(bytes));
        Ok(image)
    }

    pub fn editor_source(&self, id: &str) -> Result<CaptureImage, String> {
        let connection = self.read_connection.lock().unwrap();
        let row = connection
            .query_row(
                "
                SELECT
                    a.id,
                    COALESCE(c.editor_base_path, c.path),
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

        Ok(CaptureImage {
            id: row.0,
            path: row.1,
            width: row.2,
            height: row.3,
            data_url: String::new(),
        })
    }

    pub fn get_capture_annotations(&self, id: &str) -> Result<serde_json::Value, String> {
        let connection = self.read_connection.lock().unwrap();
        let annotations_json: String = connection
            .query_row(
                "SELECT annotations_json FROM capture_details WHERE activity_id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("截图记录不存在：{id}"))?;
        serde_json::from_str(&annotations_json).map_err(|_| "读取标注失败".to_string())
    }

    pub fn rendered_image(&self, id: &str) -> Result<RenderedImage, String> {
        self.read_connection.lock().unwrap().query_row(
            "SELECT CASE WHEN annotated_path IS NOT NULL THEN annotated_path
                       WHEN annotations_json='[]' THEN COALESCE(editor_base_path,path) END, width,height,content_version
             FROM capture_details WHERE activity_id=?1 AND content_version=rendered_version",
            [id], |row| Ok(RenderedImage {path:row.get(0)?,width:row.get(1)?,height:row.get(2)?,version:row.get(3)?}))
            .map_err(|_|"当前标注尚未渲染，请在编辑器中保存后重试".to_string())
    }

    pub fn save_capture_annotations(
        &self,
        id: &str,
        annotations: &serde_json::Value,
    ) -> Result<i64, String> {
        let json = validate_annotations(annotations)?;
        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let preview: Option<String> = tx
            .query_row(
                "SELECT preview_path FROM capture_details WHERE activity_id=?1",
                [id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let changed = tx
            .execute(
                "UPDATE capture_details SET annotations_json=?1,
                content_version=content_version+1, preview_path=NULL
                WHERE activity_id=?2 AND annotations_json<>?1",
                params![json, id],
            )
            .map_err(|e| e.to_string())?
            > 0;
        if changed {
            refresh_search(&tx, id)?;
        }
        let version = tx
            .query_row(
                "SELECT content_version FROM capture_details WHERE activity_id=?1",
                [id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        if let Some(path) = preview.filter(|_| changed) {
            if Path::new(&path).parent() == Some(self.assets_dir.join("previews").as_path()) {
                let _ = fs::remove_file(path);
            }
        }
        Ok(version)
    }

    pub fn save_capture_preview(
        &self,
        id: &str,
        image: &image::DynamicImage,
    ) -> Result<String, String> {
        self.save_version_preview(id, image, 0)
    }

    pub fn save_version_preview(
        &self,
        id: &str,
        image: &image::DynamicImage,
        version: i64,
    ) -> Result<String, String> {
        let preview_path = self.save_preview_image(&format!("{id}-v{version}"), image)?;
        self.attach_preview(id, version, preview_path)
    }

    // The native recorder already scaled and encoded the first frame.
    pub fn save_gif_cover(&self, id: &str, cover: tempfile::TempPath) -> Result<String, String> {
        let (w, h) = image::image_dimensions(&cover).map_err(|e| e.to_string())?;
        if !(1..=PREVIEW_MAX_WIDTH).contains(&w) || !(1..=PREVIEW_MAX_HEIGHT).contains(&h) {
            return Err("Invalid GIF cover".into());
        }
        let directory = self.assets_dir.join("previews");
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let path = directory.join(format!("{}-v0.png", safe_file_stem(id)));
        cover.persist_noclobber(&path).map_err(|e| e.to_string())?;
        self.account_file(&path);
        self.attach_preview(id, 0, path.display().to_string())
    }

    fn attach_preview(
        &self,
        id: &str,
        version: i64,
        preview_path: String,
    ) -> Result<String, String> {
        let connection = self.connection.lock().unwrap();
        let updated = connection
            .execute(
                "UPDATE capture_details SET preview_path = ?1 WHERE activity_id = ?2 AND content_version=?3 AND rendered_version=?3",
                params![preview_path, id,version],
            )
            .map_err(|error| error.to_string())?;
        if updated == 0 {
            let _ = fs::remove_file(&preview_path);
            return Ok(String::new());
        }
        Ok(preview_path)
    }

    fn save_preview_image(&self, id: &str, image: &image::DynamicImage) -> Result<String, String> {
        let directory = self.assets_dir.join("previews");
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let path = directory.join(format!("{}.png", safe_file_stem(id)));
        image
            .thumbnail(PREVIEW_MAX_WIDTH, PREVIEW_MAX_HEIGHT)
            .save(&path)
            .map_err(|error| format!("无法生成缩略图：{error}"))?;
        self.account_file(&path);
        Ok(path.display().to_string())
    }

    pub fn insert_ocr_document(&self, document: NewOcrDocument) -> Result<OcrDocument, String> {
        {
            let mut connection = self.connection.lock().unwrap();
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            let current: bool = transaction
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM capture_details
                WHERE activity_id=?1 AND content_version=?2 AND rendered_version=?2)",
                    params![document.capture_id, document.version],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !current {
                return Err("图片已更新，已丢弃过期的 OCR 结果".into());
            }
            transaction
                .execute(
                    "INSERT INTO ocr_documents
                     (id, capture_id, text, language, engine, recognition_level,
                      confidence, mode, blocks_json, duration_ms, created_at, updated_at,content_version,options_key)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11,?12,?13)",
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
                        document.created_at,document.version,document.options_key
                    ],
                )
                .map_err(|error| error.to_string())?;
            refresh_search(&transaction, &document.capture_id)?;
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
                 FROM ocr_documents o WHERE id=?1 AND EXISTS (SELECT 1 FROM capture_details c
                 WHERE c.activity_id=o.capture_id AND c.content_version=o.content_version
                 AND c.rendered_version=c.content_version)",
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
        version: i64,
        options_key: &str,
    ) -> Result<Option<OcrDocument>, String> {
        let connection = self.connection.lock().unwrap();
        connection
            .query_row(
                "SELECT id, capture_id, text, edited_text, language, engine,
                        recognition_level, confidence, mode, blocks_json,
                        duration_ms, created_at, updated_at
                 FROM ocr_documents
                 WHERE capture_id = ?1 AND content_version=?2 AND options_key=?3
                 AND EXISTS(SELECT 1 FROM capture_details WHERE activity_id=?1 AND rendered_version=?2 AND content_version=?2)
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT 1",
                params![capture_id,version,options_key],
                ocr_document_from_row,
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub fn update_ocr_text(&self, id: &str, text: &str) -> Result<OcrDocument, String> {
        let mut connection = self.connection.lock().unwrap();
        let tx = connection.transaction().map_err(|e| e.to_string())?;
        let capture_id:String=tx.query_row("UPDATE ocr_documents SET edited_text=?1,updated_at=?2
            WHERE id=?3 AND EXISTS(SELECT 1 FROM capture_details c WHERE c.activity_id=ocr_documents.capture_id
            AND c.content_version=ocr_documents.content_version AND c.rendered_version=c.content_version) RETURNING capture_id",
            params![text,chrono::Utc::now().to_rfc3339(),id],|row|row.get(0)).map_err(|_|"OCR 记录已失效".to_string())?;
        refresh_search(&tx, &capture_id)?;
        tx.commit().map_err(|e| e.to_string())?;
        drop(connection);
        self.get_ocr_document(id)
    }

    pub fn translation_mode(&self) -> Result<String, String> {
        self.read_connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT translation_mode FROM translation_model_config WHERE id=1",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
    }

    pub fn get_translation_model_config(&self) -> Result<TranslationModelConfig, String> {
        let connection = self.read_connection.lock().unwrap();
        connection
            .query_row(
                "SELECT base_url, model, target_language, glossary, api_key, updated_at, chinese_target, foreign_target, translation_mode, dictionary_detail, explanation_language
                 FROM translation_model_config
                 WHERE id = 1",
                [],
                |row| {
                    Ok(TranslationModelConfig {
                        base_url: row.get(0)?,
                        model: row.get(1)?,
                        target_language: row.get(2)?,
                        chinese_target: row.get(6)?,
                        foreign_target: row.get(7)?,
                        translation_mode: row.get(8)?,
                        dictionary_detail: row.get(9)?,
                        explanation_language: row.get(10)?,
                        glossary: row.get(3)?,
                        api_key: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(|error| error.to_string())
            .map(|config| config.unwrap_or_default())
    }

    pub fn save_translation_model_config(
        &self,
        config: TranslationModelConfig,
    ) -> Result<TranslationModelConfig, String> {
        let connection = self.connection.lock().unwrap();
        connection
            .execute(
                "INSERT INTO translation_model_config
                 (id, base_url, model, target_language, glossary, api_key, updated_at, chinese_target, foreign_target, translation_mode, dictionary_detail, explanation_language)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(id) DO UPDATE SET
                    base_url = excluded.base_url,
                    model = excluded.model,
                    target_language = excluded.target_language,
                    chinese_target = excluded.chinese_target,
                    foreign_target = excluded.foreign_target,
                    translation_mode = excluded.translation_mode,
                    dictionary_detail = excluded.dictionary_detail,
                    explanation_language = excluded.explanation_language,
                    glossary = excluded.glossary,
                    api_key = excluded.api_key,
                    updated_at = excluded.updated_at",
                params![
                    &config.base_url,
                    &config.model,
                    &config.target_language,
                    &config.glossary,
                    &config.api_key,
                    &config.updated_at,
                    &config.chinese_target,
                    &config.foreign_target,
                    &config.translation_mode,
                    &config.dictionary_detail,
                    &config.explanation_language
                ],
            )
            .map_err(|error| error.to_string())?;
        drop(connection);
        self.get_translation_model_config()
    }

    pub fn save_clipboard_image(
        &self,
        id: &str,
        image: &image::DynamicImage,
    ) -> Result<SavedClipboardImage, String> {
        let directory = self.assets_dir.join("clipboard");
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let path = directory.join(format!("{id}.png"));
        let preview_path = image
            .save(&path)
            .map_err(|error| error.to_string())
            .and_then(|_| self.save_preview_image(id, image))
            .inspect_err(|_| {
                let _ = fs::remove_file(&path);
                let _ = fs::remove_file(
                    self.assets_dir
                        .join("previews")
                        .join(format!("{}.png", safe_file_stem(id))),
                );
            })?;
        self.account_file(&path);
        Ok(SavedClipboardImage {
            path: path.display().to_string(),
            preview_path,
        })
    }

    #[cfg(test)]
    pub fn save_annotation_state(
        &self,
        id: &str,
        bytes: &[u8],
        annotations: &serde_json::Value,
    ) -> Result<(), String> {
        let image = image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        let version = self.save_capture_annotations(id, annotations)?;
        self.publish_render(id, version, bytes)?;
        self.save_version_preview(id, &image, version)?;
        Ok(())
    }

    pub fn publish_render(
        &self,
        id: &str,
        version: i64,
        bytes: &[u8],
    ) -> Result<RenderedImage, String> {
        self.publish_render_with(id, version, |file| {
            fs::write(file, bytes).map_err(|e| e.to_string())
        })
    }

    pub fn publish_render_with(
        &self,
        id: &str,
        version: i64,
        write: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<RenderedImage, String> {
        let directory = self.assets_dir.join("annotations");
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let (json,old,base):(String,Option<String>,Option<String>)=self.connection.lock().unwrap().query_row(
            "SELECT annotations_json,annotated_path,editor_base_path FROM capture_details WHERE activity_id=?1 AND content_version=?2",
            params![id,version], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"标注版本已变化".to_string())?;
        let path = if json != "[]" {
            let file = directory.join(format!(
                "{}-v{version}-{}.png",
                safe_file_stem(id),
                rand::random::<u64>()
            ));
            write(&file)?;
            Some(file.display().to_string())
        } else {
            None
        };
        let updated=self.connection.lock().unwrap().execute("UPDATE capture_details SET annotated_path=?1,
            rendered_version=content_version WHERE activity_id=?2 AND content_version=?3 AND annotations_json=?4",
            params![path,id,version,json]);
        if !matches!(updated, Ok(1)) {
            if let Some(p) = path {
                let _ = fs::remove_file(p);
            }
            return Err("图片已变更，保存失败".into());
        }
        if let Some(old) = old {
            if base.as_ref() != Some(&old) && Path::new(&old).parent() == Some(directory.as_path())
            {
                let _ = fs::remove_file(old);
            }
        }
        self.rendered_image(id)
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

    #[cfg(test)]
    pub fn delete_activity(&self, id: &str) -> Result<(), String> {
        let deleted = self.delete_activities(&[id.to_string()])?;
        if deleted == 0 {
            return Err(format!("活动不存在：{id}"));
        }
        Ok(())
    }

    pub fn delete_activities(&self, ids: &[String]) -> Result<usize, String> {
        self.delete_checked(ids, None).map(|v| v.0)
    }
    fn delete_checked(
        &self,
        ids: &[String],
        guard: Option<&CleanupGuard>,
    ) -> Result<(usize, usize, u64), String> {
        if ids.is_empty() {
            return Ok((0, 0, 0));
        }
        let mut actual = Vec::new();
        let mut captures = 0;
        let mut files = HashSet::new();
        let mut deleted = 0;
        {
            let mut connection = self.connection.lock().unwrap();
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            for id in ids {
                if let Some(rule) = guard {
                    let kind=transaction.prepare_cached("SELECT kind FROM activities WHERE id=?1 AND datetime(created_at)<datetime(?2) AND (?3=0 OR favorite=0) AND (?4=0 OR pinned=0) AND (?5 IS NULL OR kind=?5)").map_err(|e|e.to_string())?
                        .query_row(params![id,rule.cutoff,rule.favorites,rule.pinned,rule.kind],|row|row.get::<_,String>(0)).optional().map_err(|e|e.to_string())?;
                    let Some(kind) = kind else { continue };
                    captures += usize::from(kind == "capture");
                }
                actual.push(id.clone());
                {
                    let mut statement = transaction
                        .prepare_cached(
                            "SELECT path, annotated_path, preview_path, editor_base_path
                             FROM capture_details
                             WHERE activity_id = ?1",
                        )
                        .map_err(|error| error.to_string())?;
                    let rows = statement
                        .query_map(params![id], |row| {
                            Ok((
                                Some(row.get::<_, String>(0)?),
                                row.get::<_, Option<String>>(1)?,
                                row.get::<_, Option<String>>(2)?,
                                row.get::<_, Option<String>>(3)?,
                            ))
                        })
                        .map_err(|error| error.to_string())?;
                    for row in rows {
                        let (path, annotated_path, preview_path, editor_base_path) =
                            row.map_err(|error| error.to_string())?;
                        files.extend(
                            path.into_iter()
                                .chain(annotated_path)
                                .chain(preview_path)
                                .chain(editor_base_path),
                        );
                    }
                }
                {
                    let mut statement = transaction
                        .prepare_cached(
                            "SELECT path, preview_path
                             FROM clipboard_details
                             WHERE activity_id = ?1",
                        )
                        .map_err(|error| error.to_string())?;
                    let rows = statement
                        .query_map(params![id], |row| {
                            Ok((
                                row.get::<_, Option<String>>(0)?,
                                row.get::<_, Option<String>>(1)?,
                            ))
                        })
                        .map_err(|error| error.to_string())?;
                    for row in rows {
                        let (path, preview_path) = row.map_err(|error| error.to_string())?;
                        files.extend(path.into_iter().chain(preview_path));
                    }
                }
                deleted += transaction
                    .execute("DELETE FROM activities WHERE id = ?1", params![id])
                    .map_err(|error| error.to_string())?;
            }
            for path in &files {
                transaction
                    .execute(
                        "INSERT OR IGNORE INTO pending_deletions(path) VALUES (?1)",
                        [path],
                    )
                    .map_err(|e| e.to_string())?;
            }
            transaction.commit().map_err(|error| error.to_string())?;
        }
        if deleted > 0 {
            if let Some(listener) = &self.on_delete {
                listener(&actual);
            }
        }
        let bytes = if guard.is_some() {
            files.iter().map(|path| file_size(Path::new(path))).sum()
        } else {
            0
        };
        if !files.is_empty() {
            self.size_cache.lock().unwrap().clear();
            if guard.is_none() {
                self.retry_pending_deletions()?;
            }
        }
        Ok((deleted, captures, bytes))
    }

    #[cfg(test)]
    pub fn backfill_missing_previews(&self, limit: usize) -> Result<usize, String> {
        self.backfill_when_idle(limit, || Duration::ZERO)
    }
    pub fn backfill_when_idle(
        &self,
        limit: usize,
        delay: impl Fn() -> Duration,
    ) -> Result<usize, String> {
        let records = {
            let connection = self.read_connection.lock().unwrap();
            let mut statement = connection
                .prepare(
                    "SELECT
                        a.id,
                        a.kind,
                        CASE
                            WHEN a.kind = 'capture' AND c.annotated_path IS NOT NULL
                                THEN c.annotated_path
                            ELSE COALESCE(c.editor_base_path,c.path, b.path)
                        END AS source_path
                     FROM activities a
                     LEFT JOIN capture_details c ON c.activity_id = a.id
                     LEFT JOIN clipboard_details b ON b.activity_id = a.id
                     WHERE COALESCE(c.path, b.path) IS NOT NULL AND (c.activity_id IS NULL OR c.rendered_version=c.content_version)
                       AND (
                         (a.kind = 'capture' AND c.mode <> 'gif' AND c.preview_path IS NULL)
                         OR
                         (a.kind = 'clipboard' AND b.preview_path IS NULL)
                       )
                     ORDER BY a.created_at DESC
                     LIMIT ?1",
                )
                .map_err(|error| error.to_string())?;
            let rows = statement
                .query_map(params![limit.max(1) as i64], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })
                .map_err(|error| error.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| error.to_string())?
        };

        let mut generated = 0;
        for (i, (id, kind, source_path)) in records.into_iter().enumerate() {
            if i % 8 == 0 {
                std::thread::sleep(delay());
            }
            let path = Path::new(&source_path);
            let Ok(image) = crate::long_export::thumbnail(path).or_else(|_| {
                // Bound full decoding for legacy TIFF/interlaced images.
                let (w, h) = image::image_dimensions(path).map_err(|e| e.to_string())?;
                if u64::from(w) * u64::from(h) > 16_000_000 {
                    return Err("图片过大".into());
                }
                image::open(path).map_err(|e| e.to_string())
            }) else {
                continue;
            };
            if kind == "capture" {
                if let Ok(current) = self.rendered_image(&id) {
                    if current.path == source_path
                        && self
                            .save_version_preview(&id, &image, current.version)
                            .is_ok()
                    {
                        generated += 1;
                    }
                }
                continue;
            }
            let Ok(preview_path) = self.save_preview_image(&id, &image) else {
                continue;
            };
            let connection = self.connection.lock().unwrap();
            let updated = connection
                .execute(
                    "UPDATE clipboard_details SET preview_path=?1 WHERE activity_id=?2 AND preview_path IS NULL",
                    params![preview_path, id],
                )
                .map_err(|error| error.to_string())?;
            if updated > 0 {
                generated += 1;
            }
        }
        Ok(generated)
    }

    pub fn cleanup_startup_files_before(&self, before: SystemTime) -> Result<usize, String> {
        let _maintenance = self.maintenance.lock().unwrap();
        let referenced = self.referenced_files()?;
        let app_data_dir = self
            .assets_dir
            .parent()
            .ok_or_else(|| "应用数据目录无效".to_string())?;
        let mut removed = 0;
        for directory in [
            app_data_dir.join("captures"),
            self.assets_dir.join("clipboard"),
            self.assets_dir.join("annotations"),
            self.assets_dir.join("previews"),
            app_data_dir.join("ocr").join("inputs"),
            app_data_dir.join("editor").join("snapshots"),
            app_data_dir.join("pins"),
        ] {
            removed += remove_orphaned_files(&directory, &referenced, before).0;
        }
        removed += remove_directory_contents(&app_data_dir.join("frozen"), before);
        Ok(removed)
    }

    pub fn optimize_storage(&self) -> Result<(), String> {
        let _guard = self.maintenance.lock().unwrap();
        let db = self.connection.lock().unwrap();
        // 只合并全文索引分段，不重排 activities 的 rowid。
        db.execute_batch(
            "INSERT INTO activities_fts(activities_fts) VALUES('optimize');
             INSERT INTO han_pairs(han_pairs) VALUES('optimize');
             PRAGMA optimize;",
        )
        .map_err(|e| format!("整理索引失败：{e}"))?;
        let busy: i64 = db
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        if busy != 0 {
            return Err("已整理索引，数据库仍在使用，稍后可重试回收日志空间".into());
        }
        Ok(())
    }
    pub fn storage_summary(&self) -> Result<StorageSummary, String> {
        let app_data_dir = self
            .assets_dir
            .parent()
            .ok_or_else(|| "应用数据目录无效".to_string())?;
        let [database_bytes, capture_bytes, clipboard_bytes, annotation_bytes, preview_bytes, log_bytes, transient_bytes, backup_bytes, other_bytes] =
            cached_sizes(app_data_dir, &mut self.size_cache.lock().unwrap());
        let total_bytes = database_bytes
            + capture_bytes
            + clipboard_bytes
            + annotation_bytes
            + preview_bytes
            + log_bytes
            + transient_bytes
            + backup_bytes
            + other_bytes;
        let connection = self.read_connection.lock().unwrap();
        let (activity_count, capture_count, clipboard_count) = connection
            .query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN kind = 'capture' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN kind = 'clipboard' THEN 1 ELSE 0 END), 0)
                 FROM activities",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)? as u64,
                        row.get::<_, i64>(1)? as u64,
                        row.get::<_, i64>(2)? as u64,
                    ))
                },
            )
            .map_err(|error| error.to_string())?;
        let ocr_count = connection
            .query_row("SELECT COUNT(*) FROM ocr_documents", [], |row| {
                row.get::<_, i64>(0)
            })
            .map_err(|error| error.to_string())? as u64;
        Ok(StorageSummary {
            backup_bytes,
            total_bytes,
            database_bytes,
            capture_bytes,
            clipboard_bytes,
            annotation_bytes,
            preview_bytes,
            log_bytes,
            transient_bytes,
            other_bytes,
            activity_count,
            capture_count,
            clipboard_count,
            ocr_count,
            pending_deletions: connection
                .query_row("SELECT COUNT(*) FROM pending_deletions", [], |r| r.get(0))
                .map_err(|e| e.to_string())?,
            orphan_clipboard_count: Self::orphan_clipboard_count(&connection)?,
        })
    }

    fn orphan_clipboard_count(connection: &Connection) -> Result<u64, String> {
        connection
            .query_row(
                "SELECT COUNT(*) FROM clipboard_details b
             WHERE NOT EXISTS (SELECT 1 FROM activities a WHERE a.id = b.activity_id)",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    }

    // 仅在用户确认后恢复缺失的主记录。保留原始明细，来源、收藏等未知信息不做推断。
    pub fn repair_clipboard_history(&self) -> Result<usize, String> {
        let _maintenance = self.maintenance.lock().unwrap();
        let mut connection = self.connection.lock().unwrap();
        let expected = Self::orphan_clipboard_count(&connection)?;
        if expected == 0 {
            return Ok(0);
        }
        let directory = self
            .assets_dir
            .parent()
            .ok_or("应用数据目录无效")?
            .join("backups");
        fs::create_dir_all(&directory).map_err(|error| format!("无法创建备份目录：{error}"))?;
        let backup = directory.join(format!(
            "history-before-repair-{}.db",
            Utc::now().timestamp_millis()
        ));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options
            .open(&backup)
            .map_err(|error| format!("无法创建备份：{error}"))?;
        if let Err(error) = connection.backup(rusqlite::DatabaseName::Main, &backup, None) {
            let _ = fs::remove_file(&backup);
            return Err(format!("数据库备份失败：{error}"));
        }

        let tx = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let restored = tx
            .execute(
                "INSERT INTO activities (id, kind, title, search_text, created_at)
             SELECT b.activity_id, 'clipboard',
                    CASE WHEN b.content_type = 'image' THEN '剪贴板图片' ELSE '剪贴板文本' END,
                    COALESCE(b.text_content, '剪贴板图片'), ?1
             FROM clipboard_details b
             WHERE b.activity_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.id = b.activity_id)",
                params![Utc::now().to_rfc3339()],
            )
            .map_err(|error| error.to_string())?;
        if restored as u64 != expected || Self::orphan_clipboard_count(&tx)? != 0 {
            return Err("剪贴板明细校验失败，已撤销修复".into());
        }
        tx.commit().map_err(|error| error.to_string())?;
        Ok(restored)
    }

    fn confirmation(
        ids: &[String],
        days: u32,
        favorites: bool,
        pinned: bool,
        kind: Option<&str>,
    ) -> String {
        let mut state = blake3::Hasher::new();
        state.update(format!("{days}:{favorites}:{pinned}:{kind:?}").as_bytes());
        for id in ids {
            state.update(&(id.len() as u64).to_le_bytes());
            state.update(id.as_bytes());
        }
        state.finalize().to_hex().to_string()
    }
    pub fn preview_history_cleanup_kind(
        &self,
        days: u32,
        preserve_favorites: bool,
        preserve_pinned: bool,
        kind: Option<&str>,
    ) -> Result<HistoryCleanupPreview, String> {
        let _maintenance = self.maintenance.lock().unwrap();
        let candidates =
            self.collect_cleanup_candidates(days, preserve_favorites, preserve_pinned, kind)?;
        Ok(HistoryCleanupPreview {
            confirmation: Self::confirmation(
                &candidates.ids,
                days,
                preserve_favorites,
                preserve_pinned,
                kind,
            ),
            activity_count: candidates.ids.len(),
            capture_count: candidates.capture_count,
            clipboard_count: candidates.clipboard_count,
            estimated_bytes: candidates.estimated_bytes,
            cutoff: candidates.cutoff,
        })
    }

    pub fn cleanup_history_before(
        &self,
        days: u32,
        preserve_favorites: bool,
        preserve_pinned: bool,
    ) -> Result<HistoryCleanupResult, String> {
        self.cleanup_history_before_kind(days, preserve_favorites, preserve_pinned, None, None)
    }

    pub fn cleanup_history_before_kind(
        &self,
        days: u32,
        preserve_favorites: bool,
        preserve_pinned: bool,
        kind: Option<&str>,
        confirmation: Option<&str>,
    ) -> Result<HistoryCleanupResult, String> {
        let _maintenance = self.maintenance.lock().unwrap();
        let candidates =
            self.collect_cleanup_candidates(days, preserve_favorites, preserve_pinned, kind)?;
        if confirmation.is_some_and(|value| {
            value
                != Self::confirmation(
                    &candidates.ids,
                    days,
                    preserve_favorites,
                    preserve_pinned,
                    kind,
                )
        }) {
            return Err("清理范围已改变，请重新预览后确认".into());
        }
        let guard = CleanupGuard {
            cutoff: &candidates.cutoff,
            favorites: preserve_favorites,
            pinned: preserve_pinned,
            kind,
        };
        let (mut deleted, mut captures, mut bytes) = (0, 0, 0);
        for chunk in candidates.ids.chunks(256) {
            let (count, images, size) = self.delete_checked(chunk, Some(&guard))?;
            deleted += count;
            captures += images;
            bytes += size;
        }
        if deleted > 0 {
            self.retry_pending_deletions()?;
            self.checkpoint_database()?;
        }
        Ok(HistoryCleanupResult {
            skipped: candidates.ids.len() - deleted,
            deleted_activities: deleted,
            deleted_captures: captures,
            deleted_clipboard_items: deleted - captures,
            released_bytes: bytes,
            cutoff: candidates.cutoff,
        })
    }

    pub fn cleanup_storage_orphans(&self) -> Result<OrphanCleanupResult, String> {
        let _maintenance = self.maintenance.lock().unwrap();
        let app_data_dir = self
            .assets_dir
            .parent()
            .ok_or_else(|| "应用数据目录无效".to_string())?;
        self.retry_pending_deletions()?;
        let mut released_bytes = 0;
        let referenced = self.referenced_files()?;
        let mut removed_files = 0;
        // Runtime cleanup only touches stable history-owned files. Pins, frozen frames,
        // editor snapshots and OCR input files may still be used by open windows.
        for directory in [
            app_data_dir.join("captures"),
            self.assets_dir.join("clipboard"),
            self.assets_dir.join("annotations"),
            self.assets_dir.join("previews"),
        ] {
            let (n, bytes) = remove_orphaned_files(
                &directory,
                &referenced,
                SystemTime::now() - Duration::from_secs(60),
            );
            removed_files += n;
            released_bytes += bytes;
        }
        self.checkpoint_database()?;

        Ok(OrphanCleanupResult {
            removed_files,
            released_bytes,
        })
    }

    fn collect_cleanup_candidates(
        &self,
        days: u32,
        preserve_favorites: bool,
        preserve_pinned: bool,
        kind: Option<&str>,
    ) -> Result<CleanupCandidates, String> {
        if !(1..=3650).contains(&days) {
            return Err("保留天数必须在 1 到 3650 天之间".to_string());
        }
        if kind.is_some_and(|value| !matches!(value, "capture" | "clipboard")) {
            return Err("历史清理类型仅支持 capture 或 clipboard".to_string());
        }
        let cutoff = (Utc::now() - ChronoDuration::days(days as i64)).to_rfc3339();
        let connection = self.read_connection.lock().unwrap();
        let mut activity_statement = connection
            .prepare(
                "SELECT a.id,a.kind,c.path,c.annotated_path,c.preview_path,c.editor_base_path,b.path,b.preview_path
                 FROM activities a LEFT JOIN capture_details c ON c.activity_id=a.id
                 LEFT JOIN clipboard_details b ON b.activity_id=a.id
                 WHERE datetime(a.created_at)<datetime(?1) AND (?2=0 OR a.favorite=0)
                 AND (?3=0 OR a.pinned=0) AND (?4 IS NULL OR a.kind=?4) ORDER BY a.rowid",
            ).map_err(|e|e.to_string())?;
        let mut rows = activity_statement
            .query(params![&cutoff, preserve_favorites, preserve_pinned, kind])
            .map_err(|e| e.to_string())?;
        let mut ids = Vec::new();
        let mut capture_count = 0;
        let mut files = HashSet::new();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            ids.push(row.get::<_, String>(0).map_err(|e| e.to_string())?);
            capture_count +=
                usize::from(row.get::<_, String>(1).map_err(|e| e.to_string())? == "capture");
            for col in 2..8 {
                if let Some(path) = row
                    .get::<_, Option<String>>(col)
                    .map_err(|e| e.to_string())?
                {
                    files.insert(PathBuf::from(path));
                }
            }
        }
        drop(rows);
        drop(activity_statement);
        drop(connection);
        let clipboard_count = ids.len() - capture_count;
        let estimated_bytes = files.iter().map(|path| file_size(path)).sum();
        Ok(CleanupCandidates {
            ids,
            capture_count,
            clipboard_count,
            estimated_bytes,
            cutoff,
        })
    }

    fn checkpoint_database(&self) -> Result<(), String> {
        self.connection
            .lock()
            .unwrap()
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(|error| format!("压缩数据库日志失败：{error}"))
    }

    fn referenced_files(&self) -> Result<HashSet<PathBuf>, String> {
        let connection = self.connection.lock().unwrap();
        Self::references(&connection)
    }
    fn references(connection: &Connection) -> Result<HashSet<PathBuf>, String> {
        let mut referenced = HashSet::new();
        let mut statement = connection
            .prepare(
                "SELECT path, annotated_path, preview_path, editor_base_path
                 FROM capture_details
                 UNION ALL
                 SELECT path, NULL, preview_path, NULL
                 FROM clipboard_details WHERE path IS NOT NULL OR preview_path IS NOT NULL",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (path, annotated_path, preview_path, editor_base_path) =
                row.map_err(|error| error.to_string())?;
            for path in [path, annotated_path, preview_path, editor_base_path]
                .into_iter()
                .flatten()
            {
                referenced.insert(PathBuf::from(path));
            }
        }
        Ok(referenced)
    }

    pub fn touch_clipboard(&self, id: &str) -> Result<(), String> {
        self.connection
            .lock()
            .unwrap()
            .execute(
                "UPDATE activities SET created_at=?1 WHERE id=?2 AND kind='clipboard'",
                params![Utc::now().to_rfc3339(), id],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    fn refresh_clipboard_hash(
        &self,
        hash: &str,
        now: &str,
        name: Option<&str>,
        bundle: Option<&str>,
        icon: Option<&str>,
    ) -> Result<Option<String>, String> {
        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let row = tx
            .query_row(
                "SELECT a.id, a.source_app_name, a.source_app_bundle_id
             FROM clipboard_details b JOIN activities a ON b.activity_id=a.id
             WHERE b.content_hash=?1 AND a.kind='clipboard'",
                [hash],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((id, previous, previous_bundle)) = row else {
            return Ok(None);
        };
        // 同来源只调整排序，不触发全文索引重建。来源未知时不覆盖已有信息。
        if name.is_some_and(|s| !s.is_empty())
            && (previous.as_deref() != name || previous_bundle.as_deref() != bundle)
        {
            tx.execute(
                "INSERT OR IGNORE INTO clipboard_initial_source(activity_id,name,bundle_id)
                VALUES(?1,?2,?3)",
                params![id, previous, previous_bundle],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE activities SET created_at=?2, source_app_name=?3, source_app_bundle_id=?4,
                source_app_icon_path=?5,search_text=(SELECT CASE WHEN content_type='text'
                THEN ?3 || ' ' || text_content ELSE '剪贴板图片 ' || ?3 END
                FROM clipboard_details WHERE activity_id=?1) WHERE id=?1",
                params![id, now, name, bundle, icon],
            )
            .map_err(|e| e.to_string())?;
            short_words::refresh(&tx, &id)?;
        } else {
            tx.execute(
                "UPDATE activities SET created_at=?2 WHERE id=?1",
                params![id, now],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(id))
    }

    pub fn record_clipboard_image(
        &self,
        id: String,
        image: image::RgbaImage,
        hash: String,
        now: String,
        source: crate::source_app::SourceApp,
    ) -> Result<String, String> {
        let hash = format!("rgba8:{}x{}:{hash}", image.width(), image.height());
        if let Some(existing) = self.refresh_clipboard_hash(
            &hash,
            &now,
            source.name.as_deref(),
            source.bundle_id.as_deref(),
            source.icon_path.as_deref(),
        )? {
            return Ok(existing);
        }
        let (width, height) = image.dimensions();
        let saved = self.save_clipboard_image(&id, &image::DynamicImage::ImageRgba8(image))?;
        let result = self.insert_clipboard_image(NewClipboardImage {
            id: id.clone(),
            path: saved.path.clone(),
            preview_path: Some(saved.preview_path.clone()),
            width,
            height,
            content_hash: hash,
            created_at: now,
            source_app_name: source.name,
            source_app_bundle_id: source.bundle_id,
            source_app_icon_path: source.icon_path,
        });
        if result.is_err() {
            let _ = fs::remove_file(saved.path);
            let _ = fs::remove_file(saved.preview_path);
        }
        result.map(|_| id)
    }
}

const SEARCH_CONTENT: &str = "SELECT trim(activities.title || ' ' || c.mode || ' ' ||
    COALESCE(activities.source_app_name,'') || ' ' ||
    COALESCE((SELECT COALESCE(o.edited_text,o.text) FROM ocr_documents o
        WHERE o.capture_id=c.activity_id AND o.content_version=c.content_version
        AND c.content_version=c.rendered_version ORDER BY o.created_at DESC, o.rowid DESC LIMIT 1),''))
    FROM capture_details c WHERE c.activity_id=activities.id";

fn refresh_search(connection: &Connection, id: &str) -> Result<(), String> {
    connection
        .execute(
            &format!(
                "UPDATE activities SET search_text=COALESCE(({SEARCH_CONTENT}),title) WHERE id=?1"
            ),
            [id],
        )
        .map_err(|e| e.to_string())?;
    short_words::refresh(connection, id)
}

fn validate_annotations(annotations: &serde_json::Value) -> Result<String, String> {
    if !annotations.is_array() {
        return Err("标注数据格式无效".to_string());
    }
    let serialized = serde_json::to_string(annotations).map_err(|error| error.to_string())?;
    if serialized.len() > 1_048_576 {
        return Err("标注数据过大".to_string());
    }
    Ok(serialized)
}

fn safe_file_stem(value: &str) -> String {
    let stem = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '-'
            }
        })
        .collect::<String>();
    if stem.is_empty() {
        "preview".to_string()
    } else {
        stem
    }
}

fn file_size(path: &Path) -> u64 {
    fs::symlink_metadata(path)
        .map(|metadata| {
            if metadata.file_type().is_file() {
                metadata.len()
            } else {
                0
            }
        })
        .unwrap_or(0)
}

// 每个目录只遍历一次。备份独立统计，符号链接不计入应用占用。
type DirectoryCache =
    std::collections::HashMap<PathBuf, (SystemTime, std::time::Instant, u64, SystemTime)>;
#[cfg(test)]
fn storage_sizes(root: &Path) -> [u64; 9] {
    cached_sizes(root, &mut Default::default())
}

fn cached_sizes(root: &Path, cache: &mut DirectoryCache) -> [u64; 9] {
    fn visit(root: &Path, dir: &Path, sizes: &mut [u64; 9], cache: &mut DirectoryCache) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            let path = entry.path();
            if meta.is_dir() {
                // 只缓存大且平铺的图片目录。增删由目录时间戳失效，覆盖写入最多缓存 30 秒。
                let bucket = match path.strip_prefix(root).ok().and_then(Path::to_str) {
                    Some("captures") => Some(1),
                    Some("assets/clipboard") => Some(2),
                    Some("assets/annotations") => Some(3),
                    Some("assets/previews") => Some(4),
                    _ => None,
                };
                if let (Some(index), Ok(stamp)) = (bucket, meta.modified()) {
                    if let Some((_, _, bytes, _)) = cache.get(&path).filter(|(time, when, _, _)| {
                        *time == stamp && when.elapsed() < Duration::from_secs(30)
                    }) {
                        sizes[index] += bytes;
                    } else {
                        let before = sizes[index];
                        visit(root, &path, sizes, cache);
                        cache.insert(
                            path,
                            (
                                stamp,
                                std::time::Instant::now(),
                                sizes[index] - before,
                                SystemTime::now(),
                            ),
                        );
                    }
                } else {
                    visit(root, &path, sizes, cache);
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let bucket = if matches!(
                rel.to_str(),
                Some("history.db" | "history.db-shm" | "history.db-wal")
            ) {
                0
            } else if rel.starts_with("captures") {
                1
            } else if rel.starts_with("assets/clipboard") {
                2
            } else if rel.starts_with("assets/annotations") {
                3
            } else if rel.starts_with("assets/previews") {
                4
            } else if rel.starts_with("logs") {
                5
            } else if [
                "ocr/inputs",
                "editor/snapshots",
                "pins",
                "frozen",
                "assets/source-icons",
            ]
            .iter()
            .any(|p| rel.starts_with(p))
            {
                6
            } else if rel.starts_with("backups") {
                7
            } else {
                8
            };
            sizes[bucket] += meta.len();
        }
    }
    let mut sizes = [0; 9];
    visit(root, root, &mut sizes, cache);
    sizes
}

fn modified_before(path: &Path, before: SystemTime) -> bool {
    fs::symlink_metadata(path)
        .and_then(|metadata| metadata.modified())
        .map(|modified| modified < before)
        .unwrap_or(false)
}

fn remove_orphaned_files(
    directory: &Path,
    referenced: &HashSet<PathBuf>,
    before: SystemTime,
) -> (usize, u64) {
    if directory.is_symlink() || directory.parent().is_some_and(Path::is_symlink) {
        return (0, 0);
    }
    let Ok(entries) = fs::read_dir(directory) else {
        return (0, 0);
    };
    let mut removed = 0;
    let mut bytes = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if referenced.contains(&path) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_file()
            && meta.modified().is_ok_and(|t| t < before)
            && fs::remove_file(&path).is_ok()
        {
            removed += 1;
            bytes += meta.len()
        }
    }
    (removed, bytes)
}

fn remove_directory_contents(directory: &Path, before: SystemTime) -> usize {
    if directory.is_symlink() {
        return 0;
    }
    let Ok(entries) = fs::read_dir(directory) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !modified_before(&path, before) {
            continue;
        }
        let result = if path.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        if result.is_ok() {
            removed += 1;
        }
    }
    removed
}

fn truncate_preview(text: &mut Option<String>) -> bool {
    if let Some(value) = text {
        if let Some((offset, _)) = value.char_indices().nth(120) {
            value.truncate(offset);
            return true;
        }
    }
    false
}

fn activity_from_row(row: &Row<'_>) -> rusqlite::Result<ActivityRecord> {
    Ok(ActivityRecord {
        gif: row
            .get::<_, Option<String>>(15)?
            .and_then(|json| serde_json::from_str(&json).ok()),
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
        preview_path: row.get(11)?,
        preview_data_url: None,
        match_preview: None,
        preview_truncated: false,
        source_app_name: row.get(12)?,
        source_app_bundle_id: row.get(13)?,
        source_app_icon_path: row.get(14)?,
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
        "gif" => "GIF 录制",
        "long" => "长截图",
        "repeat" => "重复上次区域",
        _ => "截图",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn create_test_png_named(dir: &Path, name: &str) -> String {
        let path = dir.join(name);
        image::RgbaImage::from_pixel(4, 3, image::Rgba([220, 120, 60, 255]))
            .save(&path)
            .unwrap();
        path.display().to_string()
    }

    fn create_test_png(dir: &Path) -> String {
        create_test_png_named(dir, "capture.png")
    }

    fn insert_test_capture(db: &Database, id: &str, path: &str, created_at: &str) {
        db.insert_capture(NewCapture {
            id: id.into(),
            path: path.into(),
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

    fn search_fixture(id: &str, text: &str, time: &str) -> NewClipboardText {
        NewClipboardText {
            id: id.into(),
            text: text.into(),
            content_hash: id.into(),
            created_at: time.into(),
            source_app_name: Some("Safari".into()),
            source_app_bundle_id: None,
            source_app_icon_path: None,
        }
    }
    #[test]
    fn text_pages_round_trip_without_loading_other_pages() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        let text = format!(
            "{}{}🐶\r\n尾行\r最后\n",
            "开始🧩\r\n".repeat(4001),
            "a".repeat(98303)
        );
        db.record_clipboard_text(search_fixture("huge", &text, "2026-11-11"))
            .unwrap();
        for legacy in [false, true] {
            if legacy {
                db.connection
                    .lock()
                    .unwrap()
                    .execute("UPDATE clipboard_details SET preview_index=NULL", [])
                    .unwrap();
            }
            let hit = db.preview_search("huge", 0, "尾行").unwrap();
            assert!(hit.page > 0 && hit.text.unwrap().contains("尾行"));
            let initial = db.get_clipboard_preview("huge", 0).unwrap();
            assert!(initial.page_count >= 4);
            assert_eq!(initial.lines, 4005);
            assert_eq!(
                initial.characters,
                text.replace("\r\n", "\n").chars().count()
            );
            let mut original = String::new();
            for n in 0..initial.page_count {
                let chunk = db.get_clipboard_preview("huge", n).unwrap();
                assert_eq!(
                    chunk.first_line,
                    original
                        .replace("\r\n", "\n")
                        .replace('\r', "\n")
                        .matches('\n')
                        .count()
                        + 1
                );
                let part = chunk.text.unwrap();
                assert!(part.replace("\r\n", "\n").encode_utf16().count() <= 98304);
                assert!(!(original.ends_with('\r') && part.starts_with('\n')));
                original += &part;
            }
            assert_eq!(original, text);
            assert!(db
                .get_clipboard_preview("huge", initial.page_count)
                .is_err());
        }
        assert_eq!(db.get_activity("huge").unwrap().text.unwrap(), text);
    }

    #[test]
    fn merges_in_user_order_and_rejects_missing_rows() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().into()).unwrap();
        for (id, text) in [("a", "一"), ("b", "two")] {
            db.record_clipboard_text(search_fixture(id, text, "2026"))
                .unwrap();
        }
        assert_eq!(
            db.merge_text(&["b".into(), "a".into()], "\n").unwrap(),
            "two\n一"
        );
        assert!(db.merge_text(&["no".into()], " ").is_err());
    }
    #[test]
    fn search_finds_split_terms_and_wraps_in_both_directions() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().into()).unwrap();
        let text = format!("{}跨页查找 {}跨页查找", "a".repeat(98303), "🍎".repeat(100));
        db.record_clipboard_text(search_fixture("split", &text, "2026"))
            .unwrap();
        let first = db.preview_search("split", 0, "跨页查找").unwrap();
        assert_eq!(first.match_offset, Some(98303));
        assert!(first.text.unwrap().ends_with("跨页查找"));
        let next = db
            .find_preview("split", 0, "跨页查找", first.match_offset, false, || false)
            .unwrap();
        assert_eq!(next.page, 1);
        let prev = db
            .find_preview("split", 0, "跨页查找", next.match_offset, true, || {
                false
            })
            .unwrap();
        assert_eq!(first.match_offset, prev.match_offset);
        assert!(db
            .find_preview("split", 0, "跨页查找", None, true, || true)
            .is_err());
    }

    #[test]
    fn sources_cover_all_history_and_disappear_only_after_last_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        assert!(db.activity_sources().unwrap().is_empty());
        for (id, name) in [
            ("a", Some("Safari")),
            ("b", Some("Safari")),
            ("c", Some("Notes")),
            ("d", None),
            ("e", Some("")),
        ] {
            let mut item = search_fixture(id, id, "2026-12-17");
            item.source_app_name = name.map(str::to_owned);
            db.record_clipboard_text(item).unwrap();
        }
        db.toggle_favorite("a").unwrap();
        let filtered = db
            .activity_page(ActivityQuery {
                favorite_only: true,
                source_app: Some("Safari".into()),
                limit: Some(1),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(filtered.total, 1);
        assert_eq!(db.activity_sources().unwrap(), vec!["Notes", "Safari", ""]);
        db.delete_activity("a").unwrap();
        assert_eq!(db.activity_sources().unwrap(), vec!["Notes", "Safari", ""]);
        db.delete_activity("b").unwrap();
        db.delete_activity("d").unwrap();
        assert_eq!(db.activity_sources().unwrap(), vec!["Notes", ""]);
        db.delete_activity("e").unwrap();
        assert_eq!(db.activity_sources().unwrap(), vec!["Notes"]);
    }

    #[test]
    #[ignore = "手动运行，使用合成数据测量历史首屏和翻页耗时"]
    fn benchmark_history_pages() {
        use std::time::Instant;
        for size in [10_000, 100_000, 500_000] {
            if size > 100_000 && std::env::var_os("CORGIBOX_BENCH_QUICK").is_some() {
                break;
            }
            let dir = tempfile::tempdir().unwrap();
            let db = Database::open(dir.path().into()).unwrap();
            db.connection
                .lock()
                .unwrap()
                .execute(
                    "WITH RECURSIVE rows(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM rows WHERE i<?1)
                INSERT INTO activities(id,kind,title,created_at,search_text)
                SELECT printf('%08d',i),'clipboard','剪贴板文本',printf('%08d',i),
                CASE WHEN i%100=0 THEN '会议纪要' ELSE '项目更新' END FROM rows",
                    [size],
                )
                .unwrap();
            db.backfill_short_words().unwrap();
            for (word, off) in [("会", 0), ("会议", 0), ("会议纪要", 0), ("", size * 9 / 10)]
            {
                let mut query = ActivityQuery {
                    query: Some(word.into()),
                    limit: Some(20),
                    offset: Some(off),
                    ..Default::default()
                };
                let mut samples = [Vec::new(), Vec::new(), Vec::new()];
                for _ in 0..20 {
                    db.count_cache.lock().unwrap().take();
                    db.page_cursor.lock().unwrap().take();
                    query.offset = Some(off);
                    let start = Instant::now();
                    let mut first = None;
                    let result = db
                        .history_page(query.clone(), true, |_| first = Some(start.elapsed()))
                        .unwrap();
                    let time = start.elapsed();
                    assert_eq!(
                        result.total,
                        if word.is_empty() { size } else { size / 100 }
                    );
                    query.offset = Some(off + 20);
                    let next = Instant::now();
                    let another = db.activity_page(query.clone()).unwrap();
                    samples[0].push(first.unwrap_or(time));
                    samples[1].push(time);
                    samples[2].push(next.elapsed());
                    assert!(another.order.iter().all(|v| !result.order.contains(v)));
                }
                let [first, full, next] = samples.map(|mut v| {
                    v.sort();
                    v[18]
                });
                if size == 100_000 && std::env::var_os("CORGIBOX_BENCH_QUICK").is_some() {
                    // Generous regression ceiling for shared CI runners.
                    assert!(
                        first < Duration::from_secs(1)
                            && full < Duration::from_secs(2)
                            && next < Duration::from_secs(1)
                    );
                }
                eprintln!("rows={size} word={word} offset={off} n=20 p95_first={first:?} p95_full={full:?} p95_next={next:?}");
            }
        }
    }

    #[test]
    fn single_han_queries_survive_v4_upgrade_and_downgrade_writes() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        db.record_clipboard_text(search_fixture("v4", "会议记录", "2026"))
            .unwrap();
        db.connection
            .lock()
            .unwrap()
            .execute_batch("PRAGMA user_version=4;")
            .unwrap();
        drop(db);
        for _ in 0..2 {
            let db = Database::open(dir.path().into()).unwrap();
            for backfill in [false, true] {
                if backfill {
                    db.backfill_short_words().unwrap();
                }
                for word in ["会", "会议", "会 记"] {
                    let results = db
                        .activity_page(ActivityQuery {
                            query: Some(word.into()),
                            ..Default::default()
                        })
                        .unwrap();
                    assert_eq!(results.total, 1);
                }
            }
            db.connection.lock().unwrap().execute_batch("UPDATE activities SET search_text='会议记录'; INSERT INTO han_pairs(rowid,pairs) SELECT rowid,'会议 议记 记录' FROM activities;DELETE FROM han_pending;").unwrap();
        }
    }
    #[test]
    fn short_index_pending_update_and_delete_keep_literal_matches() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().to_owned()).unwrap();
        let query = |q: &str| {
            db.activity_page(ActivityQuery {
                query: Some(q.into()),
                ..Default::default()
            })
            .unwrap()
            .total
        };
        db.connection.lock().unwrap().execute("INSERT INTO activities(id,title,kind,created_at,search_text) VALUES('one','记录','clipboard','2026','项目会议 abc')",[]).unwrap();
        assert_eq!(query("会议"), 1);
        db.backfill_short_words().unwrap();
        assert_eq!(query("会议 项目"), 1);
        assert_eq!(query("会议 ABC"), 1);
        assert_eq!(query("目会"), 1);
        db.connection
            .lock()
            .unwrap()
            .execute(
                "UPDATE activities SET search_text='测试' WHERE id='one'",
                [],
            )
            .unwrap();
        assert_eq!(query("会议"), 0);
        assert_eq!(query("测试"), 1);
        db.backfill_short_words().unwrap();
        assert_eq!(query("测试"), 1);
        db.delete_activity("one").unwrap();
        assert_eq!(query("测试"), 0);
    }
    #[test]
    fn stale_scheduled_queries_do_not_cancel_the_newest_request() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        let stale = db.reserve_history_query(true);
        let current = db.reserve_history_query(true);
        let quick = db.reserve_history_query(false);
        assert!(db
            .read_history_page(stale, Default::default(), true, |_| {})
            .is_err());
        assert!(db
            .read_history_page(current, Default::default(), true, |_| {})
            .is_ok());
        assert!(db
            .read_history_page(quick, Default::default(), false, |_| {})
            .is_ok());
    }
    #[test]
    fn deep_page_uses_cached_total_and_keeps_partial_last_page() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        for i in 0..23 {
            let id = format!("row{i:03}");
            db.record_clipboard_text(search_fixture(&id, &id, &id))
                .unwrap();
        }
        let mut q = ActivityQuery {
            limit: Some(5),
            ..Default::default()
        };
        assert_eq!(db.activity_page(q.clone()).unwrap().total, 23);
        q.offset = Some(20);
        assert_eq!(
            db.activity_page(q).unwrap().order,
            ["row002", "row001", "row000"]
        );
    }
    #[test]
    fn seek_pagination_in_both_directions_matches_offset_with_partial_tail() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().into()).unwrap();
        db.connection.lock().unwrap().execute_batch("WITH RECURSIVE rows(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM rows WHERE i<117)
          INSERT INTO activities(id,kind,title,created_at,search_text) SELECT printf('%03d',i),'clipboard','x','2026','会议' FROM rows").unwrap();
        for offset in [0usize, 80, 20, 100, 40, 80, 0, 100, 20] {
            let result = db
                .activity_page(ActivityQuery {
                    limit: Some(20),
                    offset: Some(offset),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(
                result.order,
                (offset..(offset + 20).min(117))
                    .map(|i| format!("{:03}", 117 - i))
                    .collect::<Vec<_>>()
            );
        }
    }
    #[test]
    fn adjacent_pages_preserve_ties_and_ignore_stale_cursors() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        for id in ["a", "b", "c", "d", "e"] {
            db.record_clipboard_text(search_fixture(id, "会议报告", "2026-12-12"))
                .unwrap();
        }
        db.toggle_pinned("b").unwrap();
        let mut q = ActivityQuery {
            query: Some("会议".into()),
            limit: Some(2),
            ..Default::default()
        };
        let mut early = false;
        let page = db
            .history_page(q.clone(), true, |p| {
                early = true;
                assert_eq!(p.order, ["b", "e"]);
            })
            .unwrap();
        assert!(early);
        assert_eq!(page.total, 5);
        for (offset, ids) in [
            (2, vec!["d", "c"]),
            (4, vec!["a"]),
            (2, vec!["d", "c"]),
            (0, vec!["b", "e"]),
        ] {
            q.offset = Some(offset);
            assert_eq!(db.activity_page(q.clone()).unwrap().order, ids);
        }
        db.delete_activity("b").unwrap();
        q.offset = Some(2);
        assert_eq!(db.activity_page(q).unwrap().order, ["c", "a"]);
    }

    #[test]
    fn history_filters_counts_and_deltas_follow_committed_writes() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        for id in ["a", "b", "c"] {
            db.record_clipboard_text(search_fixture(id, "中文项目 ABC", "2026-11-11"))
                .unwrap();
        }
        let mut other = search_fixture("d", "中文项目 ABC", "2026-11-11");
        other.source_app_name = None;
        db.record_clipboard_text(other).unwrap();
        let mut q = ActivityQuery {
            kind: Some("clipboard".into()),
            source_app: Some("Safari".into()),
            content_type: Some("text".into()),
            query: Some("项目 ab".into()),
            limit: Some(2),
            ..Default::default()
        };
        assert_eq!(db.activity_sources().unwrap(), vec!["Safari", ""]);
        let first = db.activity_page(q.clone()).unwrap();
        assert_eq!(first.total, 3);
        assert_eq!(first.order, vec!["c", "b"]);
        q.retained_ids = first.order;
        db.record_clipboard_text(search_fixture("e", "中文项目 ABC", "2026-11-12"))
            .unwrap();
        let next = db.activity_page(q.clone()).unwrap();
        assert_eq!(next.total, 4);
        assert_eq!(next.order, vec!["e", "c"]);
        assert_eq!(next.items.len(), 1);
        assert_eq!(next.items[0].id, "e");
        db.delete_activity("e").unwrap();
        assert_eq!(db.activity_page(q.clone()).unwrap().total, 3);
        q.source_app = Some(String::new());
        assert_eq!(db.activity_page(q.clone()).unwrap().order, vec!["d"]);
        q.content_type = Some("image".into());
        assert_eq!(db.activity_page(q.clone()).unwrap().total, 0);
        q.source_app = Some("' OR 1=1 --".into());
        q.content_type = None;
        assert_eq!(db.activity_page(q).unwrap().total, 0);
    }

    #[test]
    fn trigram_upgrade_preserves_history_and_matches_middle_short_and_literal_terms() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        let content = format!(
            "{}请查看今天的会议纪要 project_RELEASE_2026.log 50% \"a\" 🧩",
            "文".repeat(200)
        );
        db.insert_clipboard_text(search_fixture("one", &content, "2026-12-12T00:00:00Z"))
            .unwrap();
        db.connection.lock().unwrap().execute_batch("DROP TABLE activities_fts;
        CREATE VIRTUAL TABLE activities_fts USING fts5(title,search_text,content='activities',content_rowid='rowid',tokenize='unicode61');
        INSERT INTO activities_fts(activities_fts) VALUES('rebuild'); PRAGMA user_version=2;").unwrap();
        drop(db);
        let db = Database::open(dir.path().into()).unwrap();
        for q in [
            "会议纪要",
            "今天",
            "纪",
            "纪 Lease",
            "eas",
            "_202",
            "50%",
            "%",
            "🧩",
            "\"a\"",
            "sAf 会议",
            "今天 _",
            "  ",
        ] {
            let page = db
                .activity_page(ActivityQuery {
                    query: Some(q.into()),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(page.total, 1, "query={q}");
            assert_eq!(page.items.len(), 1);
            if q == "会议纪要" {
                assert!(page.items[0].match_preview.as_deref().unwrap().contains(q))
            }
        }
        for q in ["今天 缺失", "%_", "明天", "未来的会议", "项目 OR", "_2025"] {
            assert_eq!(
                db.activity_page(ActivityQuery {
                    query: Some(q.into()),
                    ..Default::default()
                })
                .unwrap()
                .total,
                0,
                "{q}"
            );
        }
        assert_eq!(
            db.get_clipboard_preview("one", 0).unwrap().text,
            Some(content)
        );
        db.delete_activity("one").unwrap();
        assert!(db
            .list_activities(ActivityQuery {
                query: Some("会议纪要".into()),
                ..Default::default()
            })
            .unwrap()
            .is_empty());
    }

    #[test]
    fn upgrade_v3_preserves_image_dedup_and_search() {
        let dir = tempfile::tempdir().unwrap();
        let save = |db: &Database, id: &str| {
            db.record_clipboard_image(
                id.into(),
                image::RgbaImage::new(4, 6),
                "a".repeat(64),
                "2026-12-01".into(),
                Default::default(),
            )
            .unwrap()
        };
        {
            let db = Database::open(dir.path().into()).unwrap();
            assert_eq!(save(&db, "first"), "first");
            db.insert_clipboard_text(search_fixture("entry", "例行会议", "2026-12-01"))
                .unwrap();
            let conn = db.connection.lock().unwrap();
            conn.execute(
                "UPDATE clipboard_details SET content_hash=?1 WHERE content_type='image'",
                ["a".repeat(64)],
            )
            .unwrap();
            conn.execute_batch("DROP TRIGGER han_insert; DROP TRIGGER han_change; DROP TRIGGER han_delete;
                DROP TABLE han_pairs; DROP TABLE han_pending; DROP TABLE clipboard_initial_source; PRAGMA user_version=3;").unwrap();
        }
        let db = Database::open(dir.path().into()).unwrap();
        assert_eq!(save(&db, "second"), "first");
        let search = || {
            db.activity_page(ActivityQuery {
                query: Some("会议".into()),
                ..Default::default()
            })
            .unwrap()
        };
        assert_eq!(search().order, ["entry"]);
        db.backfill_short_words().unwrap();
        assert_eq!(search().order, ["entry"]);
        assert_eq!(
            db.connection
                .lock()
                .unwrap()
                .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }

    #[test]
    fn same_pixels_different_dimensions_and_recent_source() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().to_owned()).unwrap();
        let save = |id: &str, w: u32, app: &str| {
            db.record_clipboard_image(
                id.into(),
                image::RgbaImage::new(w, 24 / w),
                "same".into(),
                id.into(),
                crate::source_app::SourceApp {
                    name: Some(app.into()),
                    ..Default::default()
                },
            )
            .unwrap()
        };
        assert_eq!(save("a", 4, "Safari"), "a");
        assert_eq!(save("b", 6, "Safari"), "b");
        db.toggle_favorite("a").unwrap();
        assert_eq!(save("c", 4, "Notes"), "a");
        let result = db
            .activity_page(ActivityQuery {
                query: Some("Notes".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(result.order, ["a"]);
        assert!(result.items[0].favorite);
        assert_eq!(
            db.get_activity("a").unwrap().source_app_name.as_deref(),
            Some("Notes")
        );
        assert_eq!(
            db.connection
                .lock()
                .unwrap()
                .query_row(
                    "SELECT name FROM clipboard_initial_source WHERE activity_id='a'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
            "Safari"
        );
    }

    #[test]
    fn repeated_clipboard_image_is_touched_without_new_files() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().into()).unwrap();
        let save = |id: &str, t: &str| {
            db.record_clipboard_image(
                id.into(),
                image::RgbaImage::new(12, 18),
                "same-image".into(),
                t.into(),
                Default::default(),
            )
            .unwrap()
        };
        save("a", "2026-12-10T00:00:00Z");
        db.toggle_favorite("a").unwrap();
        db.insert_clipboard_text(search_fixture("b", "second", "2026-12-11T00:00:00Z"))
            .unwrap();
        assert_eq!(db.list_activities(Default::default()).unwrap()[0].id, "b");
        assert_eq!(save("c", "2026-12-12T00:00:00Z"), "a");
        let list = db.list_activities(Default::default()).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "a");
        assert!(list[0].favorite);
        for folder in ["clipboard", "previews"] {
            let files = db.assets_dir.join(folder);
            assert!(files.join("a.png").is_file());
            assert_eq!(fs::read_dir(files).unwrap().count(), 1);
        }
        db.toggle_pinned("a").unwrap();
        db.insert_clipboard_text(search_fixture("b", "second", "2026-12-13T00:00:00Z"))
            .unwrap();
        let list = db.list_activities(Default::default()).unwrap();
        assert_eq!(list[0].id, "a");
        assert_eq!(list[1].created_at, "2026-12-13T00:00:00Z");
    }
    #[test]
    fn long_parts_are_numbered_and_inserted_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let first = NewCapture {
            id: "a".into(),
            path: create_test_png_named(dir.path(), "a.png"),
            mode: "long".into(),
            width: 4,
            height: 3,
            copied_to_clipboard: false,
            created_at: "2026-12-15T11:00:00.002Z".into(),
            source_app_name: None,
            source_app_bundle_id: None,
            source_app_icon_path: None,
        };
        assert!(db
            .insert_capture_batch(&[first.clone(), first.clone()])
            .is_err());
        assert!(db
            .list_activities(ActivityQuery::default())
            .unwrap()
            .is_empty());
        let second = NewCapture {
            id: "b".into(),
            path: create_test_png_named(dir.path(), "b.png"),
            created_at: "2026-12-15T11:00:00.001Z".into(),
            ..first.clone()
        };
        db.insert_capture_batch(&[first, second]).unwrap();
        let items = db.list_activities(ActivityQuery::default()).unwrap();
        assert_eq!(items[0].title, "长截图（1/2）");
        assert_eq!(items[1].title, "长截图（2/2）");
    }

    #[test]
    fn gif_cover_is_adopted_unchanged_and_rejects_oversize_images() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        insert_test_capture(&db, "gif-a", "a.gif", "2026-11-11T04:00:00Z");
        let cover = |width| {
            let tmp = tempfile::Builder::new()
                .suffix(".cover.png")
                .tempfile_in(dir.path())
                .unwrap();
            image::RgbaImage::new(width, 180).save(tmp.path()).unwrap();
            tmp.into_temp_path()
        };
        assert!(db.save_gif_cover("gif-a", cover(321)).is_err());
        let tmp = cover(320);
        let original = std::fs::read(&tmp).unwrap();
        let dest = db.save_gif_cover("gif-a", tmp).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), original);
        assert_eq!(db.get_activity("gif-a").unwrap().preview_path, Some(dest));
    }

    #[test]
    fn stores_and_lists_capture_history() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());

        db.insert_capture(NewCapture {
            id: "capture-1".into(),
            path: path.clone(),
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
        assert_eq!(items[0].title, "截图");
        assert_eq!(items[0].width, Some(4));
        assert_eq!(items[0].height, Some(3));
        assert!(items[0].path.is_some());
        assert!(items[0].preview_data_url.is_none());
        assert_eq!(items[0].source_app_name.as_deref(), Some("Safari"));

        let activity = db.get_activity("capture-1").unwrap();
        assert_eq!(activity.id, "capture-1");
        assert!(activity.preview_data_url.is_none());

        let image = image::open(&path).unwrap();
        let preview_path = db.save_capture_preview("capture-1", &image).unwrap();
        assert!(Path::new(&preview_path).is_file());
        let activity = db.get_activity("capture-1").unwrap();
        assert_eq!(
            activity.preview_path.as_deref(),
            Some(preview_path.as_str())
        );
    }

    #[test]
    fn persists_structured_annotations_and_keeps_original_editor_image() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let original_path = create_test_png_named(dir.path(), "original.png");
        insert_test_capture(
            &db,
            "capture-annotations",
            &original_path,
            "2026-11-29T00:00:00Z",
        );
        let annotated_path = create_test_png_named(dir.path(), "annotated.png");
        let annotated_bytes = fs::read(&annotated_path).unwrap();
        let annotations = serde_json::json!([{
            "tool": "rect",
            "color": "#e8833a",
            "lineWidth": 4,
            "points": [{"x": 1.0, "y": 1.0}, {"x": 3.0, "y": 2.0}]
        }]);

        db.save_annotation_state("capture-annotations", &annotated_bytes, &annotations)
            .unwrap();

        assert_eq!(
            db.get_capture_annotations("capture-annotations").unwrap(),
            annotations
        );
        assert_eq!(
            db.get_capture_image("capture-annotations").unwrap().path,
            original_path
        );
        let rendered = db.rendered_image("capture-annotations").unwrap();
        assert!(Path::new(&rendered.path).is_file());
        assert_ne!(rendered.path, original_path);
        assert_eq!(
            db.get_activity("capture-annotations").unwrap().path,
            Some(rendered.path)
        );

        let original_bytes = fs::read(&original_path).unwrap();
        db.save_annotation_state(
            "capture-annotations",
            &original_bytes,
            &serde_json::json!([]),
        )
        .unwrap();
        assert_eq!(
            db.get_capture_annotations("capture-annotations").unwrap(),
            serde_json::json!([])
        );
        assert_eq!(
            db.get_activity("capture-annotations").unwrap().path,
            Some(original_path)
        );
    }

    #[test]
    fn editor_metadata_avoids_disk_reads_and_stale_snapshot_cannot_win() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        insert_test_capture(&db, "id", "missing.png", "2026");
        assert!(db.editor_source("id").unwrap().data_url.is_empty());
        assert!(db.get_capture_image("id").is_err());
        let shapes = serde_json::json!([{"tool":"rect"}]);
        let v = db.save_capture_annotations("id", &shapes).unwrap();
        assert_eq!(v, db.save_capture_annotations("id", &shapes).unwrap());
        db.save_capture_annotations("id", &serde_json::json!([{"tool":"redact"}]))
            .unwrap();
        assert!(db.publish_render("id", v, &[]).is_err());
        assert!(db.rendered_image("id").is_err());
    }

    #[test]
    fn permanent_mask_requires_fresh_render_and_replaces_base() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().into()).unwrap();
        let old = dir.path().join("old.png");
        fs::write(&old, b"original").unwrap();
        insert_test_capture(&db, "id", old.to_str().unwrap(), "2026");
        let v = db
            .save_capture_annotations("id", &serde_json::json!([{"tool":"redact"}]))
            .unwrap();
        let new = db.publish_render("id", v, b"masked").unwrap();
        assert!(db.flatten_redaction("id", "stale").is_err());
        assert!(old.exists());
        assert_eq!(db.flatten_redaction("id", &new.path).unwrap(), 0);
        assert!(!old.exists());
        assert_eq!(db.editor_source("id").unwrap().path, new.path);
        assert_eq!(
            db.get_capture_annotations("id").unwrap(),
            serde_json::json!([])
        );
        assert_eq!(
            fs::read(db.rendered_image("id").unwrap().path).unwrap(),
            b"masked"
        );
    }

    #[test]
    fn rejects_non_array_annotation_data() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());
        insert_test_capture(&db, "capture-invalid", &path, "2026-11-29T00:00:00Z");

        assert!(db
            .save_capture_annotations("capture-invalid", &serde_json::json!({"tool": "rect"}),)
            .is_err());
    }

    #[test]
    fn keeps_legacy_flattened_annotation_as_editor_base() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let original_path = create_test_png_named(dir.path(), "legacy-original.png");
        let flattened_path = create_test_png_named(dir.path(), "legacy-flattened.png");
        insert_test_capture(
            &db,
            "capture-legacy",
            &original_path,
            "2026-11-29T00:00:00Z",
        );
        db.save_annotation_state(
            "capture-legacy",
            &fs::read(&flattened_path).unwrap(),
            &serde_json::json!([{"tool": "rect"}]),
        )
        .unwrap();
        let annotated_path = PathBuf::from(db.rendered_image("capture-legacy").unwrap().path);
        db.connection
            .lock()
            .unwrap()
            .execute(
                "UPDATE capture_details SET editor_base_path = ?1 WHERE activity_id = ?2",
                params![annotated_path.display().to_string(), "capture-legacy"],
            )
            .unwrap();

        assert_eq!(
            db.get_capture_image("capture-legacy").unwrap().path,
            annotated_path.display().to_string()
        );
    }

    #[test]
    fn labels_new_long_capture_history() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png_named(dir.path(), "long.png");

        db.insert_capture(NewCapture {
            id: "capture-long".into(),
            path,
            mode: "long".into(),
            width: 8,
            height: 6,
            copied_to_clipboard: true,
            created_at: "2026-11-18T00:00:00Z".into(),
            source_app_name: Some("Safari".into()),
            source_app_bundle_id: Some("com.apple.Safari".into()),
            source_app_icon_path: None,
        })
        .unwrap();

        let items = db.list_activities(ActivityQuery::default()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].mode.as_deref(), Some("long"));
        assert_eq!(items[0].title, "长截图");
    }

    #[test]
    fn deletes_capture_files_with_the_activity() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());
        db.insert_capture(NewCapture {
            id: "capture-delete".into(),
            path: path.clone(),
            mode: "region".into(),
            width: 4,
            height: 3,
            copied_to_clipboard: false,
            created_at: "2026-11-11T04:00:00Z".into(),
            source_app_name: None,
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();
        let image = image::open(&path).unwrap();
        let preview_path = db.save_capture_preview("capture-delete", &image).unwrap();

        db.delete_activity("capture-delete").unwrap();

        assert!(!Path::new(&path).exists());
        assert!(!Path::new(&preview_path).exists());
        assert!(db.get_activity("capture-delete").is_err());
    }

    #[test]
    fn deletes_multiple_captures_with_all_files_in_one_batch() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let first_path = create_test_png_named(dir.path(), "capture-batch-first.png");
        let second_path = create_test_png_named(dir.path(), "capture-batch-second.png");
        let kept_path = create_test_png_named(dir.path(), "capture-batch-kept.png");

        insert_test_capture(
            &db,
            "capture-batch-first",
            &first_path,
            "2026-11-11T04:00:00Z",
        );
        insert_test_capture(
            &db,
            "capture-batch-second",
            &second_path,
            "2026-11-11T04:01:00Z",
        );
        insert_test_capture(
            &db,
            "capture-batch-kept",
            &kept_path,
            "2026-11-11T04:02:00Z",
        );

        let first_image = image::open(&first_path).unwrap();
        let second_image = image::open(&second_path).unwrap();
        let first_preview = db
            .save_capture_preview("capture-batch-first", &first_image)
            .unwrap();
        let second_preview = db
            .save_capture_preview("capture-batch-second", &second_image)
            .unwrap();
        db.save_annotation_state(
            "capture-batch-first",
            &fs::read(&first_path).unwrap(),
            &serde_json::json!([{"tool": "rect"}]),
        )
        .unwrap();

        let first_annotation =
            PathBuf::from(db.rendered_image("capture-batch-first").unwrap().path);
        let deleted = db
            .delete_activities(&["capture-batch-first".into(), "capture-batch-second".into()])
            .unwrap();

        assert_eq!(deleted, 2);
        for path in [
            Path::new(&first_path),
            Path::new(&second_path),
            Path::new(&first_preview),
            Path::new(&second_preview),
            first_annotation.as_path(),
        ] {
            assert!(!path.exists(), "{} should be removed", path.display());
        }
        assert!(Path::new(&kept_path).exists());
        assert!(db.get_activity("capture-batch-first").is_err());
        assert!(db.get_activity("capture-batch-second").is_err());
        assert!(db.get_activity("capture-batch-kept").is_ok());

        let connection = db.connection.lock().unwrap();
        let remaining: (i64, i64) = connection
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM activities),
                    (SELECT COUNT(*) FROM capture_details)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(remaining, (1, 1));
    }

    #[test]
    fn deletes_capture_and_clipboard_image_files_in_one_batch() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let capture_path = create_test_png_named(dir.path(), "capture-mixed.png");
        insert_test_capture(&db, "capture-mixed", &capture_path, "2026-11-11T05:00:00Z");
        let capture_image = image::open(&capture_path).unwrap();
        let capture_preview = db
            .save_capture_preview("capture-mixed", &capture_image)
            .unwrap();

        let clipboard_image = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
            640,
            480,
            image::Rgba([220, 120, 60, 255]),
        ));
        let clipboard_saved = db
            .save_clipboard_image("clipboard-mixed", &clipboard_image)
            .unwrap();
        db.insert_clipboard_image(NewClipboardImage {
            id: "clipboard-mixed".into(),
            path: clipboard_saved.path.clone(),
            preview_path: Some(clipboard_saved.preview_path.clone()),
            width: 640,
            height: 480,
            content_hash: "clipboard-mixed-hash".into(),
            created_at: "2026-11-11T05:01:00Z".into(),
            source_app_name: Some("Safari".into()),
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();

        let deleted = db
            .delete_activities(&["capture-mixed".into(), "clipboard-mixed".into()])
            .unwrap();

        assert_eq!(deleted, 2);
        for path in [
            capture_path.as_str(),
            capture_preview.as_str(),
            clipboard_saved.path.as_str(),
            clipboard_saved.preview_path.as_str(),
        ] {
            assert!(!Path::new(path).exists(), "{path} should be removed");
        }
        assert!(db.get_activity("capture-mixed").is_err());
        assert!(db.get_activity("clipboard-mixed").is_err());

        let connection = db.connection.lock().unwrap();
        let remaining: (i64, i64) = connection
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM capture_details),
                    (SELECT COUNT(*) FROM clipboard_details)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(remaining, (0, 0));
    }

    #[test]
    fn storage_buckets_skip_links_and_maintenance_keeps_data() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let db = Database::open(root.into()).unwrap();
        fs::create_dir_all(root.join("backups")).unwrap();
        fs::write(root.join("backups/test"), b"abc").unwrap();
        std::os::unix::fs::symlink(root.join("backups"), root.join("mirror")).unwrap();
        let sizes = storage_sizes(root);
        assert_eq!(sizes[7], 3);
        assert_eq!(sizes[8], 0);
        db.optimize_storage().unwrap();
        assert_eq!(db.storage_summary().unwrap().backup_bytes, 3);
    }
    #[test]
    fn cleans_orphaned_and_temporary_files() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let captures_dir = dir.path().join("captures");
        fs::create_dir_all(&captures_dir).unwrap();
        let referenced_path = captures_dir.join("referenced.png");
        let orphan_path = captures_dir.join("orphan.png");
        image::RgbaImage::from_pixel(4, 3, image::Rgba([220, 120, 60, 255]))
            .save(&referenced_path)
            .unwrap();
        fs::write(&orphan_path, b"orphan").unwrap();
        db.insert_capture(NewCapture {
            id: "capture-referenced".into(),
            path: referenced_path.display().to_string(),
            mode: "region".into(),
            width: 4,
            height: 3,
            copied_to_clipboard: false,
            created_at: "2026-11-11T04:00:00Z".into(),
            source_app_name: None,
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();

        db.cleanup_startup_files_before(SystemTime::now() + Duration::from_millis(10))
            .unwrap();

        assert!(referenced_path.exists());
        assert!(!orphan_path.exists());
    }

    #[test]
    fn startup_cleanup_preserves_files_created_after_the_cutoff() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let captures_dir = dir.path().join("captures");
        fs::create_dir_all(&captures_dir).unwrap();
        let cutoff = SystemTime::now() - Duration::from_secs(1);
        let new_file = captures_dir.join("new-during-startup.png");
        fs::write(&new_file, b"new").unwrap();

        db.cleanup_startup_files_before(cutoff).unwrap();

        assert!(new_file.exists());
    }

    #[test]
    fn file_accounting_never_counts_scanned_capture_twice() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        let root = dir.path().join("captures");
        fs::create_dir_all(&root).unwrap();
        let path = create_test_png_named(&root, "one.png");
        let before = db.storage_summary().unwrap().capture_bytes;
        insert_test_capture(&db, "one", &path, "2026-01-01");
        assert_eq!(db.storage_summary().unwrap().capture_bytes, before);
        let second = create_test_png_named(&root, "two.png");
        insert_test_capture(&db, "two", &second, "2026-01-01");
        assert_eq!(db.storage_summary().unwrap().capture_bytes, before * 2);
        db.delete_activity("one").unwrap();
        assert_eq!(db.storage_summary().unwrap().capture_bytes, before);
    }

    #[test]
    fn runtime_orphan_cleanup_preserves_active_pin_files() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let captures_dir = dir.path().join("captures");
        let pins_dir = dir.path().join("pins");
        fs::create_dir_all(&captures_dir).unwrap();
        fs::create_dir_all(&pins_dir).unwrap();
        let orphan_capture = create_test_png_named(&captures_dir, "orphan.png");
        fs::File::open(&orphan_capture)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(120))
            .unwrap();
        let writing = create_test_png_named(&captures_dir, "writing.png");
        let active_pin = create_test_png_named(&pins_dir, "active-pin.png");

        let result = db.cleanup_storage_orphans().unwrap();

        assert!(result.removed_files >= 1);
        assert!(!Path::new(&orphan_capture).exists());
        assert!(Path::new(&active_pin).exists());
        assert!(Path::new(&writing).exists());
    }

    #[test]
    fn cleanup_rechecks_policy_inside_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        let date = (Utc::now() - ChronoDuration::days(100)).to_rfc3339();
        for id in ["favorite", "pin", "fresh", "old"] {
            db.record_clipboard_text(search_fixture(id, id, &date))
                .unwrap();
        }
        let preview = db
            .preview_history_cleanup_kind(30, true, true, None)
            .unwrap();
        let candidates = db.collect_cleanup_candidates(30, true, true, None).unwrap();
        db.toggle_favorite("favorite").unwrap();
        db.toggle_pinned("pin").unwrap();
        db.connection
            .lock()
            .unwrap()
            .execute(
                "UPDATE activities SET created_at=?1 WHERE id='fresh'",
                [Utc::now().to_rfc3339()],
            )
            .unwrap();
        assert!(db
            .cleanup_history_before_kind(30, true, true, None, Some(&preview.confirmation))
            .is_err());
        let guard = CleanupGuard {
            cutoff: &candidates.cutoff,
            favorites: true,
            pinned: true,
            kind: None,
        };
        let (count, _, _) = db.delete_checked(&candidates.ids, Some(&guard)).unwrap();
        assert_eq!(count, 1);
        for id in ["favorite", "pin", "fresh"] {
            assert!(db.get_activity(id).is_ok())
        }
    }

    #[test]
    fn cleans_old_history_but_preserves_favorites_and_pinned_items() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let old_date = (Utc::now() - ChronoDuration::days(120)).to_rfc3339();
        let new_date = Utc::now().to_rfc3339();
        let plain_path = create_test_png_named(dir.path(), "old-plain.png");
        let favorite_path = create_test_png_named(dir.path(), "old-favorite.png");
        let pinned_path = create_test_png_named(dir.path(), "old-pinned.png");
        let recent_path = create_test_png_named(dir.path(), "recent.png");
        insert_test_capture(&db, "old-plain", &plain_path, &old_date);
        insert_test_capture(&db, "old-favorite", &favorite_path, &old_date);
        insert_test_capture(&db, "old-pinned", &pinned_path, &old_date);
        insert_test_capture(&db, "recent", &recent_path, &new_date);
        db.toggle_favorite("old-favorite").unwrap();
        db.toggle_pinned("old-pinned").unwrap();

        let preview = db
            .preview_history_cleanup_kind(90, true, true, Some("capture"))
            .unwrap();
        assert_eq!(preview.activity_count, 1);
        assert_eq!(preview.capture_count, 1);

        let result = db
            .cleanup_history_before_kind(
                90,
                true,
                true,
                Some("capture"),
                Some(&preview.confirmation),
            )
            .unwrap();
        assert_eq!(result.deleted_activities, 1);
        assert_eq!(result.deleted_captures, 1);
        assert!(!Path::new(&plain_path).exists());
        assert!(Path::new(&favorite_path).exists());
        assert!(Path::new(&pinned_path).exists());
        assert!(Path::new(&recent_path).exists());
        assert!(db.get_activity("old-favorite").is_ok());
        assert!(db.get_activity("old-pinned").is_ok());
        assert!(db.get_activity("recent").is_ok());
        assert!(db.get_activity("old-plain").is_err());
        assert!(db
            .preview_history_cleanup_kind(90, true, true, Some("unknown"))
            .is_err());
    }

    #[test]
    fn keeps_clipboard_preview_and_deletes_it_with_the_activity() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let image = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
            640,
            480,
            image::Rgba([220, 120, 60, 255]),
        ));
        let saved = db.save_clipboard_image("clip-image", &image).unwrap();
        db.insert_clipboard_image(NewClipboardImage {
            id: "clip-image".into(),
            path: saved.path.clone(),
            preview_path: Some(saved.preview_path.clone()),
            width: 640,
            height: 480,
            content_hash: "clip-image-hash".into(),
            created_at: "2026-11-11T04:00:00Z".into(),
            source_app_name: Some("Safari".into()),
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();

        let activity = db.get_activity("clip-image").unwrap();
        assert_eq!(
            activity.preview_path.as_deref(),
            Some(saved.preview_path.as_str())
        );

        db.delete_activity("clip-image").unwrap();
        assert!(!Path::new(&saved.path).exists());
        assert!(!Path::new(&saved.preview_path).exists());
    }

    fn insert_orphan(db: &Database) {
        db.connection
            .lock()
            .unwrap()
            .execute_batch(
                "PRAGMA foreign_keys = OFF;
             INSERT INTO clipboard_details(activity_id, content_type, text_content, content_hash)
             VALUES ('missing', 'text', 'recovered keyword', 'orphan-hash');
             PRAGMA foreign_keys = ON;",
            )
            .unwrap();
    }

    #[test]
    fn restores_only_orphans_with_verified_pre_repair_backup() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().to_path_buf()).unwrap();
        insert_orphan(&db);
        insert_test_capture(&db, "keep", "keep.png", "2026-01-01T00:00:00Z");
        db.toggle_favorite("keep").unwrap();
        assert_eq!(db.storage_summary().unwrap().orphan_clipboard_count, 1);
        assert_eq!(db.repair_clipboard_history().unwrap(), 1);
        assert_eq!(db.storage_summary().unwrap().orphan_clipboard_count, 0);
        assert!(db.get_activity("keep").unwrap().favorite);
        assert_eq!(
            db.get_activity("missing").unwrap().text.as_deref(),
            Some("recovered keyword")
        );
        assert_eq!(
            db.activity_page(ActivityQuery {
                query: Some("keyword".into()),
                ..Default::default()
            })
            .unwrap()
            .total,
            1
        );
        assert_eq!(db.repair_clipboard_history().unwrap(), 0);
        let backups = fs::read_dir(dir.path().join("backups"))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(backups.len(), 1);
        let snapshot = Connection::open(backups[0].path()).unwrap();
        assert_eq!(Database::orphan_clipboard_count(&snapshot).unwrap(), 1);
        assert_eq!(
            snapshot
                .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }

    #[test]
    fn backup_failure_leaves_orphans_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().to_path_buf()).unwrap();
        insert_orphan(&db);
        fs::write(dir.path().join("backups"), "blocked").unwrap();
        assert!(db.repair_clipboard_history().is_err());
        assert_eq!(db.storage_summary().unwrap().orphan_clipboard_count, 1);
        assert!(db.get_activity("missing").is_err());
    }

    #[test]
    fn new_copy_with_orphan_hash_is_recorded_and_then_deduplicated() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        insert_orphan(&db);
        let mut item = NewClipboardText {
            id: "new".into(),
            text: "recovered keyword".into(),
            content_hash: "orphan-hash".into(),
            created_at: "2026-12-15T00:00:00Z".into(),
            source_app_name: None,
            source_app_bundle_id: None,
            source_app_icon_path: None,
        };
        assert_eq!(db.insert_clipboard_text(item.clone()).unwrap().id, "new");
        item.id = "repeat".into();
        assert_eq!(db.insert_clipboard_text(item).unwrap().id, "new");
        assert_eq!(db.storage_summary().unwrap().orphan_clipboard_count, 0);
        assert_eq!(db.storage_summary().unwrap().activity_count, 1);
    }

    #[test]
    fn only_the_list_truncates_large_text_and_search_keeps_full_text() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let text = format!("{} tailkeyword", "中文🧩 ".repeat(10000));
        db.insert_clipboard_text(NewClipboardText {
            id: "large".into(),
            text: text.clone(),
            content_hash: "large-hash".into(),
            created_at: "2026-12-15T00:00:00Z".into(),
            source_app_name: None,
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();
        let page = db
            .activity_page(ActivityQuery {
                query: Some("tailkeyword".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].text, Some("中文🧩 ".repeat(30)));
        assert!(page.items[0]
            .match_preview
            .as_deref()
            .unwrap()
            .ends_with("tailkeyword"));
        assert!(!page.items[0].preview_truncated);
        assert_eq!(
            db.get_clipboard_preview("large", 0).unwrap().text.as_ref(),
            Some(&text)
        );
        assert_eq!(db.get_activity("large").unwrap().text, Some(text));
    }

    #[test]
    fn clipboard_snippets_separate_metadata_and_bound_unicode_text() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().into()).unwrap();
        let content = format!("{}目标{}", "🧩".repeat(200), "文".repeat(150));
        db.insert_clipboard_text(search_fixture("id", &content, "2026-12-12T00:00:00Z"))
            .unwrap();
        let lookup = |q: &str| {
            db.list_activities(ActivityQuery {
                query: Some(q.into()),
                ..Default::default()
            })
            .unwrap()
            .remove(0)
        };
        for query in ["", "safari", "剪贴板文本"] {
            let item = lookup(query);
            assert_eq!(item.text.unwrap(), "🧩".repeat(120));
            assert!(item.preview_truncated);
            assert!(item.match_preview.is_none());
        }
        let mixed = lookup("Safari 目标");
        assert!(mixed.preview_truncated);
        assert_eq!(
            mixed.match_preview.unwrap(),
            format!("{}目标{}", "🧩".repeat(14), "文".repeat(104))
        );
        let mut exact = Some("文".repeat(120));
        assert!(!truncate_preview(&mut exact));
    }

    #[test]
    fn returns_full_text_for_clipboard_preview() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let text = "第一行\n第二行：完整剪贴板内容";
        db.insert_clipboard_text(NewClipboardText {
            id: "clip-text-preview".into(),
            text: text.into(),
            content_hash: "clip-text-preview-hash".into(),
            created_at: "2026-12-03T10:00:00Z".into(),
            source_app_name: Some("Safari".into()),
            source_app_bundle_id: Some("com.apple.Safari".into()),
            source_app_icon_path: None,
        })
        .unwrap();

        let preview = db.get_clipboard_preview("clip-text-preview", 0).unwrap();
        assert_eq!(preview.content_type, "text");
        assert_eq!(preview.text.as_deref(), Some(text));
        assert_eq!(preview.source_app_name.as_deref(), Some("Safari"));
        assert!(preview.image_path.is_none());
    }

    #[test]
    fn returns_validated_image_for_clipboard_preview() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let image = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
            16,
            12,
            image::Rgba([220, 120, 60, 255]),
        ));
        let saved = db
            .save_clipboard_image("clip-image-preview", &image)
            .unwrap();
        db.insert_clipboard_image(NewClipboardImage {
            id: "clip-image-preview".into(),
            path: saved.path.clone(),
            preview_path: Some(saved.preview_path),
            width: 16,
            height: 12,
            content_hash: "clip-image-preview-hash".into(),
            created_at: "2026-12-03T10:01:00Z".into(),
            source_app_name: Some("Preview".into()),
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();

        for (filter, expected) in [("image", 1), ("text", 0)] {
            let page = db
                .activity_page(ActivityQuery {
                    kind: Some("clipboard".into()),
                    clipboard_type: Some(filter.into()),
                    limit: Some(1),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(page.total, expected);
            assert_eq!(page.items.len(), expected);
        }
        let preview = db.get_clipboard_preview("clip-image-preview", 0).unwrap();
        assert_eq!(preview.content_type, "image");
        assert_eq!(preview.width, Some(16));
        assert_eq!(preview.height, Some(12));
        assert_eq!(
            preview.image_path.as_deref(),
            Some(fs::canonicalize(&saved.path).unwrap().to_str().unwrap())
        );
        assert!(preview.text.is_none());
    }

    #[test]
    fn backfills_missing_previews_for_existing_records() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());
        db.insert_capture(NewCapture {
            id: "capture-backfill".into(),
            path,
            mode: "region".into(),
            width: 4,
            height: 3,
            copied_to_clipboard: false,
            created_at: "2026-11-11T04:00:00Z".into(),
            source_app_name: None,
            source_app_bundle_id: None,
            source_app_icon_path: None,
        })
        .unwrap();

        assert_eq!(db.backfill_missing_previews(10).unwrap(), 1);
        let activity = db.get_activity("capture-backfill").unwrap();
        assert!(activity
            .preview_path
            .as_deref()
            .is_some_and(|path| Path::new(path).is_file()));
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
                version: 0,
                options_key: "raw".into(),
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
        let with_ocr = || {
            db.activity_page(ActivityQuery {
                content_type: Some("ocr".into()),
                source_app: Some("Finder".into()),
                ..Default::default()
            })
            .unwrap()
            .total
        };
        assert_eq!(with_ocr(), 1);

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
        let search = |q: &str| {
            db.list_activities(ActivityQuery {
                query: Some(q.into()),
                ..Default::default()
            })
            .unwrap()
            .len()
        };
        assert_eq!(search("搜索文本"), 0);
        assert_eq!(search("人工校对"), 1);
        assert!(db
            .latest_ocr_document_for_capture("capture-ocr", 0, "code")
            .unwrap()
            .is_none());
        assert_eq!(
            db.latest_ocr_document_for_capture("capture-ocr", 0, "raw")
                .unwrap()
                .unwrap()
                .id,
            "ocr-1"
        );
        let shapes = serde_json::json!([{"tool":"redact"}]);
        db.save_capture_annotations("capture-ocr", &shapes).unwrap();
        assert_eq!(with_ocr(), 0);
        assert_eq!(search("人工校对"), 0);
        assert!(db.get_activity("capture-ocr").unwrap().path.is_none());
        assert!(db.rendered_image("capture-ocr").is_err());
        assert!(db.get_ocr_document("ocr-1").is_err());
        assert!(db.update_ocr_text("ocr-1", "late").is_err());
        db.save_annotation_state(
            "capture-ocr",
            &fs::read(create_test_png(dir.path())).unwrap(),
            &shapes,
        )
        .unwrap();
        let image = db.rendered_image("capture-ocr").unwrap();
        assert_eq!(image.version, 1);
        assert_ne!(
            image.path,
            db.get_capture_image("capture-ocr").unwrap().path
        );
        assert!(db
            .insert_ocr_document(NewOcrDocument {
                version: 0,
                options_key: "raw".into(),
                id: "old".into(),
                capture_id: "capture-ocr".into(),
                text: "obsolete".into(),
                language: None,
                engine: "test".into(),
                recognition_level: "accurate".into(),
                confidence: None,
                mode: "raw".into(),
                blocks_json: "[]".into(),
                duration_ms: 0,
                created_at: "today".into()
            })
            .is_err());
        assert_eq!(search("obsolete"), 0);
    }

    #[test]
    fn upgrade_keeps_original_but_blocks_unverified_masks() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().to_path_buf()).unwrap();
        let path = create_test_png(dir.path());
        insert_test_capture(&db, "legacy", &path, "2026");
        db.connection.lock().unwrap().execute_batch(r#"
            ALTER TABLE capture_details DROP COLUMN content_version;
            ALTER TABLE capture_details DROP COLUMN rendered_version;
            ALTER TABLE ocr_documents DROP COLUMN content_version;
            ALTER TABLE ocr_documents DROP COLUMN options_key;
            UPDATE capture_details SET annotations_json='[{"tool":"redact"}]',annotated_path='unknown.png',preview_path='old.png';
            UPDATE activities SET search_text='obsolete';
            PRAGMA user_version=1;"#).unwrap();
        drop(db);
        let db = Database::open(dir.path().to_path_buf()).unwrap();
        assert_eq!(db.get_capture_image("legacy").unwrap().path, path);
        assert!(db.rendered_image("legacy").is_err());
        assert_eq!(db.backfill_missing_previews(10).unwrap(), 0);
        assert!(db.get_activity("legacy").unwrap().preview_path.is_none());
        assert!(db
            .list_activities(ActivityQuery {
                query: Some("obsolete".into()),
                ..Default::default()
            })
            .unwrap()
            .is_empty());
    }

    #[test]
    fn upgrades_legacy_translation_preferences_without_resetting_existing_settings() {
        let dir = tempfile::tempdir().unwrap();
        let old = rusqlite::Connection::open(dir.path().join("history.db")).unwrap();
        old.execute_batch("CREATE TABLE translation_model_config (id INTEGER PRIMARY KEY, base_url TEXT, model TEXT, target_language TEXT, glossary TEXT, api_key TEXT, updated_at TEXT);
            INSERT INTO translation_model_config VALUES (1,'https://example.com','local','zh-Hans','key=词','v1:test','2026');").unwrap();
        drop(old);
        let db = Database::open(dir.path().to_path_buf()).unwrap();
        let settings = db.get_translation_model_config().unwrap();
        assert_eq!(settings.chinese_target, "en");
        assert_eq!(settings.foreign_target, "zh-Hans");
        assert_eq!(settings.target_language, "zh-Hans");
        assert_eq!(settings.translation_mode, "smart");
        assert_eq!(settings.dictionary_detail, "standard");
        assert_eq!(settings.explanation_language, "interface");
        assert_eq!(settings.glossary, "key=词");
        assert_eq!(settings.api_key, "v1:test");
    }

    #[test]
    fn stores_translation_model_config_in_database() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_in_memory(dir.path().to_path_buf()).unwrap();
        let saved = db
            .save_translation_model_config(TranslationModelConfig {
                base_url: "https://api.deepseek.com/anthropic".into(),
                model: "deepseek-flash".into(),
                target_language: "auto".into(),
                chinese_target: "ko".into(),
                foreign_target: "ja".into(),
                glossary: "CorgiBox=柯基盒".into(),
                translation_mode: "dictionary".into(),
                dictionary_detail: "brief".into(),
                explanation_language: "source".into(),
                api_key: "fixture-only".into(),
                updated_at: "2026-11-16T09:00:00Z".into(),
            })
            .unwrap();
        assert_eq!(saved.translation_mode, "dictionary");
        assert_eq!(saved.dictionary_detail, "brief");
        assert_eq!(saved.explanation_language, "source");
        assert_eq!(saved.chinese_target, "ko");
        assert_eq!(saved.foreign_target, "ja");
        assert_eq!(saved.model, "deepseek-flash");
        assert_eq!(saved.glossary, "CorgiBox=柯基盒");
        assert_eq!(
            db.get_translation_model_config().unwrap().api_key,
            "fixture-only"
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
