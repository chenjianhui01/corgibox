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
    pub fn get_clipboard_preview(&self, id: &str, page: usize) -> Result<ClipboardPreview, String> {
        self.preview_search(id, page, "")
    }
    pub fn preview_search(
        &self,
        id: &str,
        page: usize,
        query: &str,
    ) -> Result<ClipboardPreview, String> {
        let mut connection = self.read_connection.lock().unwrap();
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
                if !query.trim().is_empty() && index.starts.len() > 1 {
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
                    for (i, &(offset, _)) in index.starts.iter().enumerate() {
                        let end = index.starts.get(i + 1).map_or(blob.len(), |next| next.0);
                        if offset > end || end > blob.len() || end - offset > 4 * MAX_UNITS {
                            return Err("无效的预览索引".into());
                        }
                        buffer.resize(end - offset, 0);
                        blob.read_at_exact(&mut buffer, offset)
                            .map_err(|e| e.to_string())?;
                        if pattern
                            .is_match(std::str::from_utf8(&buffer).map_err(|e| e.to_string())?)
                        {
                            page = i;
                            break;
                        }
                    }
                    result.page = page;
                }
                let &(start, line) = index.starts.get(page).ok_or("预览页码超出范围")?;
                let end = index.starts.get(page + 1).map_or(blob.len(), |next| next.0);
                if start > end || end > blob.len() || end - start > 4 * MAX_UNITS {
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
