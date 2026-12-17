//! 书库扫描与条目类型（P0）。
//!
//! 当前做扩展名识别、条目归集与散图文件夹判定；不解析正文、不提取封面。
//! 内容解析、封面提取、元数据校对在阅读器与元数据阶段接入。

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
    /// 源文件 / 目录当前是否不存在（仅标注，不自动删除）。
    #[serde(default)]
    pub missing: bool,
    /// 所属导入来源 ID（sources 表）；旧记录为空串表示未归类。
    #[serde(default)]
    pub source_id: String,
}

/// 可作为散图文件夹收录的图片扩展名。
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"];

/// 扫描时忽略的系统垃圾文件名（小写比对）；隐藏目录以 `.` 开头一并跳过。
const IGNORE_FILES: &[&str] = &[".ds_store", "thumbs.db", "desktop.ini", ".directory"];

fn is_hidden_dir(name: &str) -> bool {
    name.starts_with('.')
}

fn is_ignore_file(name: &str) -> bool {
    IGNORE_FILES.contains(&name.to_lowercase().as_str())
}

/// 按扩展名判定一期可识别的电子书 / 压缩包格式。
pub fn detect_format(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    match ext.as_str() {
        "epub" => Some("epub"),
        // mobi / prc / pdb 同属 Palm MOBI 容器别名；内核按 BOOKMOBI 魔数判定，非 MOBI 打开时兜底报错。
        "mobi" | "prc" | "pdb" => Some("mobi"),
        "azw3" | "azw" => Some("azw3"),
        "fb2" | "fbz" => Some("fb2"),
        "txt" => Some("txt"),
        "pdf" => Some("pdf"),
        "cbz" | "zip" => Some("cbz"),
        "cbr" | "rar" => Some("cbr"),
        "cb7" | "7z" => Some("cb7"),
        "cbt" | "tar" | "tgz" => Some("cbt"),
        _ => None,
    }
}

pub fn is_image_ext(ext: &str) -> bool {
    IMAGE_EXTS.contains(&ext)
}

/// 递归扫描目录，归集受支持的电子书 / 压缩包文件与散图文件夹。
///
/// 扫描只读源文件，不修改、不回写任何条目。
pub fn scan_directory(dir: &Path) -> Vec<BookEntry> {
    let mut entries = Vec::new();
    walk(dir, &mut entries);
    entries
}

fn walk(dir: &Path, entries: &mut Vec<BookEntry>) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };

    let mut has_book = false;
    let mut has_image = false;
    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut files: Vec<PathBuf> = Vec::new();

    for item in read_dir.flatten() {
        let path = item.path();
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or_default();
        if path.is_dir() {
            if !is_hidden_dir(name) {
                subdirs.push(path);
            }
        } else if !is_ignore_file(name) {
            files.push(path);
        }
    }

    for path in &files {
        if detect_format(path).is_some() {
            has_book = true;
        } else if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
            if is_image_ext(&ext.to_lowercase()) {
                has_image = true;
            }
        }
    }

    // 目录内还可能嵌套书或图片；一次递归探测同时返回两类标志，避免 book 探测失败后再 image 探测重复遍历子树。
    for sub in &subdirs {
        let (b, i) = probe_subtree(sub);
        has_book |= b;
        has_image |= i;
    }

    if has_book {
        // 书所在目录继续深入，找全受支持文件。
        for path in files {
            if let Some(format) = detect_format(&path) {
                entries.push(make_file_entry(&path, format));
            }
        }
        for sub in subdirs {
            walk(&sub, entries);
        }
    } else if has_image {
        // 纯图片目录：整体作为一条散图文件夹，不再深入。
        entries.push(make_folder_entry(dir));
    }
}

/// 递归探测子树是否含受支持电子书 / 图片；单次遍历同时给出两类标志，供扫描归集判定。
fn probe_subtree(dir: &Path) -> (bool, bool) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return (false, false);
    };
    let mut has_book = false;
    let mut has_image = false;
    for item in read_dir.flatten() {
        let path = item.path();
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or_default();
        if path.is_dir() {
            if !is_hidden_dir(name) {
                let (b, i) = probe_subtree(&path);
                has_book |= b;
                has_image |= i;
            }
        } else if !is_ignore_file(name) {
            if detect_format(&path).is_some() {
                has_book = true;
            } else if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                if is_image_ext(&ext.to_lowercase()) {
                    has_image = true;
                }
            }
        }
    }
    (has_book, has_image)
}

pub fn make_file_entry(path: &Path, format: &str) -> BookEntry {
    let title = clean_title(
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名"),
    );
    let file_path = path.to_string_lossy().into_owned();
    BookEntry {
        id: file_path.clone(),
        title,
        author: String::new(),
        format: format.to_string(),
        cover_path: None,
        file_path,
        progress: 0.0,
        added_at: 0,
        missing: false,
        source_id: String::new(),
    }
}

