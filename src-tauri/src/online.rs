//! 在线导入：搜索免费公版书源（Project Gutenberg / Gutendex）并按直链下载电子书。
//!
//! 边界：
//! - 只处理用户主动发起的搜索与下载，不后台批量抓取；
//! - 下载文件保存到用户下载目录下的 `VineReader/`，入库逻辑与本地文件一致；
//! - 不支持需要登录 / 验证码的网盘分享页（返回 HTML 时明确提示改用直链或客户端下载后导入）；
//! - 限制协议、主机与文件大小，避免访问本机地址或被超大文件拖垮。

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use ureq::ResponseExt;

const USER_AGENT: &str = "VineReader/0.1 (local ebook reader; contact: VineTurtleStudio)";
const API_TIMEOUT: Duration = Duration::from_secs(15);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const BODY_TIMEOUT: Duration = Duration::from_secs(1200);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(1200);
const MAX_BOOK_BYTES: u64 = 300 * 1024 * 1024;

/// 可下载并入库的电子书扩展名（不含 RAR 等不支持的格式）。
const ALLOWED_EXTS: &[&str] = &[
    "epub", "mobi", "azw3", "azw", "prc", "pdb", "fb2", "fbz", "txt", "pdf", "cbz", "cbt", "cb7",
];

/// 在线书目搜索返回的一本候选书。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineBook {
    pub id: u64,
    pub title: String,
    pub author: String,
    pub cover_url: Option<String>,
    pub language: String,
    pub formats: Vec<OnlineFormat>,
}

/// 候选书的一个可下载格式。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineFormat {
    pub format: String,
    pub url: String,
}

/// 下载进度事件；`total` 为 0 表示服务端未给出文件大小。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub task_id: String,
    pub downloaded: u64,
    pub total: u64,
}

fn encode_query(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let b = *byte;
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn map_ureq_error(e: ureq::Error) -> String {
    match e {
        ureq::Error::StatusCode(code) => format!("服务器返回错误（HTTP {code}）"),
        ureq::Error::Timeout(_) => "请求超时，请检查网络或稍后重试".to_string(),
        ureq::Error::HostNotFound => "找不到服务器，请检查链接或网络".to_string(),
        ureq::Error::TooManyRedirects => "链接重定向次数过多".to_string(),
        _ => format!("网络请求失败：{e}"),
    }
}

/// 把 Gutendex 的作者名 `Austen, Jane` 转成常见的 `Jane Austen`。
fn tidy_author(raw: &str) -> String {
    let name = raw.trim();
    if let Some((last, first)) = name.split_once(',') {
        let (last, first) = (last.trim(), first.trim());
        if !first.is_empty() && !last.is_empty() {
            return format!("{first} {last}");
        }
    }
    name.to_string()
}

fn language_label(code: &str) -> String {
    match code {
        "zh" => "中文".to_string(),
        "en" => "英文".to_string(),
        "ja" => "日文".to_string(),
        "fr" => "法文".to_string(),
        "de" => "德文".to_string(),
        "" => String::new(),
        other => other.to_string(),
    }
}

/// 从 Gutendex 单条结果中提取可下载格式（EPUB / MOBI / PDF / TXT 各保留一个链接）。
fn parse_formats(formats: &Value) -> Vec<OnlineFormat> {
    let Some(map) = formats.as_object() else {
        return Vec::new();
    };
    let mut epub = None;
    let mut mobi = None;
    let mut pdf = None;
    let mut txt = None;
    for (mime, value) in map {
        let Some(url) = value.as_str() else { continue };
        if url.is_empty() {
            continue;
        }
        let url = url.replacen("http://", "https://", 1);
        let mime = mime.to_lowercase();
        if mime == "application/epub+zip" && epub.is_none() {
            epub = Some(url);
        } else if mime.contains("mobipocket") && mobi.is_none() {
            mobi = Some(url);
        } else if mime == "application/pdf" && pdf.is_none() {
            pdf = Some(url);
        } else if mime.starts_with("text/plain") && txt.is_none() {
            txt = Some(url);
        }
    }
    let mut out = Vec::new();
    for (format, url) in [("epub", epub), ("mobi", mobi), ("pdf", pdf), ("txt", txt)] {
        if let Some(url) = url {
            out.push(OnlineFormat {
                format: format.to_string(),
                url,
            });
        }
    }
    out
}

/// 搜索 Project Gutenberg 公版书目（Gutendex 开放 API）。
pub fn search_gutenberg(query: &str) -> Result<Vec<OnlineBook>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("请输入书名或作者".to_string());
    }
    let url = format!("https://gutendex.com/books/?search={}", encode_query(query));
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(API_TIMEOUT))
        .build();
    let agent = ureq::Agent::new_with_config(config);
    let mut resp = agent
        .get(&url)
        .header("User-Agent", USER_AGENT)
        .call()
        .map_err(map_ureq_error)?;
    let value = resp
        .body_mut()
        .with_config()
        .limit(2_000_000)
        .read_json::<Value>()
        .map_err(|e| format!("搜索结果解析失败：{e}"))?;
    let mut books = Vec::new();
    let Some(results) = value.get("results").and_then(|v| v.as_array()) else {
        return Ok(books);
    };
    for item in results {
        let formats = parse_formats(item.get("formats").unwrap_or(&Value::Null));
        if formats.is_empty() {
            continue;
        }
        let id = item.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("未命名")
            .trim()
            .to_string();
        let author = item
            .get("authors")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a.get("name").and_then(|n| n.as_str()))
                    .map(tidy_author)
                    .collect::<Vec<_>>()
                    .join("、")
            })
            .unwrap_or_default();
        let cover_url = item
            .get("formats")
            .and_then(|f| f.get("image/jpeg"))
            .and_then(|v| v.as_str())
            .map(|s| s.replacen("http://", "https://", 1));
        let language = item
            .get("languages")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_str())
            .map(language_label)
            .unwrap_or_default();
        books.push(OnlineBook {
            id,
            title,
            author,
            cover_url,
            language,
            formats,
        });
        if books.len() >= 24 {
            break;
        }
    }
    Ok(books)
}

