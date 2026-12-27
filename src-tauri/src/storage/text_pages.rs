use super::*;
use std::io::{BufReader, Read};

const MAX_UNITS: usize = 98_304;
const MAX_LINES: usize = 2_000;

#[derive(Serialize, Deserialize)]
pub(super) struct PageIndex {
    // 原文 UTF-8 字节偏移和逻辑行号。正文仍只保存在 clipboard_details。
    starts: Vec<(usize, usize)>,
    lines: usize,
    characters: usize,
}

impl PageIndex {
    fn scan(reader: impl Read) -> Result<Self, String> {
        let mut starts = vec![(0, 1)];
        let (mut lines, mut characters, mut units) = (1, 0, 0);
        let mut previous_cr = false;
        let mut last_break = None;
        // 只在 UTF-8 首字节处切页，CRLF 跨缓冲区也只计一行。
        for (pos, byte) in BufReader::with_capacity(65536, reader).bytes().enumerate() {
            let b = byte.map_err(|e| e.to_string())?;
            if b & 0xc0 == 0x80 {
                continue;
            }
            if previous_cr && b == b'\n' {
                previous_cr = false;
                last_break = Some((pos + 1, lines, units));
                continue;
            }
            let width = if b >= 0xf0 { 2 } else { 1 };
            let (start, first_line) = *starts.last().unwrap();
            if lines - first_line >= MAX_LINES || units + width > MAX_UNITS {
                if let Some((at, after, used)) = last_break.take().filter(|(at, _, _)| *at > start)
                {
                    starts.push((at, after));
                    units -= used;
                }
                if starts.last().unwrap().0 != pos
                    && (units + width > MAX_UNITS || lines - starts.last().unwrap().1 >= MAX_LINES)
                {
                    starts.push((pos, lines));
                    units = 0;
                }
            }
            units += width;
            characters += 1;
            previous_cr = b == b'\r';
            if previous_cr || b == b'\n' {
                lines += 1;
                last_break = Some((pos + 1, lines, units));
            }
        }
        Ok(Self {
            starts,
            lines,
            characters,
        })
    }
    pub(super) fn for_insert(text: &str) -> Result<Option<String>, String> {
        if text.len() < MAX_LINES {
            return Ok(None);
        }
        let index = Self::scan(text.as_bytes())?;
        if index.starts.len() == 1 {
            return Ok(None);
        }
        serde_json::to_string(&index)
            .map(Some)
            .map_err(|e| e.to_string())
    }
}

