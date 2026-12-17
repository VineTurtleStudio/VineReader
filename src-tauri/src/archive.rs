//! 压缩包（CBZ / 加密 CBZ / CBT / CB7）按需解压读取。
//!
//! 图片条目按需在内存中读取交付前端，不把整本解压落地到用户书库目录。
//! 口令只在当前会话内存使用，不写明文数据库。商业 / 私有 DRM 不触碰；
//! RAR 容器受受限许可约束，一期不接入，仅返回暂不支持。

use std::fs::File;
use std::io::Read;
use std::path::Path;

use tar::Archive as TarArchive;
use sevenz_rust2::{ArchiveReader, Error as SevenZError, Password};
use zip::ZipArchive;

use crate::library::{is_image_ext, natural_cmp};

/// 需要口令：包内含加密条目但未提供口令。
pub const ERR_NEEDS_PASSWORD: &str = "NEEDS_PASSWORD";
/// 口令错误：解密校验失败。
pub const ERR_WRONG_PASSWORD: &str = "WRONG_PASSWORD";
/// 容器类型不支持（一期为 RAR）。
pub const ERR_UNSUPPORTED: &str = "UNSUPPORTED_CONTAINER";

/// 单个图片条目解压后的字节上限：避免畸形包内超大条目占满内存。
const ENTRY_MAX_BYTES: usize = 20 * 1024 * 1024;

/// 校验解压条目大小，超限按失败处理。
fn check_entry_size(buf: &[u8]) -> Result<(), String> {
    if buf.len() > ENTRY_MAX_BYTES {
        Err("压缩包条目过大，已跳过".to_string())
    } else {
        Ok(())
    }
}

/// 容器分发类型。
enum Container {
    /// ZIP / CBZ：传统 ZipCrypto 与 AES。
    Zip,
    /// TAR / CBT：传统归档，一期无口令。
    Tar,
    /// 7z / CB7：纯 Rust 解码（LZMA2 / AES）。
    SevenZ,
    /// RAR / CBR：受限许可，一期不接入。
    Rar,
}

fn container_of(path: &Path) -> Container {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_lowercase();
    match ext.as_str() {
        "cbz" | "zip" => Container::Zip,
        "cbt" | "tar" | "tgz" | "tar.gz" => Container::Tar,
        "cb7" | "7z" => Container::SevenZ,
        "cbr" | "rar" => Container::Rar,
        _ => Container::Zip,
    }
}

fn ext_of_name(name: &str) -> String {
    name.rsplit('.').next().unwrap_or_default().to_lowercase()
}

/// 列出压缩包内按自然排序的图片条目名。
///
/// 包内存在加密条目且未给口令时返回 `NEEDS_PASSWORD`；前端据此弹口令框后重试。
pub fn list_archive_images(path: &Path, password: Option<&str>) -> Result<Vec<String>, String> {
    match container_of(path) {
        Container::Zip => list_zip_images(path, password),
        Container::Tar => list_tar_images(path),
        Container::SevenZ => list_7z_images(path, password),
        Container::Rar => Err(ERR_UNSUPPORTED.to_string()),
    }
}

/// 读取压缩包内指定条目字节；加密条目凭口令解密，不解压落地。
pub fn read_archive_entry(
    path: &Path,
    name: &str,
    password: Option<&str>,
) -> Result<Vec<u8>, String> {
    match container_of(path) {
        Container::Zip => read_zip_entry(path, name, password),
        Container::Tar => read_tar_entry(path, name),
        Container::SevenZ => read_7z_entry(path, name, password),
        Container::Rar => Err(ERR_UNSUPPORTED.to_string()),
    }
}

// ---- ZIP / CBZ ----

fn list_zip_images(path: &Path, password: Option<&str>) -> Result<Vec<String>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;

    let mut names: Vec<String> = Vec::new();
    let mut has_encrypted = false;

    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        if entry.encrypted() {
            has_encrypted = true;
        }
        let name = entry.name().to_string();
        let ext = ext_of_name(&name);
        if is_image_ext(&ext) {
            names.push(name);
        }
    }

    if has_encrypted && password.is_none() {
        return Err(ERR_NEEDS_PASSWORD.to_string());
    }

    names.sort_by(|a, b| {
        natural_cmp(Path::new(a).file_name(), Path::new(b).file_name())
    });
    Ok(names)
}