/// 校验主机；`allow_private` 为真时用于用户显式填写的 WebDAV / 局域网网盘地址。
fn validate_host_opt(host: &str, allow_private: bool) -> Result<(), String> {
    let h = host.trim_matches(|c| c == '[' || c == ']').to_lowercase();
    if h.is_empty() {
        return Err("链接格式不正确".to_string());
    }
    if allow_private {
        return Ok(());
    }
    if h == "localhost" || h.ends_with(".local") || h.ends_with(".localhost") {
        return Err("不支持该链接地址".to_string());
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        let blocked = match ip {
            std::net::IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_broadcast()
            }
            std::net::IpAddr::V6(v6) => {
                let seg = v6.segments();
                v6.is_loopback()
                    || v6.is_unspecified()
                    || (seg[0] & 0xfe00) == 0xfc00
                    || (seg[0] & 0xffc0) == 0xfe80
            }
        };
        if blocked {
            return Err("不支持该链接地址".to_string());
        }
    }
    Ok(())
}

/// 只允许 http/https 并校验主机；`allow_private` 供 WebDAV 使用。
fn normalize_http_url(raw: &str, allow_private: bool) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入链接地址".to_string());
    }
    let uri: ureq::http::Uri = trimmed.parse().map_err(|_| "链接格式不正确".to_string())?;
    let scheme = uri.scheme_str().unwrap_or("").to_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err("只支持 http 或 https 链接".to_string());
    }
    let host = uri.host().unwrap_or("");
    validate_host_opt(host, allow_private)?;
    Ok(trimmed.to_string())
}