/// 清洗书名：折叠连续空白、去除首尾空格；不剥括号 / 版本号，避免误伤书名本身。
fn clean_title(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn make_folder_entry(dir: &Path) -> BookEntry {
    let title = clean_title(
        dir.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名文件夹"),
    );
    let file_path = dir.to_string_lossy().into_owned();
    let cover_path = first_image(dir).map(|p| p.to_string_lossy().into_owned());
    BookEntry {
        id: file_path.clone(),
        title,
        author: String::new(),
        format: "folder".to_string(),
        cover_path,
        file_path,
        progress: 0.0,
        added_at: 0,
        missing: false,
        source_id: String::new(),
    }
}

/// 取目录内按自然排序的首张图片，作为散图文件夹封面。
pub fn first_image(dir: &Path) -> Option<PathBuf> {
    let mut images: Vec<PathBuf> = Vec::new();
    collect_images(dir, &mut images);
    images.sort_by(|a, b| natural_cmp(a.file_name(), b.file_name()));
    images.into_iter().next()
}

/// 递归收集目录内全部图片文件，按文件名做自然排序后返回路径列表。
/// 散图文件夹整体作为一条书库条目，正文渲染时通过本命令取图。
pub fn list_directory_images(dir: &Path) -> Vec<String> {
    let mut images: Vec<PathBuf> = Vec::new();
    collect_images(dir, &mut images);
    images.sort_by(|a, b| natural_cmp(a.file_name(), b.file_name()));
    images
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

fn collect_images(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    for item in read_dir.flatten() {
        let path = item.path();
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or_default();
        if path.is_dir() {
            // 与扫描归集一致：跳过点开头的隐藏目录，避免把缩略图目录收进图集。
            if !is_hidden_dir(name) {
                collect_images(&path, out);
            }
        } else if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
            if !is_ignore_file(name) && is_image_ext(&ext.to_lowercase()) {
                out.push(path);
            }
        }
    }
}

/// 文件名自然排序：数字段按数值比较，避免 `1, 10, 2` 这类页序错乱。
pub fn natural_cmp(a: Option<&std::ffi::OsStr>, b: Option<&std::ffi::OsStr>) -> std::cmp::Ordering {
    let a = a.and_then(|s| s.to_str()).unwrap_or("");
    let b = b.and_then(|s| s.to_str()).unwrap_or("");
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();
    loop {
        let ac = ai.peek();
        let bc = bi.peek();
        if ac.is_none() || bc.is_none() {
            return a.len().cmp(&b.len());
        }
        if ac.unwrap().is_ascii_digit() && bc.unwrap().is_ascii_digit() {
            let mut an = String::new();
            let mut bn = String::new();
            while let Some(c) = ai.peek() {
                if !c.is_ascii_digit() { break; }
                an.push(ai.next().unwrap());
            }
            while let Some(c) = bi.peek() {
                if !c.is_ascii_digit() { break; }
                bn.push(bi.next().unwrap());
            }
            let av: u128 = an.parse().unwrap_or(0);
            let bv: u128 = bn.parse().unwrap_or(0);
            let ord = av.cmp(&bv);
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
        } else {
            let ord = ac.cmp(&bc);
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
            ai.next();
            bi.next();
        }
    }
}

/// 路径规范化后用于白名单校验与去重；当前仅做字符串规整，后续补绝对路径归一。
pub fn normalize_path(raw: &str) -> PathBuf {
    PathBuf::from(raw)
}

/// 判断路径是否包含父目录穿越组件（`..`），用于拒绝越界访问。
pub fn path_traverses(raw: &str) -> bool {
    Path::new(raw)
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
}

/// 判断 `file` 是否位于 `dir` 目录之内（按路径组件比较，不跟随符号链接）。
pub fn within_dir(dir: &Path, file: &Path) -> bool {
    let d: Vec<_> = dir.components().collect();
    let f: Vec<_> = file.components().collect();
    f.len() > d.len() && f[..d.len()] == d[..]
}

/// 按字节上限截断字符串，返回不越过字符边界的切片；用于中文等 UTF-8 文本避免拦腰截断。
pub fn truncate_on_char_boundary(raw: &str, max_bytes: usize) -> &str {
    if raw.len() <= max_bytes {
        return raw;
    }
    let mut cut = max_bytes;
    while cut > 0 && !raw.is_char_boundary(cut) {
        cut -= 1;
    }
    &raw[..cut]
}

/// 原始 ID 的 32 位 FNV-1a 摘要（十六进制），用于封面缓存名去重，不参与安全校验。
fn short_hash(raw: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for b in raw.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{:08x}", h)
}

/// 把书 ID 规整为安全文件名片段：保留字母数字、`-`、`_`、`.`，其余替换为 `_`，超长按字符边界截断并追加哈希后缀。
/// 仅用于封面缓存命名，不参与路径拼接以外的用途；哈希后缀避免同目录多本书前缀相同时封面互相覆盖。
pub fn safe_file_name(raw: &str) -> String {
    let mut s: String = raw
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.len() > 64 {
        let cut = truncate_on_char_boundary(&s, 64).len();
        s.truncate(cut);
        s.push('_');
        s.push_str(&short_hash(raw));
    }
    if s.is_empty() {
        s = "cover".to_string();
    }
    s
}

/// 封面图片允许的扩展名白名单；与散图可读清单保持一致。
pub const COVER_EXTS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"];