fn read_zip_entry(path: &Path, name: &str, password: Option<&str>) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;

    let mut entry = match password {
        Some(p) => archive
            .by_name_decrypt(name, p.as_bytes())
            .map_err(|_| ERR_WRONG_PASSWORD.to_string())?,
        None => archive.by_name(name).map_err(|e| e.to_string())?,
    };

    let mut buf = Vec::new();
    entry.read_to_end(&mut buf).map_err(|e| {
        if password.is_some() {
            ERR_WRONG_PASSWORD.to_string()
        } else {
            e.to_string()
        }
    })?;
    check_entry_size(&buf)?;
    Ok(buf)
}

// ---- TAR / CBT ----

fn list_tar_images(path: &Path) -> Result<Vec<String>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = TarArchive::new(file);

    let mut names: Vec<String> = Vec::new();
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let entry_path = entry.path().map_err(|e| e.to_string())?;
        if entry_path.is_dir() {
            continue;
        }
        let name = entry_path.to_string_lossy().into_owned();
        let ext = ext_of_name(&name);
        if is_image_ext(&ext) {
            names.push(name);
        }
    }

    names.sort_by(|a, b| {
        natural_cmp(Path::new(a).file_name(), Path::new(b).file_name())
    });
    Ok(names)
}

fn read_tar_entry(path: &Path, name: &str) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = TarArchive::new(file);

    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let entry_path = entry.path().map_err(|e| e.to_string())?;
        if entry_path.to_string_lossy() == name {
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            check_entry_size(&buf)?;
            return Ok(buf);
        }
    }
    Err("压缩包内未找到该条目".to_string())
}

// ---- 7z / CB7 ----

/// 把 7z 解码错误映射为前端可识别的口令 / 不支持 / 条目缺失语义。
fn map_7z_err(e: SevenZError) -> String {
    match e {
        SevenZError::PasswordRequired => ERR_NEEDS_PASSWORD.to_string(),
        SevenZError::MaybeBadPassword(_) => ERR_WRONG_PASSWORD.to_string(),
        SevenZError::FileNotFound => "压缩包内未找到该条目".to_string(),
        SevenZError::UnsupportedCompressionMethod(m) => format!("7z 压缩法暂不支持：{m}"),
        SevenZError::Unsupported(m) => format!("7z 格式暂不支持：{m}"),
        other => other.to_string(),
    }
}

fn sevenz_password(password: Option<&str>) -> Password {
    password.map(Password::from).unwrap_or_else(Password::empty)
}

fn list_7z_images(path: &Path, password: Option<&str>) -> Result<Vec<String>, String> {
    let reader = ArchiveReader::open(path, sevenz_password(password)).map_err(map_7z_err)?;
    let mut names: Vec<String> = reader
        .archive()
        .files
        .iter()
        .filter(|e| !e.is_directory)
        .map(|e| e.name.clone())
        .filter(|n| is_image_ext(&ext_of_name(n)))
        .collect();

    names.sort_by(|a, b| {
        natural_cmp(Path::new(a).file_name(), Path::new(b).file_name())
    });
    Ok(names)
}

fn read_7z_entry(
    path: &Path,
    name: &str,
    password: Option<&str>,
) -> Result<Vec<u8>, String> {
    let mut reader = ArchiveReader::open(path, sevenz_password(password)).map_err(map_7z_err)?;
    let buf = reader.read_file(name).map_err(map_7z_err)?;
    check_entry_size(&buf)?;
    Ok(buf)
}

// ---- ComicInfo.xml 漫画元数据兜底 ----

/// ComicInfo.xml（漫画元数据标准）解析出的轻量字段；未提供的标签为 `None`。
/// `series` / `number` 暂只解析不落库，预留后续书架副标题展示。
#[derive(Debug, Clone, Default)]
#[allow(dead_code)]
pub struct ComicMeta {
    pub title: Option<String>,
    pub writer: Option<String>,
    pub series: Option<String>,
    pub number: Option<String>,
}

/// ComicInfo.xml 在包内的常见文件名（小写比对）。
const COMIC_INFO_NAME: &str = "comicinfo.xml";

