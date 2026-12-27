use super::*;

// SQLite trigram 无法直接检索单字和两字词，汉字索引不存正文和位置。
// 旧版应用也能运行下列触发器。尚未补建的记录走原字面匹配，不能漏搜。
pub(super) fn initialize(tx: &Connection, migrate: bool) -> rusqlite::Result<()> {
    tx.execute_batch("
        CREATE VIRTUAL TABLE IF NOT EXISTS han_pairs USING fts5(
          pairs, tokenize='ascii', content='', contentless_delete=1, detail=none);
        CREATE TABLE IF NOT EXISTS han_pending(id INTEGER PRIMARY KEY);
        CREATE TRIGGER IF NOT EXISTS han_insert AFTER INSERT ON activities BEGIN
          INSERT OR IGNORE INTO han_pending VALUES(new.rowid);
        END;
        CREATE TRIGGER IF NOT EXISTS han_delete AFTER DELETE ON activities BEGIN
          DELETE FROM han_pending WHERE id=old.rowid;
          DELETE FROM han_pairs WHERE rowid=old.rowid;
        END;
        CREATE TRIGGER IF NOT EXISTS han_change AFTER UPDATE OF title,search_text ON activities BEGIN
          DELETE FROM han_pairs WHERE rowid=old.rowid;
          INSERT OR IGNORE INTO han_pending VALUES(new.rowid);
        END;")?;
    // v4 clears pending after writing only pairs. Requeue these rows on upgrade or downgrade round-trips.
    tx.execute_batch("CREATE TABLE IF NOT EXISTS han_legacy(id INTEGER PRIMARY KEY);
        CREATE TRIGGER IF NOT EXISTS han_legacy_mark AFTER DELETE ON han_pending BEGIN
          INSERT OR IGNORE INTO han_legacy VALUES(old.id);
        END;
        DELETE FROM han_pairs WHERE rowid IN (SELECT id FROM han_legacy);
        INSERT OR IGNORE INTO han_pending SELECT l.id FROM han_legacy l JOIN activities a ON a.rowid=l.id;
        DELETE FROM han_legacy;")?;
    if migrate {
        tx.execute("INSERT INTO han_pairs(han_pairs) VALUES('delete-all')", [])?;
        tx.execute(
            "INSERT OR IGNORE INTO han_pending SELECT rowid FROM activities",
            [],
        )?;
    }
    Ok(())
}

fn han(c: char) -> bool {
    matches!(c as u32,0x3400..=0x4dbf | 0x4e00..=0x9fff | 0x20000..=0x323af)
}

pub(super) fn eligible(word: &str) -> bool {
    (1..=2).contains(&word.chars().count())
        && word.chars().all(han)
        && !matches!(
            word,
            "剪贴" | "贴板" | "板文" | "文本" | "板图" | "图片" | "截图"
        )
}

fn tokenize(content: &str, out: &mut String) {
    let mut previous = None;
    for c in content.chars() {
        if !han(c) {
            previous = None;
            continue;
        }
        out.push(c);
        out.push(' ');
        if let Some(first) = previous {
            out.push(first);
            out.push(c);
            out.push(' ');
        }
        previous = Some(c);
    }
}

// 限制单次事务的工作量。超大文本保留原匹配方式，避免重复载入正文。
fn fill(tx: &Connection, target: Option<&str>) -> rusqlite::Result<usize> {
    let sql = if target.is_some() {
        "SELECT a.rowid,a.title,a.search_text FROM activities a JOIN han_pending p ON a.rowid=p.id WHERE a.id=?1 AND octet_length(a.search_text)<=262144"
    } else {
        "SELECT a.rowid,a.title,a.search_text FROM han_pending p CROSS JOIN activities a ON a.rowid=p.id WHERE octet_length(a.search_text)<=262144 ORDER BY p.id DESC LIMIT 512"
    };
    let mut query = tx.prepare_cached(sql)?;
    let mut rows = query.query(rusqlite::params_from_iter(target))?;
    let mut batch = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.next()? {
        let mut words = String::new();
        for i in [1, 2] {
            let text = row
                .get_ref(i)?
                .as_str()
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
            bytes += text.len();
            tokenize(text, &mut words);
        }
        batch.push((row.get::<_, i64>(0)?, words));
        if bytes >= 512 * 1024 {
            break;
        }
    }
    drop(rows);
    let mut insert = tx.prepare_cached("INSERT INTO han_pairs(rowid,pairs) VALUES(?1,?2)")?;
    let mut clear = tx.prepare_cached("DELETE FROM han_pending WHERE id=?1")?;
    let mut done = tx.prepare_cached("DELETE FROM han_legacy WHERE id=?1")?;
    for (id, words) in &batch {
        if !words.is_empty() {
            insert.execute(params![id, words])?;
        }
        clear.execute([id])?;
        done.execute([id])?;
    }
    Ok(batch.len())
}

pub(super) fn refresh(tx: &Connection, id: &str) -> Result<(), String> {
    fill(tx, Some(id)).map(|_| ()).map_err(|e| e.to_string())
}

impl Database {
    #[cfg(test)]
    pub fn backfill_short_words(&self) -> Result<(), String> {
        self.backfill_words_paced(|| Duration::from_millis(5))
    }
    pub fn backfill_words_paced(&self, delay: impl Fn() -> Duration) -> Result<(), String> {
        loop {
            let n = {
                let mut conn = self.connection.lock().unwrap();
                let tx = conn.transaction().map_err(|e| e.to_string())?;
                let n = fill(&tx, None).map_err(|e| e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
                n
            };
            if n == 0 {
                return Ok(());
            }
            std::thread::sleep(delay());
        }
    }
}
