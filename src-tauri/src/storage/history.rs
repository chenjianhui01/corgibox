use super::*;
use rusqlite::params_from_iter;
use std::collections::HashMap;

#[derive(PartialEq, Eq)]
struct Filter {
    sql: String,
    args: Vec<String>,
}

pub(super) struct CachedCount {
    filter: Filter,
    version: i64,
    writes: u64,
    total: usize,
}

impl Filter {
    fn new(q: &ActivityQuery, words: &[&str]) -> Result<Self, String> {
        let mut clauses = Vec::new();
        let mut args = Vec::new();
        // 只生成已选条件。所有来自界面的值均使用绑定参数。
        for (column, value) in [
            ("a.kind =", q.kind.as_ref()),
            ("a.created_at >=", q.start_at.as_ref()),
            ("a.created_at <", q.end_at.as_ref()),
        ] {
            if let Some(value) = value {
                clauses.push(format!("{column} ?"));
                args.push(value.clone());
            }
        }
        if let Some(name) = &q.source_app {
            if name.is_empty() {
                clauses.push("coalesce(a.source_app_name,'')=''".into());
            } else {
                clauses.push("a.source_app_name = ?".into());
                args.push(name.clone());
            }
        }
        if q.favorite_only {
            clauses.push("a.favorite = 1".into());
        }
        match q.content_type.as_deref().or(q.clipboard_type.as_deref()) {
            Some(kind @ ("text" | "image")) => {
                clauses.push("EXISTS (SELECT 1 FROM clipboard_details b WHERE b.activity_id=a.id AND b.content_type=?)".into());
                args.push(kind.into());
            }
            Some("capture") => clauses.push("a.kind='capture'".into()),
            Some("long") => clauses.push("EXISTS (SELECT 1 FROM capture_details c WHERE c.activity_id=a.id AND c.mode='long')".into()),
            Some("ocr") => clauses.push("EXISTS (SELECT 1 FROM capture_details c JOIN ocr_documents o ON o.capture_id=c.activity_id AND o.content_version=c.content_version WHERE c.activity_id=a.id AND c.rendered_version=c.content_version)".into()),
            None => (),
            _ => return Err("未知内容类型".into()),
        }
        let mut indexed = Vec::new();
        let mut short = Vec::new();
        for word in words {
            if word.chars().nth(2).is_some() {
                indexed.push(format!("\"{}\"", word.replace('"', "\"\"")));
            } else {
                short.push(word.to_ascii_lowercase());
            }
        }
        if !indexed.is_empty() {
            clauses.push(
                "a.rowid IN (SELECT rowid FROM activities_fts WHERE activities_fts MATCH ?)".into(),
            );
            args.push(indexed.join(" AND "));
        }
        short.sort();
        short.dedup();
        // 短中文和符号直接按字面量匹配，不为每条记录解析 JSON 或复制全文转小写。
        if short.len() > 32 {
            clauses.push("NOT EXISTS (SELECT 1 FROM json_each(?) t WHERE instr(lower(a.title),t.value)=0 AND instr(lower(a.search_text),t.value)=0)".into());
            args.push(serde_json::json!(short).to_string());
        } else {
            for word in short {
                let n = args.len() + 1;
                clauses.push(if word.bytes().any(|b| b.is_ascii_alphabetic()) {
                    format!("(instr(lower(a.title),?{n}) OR instr(lower(a.search_text),?{n}))")
                } else {
                    format!("(instr(a.title,?{n}) OR instr(a.search_text,?{n}))")
                });
                args.push(word);
            }
        }
        Ok(Self {
            sql: if clauses.is_empty() {
                String::new()
            } else {
                format!(" WHERE {}", clauses.join(" AND "))
            },
            args,
        })
    }
}

impl Database {
    pub fn activity_sources(&self) -> Result<Vec<String>, String> {
        let connection = self.read_connection.lock().unwrap();
        // 所有历史分区共用来源列表。用来源索引去重，空名称和 NULL 合并为未知来源。
        let mut stmt = connection
            .prepare_cached(
                "SELECT DISTINCT source_app_name FROM activities ORDER BY source_app_name",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, Option<String>>(0))
            .map_err(|e| e.to_string())?;
        let mut names = Vec::new();
        let mut unknown = false;
        for row in rows {
            match row.map_err(|e| e.to_string())? {
                Some(name) if !name.is_empty() => names.push(name),
                _ => unknown = true,
            }
        }
        if unknown {
            names.push(String::new());
        }
        Ok(names)
    }

