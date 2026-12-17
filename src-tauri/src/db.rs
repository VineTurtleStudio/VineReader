//! SQLite 持久化：书库条目、进度、书签、批注等本地资产。
//!
//! 数据库文件放在应用配置目录；封面缓存目录与其同级的 `covers/`。
//! 结构变更走版本迁移，不回写源电子书文件。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::Connection;

use crate::library::BookEntry;

/// 全局数据库状态。命令通过 `State<'_, DbState>` 访问。
pub struct DbState {
    conn: Mutex<Connection>,
    covers_dir: PathBuf,
}

impl DbState {
    /// 在给定数据库路径打开（或创建）并执行迁移；封面目录取其同级 `covers/`。
    pub fn open(db_path: &PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let covers_dir = db_path
            .parent()
            .map(|p| p.join("covers"))
            .unwrap_or_else(|| PathBuf::from("covers"));
        std::fs::create_dir_all(&covers_dir).map_err(|e| e.to_string())?;

        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        let state = Self {
            conn: Mutex::new(conn),
            covers_dir,
        };
        state.migrate()?;
        Ok(state)
    }

    /// 封面缓存目录绝对路径。
    pub fn covers_dir(&self) -> &PathBuf {
        &self.covers_dir
    }

    fn migrate(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS books (
                id          TEXT PRIMARY KEY,
                title       TEXT NOT NULL,
                author      TEXT NOT NULL DEFAULT '',
                format      TEXT NOT NULL,
                cover_path  TEXT,
                file_path   TEXT NOT NULL,
                progress    REAL NOT NULL DEFAULT 0,
                added_at    INTEGER NOT NULL DEFAULT 0,
                hash        TEXT
            );
            "#,
        )
        .map_err(|e| e.to_string())
    }

    /// 插入或更新一条书库记录；已存在时保留原阅读进度。
    pub fn upsert_book(&self, entry: &BookEntry, added_at: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            r#"
            INSERT INTO books (id, title, author, format, cover_path, file_path, progress, added_at, hash)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, NULL)
            ON CONFLICT(id) DO UPDATE SET
                title      = excluded.title,
                author     = excluded.author,
                format     = excluded.format,
                cover_path = excluded.cover_path,
                file_path  = excluded.file_path
            "#,
            (
                &entry.id,
                &entry.title,
                &entry.author,
                &entry.format,
                &entry.cover_path,
                &entry.file_path,
                added_at,
            ),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// 回写某条书目的封面缓存路径；不改动源文件。
    pub fn set_cover(&self, book_id: &str, cover_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE books SET cover_path = ?2 WHERE id = ?1",
            (book_id, cover_path),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// 回写阅读进度（0–1，越界收敛）；进度只存本地库，不回写源文件。
    pub fn set_progress(&self, book_id: &str, progress: f64) -> Result<(), String> {
        let progress = progress.clamp(0.0, 1.0);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE books SET progress = ?2 WHERE id = ?1",
            (book_id, progress),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// 把散图文件夹的首张图复制进封面缓存目录并回写记录，返回缓存绝对路径。
    /// 源图保持不动；扩展名不在白名单时回退为 png。
    pub fn cache_copy_cover(&self, book_id: &str, src: &Path) -> Result<String, String> {
        let bytes = std::fs::read(src).map_err(|e| e.to_string())?;
        let ext = src
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("png")
            .to_lowercase();
        let ext = if crate::library::COVER_EXTS.contains(&ext.as_str()) {
            ext
        } else {
            "png".to_string()
        };
        let file_name = format!("{}.{}", crate::library::safe_file_name(book_id), ext);
        let dest = self.covers_dir.join(file_name);
        std::fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
        let abs = dest.to_string_lossy().into_owned();
        self.set_cover(book_id, &abs)?;
        Ok(abs)
    }

    /// 读取全部书库条目，按入库时间排序。
    pub fn list_books(&self) -> Result<Vec<BookEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT id, title, author, format, cover_path, file_path, progress, added_at
                FROM books
                ORDER BY added_at DESC, title ASC
                "#,
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(BookEntry {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    author: row.get(2)?,
                    format: row.get(3)?,
                    cover_path: row.get(4)?,
                    file_path: row.get(5)?,
                    progress: row.get(6)?,
                    added_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut entries = Vec::new();
        for row in rows.flatten() {
            entries.push(row);
        }
        Ok(entries)
    }
}
