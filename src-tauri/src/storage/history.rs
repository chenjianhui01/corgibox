use super::*;
use rusqlite::params_from_iter;
use std::collections::HashMap;

#[derive(PartialEq, Eq, Clone)]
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

pub(super) struct PageCursor {
    filter: Filter,
    version: i64,
    writes: u64,
    offset: usize,
    limit: usize,
    first: String,
    last: String,
}

impl Filter {
    fn new(q: &ActivityQuery, words: &[&str], use_pairs: bool) -> Result<Self, String> {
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
            Some("gif") => clauses.push("EXISTS (SELECT 1 FROM capture_details c WHERE c.activity_id=a.id AND c.mode='gif')".into()),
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
        if use_pairs && indexed.is_empty() {
            if let Some(word) = short.iter().find(|v| short_words::eligible(v)) {
                clauses.push("a.rowid IN (SELECT rowid FROM han_pairs WHERE han_pairs MATCH ? UNION ALL SELECT id FROM han_pending)".into());
                args.push(word.clone());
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

    #[cfg(test)]
    pub fn list_activities(&self, mut query: ActivityQuery) -> Result<Vec<ActivityRecord>, String> {
        query.retained_ids.clear();
        self.history_page(query, false, |_| {}).map(|p| p.items)
    }

    #[cfg(test)]
    pub fn activity_page(&self, query: ActivityQuery) -> Result<ActivityPage, String> {
        self.history_page(query, true, |_| {})
    }

    // 在任务进入阻塞线程池前分配序号，旧任务即使较晚开始执行也不能取消新任务。
    pub fn reserve_history_query(&self, count: bool) -> u64 {
        self.generations[usize::from(count)].fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
    }
    #[cfg(test)]
    pub fn history_page(
        &self,
        query: ActivityQuery,
        count: bool,
        partial: impl FnOnce(&ActivityPage),
    ) -> Result<ActivityPage, String> {
        self.read_history_page(self.reserve_history_query(count), query, count, partial)
    }
    pub fn read_history_page(
        &self,
        ticket: u64,
        query: ActivityQuery,
        count: bool,
        partial: impl FnOnce(&ActivityPage),
    ) -> Result<ActivityPage, String> {
        let mut words: Vec<_> = query
            .query
            .as_deref()
            .unwrap_or_default()
            .split_whitespace()
            .collect();
        words.sort_by_key(|word| std::cmp::Reverse(word.len()));

        use std::sync::atomic::Ordering;
        let stream = usize::from(count);
        let generations = self.generations.clone();

        let mut connection = if count {
            &self.history_reader
        } else {
            &self.panel_reader
        }
        .lock()
        .unwrap();
        if generations[stream].load(Ordering::Relaxed) != ticket {
            return Err("查询已取消".into());
        }
        let tx = connection.transaction().map_err(|e| e.to_string())?;
        // handler 仅在本次事务中有效，避免旧查询干扰下一次读取。
        struct Reset<'a>(&'a Connection);
        impl Drop for Reset<'_> {
            fn drop(&mut self) {
                self.0.progress_handler(0, None::<fn() -> bool>);
            }
        }
        tx.progress_handler(
            3000,
            Some(move || generations[stream].load(Ordering::Relaxed) != ticket),
        );
        let _reset = Reset(&tx);
        let version = tx
            .query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        // 常见短词直接按时间索引找首屏，避免先把大量命中 ID 排序。
        // 稀疏短词走倒排索引，补建中的旧记录始终参与字面匹配。
        let pair = words
            .iter()
            .find(|w| short_words::eligible(w))
            .copied()
            .filter(|_| words.iter().all(|w| w.chars().count() <= 2));
        let use_pairs = pair.is_some()
            && !tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM han_pending LIMIT 1 OFFSET 1024)",
                    [],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(|e| e.to_string())?;
        let filter = Filter::new(&query, &words, use_pairs)?;
        let frequent = if let Some(word) = pair.filter(|_| use_pairs && words.len() == 1) {
            tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM han_pairs WHERE han_pairs MATCH ? LIMIT 1 OFFSET 511)",
                [word],
                |r| r.get::<_, bool>(0),
            )
            .map_err(|e| e.to_string())?
        } else {
            false
        };
        let ordering = if frequent {
            Filter::new(&query, &words, false)?
        } else {
            filter.clone()
        };
        let writes = tx.total_changes();
        let limit = query.limit.unwrap_or(100).clamp(1, 500);
        let offset = query.offset.unwrap_or_default().min(i64::MAX as usize);
        let order = {
            let mut sql = format!("SELECT a.id FROM activities a {}", ordering.sql);
            let mut args: Vec<rusqlite::types::Value> =
                ordering.args.iter().cloned().map(Into::into).collect();
            let mut skip = offset;
            let mut backwards = false;
            if count {
                let cursor = self.page_cursor.lock().unwrap();
                if let Some(c) = cursor.as_ref().filter(|c| {
                    c.version == version
                        && c.writes == writes
                        && c.limit == limit
                        && c.filter == filter
                        && c.offset.abs_diff(offset) >= limit
                        && c.offset.abs_diff(offset) <= limit * 8
                        && c.offset.abs_diff(offset).is_multiple_of(limit)
                }) {
                    backwards = offset < c.offset;
                    skip = c.offset.abs_diff(offset) - limit;
                    let join = if filter.sql.is_empty() {
                        "WHERE"
                    } else {
                        "AND"
                    };
                    let cmp = if backwards { ">" } else { "<" };
                    let anchor = if backwards { &c.first } else { &c.last };
                    // 绑定游标的三个值，避免 SQLite 只使用 pinned 这一列定位。
                    let key = tx
                        .query_row(
                            "SELECT pinned,created_at,rowid FROM activities WHERE id=?",
                            [anchor],
                            |r| Ok([r.get::<_, rusqlite::types::Value>(0)?, r.get(1)?, r.get(2)?]),
                        )
                        .map_err(|e| e.to_string())?;
                    sql.push_str(&format!(
                        " {join} (a.pinned,a.created_at,a.rowid) {cmp} (?,?,?)"
                    ));
                    args.extend(key);
                }
            }
            let mut take = limit;
            // 末尾跳页从较近的一端查询。只使用同一数据库版本和相同过滤条件的总数。
            if count && skip > 0 && skip == offset {
                if let Some(c) = self.count_cache.lock().unwrap().as_ref().filter(|c| {
                    c.version == version
                        && c.writes == writes
                        && c.filter == filter
                        && offset < c.total
                }) {
                    let remaining = c.total - offset;
                    if remaining < skip {
                        backwards = true;
                        take = limit.min(remaining);
                        skip = remaining - take;
                    }
                }
            }
            // First jump without a count cache. SQLite can count the full covering index cheaply.
            if count && filter.sql.is_empty() && !backwards && skip == offset && offset >= 4096 {
                let total: usize = tx
                    .query_row("SELECT count(*) FROM activities", [], |r| r.get(0))
                    .map_err(|e| e.to_string())?;
                *self.count_cache.lock().unwrap() = Some(CachedCount {
                    filter: filter.clone(),
                    version,
                    writes,
                    total,
                });
                if offset < total && total - offset < skip {
                    backwards = true;
                    take = limit.min(total - offset);
                    skip = total - offset - take;
                }
            }
            let dir = if backwards { "ASC" } else { "DESC" };
            sql.push_str(&format!(
                " ORDER BY a.pinned {dir},a.created_at {dir},a.rowid {dir} LIMIT ? OFFSET ?"
            ));
            let mut stmt = tx.prepare_cached(&sql).map_err(|e| e.to_string())?;
            let params = args
                .iter()
                .map(|v| v as &dyn rusqlite::ToSql)
                .chain([&take as &dyn rusqlite::ToSql, &skip]);
            let mut rows = stmt
                .query_map(params_from_iter(params), |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?;
            if backwards {
                rows.reverse();
            }
            rows
        };
        if count && !order.is_empty() {
            *self.page_cursor.lock().unwrap() = Some(PageCursor {
                filter: filter.clone(),
                version,
                writes,
                offset,
                limit,
                first: order[0].clone(),
                last: order.last().unwrap().clone(),
            });
        }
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
                        serde_json::json!(ids).to_string(),
                        words
                            .iter()
                            .any(|word| word.bytes().any(|b| b.is_ascii_alphabetic()))
                    ],
                    |row| {
                        let mut record = activity_from_row(row)?;
                        record.match_preview = row.get(16)?;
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
        let mut page = ActivityPage {
            total: offset + order.len(),
            order,
            items,
        };
        let total = if !count
            || (page.order.len() < limit && (offset == 0 || !page.order.is_empty()))
        {
            offset + page.order.len()
        } else {
            let mut cache = self.count_cache.lock().unwrap();
            if let Some(saved) = cache
                .as_ref()
                .filter(|c| c.version == version && c.writes == writes && c.filter == filter)
            {
                saved.total
            } else {
                if !page.items.is_empty() && !filter.sql.is_empty() {
                    partial(&page);
                }
                let unrestricted_pair = use_pairs
                    && words.len() == 1
                    && query.kind.is_none()
                    && !query.favorite_only
                    && query.source_app.is_none()
                    && query.start_at.is_none()
                    && query.end_at.is_none()
                    && query.content_type.is_none()
                    && query.clipboard_type.is_none();
                let total = if unrestricted_pair {
                        tx.query_row("SELECT (SELECT COUNT(*) FROM han_pairs WHERE han_pairs MATCH ?1) +
                            (SELECT COUNT(*) FROM han_pending p CROSS JOIN activities a ON a.rowid=p.id
                            WHERE instr(a.title,?1) OR instr(a.search_text,?1))", [words[0]], |r|r.get(0))
                    } else {
                        let count_filter=if frequent {&ordering}else{&filter};
                        tx.query_row(
                            &format!("SELECT COUNT(*) FROM activities a {}", count_filter.sql),
                            params_from_iter(&count_filter.args),
                            |r| r.get(0),
                        )
                    }.map_err(|e|e.to_string())?;
                *cache = Some(CachedCount {
                    filter,
                    version,
                    writes,
                    total,
                });
                total
            }
        };

        page.total = total;
        Ok(page)
    }
}
