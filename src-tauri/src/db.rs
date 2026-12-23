//! SQLite 持久化：书库条目、进度、书签、批注等本地资产。
//!
//! 数据库文件放在应用配置目录；封面缓存目录与其同级的 `covers/`。
//! 结构变更走版本迁移，不回写源电子书文件。

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::library::{BookEntry, EmbeddedMeta};

/// 一条本地批注：书签 / 高亮 / 笔记。
/// 锚点以 JSON 字符串存放（位置、页码、片段等），具体结构随阅读内核而定。
/// 批注只存本地库，不回写源电子书文件。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub anchor: String,
    pub excerpt: String,
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 新建或更新批注时的入参。`id` 为空表示新建。
#[derive(Deserialize, Clone, Debug)]
pub struct AnnotationInput {
    pub id: Option<String>,
    pub book_id: String,
    pub kind: String,
    pub anchor: String,
    pub excerpt: String,
    pub note: String,
}

/// 备份导入结果（合并：只补本地缺失的条目，不覆盖本地已有记录）。
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub books_added: usize,
    pub annotations_added: usize,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("a{}", nanos)
}

/// 一条导入来源（被扫入的根目录或单独拖入的文件）；设置页据此列出并可单独移除。
/// 移除来源只清本地库记录与批注，不删除源文件 / 目录。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceEntry {
    pub id: String,
    pub path: String,
    /// `dir`（整目录扫入）或 `file`（单独文件）。
    pub kind: String,
    pub added_at: i64,
    /// 该来源当前归集的书库条目数。
    pub book_count: usize,
}

/// 一次打开失败记录（内存环形缓冲，随退出清空；不回写源文件、不泄露正文）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFailure {
    pub book_id: String,
    pub title: String,
    pub format: String,
    pub file_path: String,
    /// 失败阶段：读取清单 / 读取条目 / 解析渲染 / 内核加载等，便于定位。
    pub phase: String,
    pub message: String,
    pub at: i64,
}

/// 路径所属的磁盘根标识（Windows 为前缀 + 根，Unix 为 `/`），用于把补登分组限制在同一磁盘内。
fn root_key(p: &Path) -> String {
    p.components()
        .take_while(|c| matches!(c, Component::Prefix(_) | Component::RootDir))
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("|")
}

fn is_root_path(p: &Path) -> bool {
    !p.components().any(|c| matches!(c, Component::Normal(_)))
}

/// 求多个目录的最长公共祖先目录。
fn common_ancestor(dirs: &[PathBuf]) -> Option<PathBuf> {
    let first = dirs.first()?;
    let mut comps: Vec<Component> = first.components().collect();
    for dir in &dirs[1..] {
        let other: Vec<Component> = dir.components().collect();
        let mut n = 0;
        while n < comps.len() && n < other.len() && comps[n] == other[n] {
            n += 1;
        }
        comps.truncate(n);
    }
    let mut out = PathBuf::new();
    for c in comps {
        out.push(c.as_os_str());
    }
    Some(out)
}

/// 公共祖先落到根目录时的兜底分组：Windows 取盘符下第一层目录，Unix 取前两层。
fn fallback_group_dir(dir: &Path) -> PathBuf {
    let max_normals = if cfg!(windows) { 1 } else { 2 };
    let mut out = PathBuf::new();
    let mut normals = 0;
    for c in dir.components() {
        match c {
            Component::Prefix(_) | Component::RootDir => out.push(c.as_os_str()),
            Component::Normal(_) => {
                if normals < max_normals {
                    out.push(c.as_os_str());
                    normals += 1;
                } else {
                    break;
                }
            }
            _ => {}
        }
    }
    if normals == 0 {
        dir.to_path_buf()
    } else {
        out
    }
}

/// 把内嵌元数据序列化为库内 JSON；空对象存 NULL。
fn meta_to_json(meta: &Option<EmbeddedMeta>) -> Option<String> {
    meta.as_ref()
        .filter(|m| !m.is_empty())
        .and_then(|m| serde_json::to_string(m).ok())
}

