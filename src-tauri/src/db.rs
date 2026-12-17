//! SQLite 持久化：书库条目、进度、书签、批注等本地资产。
//!
//! 数据库文件放在应用配置目录；结构变更走版本迁移，不回写源电子书文件。

use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::Connection;

use crate::library::BookEntry;

/// 全局数据库状态。命令通过 `State<'_, DbState>` 访问。
pub struct DbState {
    conn: Mutex<Connection>,
}

impl DbState {
    /// 在给定路径打开（或创建）数据库并执行迁移。
    pub fn open(path: &PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        let state = Self {
            conn: Mutex::new(conn),
        };
        state.migrate()?;
        Ok(state)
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
