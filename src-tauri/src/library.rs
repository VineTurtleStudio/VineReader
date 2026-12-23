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
    /// 最近一次打开 / 阅读时间（秒）；0 表示从未阅读。
    #[serde(default)]
    pub last_read_at: i64,
    /// 源文件 / 目录当前是否不存在（仅标注，不自动删除）。
    #[serde(default)]
    pub missing: bool,
    /// 所属导入来源 ID（sources 表）；旧记录为空串表示未归类。
    #[serde(default)]
    pub source_id: String,
    /// 从文件内部读出的出版信息（出版社、出版日期、简介等）；老库记录为 None。
    #[serde(default)]
    pub embedded_meta: Option<EmbeddedMeta>,
    /// 单本书翻页方向：auto（按书内信息自动）/ ltr（从左往右）/ rtl（从右往左）。
    #[serde(default = "default_reading_direction")]
    pub reading_direction: String,
}

/// 翻页方向默认值：自动。
pub fn default_reading_direction() -> String {
    "auto".to_string()
}

/// 规范化翻页方向取值；非法值回退 auto。
pub fn normalize_reading_direction(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ltr" => "ltr".to_string(),
        "rtl" => "rtl".to_string(),
        _ => "auto".to_string(),
    }
}

/// 电子书文件自带的出版元数据，入库或打开时提取，仅存本地库。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedMeta {
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub published: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub subjects: Vec<String>,
    #[serde(default)]
    pub series: Option<String>,
    #[serde(default)]
    pub series_index: Option<String>,
    #[serde(default)]
    pub identifier: Option<String>,
    #[serde(default)]
    pub rights: Option<String>,
}

impl EmbeddedMeta {
    pub fn is_empty(&self) -> bool {
        self.publisher.is_none()
            && self.language.is_none()
            && self.published.is_none()
            && self.description.is_none()
            && self.subjects.is_empty()
            && self.series.is_none()
            && self.series_index.is_none()
            && self.identifier.is_none()
            && self.rights.is_none()
    }