/// 校验并规范化用户输入的链接：只允许 http/https，拦截本机与内网地址；
/// 常见的 Google Drive / Dropbox / OneDrive 分享链接转成直接下载地址。
fn normalize_url(raw: &str) -> Result<String, String> {
    let trimmed = normalize_http_url(raw, false)?;
    let uri: ureq::http::Uri = trimmed.parse().map_err(|_| "链接格式不正确".to_string())?;
    let host = uri.host().unwrap_or("").to_lowercase();
    let path = uri.path();
    // Google Drive 分享链接：/file/d/<id>/view → uc?export=download&id=<id>
    if host == "drive.google.com" {
        if let Some(rest) = path.strip_prefix("/file/d/") {
            let id = rest.split('/').next().unwrap_or("");
            if !id.is_empty() {
                return Ok(format!(
                    "https://drive.google.com/uc?export=download&id={id}"
                ));
            }
        }
    }
    // Dropbox 分享页：dl=0 → dl=1；缺省时追加 dl=1。
    if host == "www.dropbox.com" || host == "dropbox.com" {
        if let Some(idx) = trimmed.find("dl=0") {
            return Ok(format!("{}dl=1{}", &trimmed[..idx], &trimmed[idx + 4..]));
        }
        if !trimmed.contains("dl=1") {
            let sep = if trimmed.contains('?') { '&' } else { '?' };
            return Ok(format!("{trimmed}{sep}dl=1"));
        }
    }
    // OneDrive 分享链接：追加 download=1，公开分享通常可直接下载。
    if host == "1drv.ms" || host.ends_with("onedrive.live.com") || host.ends_with("sharepoint.com")
    {
        if !trimmed.contains("download=1") {
            let sep = if trimmed.contains('?') { '&' } else { '?' };
            return Ok(format!("{trimmed}{sep}download=1"));
        }
    }
    Ok(trimmed.to_string())
}

fn filename_from_disposition(raw: &str) -> Option<String> {
    // 优先取 RFC 5987 的 filename*=UTF-8''...
    for part in raw.split(';') {
        let part = part.trim();
        if let Some(v) = part.strip_prefix("filename*=") {
            let v = v.trim();
            let decoded = match v.split_once("''") {
                Some((_charset, rest)) => percent_decode(rest),
                None => percent_decode(v),
            };
            return Some(decoded);
        }
    }
    for part in raw.split(';') {
        let part = part.trim();
        if let Some(v) = part.strip_prefix("filename=") {
            let v = v.trim().trim_matches('"');
            return Some(percent_decode(v));
        }
    }
    None
}

fn ext_from_name(name: &str) -> Option<String> {
    let ext = Path::new(name).extension()?.to_str()?.to_lowercase();
    if ALLOWED_EXTS.contains(&ext.as_str()) {
        Some(ext)
    } else {
        None
    }
}

fn ext_from_mime(mime: &str) -> Option<&'static str> {
    let mime = mime.split(';').next().unwrap_or(mime).trim().to_lowercase();
    match mime.as_str() {
        "application/epub+zip" => Some("epub"),
        "application/pdf" => Some("pdf"),
        "application/x-mobipocket-ebook" => Some("mobi"),
        "text/plain" => Some("txt"),
        "application/x-fictionbook+xml" | "application/fb2+xml" => Some("fb2"),
        "application/vnd.comicbook+zip" | "application/x-cbz" => Some("cbz"),
        _ => None,
    }
}

fn sanitize_stem(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        let bad =
            ch.is_control() || matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|');
        out.push(if bad { '_' } else { ch });
        if out.chars().count() >= 80 {
            break;
        }
    }
    let stem = out.trim().trim_matches('.').trim();
    if stem.is_empty() {
        return "在线书籍".to_string();
    }
    let lower = stem.to_lowercase();
    let reserved = [
        "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
        "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    ];
    if reserved.contains(&lower.as_str()) {
        format!("_{stem}")
    } else {
        stem.to_string()
    }
}

/// 目标目录中挑一个不重名的文件名：`书名.epub`、`书名 (2).epub` …
fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..=999 {
        let candidate = dir.join(format!("{stem} ({n}).{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem} ({}).{ext}", std::process::id()))
}

/// 按直链下载电子书到 `dest_dir`，流式写盘并节流上报进度；返回落盘路径。
pub fn download_to_file(
    raw_url: &str,
    suggested_name: Option<&str>,
    dest_dir: &Path,
    task_id: &str,
    app: &AppHandle,
) -> Result<PathBuf, String> {
    download_to_file_ex(raw_url, suggested_name, dest_dir, task_id, app, None, false)
}