/// 从库内 JSON 还原内嵌元数据；解析失败按无处理，不阻断列表加载。
fn meta_from_json(raw: Option<String>) -> Option<EmbeddedMeta> {
    let raw = raw?;
    if raw.trim().is_empty() {
        return None;
    }
    serde_json::from_str::<EmbeddedMeta>(&raw)
        .ok()
        .filter(|m| !m.is_empty())
}

/// 单条 upsert 实现（在给定连接或事务上执行）。
fn upsert_book_conn(
    conn: &Connection,
    entry: &BookEntry,
    added_at: i64,
    fingerprint: Option<&str>,
) -> Result<(), String> {
    let source_id: Option<&str> = if entry.source_id.is_empty() {
        None
    } else {
        Some(&entry.source_id)
    };
    let meta_json = meta_to_json(&entry.embedded_meta);

    if let Some(fp) = fingerprint {
        let existing = conn
            .query_row::<String, _, _>("SELECT id FROM books WHERE hash = ?1", [fp], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(existing_id) = existing {
            // 重关联保留用户已填的标题 / 作者、既有封面，更新当前路径、格式与来源。
            conn.execute(
                r#"
                UPDATE books
                SET format = ?1, file_path = ?2,
                    cover_path = COALESCE(cover_path, ?3),
                    source_id = COALESCE(?5, source_id),
                    meta_json = COALESCE(?6, meta_json)
                WHERE id = ?4
                "#,
                (
                    &entry.format,
                    &entry.file_path,
                    &entry.cover_path,
                    &existing_id,
                    source_id,
                    &meta_json,
                ),
            )
            .map(|_| ())
            .map_err(|e| e.to_string())?;
            return Ok(());
        }
    }

    conn.execute(
        r#"
        INSERT INTO books (id, title, author, format, cover_path, file_path, progress, added_at, hash, source_id, meta_json)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?10)
        ON CONFLICT(id) DO UPDATE SET
            format     = excluded.format,
            file_path  = excluded.file_path,
            cover_path = COALESCE(excluded.cover_path, books.cover_path),
            source_id  = COALESCE(excluded.source_id, books.source_id),
            meta_json  = COALESCE(excluded.meta_json, books.meta_json)
        "#,
        (
            &entry.id,
            &entry.title,
            &entry.author,
            &entry.format,
            &entry.cover_path,
            &entry.file_path,
            added_at,
            fingerprint,
            source_id,
            &meta_json,
        ),
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// 全局数据库状态。命令通过 `State<'_, DbState>` 访问。
/// 内部共享同一连接与目录，克隆代价很低，可用于 `spawn_blocking` 后台任务。
#[derive(Clone)]
pub struct DbState {
    conn: Arc<Mutex<Connection>>,
    covers_dir: Arc<PathBuf>,
    open_failures: Arc<Mutex<Vec<OpenFailure>>>,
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
        // WAL + NORMAL 同步：批量入库时不必每条记录都等待落盘，显著加快大书库导入。
        let _ = conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;",
        );
        let _ = conn.busy_timeout(Duration::from_secs(5));
        let state = Self {
            conn: Arc::new(Mutex::new(conn)),
            covers_dir: Arc::new(covers_dir),
            open_failures: Arc::new(Mutex::new(Vec::new())),
        };
        state.migrate()?;
        state.backfill_sources()?;
        Ok(state)
    }

    /// 旧版书库没有记录导入来源，升级后按路径归并补登来源，避免设置页看不到已导入的文件夹。
    /// 同一磁盘根下先取各书所在目录的公共祖先（如 D:\Literature\... → D:\Literature）；
    /// 公共祖先落到根目录时退回到逐层分组（Windows 取第一层目录，Unix 取前两层）。
    pub fn backfill_sources(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let legacy: Vec<(String, String, String)> = {
            let mut stmt = conn
                .prepare("SELECT id, file_path, format FROM books WHERE source_id IS NULL OR source_id = ''")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            rows.flatten().collect()
        };
        if legacy.is_empty() {
            return Ok(());
        }

        let mut by_root: HashMap<String, Vec<(String, PathBuf)>> = HashMap::new();
        for (id, file_path, format) in legacy {
            let p = PathBuf::from(&file_path);
            let dir = if format == "folder" {
                p.clone()
            } else {
                p.parent()
                    .map(Path::to_path_buf)
                    .unwrap_or_else(|| p.clone())
            };
            by_root.entry(root_key(&dir)).or_default().push((id, dir));
        }

        for (_, items) in by_root {
            let dirs: Vec<PathBuf> = items.iter().map(|(_, d)| d.clone()).collect();
            let common = common_ancestor(&dirs).filter(|p| !is_root_path(p));
            let mut groups: HashMap<String, Vec<String>> = HashMap::new();
            match common {
                Some(dir) => {
                    let path = dir.to_string_lossy().into_owned();
                    for (id, _) in &items {
                        groups.entry(path.clone()).or_default().push(id.clone());
                    }
                }
                None => {
                    for (id, dir) in &items {
                        let path = fallback_group_dir(dir).to_string_lossy().into_owned();
                        groups.entry(path).or_default().push(id.clone());
                    }
                }
            }
            for (path, ids) in groups {
                let existing: Option<String> = conn
                    .query_row("SELECT id FROM sources WHERE path = ?1", [&path], |row| {
                        row.get(0)
                    })
                    .optional()
                    .map_err(|e| e.to_string())?;
                let sid = match existing {
                    Some(id) => id,
                    None => {
                        let id = new_id();
                        conn.execute(
                            "INSERT INTO sources (id, path, kind, added_at) VALUES (?1, ?2, 'dir', ?3)",
                            (&id, &path, now_secs()),
                        )
                        .map_err(|e| e.to_string())?;
                        id
                    }
                };
                for book_id in ids {
                    conn.execute(
                        "UPDATE books SET source_id = ?1 WHERE id = ?2",
                        (&sid, &book_id),
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }

    /// 封面缓存目录绝对路径。
    pub fn covers_dir(&self) -> &PathBuf {
        self.covers_dir.as_ref()
    }

    /// 记录一次打开失败，环形保留最近 50 条，超出丢弃最早记录。
    pub fn record_failure(&self, failure: OpenFailure) {
        let mut list = self.open_failures.lock().unwrap();
        list.push(failure);
        const MAX: usize = 50;
        let len = list.len();
        if len > MAX {
            list.drain(0..len - MAX);
        }
    }

    /// 复制当前留存的打开失败记录（按时间正序）。
    pub fn open_failures(&self) -> Vec<OpenFailure> {
        self.open_failures.lock().unwrap().clone()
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
                hash        TEXT,
                source_id   TEXT
            );

            CREATE TABLE IF NOT EXISTS annotations (
                id          TEXT PRIMARY KEY,
                book_id     TEXT NOT NULL,
                kind        TEXT NOT NULL,
                anchor      TEXT NOT NULL DEFAULT '{}',
                excerpt     TEXT NOT NULL DEFAULT '',
                note        TEXT NOT NULL DEFAULT '',
                created_at  INTEGER NOT NULL DEFAULT 0,
                updated_at  INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_anno_book ON annotations(book_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_books_hash ON books(hash);

            CREATE TABLE IF NOT EXISTS sources (
                id          TEXT PRIMARY KEY,
                path        TEXT NOT NULL UNIQUE,
                kind        TEXT NOT NULL,
                added_at    INTEGER NOT NULL DEFAULT 0
            );
            "#,
        )
        .map_err(|e| e.to_string())?;

        // 旧库补 `source_id` 列（列已存在时跳过，避免 ALTER 报错）。
        let has_col: bool = conn
            .prepare("PRAGMA table_info(books)")
            .map_err(|e| e.to_string())?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .any(|c| c.map_or(false, |c| c == "source_id"));
        if !has_col {
            conn.execute("ALTER TABLE books ADD COLUMN source_id TEXT", ())
                .map_err(|e| e.to_string())?;
        }
        // 旧库补 `meta_json` 列（书籍内嵌出版信息，JSON 字符串）。
        let has_meta: bool = conn
            .prepare("PRAGMA table_info(books)")
            .map_err(|e| e.to_string())?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .any(|c| c.map_or(false, |c| c == "meta_json"));
        if !has_meta {
            conn.execute("ALTER TABLE books ADD COLUMN meta_json TEXT", ())
                .map_err(|e| e.to_string())?;
        }
        // 旧库补 `last_read_at` 列（最近阅读时间，秒）；0 表示从未阅读。
        let has_last_read: bool = conn
            .prepare("PRAGMA table_info(books)")
            .map_err(|e| e.to_string())?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .any(|c| c.map_or(false, |c| c == "last_read_at"));
        if !has_last_read {
            conn.execute(
                "ALTER TABLE books ADD COLUMN last_read_at INTEGER NOT NULL DEFAULT 0",
                (),
            )
            .map_err(|e| e.to_string())?;
        }
        // 旧库补 `reading_direction` 列（单本书翻页方向：auto / ltr / rtl）。
        let has_direction: bool = conn
            .prepare("PRAGMA table_info(books)")
            .map_err(|e| e.to_string())?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .any(|c| c.map_or(false, |c| c == "reading_direction"));
        if !has_direction {
            conn.execute(
                "ALTER TABLE books ADD COLUMN reading_direction TEXT NOT NULL DEFAULT 'auto'",
                (),
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 插入或更新一条书库记录；已存在时保留原阅读进度。
    /// `fingerprint` 用于改名 / 移动后按内容重关联：命中已有条目时更新路径与标题，
    /// 保留进度、封面与批注；未命中再按路径主键插入。
    pub fn upsert_book(
        &self,
        entry: &BookEntry,
        added_at: i64,
        fingerprint: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        upsert_book_conn(&conn, entry, added_at, fingerprint)
    }

    /// 在一个事务里批量写入多条书目；批量导入 2500 本时只需一次提交。
    /// 返回与入参一一对应的结果，单条失败不影响其他条目。
    pub fn upsert_books(
        &self,
        items: &[(BookEntry, i64, Option<String>)],
    ) -> Vec<Result<(), String>> {
        let mut conn = match self.conn.lock() {
            Ok(c) => c,
            Err(e) => return items.iter().map(|_| Err(e.to_string())).collect(),
        };
        let tx = match conn.transaction() {
            Ok(t) => t,
            Err(e) => return items.iter().map(|_| Err(e.to_string())).collect(),
        };
        let mut results = Vec::with_capacity(items.len());
        for (entry, added_at, fp) in items {
            results.push(upsert_book_conn(&tx, entry, *added_at, fp.as_deref()));
        }
        if let Err(e) = tx.commit() {
            let msg = format!("写入书库失败：{e}");
            return items.iter().map(|_| Err(msg.clone())).collect();
        }
        results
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
        let progress = if progress.is_finite() {
            progress.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = now_secs();
        conn.execute(
            "UPDATE books SET progress = ?2, last_read_at = ?3 WHERE id = ?1",
            (book_id, progress, now),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// 手动标记已读（进度置 1）或未读（进度置 0）；不改变最近阅读时间，避免书架顺序跳动。
    pub fn set_read_state(&self, book_id: &str, read: bool) -> Result<(), String> {
        let progress = if read { 1.0 } else { 0.0 };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE books SET progress = ?2 WHERE id = ?1",
            (book_id, progress),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// 回写单本书的翻页方向（auto / ltr / rtl）；只改本地库，不动源文件。
    pub fn set_reading_direction(
        &self,
        book_id: &str,
        direction: &str,
    ) -> Result<Option<BookEntry>, String> {
        let direction = crate::library::normalize_reading_direction(direction);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE books SET reading_direction = ?2 WHERE id = ?1",
            (book_id, &direction),
        )
        .map_err(|e| e.to_string())?;
        drop(conn);
        self.get_book(book_id)
    }

    /// 记录某本书最近一次打开 / 阅读时间；仅改本地库，不动源文件。
    pub fn mark_read(&self, book_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE books SET last_read_at = ?2 WHERE id = ?1",
            (book_id, now_secs()),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// 把封面字节写入封面缓存目录并返回路径，不写数据库；供批量入库与封面保存共用。
    pub fn store_cover_bytes(
        &self,
        book_id: &str,
        bytes: &[u8],
        ext: &str,
    ) -> Result<String, String> {
        let ext = ext.to_lowercase();
        let ext = if crate::library::COVER_EXTS.contains(&ext.as_str()) {
            ext
        } else {
            "png".to_string()
        };
        let file_name = format!("{}.{}", crate::library::safe_file_name(book_id), ext);
        let dest = self.covers_dir.join(file_name);
        std::fs::write(&dest, bytes).map_err(|e| e.to_string())?;
        Ok(dest.to_string_lossy().into_owned())
    }

    /// 把散图文件夹的首张图复制进封面缓存目录，只写文件不写库；源图保持不动。
    /// 扩展名不在白名单时回退为 png。
    pub fn store_copy_cover(&self, book_id: &str, src: &Path) -> Result<String, String> {
        let bytes = std::fs::read(src).map_err(|e| e.to_string())?;
        let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("png");
        self.store_cover_bytes(book_id, &bytes, ext)
    }

    /// 判断给定文件路径是否为已入库的书库条目（白名单校验）。
    pub fn path_is_tracked(&self, raw: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM books WHERE file_path = ?1",
                [raw],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(count > 0)
    }

    /// 判断给定文件是否位于某个已登记的散图文件夹之内（目录前缀白名单）。
    pub fn path_under_tracked_dir(&self, raw: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT file_path FROM books WHERE format = 'folder'")
            .map_err(|e| e.to_string())?;
        let paths = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let file = Path::new(raw);
        for p in paths {
            let p = p.map_err(|e| e.to_string())?;
            if crate::library::within_dir(Path::new(&p), file) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// 清理历史元数据里被转义或原样带上的 CDATA 包裹，避免书架上出现 `<![CDATA[...]]>`。
    fn clean_title(raw: &str) -> String {
        let mut text = raw.trim();
        loop {
            let next = if let Some(inner) = text.strip_prefix("<![CDATA[") {
                inner.strip_suffix("]]>")
            } else if let Some(inner) = text.strip_prefix("&lt;![CDATA[") {
                inner.strip_suffix("]]&gt;")
            } else {
                None
            };
            match next {
                Some(inner) => text = inner.trim(),
                None => break,
            }
        }
        text.to_string()
    }

    /// 读取某一条书库记录。
    pub fn get_book(&self, id: &str) -> Result<Option<BookEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT id, title, author, format, cover_path, file_path, progress, added_at, source_id, meta_json, last_read_at, reading_direction
                FROM books WHERE id = ?1
                "#,
            )
            .map_err(|e| e.to_string())?;
        let row = stmt
            .query_row([id], |row| {
                Ok(BookEntry {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    author: row.get(2)?,
                    format: row.get(3)?,
                    cover_path: row.get(4)?,
                    file_path: row.get(5)?,
                    progress: row.get(6)?,
                    added_at: row.get(7)?,
                    last_read_at: row.get::<_, i64>(10).unwrap_or(0),
                    missing: false,
                    source_id: row.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    embedded_meta: meta_from_json(row.get::<_, Option<String>>(9)?),
                    reading_direction: crate::library::normalize_reading_direction(
                        &row.get::<_, Option<String>>(11)?.unwrap_or_default(),
                    ),
                })
            })
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(row.map(|mut entry| {
            entry.title = Self::clean_title(&entry.title);
            entry
        }))
    }

    /// 合并保存书籍内嵌元数据（不覆盖已有字段的空值），返回更新后的条目。
    pub fn merge_embedded_meta(
        &self,
        id: &str,
        patch: &EmbeddedMeta,
    ) -> Result<Option<BookEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Option<Option<String>> = conn
            .query_row("SELECT meta_json FROM books WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(raw) = existing else {
            return Ok(None);
        };
        let mut meta = meta_from_json(raw).unwrap_or_default();
        meta.merge_from(patch);
        if !meta.is_empty() {
            let json = serde_json::to_string(&meta).map_err(|e| e.to_string())?;
            conn.execute("UPDATE books SET meta_json = ?2 WHERE id = ?1", (id, &json))
                .map_err(|e| e.to_string())?;
        }
        drop(conn);
        self.get_book(id)
    }

    /// 回填在线校对后的标题 / 作者；保留进度、封面与源文件路径，不回写原文件。
    /// 标题 trim 后为空则保留原标题，避免空值覆盖；作者允许置空。
    pub fn apply_metadata(&self, id: &str, title: &str, author: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let title = title.trim();
        conn.execute(
            "UPDATE books SET title = CASE WHEN ?2 = '' THEN title ELSE ?2 END, author = ?3 WHERE id = ?1",
            (id, title, author),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// 列出全部书库条目，按入库时间排序。
    pub fn list_books(&self) -> Result<Vec<BookEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT id, title, author, format, cover_path, file_path, progress, added_at, source_id, meta_json, last_read_at, reading_direction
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
                    last_read_at: row.get::<_, i64>(10).unwrap_or(0),
                    missing: false,
                    source_id: row.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    embedded_meta: meta_from_json(row.get::<_, Option<String>>(9)?),
                    reading_direction: crate::library::normalize_reading_direction(
                        &row.get::<_, Option<String>>(11)?.unwrap_or_default(),
                    ),
                })
            })
            .map_err(|e| e.to_string())?;

        let mut entries = Vec::new();
        for mut row in rows.flatten() {
            row.title = Self::clean_title(&row.title);
            entries.push(row);
        }
        Ok(entries)
    }

    /// 列出某本书的全部批注，按创建时间升序。
    pub fn list_annotations(&self, book_id: &str) -> Result<Vec<Annotation>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT id, book_id, kind, anchor, excerpt, note, created_at, updated_at
                FROM annotations
                WHERE book_id = ?1
                ORDER BY created_at ASC
                "#,
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([book_id], |row| {
                Ok(Annotation {
                    id: row.get(0)?,
                    book_id: row.get(1)?,
                    kind: row.get(2)?,
                    anchor: row.get(3)?,
                    excerpt: row.get(4)?,
                    note: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows.flatten() {
            out.push(row);
        }
        Ok(out)
    }

    /// 新建或更新一条批注；`id` 为空时生成新记录。返回落库后的批注。
    pub fn upsert_annotation(&self, input: AnnotationInput) -> Result<Annotation, String> {
        let now = now_secs();
        let id = input.id.clone().unwrap_or_else(new_id);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            r#"
            INSERT INTO annotations (id, book_id, kind, anchor, excerpt, note, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
            ON CONFLICT(id) DO UPDATE SET
                kind      = excluded.kind,
                anchor    = excluded.anchor,
                excerpt   = excluded.excerpt,
                note      = excluded.note,
                updated_at = excluded.updated_at
            "#,
            (
                &id,
                &input.book_id,
                &input.kind,
                &input.anchor,
                &input.excerpt,
                &input.note,
                now,
            ),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())?;

        Ok(Annotation {
            id,
            book_id: input.book_id,
            kind: input.kind,
            anchor: input.anchor,
            excerpt: input.excerpt,
            note: input.note,
            created_at: now,
            updated_at: now,
        })
    }

    /// 删除一条批注。
    pub fn delete_annotation(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM annotations WHERE id = ?1", (id,))
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// 删除一条书籍条目，并连带清理其批注；仅移除本地库记录，不改动源文件。
    pub fn delete_book(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM annotations WHERE book_id = ?1", (id,))
            .map(|_| ())
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM books WHERE id = ?1", (id,))
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// 登记一条导入来源（目录 / 文件）；路径已存在时复用其来源 ID，返回来源 ID。
    pub fn upsert_source(&self, path: &str, kind: &str, added_at: i64) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Option<String> = conn
            .query_row("SELECT id FROM sources WHERE path = ?1", [path], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(id) = existing {
            return Ok(id);
        }
        let id = new_id();
        conn.execute(
            "INSERT INTO sources (id, path, kind, added_at) VALUES (?1, ?2, ?3, ?4)",
            (&id, path, kind, added_at),
        )
        .map_err(|e| e.to_string())?;
        Ok(id)
    }

    /// 列出全部导入来源，并附带各自归集的条目数。
    pub fn list_sources(&self) -> Result<Vec<SourceEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT s.id, s.path, s.kind, s.added_at,
                       (SELECT COUNT(*) FROM books b WHERE b.source_id = s.id) AS book_count
                FROM sources s
                ORDER BY s.added_at ASC
                "#,
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(SourceEntry {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    kind: row.get(2)?,
                    added_at: row.get(3)?,
                    book_count: row.get::<_, i64>(4)? as usize,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows.flatten() {
            out.push(row);
        }
        Ok(out)
    }

    /// 移除一条导入来源及其归集的全部条目与批注；源文件 / 目录保持不动。
    pub fn remove_source(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM annotations WHERE book_id IN (SELECT id FROM books WHERE source_id = ?1)",
            (id,),
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM books WHERE source_id = ?1", (id,))
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM sources WHERE id = ?1", (id,))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 列出全部批注（备份导出用），按创建时间升序。
    pub fn list_all_annotations(&self) -> Result<Vec<Annotation>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT id, book_id, kind, anchor, excerpt, note, created_at, updated_at
                FROM annotations
                ORDER BY created_at ASC
                "#,
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(Annotation {
                    id: row.get(0)?,
                    book_id: row.get(1)?,
                    kind: row.get(2)?,
                    anchor: row.get(3)?,
                    excerpt: row.get(4)?,
                    note: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows.flatten() {
            out.push(row);
        }
        Ok(out)
    }

    /// 统计书库条目数。
    pub fn count_books(&self) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .map_err(|e| e.to_string())
    }

    /// 统计批注条目数。
    pub fn count_annotations(&self) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row("SELECT COUNT(*) FROM annotations", [], |row| row.get(0))
            .map_err(|e| e.to_string())
    }

    /// 组装书库与批注的完整备份快照；仅读本地库，不回写源电子书文件。
    pub fn export_dump(&self) -> Result<serde_json::Value, String> {
        let books = self.list_books()?;
        let annotations = self.list_all_annotations()?;
        let sources = self.list_sources()?;
        Ok(serde_json::json!({
            "app": "VineReader",
            "version": 1,
            "exported_at": now_secs(),
            "books": books,
            "annotations": annotations,
            "sources": sources,
        }))
    }

    /// 合并导入一份备份快照：本地已存在的书 / 批注按主键跳过，不覆盖本地进度、
    /// 封面与批注；只补入本地缺失的记录。不改动任何源电子书文件。
    pub fn import_dump(&self, dump: &serde_json::Value) -> Result<ImportSummary, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut books_added = 0usize;
        let mut annotations_added = 0usize;

        // 先还原导入来源目录；本地已有同 id / 同路径的记录保留，不覆盖。
        if let Some(srcs) = dump.get("sources").and_then(|s| s.as_array()) {
            for s in srcs {
                let sid = s
                    .get("id")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let path = s
                    .get("path")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                if sid.is_empty() || path.is_empty() {
                    continue;
                }
                let kind = s
                    .get("kind")
                    .and_then(|x| x.as_str())
                    .unwrap_or("dir")
                    .to_string();
                let added_at = s
                    .get("addedAt")
                    .or_else(|| s.get("added_at"))
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
                let exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sources WHERE id = ?1 OR path = ?2",
                        [&sid, &path],
                        |row| row.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if exists == 0 {
                    conn.execute(
                        "INSERT INTO sources (id, path, kind, added_at) VALUES (?1, ?2, ?3, ?4)",
                        (&sid, &path, &kind, added_at),
                    )
                    .map(|_| ())
                    .map_err(|e| e.to_string())?;
                }
            }
        }

        if let Some(books) = dump.get("books").and_then(|b| b.as_array()) {
            for b in books {
                let id = b
                    .get("id")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                if id.is_empty() {
                    continue;
                }
                let exists: i64 = conn
                    .query_row("SELECT COUNT(*) FROM books WHERE id = ?1", [&id], |row| {
                        row.get(0)
                    })
                    .map_err(|e| e.to_string())?;
                if exists > 0 {
                    continue;
                }

                let field = |camel: &str, snake: &str| b.get(camel).or_else(|| b.get(snake));
                let title = field("title", "title")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let title = if title.trim().is_empty() {
                    id.clone()
                } else {
                    title
                };
                let author = field("author", "author")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let format = field("format", "format")
                    .and_then(|x| x.as_str())
                    .unwrap_or("txt")
                    .to_string();
                let cover_path = field("coverPath", "cover_path").and_then(|x| x.as_str());
                let file_path = field("filePath", "file_path")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let progress = field("progress", "progress")
                    .and_then(|x| x.as_f64())
                    .unwrap_or(0.0)
                    .clamp(0.0, 1.0);
                let added_at = field("addedAt", "added_at")
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
                let source_id = field("sourceId", "source_id")
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                let meta_json = field("embeddedMeta", "embedded_meta")
                    .filter(|m| !m.is_null())
                    .and_then(|m| serde_json::from_value::<EmbeddedMeta>(m.clone()).ok())
                    .and_then(|m| meta_to_json(&Some(m)));
                let reading_direction = field("readingDirection", "reading_direction")
                    .and_then(|x| x.as_str())
                    .map(crate::library::normalize_reading_direction)
                    .unwrap_or_else(crate::library::default_reading_direction);

                conn.execute(
                    r#"
                    INSERT INTO books (id, title, author, format, cover_path, file_path, progress, added_at, hash, source_id, meta_json, reading_direction)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11)
                    "#,
                    (
                        &id,
                        &title,
                        &author,
                        &format,
                        cover_path,
                        &file_path,
                        progress,
                        added_at,
                        source_id,
                        &meta_json,
                        &reading_direction,
                    ),
                )
                .map(|_| ())
                .map_err(|e| e.to_string())?;
                books_added += 1;
            }
        }

        if let Some(annos) = dump.get("annotations").and_then(|a| a.as_array()) {
            for a in annos {
                let mut id = a
                    .get("id")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                if id.is_empty() {
                    id = new_id();
                }
                let exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM annotations WHERE id = ?1",
                        [&id],
                        |row| row.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if exists > 0 {
                    continue;
                }

                let book_id = a
                    .get("bookId")
                    .or_else(|| a.get("book_id"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let kind = a
                    .get("kind")
                    .and_then(|x| x.as_str())
                    .unwrap_or("note")
                    .to_string();
                let anchor = a
                    .get("anchor")
                    .and_then(|x| x.as_str())
                    .unwrap_or("{}")
                    .to_string();
                let excerpt = a
                    .get("excerpt")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let note = a
                    .get("note")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let created_at = a
                    .get("createdAt")
                    .or_else(|| a.get("created_at"))
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
                let updated_at = a
                    .get("updatedAt")
                    .or_else(|| a.get("updated_at"))
                    .and_then(|x| x.as_i64())
                    .unwrap_or(created_at);

                conn.execute(
                    r#"
                    INSERT INTO annotations (id, book_id, kind, anchor, excerpt, note, created_at, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                    "#,
                    (
                        &id,
                        &book_id,
                        &kind,
                        &anchor,
                        &excerpt,
                        &note,
                        created_at,
                        updated_at,
                    ),
                )
                .map(|_| ())
                .map_err(|e| e.to_string())?;
                annotations_added += 1;
            }
        }

        Ok(ImportSummary {
            books_added,
            annotations_added,
        })
    }
}