    /// 用新读到的字段补全 / 更新当前记录；空字段不覆盖已有值。
    pub fn merge_from(&mut self, other: &EmbeddedMeta) {
        let take = |dst: &mut Option<String>, src: &Option<String>| {
            if let Some(v) = src.as_ref().filter(|s| !s.trim().is_empty()) {
                *dst = Some(v.clone());
            }
        };
        take(&mut self.publisher, &other.publisher);
        take(&mut self.language, &other.language);
        take(&mut self.published, &other.published);
        take(&mut self.description, &other.description);
        take(&mut self.series, &other.series);
        take(&mut self.series_index, &other.series_index);
        take(&mut self.identifier, &other.identifier);
        take(&mut self.rights, &other.rights);
        if !other.subjects.is_empty() {
            self.subjects = other.subjects.clone();
        }
    }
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
    // `.fb2.zip` 是 FictionBook 常见封装，优先按 FBZ 处理，避免被当成漫画 CBZ。
    if path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_lowercase().ends_with(".fb2.zip"))
        .unwrap_or(false)
    {
        return Some("fb2");
    }
    let ext = path.extension()?.to_str()?.to_lowercase();
    match ext.as_str() {
        "epub" => Some("epub"),
        // mobi / prc / pdb 同属 Palm MOBI 容器别名；内核按 BOOKMOBI 魔数判定，非 MOBI 打开时兜底报错。
        "mobi" | "prc" | "pdb" => Some("mobi"),
        "azw3" | "azw" => Some("azw3"),
        "fb2" | "fbz" => Some("fb2"),
        "txt" => Some("txt"),
        "pdf" => Some("pdf"),
        // 文档 / 网页类：前端统一转换为安全 HTML 后排入文档阶段阅读。
        "md" | "markdown" | "mdown" | "mkd" => Some("markdown"),
        "html" | "htm" | "xhtml" | "xht" => Some("html"),
        "rtf" => Some("rtf"),
        "docx" => Some("docx"),
        "odt" => Some("odt"),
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
/// 扫描只读源文件，不修改、不回写任何条目。每个子目录只遍历一次（自底向上汇总），
/// 避免深层目录树上反复探测子树。
pub fn scan_directory(dir: &Path) -> Vec<BookEntry> {
    let result = scan_node(dir);
    if result.has_book {
        result.entries
    } else if result.has_image {
        vec![make_folder_entry(dir)]
    } else {
        Vec::new()
    }
}

struct ScanNode {
    has_book: bool,
    has_image: bool,
    /// 仅当子树含书时产出：直属书籍 + 含书子目录的结果 + 纯图片子目录（整体作为散图文件夹）。
    entries: Vec<BookEntry>,
}

fn scan_node(dir: &Path) -> ScanNode {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return ScanNode {
            has_book: false,
            has_image: false,
            entries: Vec::new(),
        };
    };

    let mut has_book = false;
    let mut has_image = false;
    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut book_files: Vec<(PathBuf, &'static str)> = Vec::new();

    for item in read_dir.flatten() {
        let path = item.path();
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        if path.is_dir() {
            if !is_hidden_dir(name) {
                subdirs.push(path);
            }
        } else if !is_ignore_file(name) {
            if let Some(format) = detect_format(&path) {
                has_book = true;
                book_files.push((path, format));
            } else if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                if is_image_ext(&ext.to_lowercase()) {
                    has_image = true;
                }
            }
        }
    }

    // 先递归处理子目录，拿到各自的 has_book / has_image 与已归集条目。
    let mut children: Vec<(PathBuf, ScanNode)> = Vec::with_capacity(subdirs.len());
    for sub in subdirs {
        let child = scan_node(&sub);
        has_book |= child.has_book;
        has_image |= child.has_image;
        children.push((sub, child));
    }

    let mut entries = Vec::new();
    if has_book {
        // 书所在目录继续深入：直属书籍全部收录；子目录按是否含书决定递归结果或整体作为散图文件夹。
        for (path, format) in book_files {
            entries.push(make_file_entry(&path, format));
        }
        for (sub, child) in children {
            if child.has_book {
                entries.extend(child.entries);
            } else if child.has_image {
                entries.push(make_folder_entry(&sub));
            }
        }
    }

    ScanNode {
        has_book,
        has_image,
        entries,
    }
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
        last_read_at: 0,
        missing: false,
        source_id: String::new(),
        embedded_meta: None,
        reading_direction: default_reading_direction(),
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
        last_read_at: 0,
        missing: false,
        source_id: String::new(),
        embedded_meta: None,
        reading_direction: default_reading_direction(),
    }
}

/// 取目录内按自然排序的首张图片，作为散图文件夹封面。
pub fn first_image(dir: &Path) -> Option<PathBuf> {
    let mut images: Vec<PathBuf> = Vec::new();
    collect_images(dir, &mut images);
    sort_images_by_relative_path(dir, &mut images);
    images.into_iter().next()
}

/// 收集目录内全部图片文件，按相对路径做自然排序后返回绝对路径列表。
/// 使用相对路径而非纯文件名排序，保证嵌套章节目录（如 ch1/001.jpg、ch2/001.jpg）顺序稳定。
pub fn list_directory_images(dir: &Path) -> Vec<String> {
    let mut images: Vec<PathBuf> = Vec::new();
    collect_images(dir, &mut images);
    sort_images_by_relative_path(dir, &mut images);
    images
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// 图片路径按相对于图集根目录的路径自然排序；分隔符统一为 `/`，避免平台差异。
pub fn sort_images_by_relative_path(root: &Path, images: &mut [PathBuf]) {
    let key = |p: &PathBuf| {
        p.strip_prefix(root)
            .unwrap_or(p)
            .to_string_lossy()
            .replace('\\', "/")
    };
    images.sort_by(|a, b| {
        let ka = key(a);
        let kb = key(b);
        natural_cmp(
            Some(std::ffi::OsStr::new(&ka)),
            Some(std::ffi::OsStr::new(&kb)),
        )
    });
}

fn collect_images(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    for item in read_dir.flatten() {
        let path = item.path();
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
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
                if !c.is_ascii_digit() {
                    break;
                }
                an.push(ai.next().unwrap());
            }
            while let Some(c) = bi.peek() {
                if !c.is_ascii_digit() {
                    break;
                }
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