    pub fn list_activities(&self, mut query: ActivityQuery) -> Result<Vec<ActivityRecord>, String> {
        query.retained_ids.clear();
        self.history_page(query, false).map(|p| p.items)
    }

    pub fn activity_page(&self, query: ActivityQuery) -> Result<ActivityPage, String> {
        self.history_page(query, true)
    }

    fn history_page(&self, query: ActivityQuery, count: bool) -> Result<ActivityPage, String> {
        let mut words: Vec<_> = query
            .query
            .as_deref()
            .unwrap_or_default()
            .split_whitespace()
            .collect();
        words.sort_by_key(|word| std::cmp::Reverse(word.len()));
        let filter = Filter::new(&query, &words)?;
        let mut connection = self.read_connection.lock().unwrap();
        let tx = connection.transaction().map_err(|e| e.to_string())?;
        // 在同一读快照内定位当前页，跨页复用计数。data_version 检测其他连接提交的写入。
        let limit = query.limit.unwrap_or(100).clamp(1, 500);
        let offset = query.offset.unwrap_or_default().min(i64::MAX as usize);
        let order: Vec<String> = {
            let sql = format!(
                "SELECT a.id FROM activities a {}
                 ORDER BY a.pinned DESC, a.created_at DESC, a.rowid DESC LIMIT ? OFFSET ?",
                filter.sql
            );
            let mut stmt = tx.prepare_cached(&sql).map_err(|e| e.to_string())?;
            let args = filter
                .args
                .iter()
                .map(|v| v as &dyn rusqlite::ToSql)
                .chain([&limit as &dyn rusqlite::ToSql, &offset]);
            let rows = stmt
                .query_map(params_from_iter(args), |r| r.get(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<_>>()
                .map_err(|e| e.to_string())?
        };
        let total = if !count || (order.len() < limit && (offset == 0 || !order.is_empty())) {
            offset + order.len()
        } else {
            let version = tx
                .query_row("PRAGMA data_version", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let writes = tx.total_changes();
            let mut cache = self.count_cache.lock().unwrap();
            if let Some(saved) = cache
                .as_ref()
                .filter(|c| c.version == version && c.writes == writes && c.filter == filter)
            {
                saved.total
            } else {
                let total = tx
                    .query_row(
                        &format!("SELECT COUNT(*) FROM activities a {}", filter.sql),
                        params_from_iter(&filter.args),
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                *cache = Some(CachedCount {
                    filter,
                    version,
                    writes,
                    total,
                });
                total
            }
        };

        // 增量刷新只读取新增或发生变化的摘要，保留服务端的完整顺序。
        let retained: HashSet<_> = query.retained_ids.iter().collect();
        let ids: Vec<_> = order.iter().filter(|id| !retained.contains(id)).collect();
        let mut changed = HashMap::new();
        if !ids.is_empty() {
            let mut stmt = tx
                .prepare_cached(include_str!("preview.sql"))
                .map_err(|e| e.to_string())?;
            let terms = (words.len() > 1).then(|| {
                serde_json::json!(words
                    .iter()
                    .map(|s| s.to_ascii_lowercase())
                    .collect::<Vec<_>>())
                .to_string()
            });
            let rows = stmt
                .query_map(
                    params![
                        words.first().copied().unwrap_or(""),
                        terms,
                        serde_json::json!(ids).to_string()
                    ],
                    |row| {
                        let mut record = activity_from_row(row)?;
                        record.match_preview = row.get(15)?;
                        let head_cut = truncate_preview(&mut record.text);
                        record.preview_truncated = if record.match_preview.is_some() {
                            truncate_preview(&mut record.match_preview)
                        } else {
                            head_cut
                        };
                        Ok(record)
                    },
                )
                .map_err(|e| e.to_string())?;
            for item in rows {
                let item = item.map_err(|e| e.to_string())?;
                changed.insert(item.id.clone(), item);
            }
        }
        let items = order.iter().filter_map(|id| changed.remove(id)).collect();
        Ok(ActivityPage {
            items,
            total,
            order,
        })
    }
}