/// 带可选 Authorization 与局域网许可的下载实现（供 WebDAV 复用）。
pub fn download_to_file_ex(
    raw_url: &str,
    suggested_name: Option<&str>,
    dest_dir: &Path,
    task_id: &str,
    app: &AppHandle,
    auth_header: Option<&str>,
    allow_private: bool,
) -> Result<PathBuf, String> {
    let url = if allow_private {
        normalize_http_url(raw_url, true)?
    } else {
        normalize_url(raw_url)?
    };
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_recv_body(Some(BODY_TIMEOUT))
        .timeout_global(Some(DOWNLOAD_TIMEOUT))
        .build();
    let agent = ureq::Agent::new_with_config(config);
    let mut req = agent
        .get(&url)
        .header("User-Agent", USER_AGENT)
        .header("Accept", "*/*");
    if let Some(auth) = auth_header {
        req = req.header("Authorization", auth);
    }
    let mut resp = req.call().map_err(map_ureq_error)?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        if code == 401 || code == 403 {
            return Err(format!(
                "服务器拒绝访问（HTTP {code}），请检查账号、密码或分享权限"
            ));
        }
        return Err(format!("下载失败（HTTP {code}）"));
    }
    // 重定向后的最终地址再校验一次主机，避免跳转到本机 / 内网。
    if let Some(host) = resp.get_uri().host() {
        validate_host_opt(host, allow_private)?;
    }

    let mime = resp.body().mime_type().unwrap_or("").to_lowercase();
    if mime.starts_with("text/html") || mime.starts_with("application/xhtml") {
        return Err("链接指向的是网页而不是电子书文件。请使用文件的直接下载链接；网盘分享页需先在网盘客户端下载，再用「导入文件夹」导入。".to_string());
    }
    let disposition = resp
        .headers()
        .get("content-disposition")
        .and_then(|v| v.to_str().ok())
        .map(filename_from_disposition)
        .flatten();
    let url_name = {
        let path = resp.get_uri().path();
        let last = path.rsplit('/').next().unwrap_or("");
        percent_decode(last)
    };

    // 文件名优先级：前端给出的书名 > Content-Disposition > URL 末段
    let mut ext: Option<String> = None;
    let mut stem_raw: Option<String> = None;
    for candidate in [
        suggested_name.unwrap_or(""),
        disposition.as_deref().unwrap_or(""),
        &url_name,
    ] {
        if candidate.trim().is_empty() {
            continue;
        }
        if ext.is_none() {
            if let Some(found) = ext_from_name(candidate) {
                ext = Some(found);
                let name = candidate
                    .rsplit(&['/', '\\'][..])
                    .next()
                    .unwrap_or(candidate);
                let stem = Path::new(name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("在线书籍");
                stem_raw = Some(stem.to_string());
                break;
            }
        }
    }
    if ext.is_none() {
        if let Some(found) = ext_from_mime(&mime) {
            ext = Some(found.to_string());
        }
    }
    let Some(ext) = ext else {
        return Err(
            "无法识别文件格式，请确认链接指向 EPUB / PDF / TXT / MOBI / CBZ 等电子书文件"
                .to_string(),
        );
    };
    let stem = sanitize_stem(stem_raw.as_deref().unwrap_or("在线书籍"));

    let total: u64 = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    if total > MAX_BOOK_BYTES {
        return Err("文件超过 300MB，无法导入".to_string());
    }

    std::fs::create_dir_all(dest_dir).map_err(|e| format!("无法创建下载目录：{e}"))?;
    let final_path = unique_path(dest_dir, &stem, &ext);
    let part_path = final_path.with_extension(format!("{ext}.part"));
    let mut file = File::create(&part_path).map_err(|e| format!("无法写入下载文件：{e}"))?;

    let mut reader = resp.body_mut().as_reader();
    let mut buf = [0u8; 64 * 1024];
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let _ = app.emit(
        "online-import-progress",
        DownloadProgress {
            task_id: task_id.to_string(),
            downloaded: 0,
            total,
        },
    );
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => {
                let _ = std::fs::remove_file(&part_path);
                return Err(format!("下载中断：{e}"));
            }
        };
        downloaded += n as u64;
        if downloaded > MAX_BOOK_BYTES {
            let _ = std::fs::remove_file(&part_path);
            return Err("文件超过 300MB，无法导入".to_string());
        }
        if let Err(e) = file.write_all(&buf[..n]) {
            let _ = std::fs::remove_file(&part_path);
            return Err(format!("写入下载文件失败：{e}"));
        }
        if last_emit.elapsed() >= Duration::from_millis(180) {
            last_emit = Instant::now();
            let _ = app.emit(
                "online-import-progress",
                DownloadProgress {
                    task_id: task_id.to_string(),
                    downloaded,
                    total,
                },
            );
        }
    }
    drop(file);
    if downloaded == 0 {
        let _ = std::fs::remove_file(&part_path);
        return Err("下载的文件为空".to_string());
    }
    if let Err(e) = std::fs::rename(&part_path, &final_path) {
        let _ = std::fs::remove_file(&part_path);
        return Err(format!("保存下载文件失败：{e}"));
    }
    let _ = app.emit(
        "online-import-progress",
        DownloadProgress {
            task_id: task_id.to_string(),
            downloaded,
            total,
        },
    );
    Ok(final_path)
}

