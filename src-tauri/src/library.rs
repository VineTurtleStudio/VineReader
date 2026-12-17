//! 书库扫描与条目类型（P0 骨架）。
//!
//! 当前只做扩展名识别与条目归集，不解析正文、不提取封面；
//! 内容解析、封面提取、元数据校对与 SQLite 持久化在后续阶段接入。

use std::path::{Path, PathBuf};

/// 书库条目，字段命名与前端 `BookMeta` 对齐（camelCase）。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookEntry {
    pub id: String,
    pub title: String,
    pub author: String,
    pub format: String,
    pub cover_path: Option<String>,
    pub file_path: String,
    pub progress: f64,
    pub added_at: i64,
}

/// 按扩展名判定一期可识别的格式；散图文件夹作为条目类型在内核接入后补充。
pub fn detect_format(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    match ext.as_str() {
        "epub" => Some("epub"),
        "mobi" => Some("mobi"),
        "azw3" | "azw" => Some("azw3"),
        "fb2" => Some("fb2"),
        "txt" => Some("txt"),
        "pdf" => Some("pdf"),
        "cbz" => Some("cbz"),
        "cbr" => Some("cbr"),
        "cb7" => Some("cb7"),
        "cbt" => Some("cbt"),
        _ => None,
    }
}

/// 递归扫描目录，归集受支持的电子书/压缩包文件。
///
/// 扫描只读源文件，不修改、不回写任何条目；文件移动/改名后的哈希重关联在持久化阶段实现。
pub fn scan_directory(dir: &Path) -> Vec<BookEntry> {
    let mut entries = Vec::new();
    walk(dir, &mut entries);
    entries
}

fn walk(dir: &Path, entries: &mut Vec<BookEntry>) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };

    for item in read_dir.flatten() {
        let path = item.path();
        if path.is_dir() {
            walk(&path, entries);
        } else if let Some(format) = detect_format(&path) {
            let title = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("未命名")
                .to_string();
            let file_path = path.to_string_lossy().into_owned();
            entries.push(BookEntry {
                id: file_path.clone(),
                title,
                author: String::new(),
                format: format.to_string(),
                cover_path: None,
                file_path,
                progress: 0.0,
                added_at: 0,
            });
        }
    }
}

/// 路径规范化后用于白名单校验与去重；当前仅做字符串规整，后续补绝对路径与越界检查。
pub fn normalize_path(raw: &str) -> PathBuf {
    PathBuf::from(raw)
}
