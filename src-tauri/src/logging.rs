use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
const LOG_ARCHIVES: usize = 2;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LogEntry {
    pub timestamp: DateTime<Utc>,
    pub level: LogLevel,
    pub module: String,
    pub message: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LogQuery {
    pub module: Option<String>,
    pub level: Option<LogLevel>,
    pub query: String,
    pub cursor: Option<LogCursor>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct LogCursor {
    file: String,
    end: u64,
}

#[derive(Serialize)]
pub struct LogPage {
    pub entries: Vec<LogEntry>,
    pub modules: std::collections::BTreeSet<String>,
    pub next: Option<LogCursor>,
}

#[derive(Debug, Clone)]
pub struct LogStore {
    path: PathBuf,
    write_lock: Arc<Mutex<()>>,
}

impl LogStore {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            path: dir.join("corgibox.log"),
            write_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn append(&self, level: LogLevel, module: &str, message: &str) -> std::io::Result<()> {
        let _write_lock = self.write_lock.lock().unwrap();
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        rotate_if_needed(&self.path, MAX_LOG_BYTES)?;

        let entry = LogEntry {
            timestamp: Utc::now(),
            level,
            module: module.to_string(),
            message: redact_sensitive(message),
        };
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(file, "{}", serde_json::to_string(&entry)?)
    }

    pub fn read_recent(&self, limit: usize) -> std::io::Result<Vec<LogEntry>> {
        let mut entries = self.query(limit, LogQuery::default())?.entries;
        entries.reverse();
        Ok(entries)
    }

    pub fn query(&self, limit: usize, query: LogQuery) -> std::io::Result<LogPage> {
        use std::os::unix::fs::MetadataExt;
        let limit = limit.clamp(1, 500);
        let mut page = LogPage {
            entries: Vec::with_capacity(limit),
            modules: Default::default(),
            next: None,
        };
        let keyword = query.query.trim().to_lowercase();
        // 只在打开文件时持锁，轮转后用文件标识和字节位置继续读取，不受新日志追加影响。
        let files = {
            let _guard = self.write_lock.lock().unwrap();
            let mut files = Vec::new();
            for path in std::iter::once(self.path.clone())
                .chain((1..=LOG_ARCHIVES).map(|i| rotated_log_path(&self.path, i)))
            {
                match fs::File::open(&path) {
                    Ok(file) => {
                        let meta = file.metadata()?;
                        files.push((file, meta.ino().to_string(), meta.len()));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e),
                }
            }
            files
        };
        let mut cursor = query.cursor;
        let mut block = [0u8; 32768];
        for (mut file, id, mut end) in files {
            if let Some(ref start) = cursor {
                if start.file != id {
                    continue;
                }
                end = end.min(start.end);
                cursor = None;
            }
            let mut line = Vec::new();
            let mut line_end = end;
            while end > 0 {
                let size = end.min(block.len() as u64) as usize;
                end -= size as u64;
                file.seek(SeekFrom::Start(end))?;
                file.read_exact(&mut block[..size])?;
                for i in (0..size).rev() {
                    let pos = end + i as u64;
                    if block[i] != b'\n' {
                        line.push(block[i]);
                        if pos != 0 {
                            continue;
                        }
                    }
                    let previous_end = line_end;
                    line_end = pos;
                    if line.is_empty() {
                        continue;
                    }
                    line.reverse();
                    let parsed = serde_json::from_slice::<LogEntry>(&line);
                    line.clear();
                    let Ok(entry) = parsed else { continue };
                    page.modules.insert(entry.module.clone());
                    if query.module.as_ref().is_some_and(|m| m != &entry.module)
                        || query.level.as_ref().is_some_and(|l| l != &entry.level)
                        || (!keyword.is_empty()
                            && !format!("{} {}", entry.module, entry.message)
                                .to_lowercase()
                                .contains(&keyword))
                    {
                        continue;
                    }
                    if page.entries.len() == limit {
                        page.next = Some(LogCursor {
                            file: id,
                            end: previous_end,
                        });
                        return Ok(page);
                    }
                    page.entries.push(entry);
                }
            }
        }
        Ok(page)
    }

    pub fn clear(&self) -> std::io::Result<()> {
        let _write_lock = self.write_lock.lock().unwrap();
        for path in std::iter::once(self.path.clone())
            .chain((1..=LOG_ARCHIVES).map(|index| rotated_log_path(&self.path, index)))
        {
            if path.exists() {
                fs::remove_file(path)?;
            }
        }
        Ok(())
    }
}

fn rotated_log_path(path: &Path, index: usize) -> PathBuf {
    let mut value = path.as_os_str().to_os_string();
    value.push(format!(".{index}"));
    PathBuf::from(value)
}

fn rotate_if_needed(path: &Path, max_bytes: u64) -> std::io::Result<()> {
    let size = fs::metadata(path)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    if size < max_bytes {
        return Ok(());
    }
    let oldest = rotated_log_path(path, LOG_ARCHIVES);
    if oldest.exists() {
        fs::remove_file(oldest)?;
    }
    for index in (1..LOG_ARCHIVES).rev() {
        let source = rotated_log_path(path, index);
        let target = rotated_log_path(path, index + 1);
        if source.exists() {
            fs::rename(source, target)?;
        }
    }
    let first = rotated_log_path(path, 1);
    if first.exists() {
        fs::remove_file(&first)?;
    }
    fs::rename(path, first)
}

fn redact_value(value: &mut String, start: usize) {
    if start >= value.len() {
        value.push_str("[REDACTED]");
        return;
    }
    let end = value[start..]
        .find(|character: char| character.is_whitespace())
        .map(|offset| start + offset)
        .unwrap_or(value.len());
    value.replace_range(start..end, "[REDACTED]");
}

pub fn redact_sensitive(input: &str) -> String {
    input
        .lines()
        .map(|line| {
            let mut result = line.to_string();

            if let Some(index) = result.find("Bearer ") {
                redact_value(&mut result, index + "Bearer ".len());
            }

            for marker in ["api_key=", "api-key=", "authorization="] {
                if let Some(index) = result.find(marker) {
                    redact_value(&mut result, index + marker.len());
                }
            }

            if let Some(index) = result.find("sk-") {
                redact_value(&mut result, index);
            }

            result
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filtered_tail_crosses_blocks_and_rotation_without_losing_page_boundary() {
        let dir = tempfile::tempdir().unwrap();
        let store = LogStore::new(dir.path().into());
        store
            .append(LogLevel::Error, "long_capture", "最早失败")
            .unwrap();
        store
            .append(LogLevel::Error, "long_capture", "上次失败")
            .unwrap();
        rotate_if_needed(store.path(), 1).unwrap();
        for _ in 0..210 {
            store
                .append(LogLevel::Info, "settings", "设置已保存")
                .unwrap();
        }
        store
            .append(
                LogLevel::Error,
                "long_capture",
                &format!("最新失败{}", "甲".repeat(15000)),
            )
            .unwrap();
        let query = |cursor| LogQuery {
            module: Some("long_capture".into()),
            level: Some(LogLevel::Error),
            query: "失败".into(),
            cursor,
        };
        let page = store.query(2, query(None)).unwrap();
        assert_eq!(page.entries.len(), 2);
        assert!(page.entries[0].message.starts_with("最新失败"));
        assert_eq!(page.entries[1].message, "上次失败");
        assert!(page.modules.contains("settings"));
        assert!(page.next.is_some());
        store
            .append(LogLevel::Error, "long_capture", "新增失败")
            .unwrap();
        let older = store.query(2, query(page.next)).unwrap();
        assert_eq!(older.entries.len(), 1);
        assert_eq!(older.entries[0].message, "最早失败");
        assert!(older.next.is_none());
    }
    #[test]
    fn redacts_api_keys_and_bearer_tokens() {
        let input = "Authorization: Bearer secret-token\napi_key=sk-abcdefghijklmnop";
        let output = redact_sensitive(input);

        assert!(!output.contains("secret-token"));
        assert!(!output.contains("sk-abcdefghijklmnop"));
        assert!(output.contains("[REDACTED]"));
    }

    #[test]
    fn appends_and_reads_recent_entries() {
        let dir = tempfile::tempdir().unwrap();
        let store = LogStore::new(dir.path().to_path_buf());

        store
            .append(LogLevel::Info, "capture", "capture started")
            .unwrap();
        store.append(LogLevel::Error, "ocr", "ocr failed").unwrap();

        let entries = store.read_recent(10).unwrap();

        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].module, "ocr");
        assert_eq!(entries[1].level, LogLevel::Error);
    }

    #[test]
    fn rotates_and_clears_log_archives() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("corgibox.log");
        fs::write(&path, b"0123456789").unwrap();

        rotate_if_needed(&path, 5).unwrap();

        assert!(!path.exists());
        assert_eq!(fs::read(rotated_log_path(&path, 1)).unwrap(), b"0123456789");

        let store = LogStore::new(dir.path().to_path_buf());
        store.append(LogLevel::Info, "test", "new entry").unwrap();
        store.clear().unwrap();
        assert!(!path.exists());
        assert!(!rotated_log_path(&path, 1).exists());
    }
}