// ---------------------------------------------------------------------------
// WebDAV 网盘浏览（坚果云 / Nextcloud / 群晖 / Alist 等）
// ---------------------------------------------------------------------------

/// WebDAV 目录中的一项（文件或子目录）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WebDavEntry {
    pub name: String,
    pub url: String,
    pub is_dir: bool,
    pub size: u64,
    /// 可导入的电子书格式；非电子书文件为 None。
    pub format: Option<String>,
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn dav_auth_header(username: &str, password: &str) -> Option<String> {
    if username.is_empty() && password.is_empty() {
        return None;
    }
    Some(format!(
        "Basic {}",
        base64_encode(format!("{username}:{password}").as_bytes())
    ))
}

fn decode_xml_entities(raw: &str) -> String {
    raw.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn local_tag_name(tag: &str) -> String {
    let name = tag.split_whitespace().next().unwrap_or("");
    name.rsplit(':').next().unwrap_or(name).to_lowercase()
}

/// 解析 WebDAV PROPFIND 的 multistatus XML，提取每个 response 的 href / 名称 / 大小 / 是否目录。
fn parse_multistatus(xml: &str, base_url: &str) -> Vec<WebDavEntry> {
    let uri: ureq::http::Uri = match base_url.parse() {
        Ok(u) => u,
        Err(_) => return Vec::new(),
    };
    let origin = match (uri.scheme_str(), uri.authority()) {
        (Some(scheme), Some(auth)) => format!("{scheme}://{auth}"),
        _ => String::new(),
    };
    let mut out: Vec<WebDavEntry> = Vec::new();
    let mut in_response = false;
    let mut href = String::new();
    let mut displayname = String::new();
    let mut length = 0u64;
    let mut is_dir = false;
    let mut current_tag: Option<String> = None;
    let mut text = String::new();

    let mut i = 0usize;
    let bytes = xml.as_bytes();
    while i < bytes.len() {
        let Some(rel) = xml[i..].find('<') else {
            break;
        };
        let lt = i + rel;
        // 结束标签前的文本属于上一个打开的元素。
        if let Some(tag) = current_tag.clone() {
            let chunk = xml[i..lt].trim();
            if !chunk.is_empty() {
                match tag.as_str() {
                    "href" => href.push_str(&decode_xml_entities(chunk)),
                    "displayname" => displayname.push_str(&decode_xml_entities(chunk)),
                    "getcontentlength" => length = chunk.parse::<u64>().unwrap_or(0),
                    _ => {}
                }
            }
        }
        let Some(gt_rel) = xml[lt..].find('>') else {
            break;
        };
        let gt = lt + gt_rel;
        let raw_tag = xml[lt + 1..gt].trim();
        if raw_tag.starts_with('?') || raw_tag.starts_with('!') {
            i = gt + 1;
            continue;
        }
        if let Some(close) = raw_tag.strip_prefix('/') {
            let name = local_tag_name(close);
            if name == "response" {
                if in_response && !href.trim().is_empty() {
                    let raw_href = href.trim().to_string();
                    let joined =
                        if raw_href.starts_with("http://") || raw_href.starts_with("https://") {
                            raw_href.clone()
                        } else if raw_href.starts_with('/') {
                            format!("{origin}{raw_href}")
                        } else {
                            format!(
                                "{}{}",
                                base_url.trim_end_matches('/'),
                                format!("/{raw_href}")
                            )
                        };
                    let is_self = trimmed_eq_url(&joined, base_url);
                    if !is_self {
                        let decoded_href = percent_decode(&raw_href);
                        let fallback = decoded_href
                            .trim_end_matches('/')
                            .rsplit('/')
                            .next()
                            .unwrap_or("")
                            .to_string();
                        let name = if displayname.trim().is_empty() {
                            fallback
                        } else {
                            displayname.trim().to_string()
                        };
                        let format = if is_dir { None } else { ext_from_name(&name) };
                        // 电子书条目才保留展示；图片、说明等杂项照常列出但前端只对可导入项给操作。
                        let entry = WebDavEntry {
                            name: if name.is_empty() {
                                "未命名".to_string()
                            } else {
                                name
                            },
                            url: joined,
                            is_dir,
                            size: length,
                            format,
                        };
                        if entry.is_dir || entry.format.is_some() {
                            out.push(entry);
                        }
                    }
                }
                in_response = false;
                href.clear();
                displayname.clear();
                length = 0;
                is_dir = false;
            } else if name == "collection" {
                is_dir = true;
            }
            current_tag = None;
            text.clear();
        } else {
            let self_closing = raw_tag.ends_with('/');
            let name = local_tag_name(raw_tag.trim_end_matches('/'));
            if name == "response" {
                in_response = true;
                href.clear();
                displayname.clear();
                length = 0;
                is_dir = false;
            } else if name == "collection" && in_response {
                is_dir = true;
            }
            if self_closing {
                current_tag = None;
            } else {
                current_tag = Some(name);
            }
            text.clear();
        }
        i = gt + 1;
    }

    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

fn trimmed_eq_url(a: &str, b: &str) -> bool {
    let norm = |s: &str| percent_decode(s).trim_end_matches('/').to_lowercase();
    norm(a) == norm(b)
}

/// 规范化 WebDAV 服务器地址：只允许 http/https（局域网地址可用），自动补尾部斜杠。
fn normalize_dav_server(server: &str) -> Result<String, String> {
    let s = server.trim();
    if s.is_empty() {
        return Err("请输入 WebDAV 地址".to_string());
    }
    let url = normalize_http_url(s, true)?;
    Ok(if url.ends_with('/') {
        url
    } else {
        format!("{url}/")
    })
}

/// 列出 WebDAV 某个目录下的子目录与电子书文件。
/// `current_url` 为空时从服务器地址开始；传入条目 url 即可逐层进入子目录。
pub fn webdav_list(
    server: &str,
    username: &str,
    password: &str,
    current_url: Option<&str>,
) -> Result<Vec<WebDavEntry>, String> {
    let base = match current_url.filter(|u| !u.trim().is_empty()) {
        Some(u) => normalize_http_url(u, true)?,
        None => normalize_dav_server(server)?,
    };
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_recv_body(Some(BODY_TIMEOUT))
        .timeout_global(Some(Duration::from_secs(60)))
        // PROPFIND 属于 WebDAV 扩展方法，需显式放开 ureq 的标准方法限制。
        .allow_non_standard_methods(true)
        .build();
    let agent = ureq::Agent::new_with_config(config);
    let auth = dav_auth_header(username.trim(), password);
    let body = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>"#;
    let mut builder = ureq::http::Request::builder()
        .method("PROPFIND")
        .uri(&base)
        .header("User-Agent", USER_AGENT)
        .header("Depth", "1")
        .header("Content-Type", "application/xml; charset=utf-8");
    if let Some(a) = auth.as_deref() {
        builder = builder.header("Authorization", a);
    }
    let req = builder
        .body(body)
        .map_err(|e| format!("构造 WebDAV 请求失败：{e}"))?;
    let mut resp = agent.run(req).map_err(|e| match e {
        ureq::Error::StatusCode(code) => {
            if code == 401 {
                "登录被拒绝（HTTP 401），请检查账号和密码；坚果云等需要使用应用密码".to_string()
            } else if code == 404 {
                "WebDAV 地址或目录不存在（HTTP 404）".to_string()
            } else {
                format!("WebDAV 请求失败（HTTP {code}）")
            }
        }
        other => map_ureq_error(other),
    })?;
    if resp.status().as_u16() != 207 && !resp.status().is_success() {
        return Err(format!(
            "WebDAV 返回异常状态（HTTP {}）",
            resp.status().as_u16()
        ));
    }
    let xml = resp
        .body_mut()
        .with_config()
        .limit(8 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| format!("读取 WebDAV 目录失败：{e}"))?;
    Ok(parse_multistatus(&xml, &base))
}

/// 为 WebDAV 文件下载构造 Authorization 头（供 lib.rs 调用）。
pub fn dav_auth(username: &str, password: &str) -> Option<String> {
    dav_auth_header(username.trim(), password)
}