/// 按目标文件名（大小写不敏感）在容器内查找条目字节；未找到返回 `None`。
fn read_named_entry(
    path: &Path,
    target: &str,
    password: Option<&str>,
) -> Result<Option<Vec<u8>>, String> {
    match container_of(path) {
        Container::Zip => {
            let file = File::open(path).map_err(|e| e.to_string())?;
            let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
                if entry.name().to_lowercase() == target {
                    let mut buf = Vec::new();
                    entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
                    return Ok(Some(buf));
                }
            }
            Ok(None)
        }
        Container::Tar => {
            let file = File::open(path).map_err(|e| e.to_string())?;
            let mut archive = TarArchive::new(file);
            for entry in archive.entries().map_err(|e| e.to_string())? {
                let mut entry = entry.map_err(|e| e.to_string())?;
                let entry_name = entry.path().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
                if entry_name.to_lowercase() == target {
                    let mut buf = Vec::new();
                    entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
                    return Ok(Some(buf));
                }
            }
            Ok(None)
        }
        Container::SevenZ => {
            let reader = ArchiveReader::open(path, sevenz_password(password)).map_err(map_7z_err)?;
            let found = reader
                .archive()
                .files
                .iter()
                .find(|e| !e.is_directory && e.name.to_lowercase() == target)
                .map(|e| e.name.clone());
            match found {
                Some(name) => {
                    let mut reader = ArchiveReader::open(path, sevenz_password(password)).map_err(map_7z_err)?;
                    let buf = reader.read_file(&name).map_err(map_7z_err)?;
                    Ok(Some(buf))
                }
                None => Ok(None),
            }
        }
        Container::Rar => Err(ERR_UNSUPPORTED.to_string()),
    }
}

/// 从 XML 文本中提取指定标签的文本内容；标签缺失 / 空内容返回 `None`。
/// 仅覆盖 ComicInfo 常用实体转义，不做完整 XML 解析，避免为单个清单引入重型依赖。
fn tag_text(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let lower = xml.to_ascii_lowercase();
    let oi = lower.find(&open.to_ascii_lowercase())?;
    let after = &lower[oi + open.len()..];
    let ci = after.find(&close.to_ascii_lowercase())?;
    let raw = &xml[oi + open.len()..oi + open.len() + ci];
    let text = raw
        .trim()
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'");
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// 读取并解析包内 ComicInfo.xml；无该清单时返回 `Ok(None)`。加密包未给口令时读取失败被忽略。
pub fn read_comic_info(path: &Path) -> Result<Option<ComicMeta>, String> {
    let Some(bytes) = read_named_entry(path, COMIC_INFO_NAME, None)? else {
        return Ok(None);
    };
    let text = String::from_utf8_lossy(&bytes);
    let meta = ComicMeta {
        title: tag_text(&text, "Title"),
        writer: tag_text(&text, "Writer"),
        series: tag_text(&text, "Series"),
        number: tag_text(&text, "Number"),
    };
    Ok(Some(meta))
}

// ---- EPUB 内嵌元数据 ----

/// EPUB 包内 OPF 提取出的轻量字段；缺失为 `None`，入库时回退文件名。
#[derive(Debug, Clone, Default)]
pub struct EpubMeta {
    pub title: Option<String>,
    pub creator: Option<String>,
}

/// OPF manifest 中单个条目（仅封面定位所需字段）。
#[derive(Debug, Clone, Default)]
struct ManifestItem {
    id: Option<String>,
    href: Option<String>,
    media_type: Option<String>,
    properties: Option<String>,
}

/// 从 `META-INF/container.xml` 提取 OPF 描述文件路径；容错属性为双引号。
fn opf_from_container(xml: &str) -> Option<String> {
    let marker = "full-path=\"";
    let idx = xml.to_ascii_lowercase().find(marker)? + marker.len();
    let end = xml[idx..].find('"')? + idx;
    let path = xml[idx..end].trim();
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

/// 从单个开标签文本中按属性名取双引号值。
fn attr_value(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let idx = tag.to_ascii_lowercase().find(&needle.to_ascii_lowercase())? + needle.len();
    let end = tag[idx..].find('"')? + idx;
    Some(tag[idx..end].trim().to_string())
}

/// 解析 OPF 内全部 `<item>` manifest 条目。
fn parse_manifest_items(opf: &str) -> Vec<ManifestItem> {
    let mut items = Vec::new();
    let lower = opf.to_ascii_lowercase();
    let mut search = 0;
    while let Some(rel) = lower[search..].find("<item") {
        let start = search + rel;
        let Some(end) = opf[start..].find('>') else {
            break;
        };
        let tag = &opf[start..start + end];
        let next = tag[5..6].chars().next().unwrap_or(' ');
        if next == ' ' || next == '/' {
            items.push(ManifestItem {
                id: attr_value(tag, "id"),
                href: attr_value(tag, "href"),
                media_type: attr_value(tag, "media-type"),
                properties: attr_value(tag, "properties"),
            });
        }
        search = start + end + 1;
    }
    items
}

/// 读取 `<meta name="cover" content="ID"/>` 中的封面条目 ID。
fn meta_cover_id(opf: &str) -> Option<String> {
    let lower = opf.to_ascii_lowercase();
    let mut search = 0;
    while let Some(rel) = lower[search..].find("<meta") {
        let start = search + rel;
        let Some(end) = opf[start..].find('>') else {
            break;
        };
        let tag = &opf[start..start + end];
        if attr_value(tag, "name").as_deref() == Some("cover") {
            return attr_value(tag, "content");
        }
        search = start + end + 1;
    }
    None
}

/// 按 foliate 同一定位优先级从 manifest 选出封面条目 href：
/// ① properties 含 `cover-image`；② meta cover 指向的 id；③ 图片类型且 href 含 cover。
fn pick_cover_href(items: &[ManifestItem], opf: &str) -> Option<String> {
    let is_image = |m: &Option<String>| {
        m.as_deref().map(|v| v.starts_with("image/")).unwrap_or(false)
    };
    if let Some(item) = items.iter().find(|i| {
        i.properties
            .as_ref()
            .map(|p| {
                p.split_whitespace()
                    .any(|w| w.eq_ignore_ascii_case("cover-image"))
            })
            .unwrap_or(false)
    }) {
        return item.href.clone();
    }
    if let Some(cid) = meta_cover_id(opf) {
        if let Some(item) = items.iter().find(|i| i.id.as_deref() == Some(cid.as_str())) {
            return item.href.clone();
        }
    }
    if let Some(item) = items.iter().find(|i| {
        is_image(&i.media_type)
            && i.href
                .as_ref()
                .map(|h| h.to_ascii_lowercase().contains("cover"))
                .unwrap_or(false)
    }) {
        return item.href.clone();
    }
    None
}

/// 打开 EPUB 并读取 OPF 文本；container.xml 缺失时兜底扫描任意 .opf。
fn read_opf_text(path: &Path) -> Result<Option<String>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;

    let mut opf_path: Option<String> = None;
    if let Ok(mut container) = archive.by_name("META-INF/container.xml") {
        let mut buf = String::new();
        container.read_to_string(&mut buf).map_err(|e| e.to_string())?;
        opf_path = opf_from_container(&buf);
    }
    if opf_path.is_none() {
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                if entry.name().to_lowercase().ends_with(".opf") {
                    opf_path = Some(entry.name().to_string());
                    break;
                }
            }
        }
    }

    let Some(opf) = opf_path else {
        return Ok(None);
    };
    let mut entry = archive.by_name(&opf).map_err(|e| e.to_string())?;
    let mut buf = String::new();
    entry.read_to_string(&mut buf).map_err(|e| e.to_string())?;
    Ok(Some(buf))
}

