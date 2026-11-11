use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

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

#[derive(Debug, Clone)]
pub struct LogStore {
    path: PathBuf,
}

impl LogStore {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            path: dir.join("corgibox.log"),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn append(
        &self,
        level: LogLevel,
        module: &str,
        message: &str,
    ) -> std::io::Result<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }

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
        if !self.path.exists() {
            return Ok(Vec::new());
        }

        let file = fs::File::open(&self.path)?;
        let mut entries: Vec<LogEntry> = BufReader::new(file)
            .lines()
            .map_while(Result::ok)
            .filter_map(|line| serde_json::from_str(&line).ok())
            .collect();
        let limit = limit.clamp(1, 500);
        if entries.len() > limit {
            entries = entries.split_off(entries.len() - limit);
        }
        Ok(entries)
    }

    pub fn clear(&self) -> std::io::Result<()> {
        if self.path.exists() {
            fs::remove_file(&self.path)?;
        }
        Ok(())
    }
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
        store
            .append(LogLevel::Error, "ocr", "ocr failed")
            .unwrap();

        let entries = store.read_recent(10).unwrap();

        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].module, "ocr");
        assert_eq!(entries[1].level, LogLevel::Error);
    }
}