impl Database {
    pub fn merge_text(&self, ids: &[String], separator: &str) -> Result<String, String> {
        if ids.is_empty() {
            return Err("请先选择要复制的文字".into());
        }
        let mut connection = self.read_connection.lock().unwrap();
        let tx = connection.transaction().map_err(|e| e.to_string())?;
        let mut query=tx.prepare_cached("SELECT octet_length(text_content) FROM clipboard_details WHERE activity_id=?1 AND content_type='text'").map_err(|e|e.to_string())?;
        let mut bytes = separator.len().saturating_mul(ids.len() - 1);
        const LIMIT: usize = 64 * 1024 * 1024;
        for id in ids {
            let size: usize = query
                .query_row([id], |r| r.get(0))
                .map_err(|_| "仅支持合并文本")?;
            bytes = bytes.saturating_add(size);
            if bytes > LIMIT {
                return Err("合并内容超过 64 MiB，请分批复制".into());
            }
        }
        let mut text = String::new();
        text.try_reserve_exact(bytes)
            .map_err(|_| "内存不足，请分批复制")?;
        let mut read = tx
            .prepare_cached("SELECT text_content FROM clipboard_details WHERE activity_id=?1")
            .map_err(|e| e.to_string())?;
        for (i, id) in ids.iter().enumerate() {
            if i > 0 {
                text.push_str(separator);
            }
            read.query_row([id], |r| {
                text.push_str(
                    r.get_ref(0)?
                        .as_str()
                        .map_err(|_| rusqlite::Error::InvalidQuery)?,
                );
                Ok(())
            })
            .map_err(|e| e.to_string())?;
        }
        Ok(text)
    }
    pub fn get_clipboard_preview(&self, id: &str, page: usize) -> Result<ClipboardPreview, String> {
        self.preview_search(id, page, "")
    }
    pub fn preview_search(
        &self,
        id: &str,
        page: usize,
        query: &str,
    ) -> Result<ClipboardPreview, String> {
        self.find_preview(id, page, query, None, false, || false)
    }
    pub fn find_preview(
        &self,
        id: &str,
        page: usize,
        query: &str,
        cursor: Option<usize>,
        previous: bool,
        cancelled: impl Fn() -> bool,
    ) -> Result<ClipboardPreview, String> {
        let mut connection = self.read_connection.lock().unwrap();
        if cancelled() {
            return Err("查询已取消".into());
        }
        let tx = connection.transaction().map_err(|e| e.to_string())?;
        let (row, kind, path, width, height, created_at, source_app_name, stored, hash) = tx
            .query_row(
                "SELECT b.rowid,b.content_type,b.path,b.width,b.height,a.created_at,
                        a.source_app_name,b.preview_index,b.content_hash
                 FROM activities a JOIN clipboard_details b ON b.activity_id=a.id
                 WHERE a.id=?1 AND a.kind='clipboard'",
                [id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, String>(8)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("剪贴板记录不存在：{id}"))?;
        let mut result = ClipboardPreview {
            id: id.into(),
            content_type: kind,
            text: None,
            image_path: None,
            width,
            height,
            created_at,
            source_app_name,
            page,
            search: query.to_string(),
            match_offset: None,
            match_start: 0,
            match_end: 0,
            page_count: 1,
            first_line: 1,
            lines: 0,
            characters: 0,
        };
        match result.content_type.as_str() {
            "image" => {
                let path = path.ok_or_else(|| "剪贴板图片路径缺失".to_string())?;
                result.image_path = Some(
                    self.validate_clipboard_image_path(&path)?
                        .display()
                        .to_string(),
                );
            }
            "text" => {
                let mut blob = tx
                    .blob_open(
                        rusqlite::DatabaseName::Main,
                        "clipboard_details",
                        "text_content",
                        row,
                        true,
                    )
                    .map_err(|e| e.to_string())?;
                if blob.is_empty() {
                    return Err("剪贴板文本内容为空".into());
                }
                let index: PageIndex = match &stored {
                    Some(json) => serde_json::from_str(json).map_err(|e| e.to_string())?,
                    None => PageIndex::scan(&mut blob)?,
                };
                let mut page = page;
                let mut through = 0;
                if !query.trim().is_empty() {
                    if query.len() > 4096 {
                        return Err("查找内容过长".into());
                    }
                    let terms = query
                        .split_whitespace()
                        .take(32)
                        .map(regex::escape)
                        .collect::<Vec<_>>()
                        .join("|");
                    let pattern = regex::RegexBuilder::new(&terms)
                        .case_insensitive(true)
                        .build()
                        .map_err(|e| e.to_string())?;
                    let mut buffer = Vec::new();
                    // Only report matches starting in this page. Read a bounded tail for split UTF-8 terms.
                    let n = index.starts.len();
                    let first = cursor
                        .map(|c| {
                            index
                                .starts
                                .partition_point(|(o, _)| *o <= c)
                                .saturating_sub(1)
                        })
                        .unwrap_or(if previous { n.saturating_sub(1) } else { 0 });
                    for step in 0..n + usize::from(cursor.is_some()) {
                        if cancelled() {
                            return Err("查询已取消".into());
                        }
                        let i = if previous {
                            (first + n - step) % n
                        } else {
                            (first + step) % n
                        };
                        let offset = index.starts[i].0;
                        let end = index.starts.get(i + 1).map_or(blob.len(), |next| next.0);
                        if offset > end || end > blob.len() || end - offset > 4 * MAX_UNITS {
                            return Err("无效的预览索引".into());
                        }
                        buffer.resize((end + 4 * query.len()).min(blob.len()) - offset, 0);
                        blob.read_at_exact(&mut buffer, offset)
                            .map_err(|e| e.to_string())?;
                        let s = match std::str::from_utf8(&buffer) {
                            Ok(s) => s,
                            Err(e) if e.error_len().is_none() => {
                                std::str::from_utf8(&buffer[..e.valid_up_to()]).unwrap()
                            }
                            Err(e) => return Err(e.to_string()),
                        };
                        let mut matches = pattern
                            .find_iter(s)
                            .take_while(|m| m.start() + offset < end)
                            .filter(|m| {
                                step != 0
                                    || cursor.is_none_or(|c| {
                                        if previous {
                                            offset + m.start() < c
                                        } else {
                                            offset + m.start() > c
                                        }
                                    })
                            });
                        if let Some(m) = if previous {
                            matches.last()
                        } else {
                            matches.next()
                        } {
                            result.match_offset = Some(offset + m.start());
                            result.match_start =
                                s[..m.start()].replace("\r\n", "\n").encode_utf16().count();
                            result.match_end =
                                result.match_start + m.as_str().encode_utf16().count();
                            through = offset + m.end();
                            page = i;
                            break;
                        }
                    }
                    result.page = page;
                }
                let &(start, line) = index.starts.get(page).ok_or("预览页码超出范围")?;
                let end = index
                    .starts
                    .get(page + 1)
                    .map_or(blob.len(), |next| next.0)
                    .max(through);
                if start > end || end > blob.len() || end - start > 4 * MAX_UNITS + 16384 {
                    return Err("无效的预览索引".into());
                }
                let mut buffer = vec![0; end - start];
                blob.read_at_exact(&mut buffer, start)
                    .map_err(|e| e.to_string())?;
                result.text = Some(String::from_utf8(buffer).map_err(|e| e.to_string())?);
                result.lines = index.lines;
                result.characters = index.characters;
                result.first_line = line;
                result.page_count = index.starts.len();
                // 老数据仅在第一次打开时流式构建索引，释放读锁之后再尝试缓存。
                if stored.is_none() && result.page_count > 1 {
                    drop(blob);
                    drop(tx);
                    drop(connection);
                    if let Ok(json) = serde_json::to_string(&index) {
                        let _ = self.connection.lock().unwrap().execute(
                            "UPDATE clipboard_details SET preview_index=?1
                             WHERE activity_id=?2 AND content_hash=?3 AND preview_index IS NULL",
                            params![json, id, hash],
                        );
                    }
                }
            }
            other => return Err(format!("暂不支持预览该剪贴板类型：{other}")),
        }
        Ok(result)
    }
}
