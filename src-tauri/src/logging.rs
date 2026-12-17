use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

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
}

#[derive(Serialize)]
pub struct LogPage {
    pub entries: Vec<LogEntry>,
    pub modules: BTreeSet<String>,
    pub total: usize,
}

// 只保留匹配行的位置。文件句柄在轮转或重命名后仍然指向查询开始时的文件。
#[derive(Debug)]
struct LinePosition {
    file: usize,
    offset: u64,
    length: usize,
}

#[derive(Debug)]
struct LogIndex {
    files: Vec<(fs::File, u64)>,
    rows: Vec<LinePosition>,
}

#[derive(Debug)]
pub struct LogSession {
    id: String,
    index: OnceLock<LogIndex>,
}

#[derive(Debug, Clone)]
pub struct LogStore {
    path: PathBuf,
    write_lock: Arc<Mutex<()>>,
    session: Arc<Mutex<Option<Arc<LogSession>>>>,
}

impl LogStore {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            path: dir.join("corgibox.log"),
            write_lock: Arc::new(Mutex::new(())),
            session: Default::default(),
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

    fn open_files(&self) -> std::io::Result<Vec<(fs::File, u64)>> {
        let _guard = self.write_lock.lock().unwrap();
        let mut files = Vec::new();
        for path in std::iter::once(self.path.clone())
            .chain((1..=LOG_ARCHIVES).map(|i| rotated_log_path(&self.path, i)))
        {
            match fs::File::open(path) {
                Ok(file) => {
                    let bytes = file.metadata()?.len();
                    files.push((file, bytes));
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
        Ok(files)
    }

    // 从各文件首次打开时的长度向前逐块扫描，写入线程无需等待统计完成。
    fn scan(
        files: &mut [(fs::File, u64)],
        active: impl Fn() -> bool,
        mut visit: impl FnMut(LogEntry, LinePosition) -> bool,
    ) -> std::io::Result<()> {
        let mut block = [0u8; 32768];
        let mut line = Vec::new();
        for (file_id, (file, size)) in files.iter_mut().enumerate() {
            let mut end = *size;
            while end > 0 {
                if !active() {
                    return Err(std::io::Error::other("查询已取消"));
                }
                let count = end.min(block.len() as u64) as usize;
                end -= count as u64;
                file.seek(SeekFrom::Start(end))?;
                file.read_exact(&mut block[..count])?;
                for i in (0..count).rev() {
                    let pos = end + i as u64;
                    let newline = block[i] == b'\n';
                    if !newline {
                        line.push(block[i]);
                        if pos != 0 {
                            continue;
                        }
                    }
                    if line.is_empty() {
                        continue;
                    }
                    line.reverse();
                    let record = serde_json::from_slice::<LogEntry>(&line);
                    let position = LinePosition {
                        file: file_id,
                        offset: pos + u64::from(newline),
                        length: line.len(),
                    };
                    line.clear();
                    if let Ok(entry) = record {
                        if !visit(entry, position) {
                            return Ok(());
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub fn read_recent(&self, limit: usize) -> std::io::Result<Vec<LogEntry>> {
        let limit = limit.clamp(1, 500);
        let mut entries = Vec::with_capacity(limit);
        Self::scan(
            &mut self.open_files()?,
            || true,
            |entry, _| {
                entries.push(entry);
                entries.len() < limit
            },
        )?;
        entries.reverse();
        Ok(entries)
    }

    pub fn start_query(&self, id: String) -> Arc<LogSession> {
        let session = Arc::new(LogSession {
            id,
            index: OnceLock::new(),
        });
        *self.session.lock().unwrap() = Some(session.clone());
        session
    }

    pub fn release_query(&self, id: &str) {
        self.session.lock().unwrap().take_if(|s| s.id == id);
    }

    pub fn query(
        &self,
        session: &Arc<LogSession>,
        limit: usize,
        query: LogQuery,
        partial: impl FnOnce(Vec<LogEntry>),
    ) -> std::io::Result<LogPage> {
        let limit = limit.clamp(1, 500);
        let mut entries = Vec::with_capacity(limit);
        let mut modules = BTreeSet::new();
        let mut index = LogIndex {
            files: self.open_files()?,
            rows: Vec::new(),
        };
        let keyword = query.query.trim().to_lowercase();
        let active = || {
            self.session
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, session))
        };
        let mut send = Some(partial);
        Self::scan(&mut index.files, active, |entry, pos| {
            if !modules.contains(&entry.module) {
                modules.insert(entry.module.clone());
            }
            if query.module.as_ref().is_some_and(|m| m != &entry.module)
                || query.level.as_ref().is_some_and(|l| l != &entry.level)
                || (!keyword.is_empty()
                    && !format!("{} {}", entry.module, entry.message)
                        .to_lowercase()
                        .contains(&keyword))
            {
                return true;
            }
            index.rows.push(pos);
            if entries.len() < limit {
                entries.push(entry);
                if entries.len() == limit {
                    if let Some(send) = send.take() {
                        send(entries.clone());
                    }
                }
            }
            true
        })?;
        let total = index.rows.len();
        if !active() {
            return Err(std::io::Error::other("查询已取消"));
        }
        session
            .index
            .set(index)
            .map_err(|_| std::io::Error::other("日志索引已生成"))?;
        Ok(LogPage {
            entries,
            modules,
            total,
        })
    }

    pub fn read_page(&self, id: &str, page: usize, limit: usize) -> std::io::Result<Vec<LogEntry>> {
        let session = self
            .session
            .lock()
            .unwrap()
            .clone()
            .filter(|s| s.id == id)
            .ok_or_else(|| std::io::Error::other("日志已更新，请刷新"))?;
        let index = session
            .index
            .get()
            .ok_or_else(|| std::io::Error::other("正在统计日志"))?;
        let limit = limit.clamp(1, 500);
        let start = page.saturating_sub(1).saturating_mul(limit);
        if page == 0 || start >= index.rows.len().max(1) {
            return Err(std::io::Error::other("页码超出范围"));
        }
        let mut buffer = Vec::new();
        let mut entries = Vec::with_capacity(limit);
        for row in index.rows.iter().skip(start).take(limit) {
            buffer.resize(row.length, 0);
            index.files[row.file]
                .0
                .read_exact_at(&mut buffer, row.offset)?;
            entries.push(serde_json::from_slice(&buffer)?);
        }
        Ok(entries)
    }

    pub fn clear(&self) -> std::io::Result<()> {
        *self.session.lock().unwrap() = None;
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
        let query = LogQuery {
            module: Some("long_capture".into()),
            level: Some(LogLevel::Error),
            query: "失败".into(),
        };
        let session = store.start_query("test".into());
        let page = store
            .query(&session, 2, query, |first| assert_eq!(first.len(), 2))
            .unwrap();
        assert_eq!(page.entries.len(), 2);
        assert!(page.entries[0].message.starts_with("最新失败"));
        assert_eq!(page.entries[1].message, "上次失败");
        assert!(page.modules.contains("settings"));
        assert_eq!(page.total, 3);
        rotate_if_needed(store.path(), 1).unwrap();
        store
            .append(LogLevel::Error, "long_capture", "新增失败")
            .unwrap();
        let older = store.read_page("test", 2, 2).unwrap();
        assert_eq!(older.len(), 1);
        assert_eq!(older[0].message, "最早失败");
        assert_eq!(store.read_page("test", 1, 2).unwrap(), page.entries);
        assert_eq!(store.read_page("test", 3, 1).unwrap(), older);
        assert!(store.read_page("test", 4, 1).is_err());
        store.release_query("test");
        assert!(store.read_page("test", 1, 2).is_err());
    }

    #[test]
    fn new_query_and_clear_invalidate_the_previous_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let store = LogStore::new(dir.path().into());
        for i in 0..101 {
            store
                .append(LogLevel::Info, "test", &i.to_string())
                .unwrap();
        }
        let old = store.start_query("old".into());
        let current = store.start_query("current".into());
        store.release_query("old");
        assert!(store
            .query(&old, 50, LogQuery::default(), |_| panic!())
            .is_err());
        let result = store
            .query(&current, 50, LogQuery::default(), |items| {
                assert_eq!(items.len(), 50)
            })
            .unwrap();
        assert_eq!(result.total, 101);
        assert_eq!(store.read_page("current", 3, 50).unwrap()[0].message, "0");
        assert_eq!(store.read_page("current", 2, 50).unwrap()[0].message, "50");
        store.clear().unwrap();
        assert!(store.read_page("current", 1, 50).is_err());
        let empty = store.start_query("empty".into());
        assert_eq!(
            store
                .query(&empty, 50, LogQuery::default(), |_| panic!())
                .unwrap()
                .total,
            0
        );
    }
    #[test]
    fn indexed_pages_skip_invalid_lines_and_stay_stable_across_archives() {
        let dir = tempfile::tempdir().unwrap();
        let store = LogStore::new(dir.path().into());
        for i in 0..203 {
            if matches!(i, 70 | 140) {
                rotate_if_needed(store.path(), 1).unwrap();
            }
            store
                .append(LogLevel::Info, "app", &format!("第{i}条"))
                .unwrap();
        }
        writeln!(
            OpenOptions::new().append(true).open(store.path()).unwrap(),
            "broken"
        )
        .unwrap();
        let snapshot = store.start_query("logs".into());
        let result = store
            .query(&snapshot, 20, LogQuery::default(), |items| {
                assert_eq!(items[0].message, "第202条")
            })
            .unwrap();
        assert_eq!(result.total, 203);
        // 再次轮转后最旧的归档已从目录移除，当前快照仍可完整翻页。
        rotate_if_needed(store.path(), 1).unwrap();
        store.append(LogLevel::Info, "new", "新记录").unwrap();
        for size in [20, 50, 100] {
            let pages = (1..=result.total.div_ceil(size))
                .flat_map(|page| store.read_page("logs", page, size).unwrap())
                .map(|r| r.message)
                .collect::<Vec<_>>();
            assert_eq!(
                pages,
                (0..203)
                    .rev()
                    .map(|i| format!("第{i}条"))
                    .collect::<Vec<_>>()
            );
        }
        let latest = store.start_query("refresh".into());
        let fresh = store
            .query(&latest, 20, LogQuery::default(), |_| {})
            .unwrap();
        assert_eq!(fresh.entries[0].message, "新记录");
        assert_eq!(fresh.total, 134);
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
