use super::*;

impl Database {
    pub fn pending_deletions(&self) -> Result<usize, String> {
        self.read_connection
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM pending_deletions", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    }

    // 文件和数据库不能原子提交。先在删除事务中持久化路径，后续重试允许文件已经不存在。
    pub fn retry_pending_deletions(&self) -> Result<usize, String> {
        let root = self.assets_dir.parent().ok_or("应用目录无效")?;
        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let paths = {
            let mut stmt = tx
                .prepare("SELECT path FROM pending_deletions")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?
        };
        if paths.is_empty() {
            return Ok(0);
        }
        let refs = Self::references(&tx)?;
        let mut pending = 0;
        for value in paths {
            let path = Path::new(&value);
            let owned = path
                .parent()
                .and_then(|p| p.strip_prefix(root).ok())
                .is_some_and(|dir| {
                    matches!(
                        dir.to_str(),
                        Some(
                            "captures"
                                | "assets/clipboard"
                                | "assets/previews"
                                | "assets/annotations"
                                | "editor/snapshots"
                        )
                    ) || (dir.as_os_str().is_empty()
                        && path.extension().is_some_and(|s| s == "png"))
                });
            if !refs.contains(path) {
                let safe = owned
                    && match (
                        root.canonicalize(),
                        path.parent().and_then(|p| p.canonicalize().ok()),
                    ) {
                        (Ok(base), Some(parent)) => parent.starts_with(base),
                        _ => false,
                    };
                if !(matches!(fs::symlink_metadata(path), Err(e) if e.kind()==std::io::ErrorKind::NotFound)
                    || safe && fs::remove_file(path).is_ok())
                {
                    pending += 1;
                    continue;
                }
            }
            tx.execute("DELETE FROM pending_deletions WHERE path=?1", [value])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(pending)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_deletion_survives_restart_and_retries() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("captures/blocked.png");
        fs::create_dir_all(&path).unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        db.connection
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO pending_deletions VALUES (?1)",
                [path.to_str().unwrap()],
            )
            .unwrap();
        assert_eq!(db.retry_pending_deletions().unwrap(), 1);
        drop(db);
        fs::remove_dir(&path).unwrap();
        fs::write(&path, b"data").unwrap();
        let db = Database::open(dir.path().into()).unwrap();
        assert_eq!(db.retry_pending_deletions().unwrap(), 0);
        assert!(!path.exists());
    }
}