/// 读取 EPUB 内嵌书名 / 作者；无 OPF 或解析失败返回 `Ok(None)`。
/// 仅读元数据节点，不解压正文；不回写源文件。
pub fn read_epub_meta(path: &Path) -> Result<Option<EpubMeta>, String> {
    let Some(opf) = read_opf_text(path)? else {
        return Ok(None);
    };
    Ok(Some(EpubMeta {
        title: tag_text(&opf, "dc:title"),
        creator: tag_text(&opf, "dc:creator"),
    }))
}

/// 在压缩包内按 href 定位封面条目：先按原样包名匹配，再按 basename 兜底匹配。
fn resolve_entry(archive: &mut ZipArchive<File>, href: &str) -> Option<Vec<u8>> {
    if let Ok(mut entry) = archive.by_name(href) {
        let mut buf = Vec::new();
        return entry.read_to_end(&mut buf).ok().map(|_| buf);
    }
    let base = href.rsplit('/').next().unwrap_or(href);
    for i in 0..archive.len() {
        if let Ok(mut entry) = archive.by_index(i) {
            if entry.name().rsplit('/').next() == Some(base) {
                let mut buf = Vec::new();
                if entry.read_to_end(&mut buf).is_ok() {
                    return Some(buf);
                }
            }
        }
    }
    None
}

/// 读取 EPUB 内嵌封面图片字节及其扩展名；无封面或解析失败返回 `Ok(None)`。
/// 仅读封面资源，不解压正文；不回写源文件。
pub fn read_epub_cover(path: &Path) -> Result<Option<(Vec<u8>, String)>, String> {
    let Some(opf) = read_opf_text(path)? else {
        return Ok(None);
    };
    let items = parse_manifest_items(&opf);
    let Some(href) = pick_cover_href(&items, &opf) else {
        return Ok(None);
    };
    let ext = href.rsplit('.').next().unwrap_or("png").to_lowercase();

    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    let Some(bytes) = resolve_entry(&mut archive, &href) else {
        return Ok(None);
    };
    Ok(Some((bytes, ext)))
}
