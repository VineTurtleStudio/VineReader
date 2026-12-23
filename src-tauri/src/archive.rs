//! 压缩包（CBZ / 加密 CBZ / CBT / CB7 / CBR）按需解压读取。
//!
//! 图片条目按需在内存中读取交付前端，不把整本解压落地到书库目录。
//! 口令只在当前会话内存使用，不写明文数据库。商业 / 私有 DRM 不触碰。
//! CBR（RAR）不内嵌受限许可解压库，改为调用系统已有的 7-Zip（含加密口令），
//! 缺失时回退 Windows / macOS 自带的支持 RAR 的 bsdtar，不增加安装包体积。

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

use sevenz_rust2::{ArchiveReader, Error as SevenZError, Password};
use tar::Archive as TarArchive;
use zip::ZipArchive;

use crate::library::{is_image_ext, natural_cmp, EmbeddedMeta};

/// 需要口令：包内含加密条目但未提供口令。
pub const ERR_NEEDS_PASSWORD: &str = "NEEDS_PASSWORD";
/// 口令错误：解密校验失败。
pub const ERR_WRONG_PASSWORD: &str = "WRONG_PASSWORD";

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
    /// RAR / CBR：调用系统 7-Zip（支持口令）或支持 RAR 的 bsdtar。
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

/// 压缩包内图片条目按完整相对路径自然排序；嵌套章节目录不会因同名文件而交错。
fn sort_entry_paths(names: &mut [String]) {
    names.sort_by(|a, b| {
        let na = a.replace('\\', "/");
        let nb = b.replace('\\', "/");
        natural_cmp(
            Some(std::ffi::OsStr::new(&na)),
            Some(std::ffi::OsStr::new(&nb)),
        )
    });
}

/// 列出压缩包内按自然排序的图片条目名。
///
/// 包内存在加密条目且未给口令时返回 `NEEDS_PASSWORD`；前端据此弹口令框后重试。
pub fn list_archive_images(path: &Path, password: Option<&str>) -> Result<Vec<String>, String> {
    match container_of(path) {
        Container::Zip => list_zip_images(path, password),
        Container::Tar => list_tar_images(path),
        Container::SevenZ => list_7z_images(path, password),
        Container::Rar => list_rar_images(path, password),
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
        Container::Rar => read_rar_entry(path, name, password),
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
        let na = a.replace('\\', "/");
        let nb = b.replace('\\', "/");
        natural_cmp(
            Some(std::ffi::OsStr::new(&na)),
            Some(std::ffi::OsStr::new(&nb)),
        )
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

    sort_entry_paths(&mut names);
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

    sort_entry_paths(&mut names);
    Ok(names)
}

fn read_7z_entry(path: &Path, name: &str, password: Option<&str>) -> Result<Vec<u8>, String> {
    let mut reader = ArchiveReader::open(path, sevenz_password(password)).map_err(map_7z_err)?;
    let buf = reader.read_file(name).map_err(map_7z_err)?;
    check_entry_size(&buf)?;
    Ok(buf)
}

// ---- ComicInfo.xml 漫画元数据兜底 ----

/// ComicInfo.xml（漫画元数据标准）解析出的轻量字段；未提供的标签为 `None`。
/// `series` / `number` 暂只解析不落库，预留后续书架副标题展示。
#[derive(Debug, Clone, Default)]
pub struct ComicMeta {
    pub title: Option<String>,
    pub writer: Option<String>,
    pub series: Option<String>,
    pub number: Option<String>,
    pub publisher: Option<String>,
    pub summary: Option<String>,
    pub genre: Option<String>,
    pub year: Option<String>,
    pub month: Option<String>,
    pub language: Option<String>,
    /// ComicInfo 阅读顺序标记：PageFlow / ReadingDirection。
    pub page_flow: Option<String>,
    /// ComicInfo Manga 标记：Yes / No / YesAndRightToLeft。
    pub manga: Option<String>,
}

impl ComicMeta {
    /// 根据 ComicInfo 标记判断阅读方向；未提供或无法识别时返回 None。
    pub fn direction(&self) -> Option<&'static str> {
        fn norm(raw: &Option<String>) -> Option<String> {
            raw.as_deref().map(|s| {
                s.chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .collect::<String>()
                    .to_ascii_lowercase()
            })
        }
        if let Some(flow) = norm(&self.page_flow) {
            if flow.contains("righttoleft") || flow == "rtl" {
                return Some("rtl");
            }
            if flow.contains("lefttoright") || flow == "ltr" {
                return Some("ltr");
            }
        }
        if let Some(manga) = norm(&self.manga) {
            // Manga=Yes 与 YesAndRightToLeft 均按日漫从右往左；No 明确为从左往右。
            if manga.starts_with("yes") {
                return Some("rtl");
            }
            if manga == "no" {
                return Some("ltr");
            }
        }
        None
    }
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
            let mut hit: Option<String> = None;
            for i in 0..archive.len() {
                let entry = archive.by_index(i).map_err(|e| e.to_string())?;
                if entry.name().to_lowercase() == target {
                    hit = Some(entry.name().to_string());
                    break;
                }
            }
            let Some(entry_name) = hit else {
                return Ok(None);
            };
            let mut entry = match password {
                Some(p) => archive
                    .by_name_decrypt(&entry_name, p.as_bytes())
                    .map_err(|_| ERR_WRONG_PASSWORD.to_string())?,
                None => archive.by_name(&entry_name).map_err(|e| e.to_string())?,
            };
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| {
                if password.is_some() {
                    ERR_WRONG_PASSWORD.to_string()
                } else {
                    e.to_string()
                }
            })?;
            Ok(Some(buf))
        }
        Container::Tar => {
            let file = File::open(path).map_err(|e| e.to_string())?;
            let mut archive = TarArchive::new(file);
            for entry in archive.entries().map_err(|e| e.to_string())? {
                let mut entry = entry.map_err(|e| e.to_string())?;
                let entry_name = entry
                    .path()
                    .map_err(|e| e.to_string())?
                    .to_string_lossy()
                    .into_owned();
                if entry_name.to_lowercase() == target {
                    let mut buf = Vec::new();
                    entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
                    return Ok(Some(buf));
                }
            }
            Ok(None)
        }
        Container::SevenZ => {
            let reader =
                ArchiveReader::open(path, sevenz_password(password)).map_err(map_7z_err)?;
            let found = reader
                .archive()
                .files
                .iter()
                .find(|e| !e.is_directory && e.name.to_lowercase() == target)
                .map(|e| e.name.clone());
            match found {
                Some(name) => {
                    let mut reader =
                        ArchiveReader::open(path, sevenz_password(password)).map_err(map_7z_err)?;
                    let buf = reader.read_file(&name).map_err(map_7z_err)?;
                    Ok(Some(buf))
                }
                None => Ok(None),
            }
        }
        Container::Rar => {
            let entries = rar_entries(path, password)?;
            let Some(found) = entries
                .into_iter()
                .find(|e| !e.folder && e.name.to_lowercase() == target)
            else {
                return Ok(None);
            };
            if found.encrypted && password.filter(|p| !p.is_empty()).is_none() {
                return Err(ERR_NEEDS_PASSWORD.to_string());
            }
            Ok(Some(read_rar_entry(path, &found.name, password)?))
        }
    }
}

// ---- RAR / CBR（系统 7-Zip 优先，回退 bsdtar）----

/// 查找系统 7-Zip 可执行文件：配置目录安装位置优先，其次 PATH 中的 7z / 7zz / 7za。
fn seven_zip_path() -> Option<&'static PathBuf> {
    static FOUND: OnceLock<Option<PathBuf>> = OnceLock::new();
    FOUND
        .get_or_init(|| {
            let mut candidates: Vec<PathBuf> = Vec::new();
            #[cfg(windows)]
            {
                for env_key in ["ProgramFiles", "ProgramFiles(x86)"] {
                    if let Ok(pf) = std::env::var(env_key) {
                        candidates.push(PathBuf::from(&pf).join("7-Zip").join("7z.exe"));
                    }
                }
            }
            for cand in candidates {
                if cand.is_file() {
                    return Some(cand);
                }
            }
            for name in ["7z", "7zz", "7za"] {
                let ok = Command::new(name)
                    .arg("i")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok();
                if ok {
                    return Some(PathBuf::from(name));
                }
            }
            None
        })
        .as_ref()
}

/// 查找系统自带、支持 RAR 的 tar（Windows 11 的 System32\\tar.exe、macOS / Linux 的 bsdtar）。
fn rar_tar_path() -> Option<&'static PathBuf> {
    static FOUND: OnceLock<Option<PathBuf>> = OnceLock::new();
    FOUND
        .get_or_init(|| {
            #[cfg(windows)]
            {
                let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".to_string());
                let p = PathBuf::from(windir).join("System32").join("tar.exe");
                if p.is_file() {
                    return Some(p);
                }
            }
            for name in ["bsdtar", "tar"] {
                let ok = Command::new(name)
                    .arg("--version")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok();
                if ok {
                    return Some(PathBuf::from(name));
                }
            }
            None
        })
        .as_ref()
}

fn password_non_empty(password: Option<&str>) -> Option<&str> {
    password.filter(|p| !p.is_empty())
}

fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("未知错误")
        .chars()
        .take(160)
        .collect()
}

/// 把 7-Zip 的口令错误统一映射为前端可识别的标记。
fn map_seven_zip_error(stderr: &str, password: Option<&str>) -> String {
    let low = stderr.to_lowercase();
    if low.contains("password") || low.contains("encrypted") {
        return if password_non_empty(password).is_some() {
            ERR_WRONG_PASSWORD.to_string()
        } else {
            ERR_NEEDS_PASSWORD.to_string()
        };
    }
    format!("读取 CBR 失败：{}", first_line(stderr))
}

#[derive(Debug, Clone)]
struct RarEntry {
    name: String,
    folder: bool,
    encrypted: bool,
}

fn parse_7z_list(stdout: &str) -> Vec<RarEntry> {
    let mut out: Vec<RarEntry> = Vec::new();
    let mut cur: Option<RarEntry> = None;
    for raw in stdout.lines() {
        let line = raw.trim_end_matches('\r');
        if let Some(v) = line.strip_prefix("Path = ") {
            if let Some(prev) = cur.take() {
                if !prev.name.is_empty() {
                    out.push(prev);
                }
            }
            cur = Some(RarEntry {
                name: v.to_string(),
                folder: false,
                encrypted: false,
            });
        } else if let Some(rest) = cur.as_mut() {
            if let Some(v) = line.strip_prefix("Folder = ") {
                rest.folder = v.trim() == "+";
            } else if let Some(v) = line.strip_prefix("Encrypted = ") {
                rest.encrypted = v.trim() == "+";
            }
        }
    }
    if let Some(last) = cur {
        if !last.name.is_empty() {
            out.push(last);
        }
    }
    out
}

fn rar_entries_via_7z(
    exe: &Path,
    path: &Path,
    password: Option<&str>,
) -> Result<Vec<RarEntry>, String> {
    let pw = password_non_empty(password);
    let mut cmd = Command::new(exe);
    cmd.args(["l", "-slt", "-ba"]);
    if let Some(p) = pw {
        cmd.arg(format!("-p{p}"));
    }
    cmd.arg(path);
    let output = cmd.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let mapped = map_seven_zip_error(&stderr, pw);
        // 列表阶段没有口令提示时，把未加密损坏的情况回退给 tar 再判定。
        if mapped == ERR_NEEDS_PASSWORD || mapped == ERR_WRONG_PASSWORD {
            return Err(mapped);
        }
        return Err(mapped);
    }
    Ok(parse_7z_list(&String::from_utf8_lossy(&output.stdout)))
}

fn rar_all_names_via_tar(tar: &Path, path: &Path) -> Result<Vec<String>, String> {
    let output = Command::new(tar)
        .arg("-tf")
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "读取 CBR 失败：{}",
            first_line(&String::from_utf8_lossy(&output.stderr))
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(|l| l.trim_end_matches('\r').to_string())
        .filter(|l| !l.is_empty() && !l.ends_with('/'))
        .collect())
}

fn rar_entries(path: &Path, password: Option<&str>) -> Result<Vec<RarEntry>, String> {
    let pw = password_non_empty(password);
    let mut last_err: Option<String> = None;
    if let Some(exe) = seven_zip_path() {
        match rar_entries_via_7z(exe, path, pw) {
            Ok(entries) => return Ok(entries),
            Err(e) if e == ERR_NEEDS_PASSWORD || e == ERR_WRONG_PASSWORD => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    if let Some(tar) = rar_tar_path() {
        match rar_all_names_via_tar(tar, path) {
            Ok(names) => {
                return Ok(names
                    .into_iter()
                    .map(|name| RarEntry {
                        name,
                        folder: false,
                        encrypted: false,
                    })
                    .collect())
            }
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        "读取 CBR 需要系统安装 7-Zip，或使用自带支持 RAR 的 tar（Windows 11 / macOS）".to_string()
    }))
}

fn list_rar_images(path: &Path, password: Option<&str>) -> Result<Vec<String>, String> {
    let pw = password_non_empty(password);
    let entries = rar_entries(path, pw)?;
    let mut names: Vec<String> = Vec::new();
    let mut has_encrypted = false;
    for entry in entries {
        if entry.folder {
            continue;
        }
        if !is_image_ext(&ext_of_name(&entry.name)) {
            continue;
        }
        if entry.encrypted {
            has_encrypted = true;
        }
        names.push(entry.name);
    }
    if has_encrypted && pw.is_none() {
        return Err(ERR_NEEDS_PASSWORD.to_string());
    }
    sort_entry_paths(&mut names);
    Ok(names)
}

fn read_rar_entry(path: &Path, name: &str, password: Option<&str>) -> Result<Vec<u8>, String> {
    let pw = password_non_empty(password);
    let mut last_err: Option<String> = None;
    if let Some(exe) = seven_zip_path() {
        let mut cmd = Command::new(exe);
        cmd.args(["x", "-so"]);
        if let Some(p) = pw {
            cmd.arg(format!("-p{p}"));
        }
        cmd.arg(path).arg(name);
        let output = cmd.output().map_err(|e| e.to_string())?;
        if output.status.success() {
            check_entry_size(&output.stdout)?;
            return Ok(output.stdout);
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        let mapped = map_seven_zip_error(&stderr, pw);
        if mapped == ERR_NEEDS_PASSWORD || mapped == ERR_WRONG_PASSWORD {
            return Err(mapped);
        }
        last_err = Some(mapped);
    }
    if pw.is_none() {
        if let Some(tar) = rar_tar_path() {
            let output = Command::new(tar)
                .arg("-xOf")
                .arg(path)
                .arg("--")
                .arg(name)
                .output()
                .map_err(|e| e.to_string())?;
            if output.status.success() {
                check_entry_size(&output.stdout)?;
                return Ok(output.stdout);
            }
            let stderr = String::from_utf8_lossy(&output.stderr);
            let low = stderr.to_lowercase();
            if low.contains("encrypted") || low.contains("password") {
                return Err(
                    "此 CBR 已加密，需要系统安装 7-Zip 后重试（应用会自动调用）".to_string()
                );
            }
            last_err = Some(format!("读取 CBR 失败：{}", first_line(&stderr)));
        }
    }
    Err(last_err.unwrap_or_else(|| {
        "读取 CBR 需要系统安装 7-Zip，或使用自带支持 RAR 的 tar（Windows 11 / macOS）".to_string()
    }))
}

/// 解码常见 XML / HTML 实体（命名实体与十进制 / 十六进制数字实体）。
fn decode_entities(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let after = &rest[i..];
        if let Some(semi) = after.find(';') {
            let ent = &after[1..semi];
            let decoded = match ent {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                    u32::from_str_radix(&ent[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if ent.starts_with('#') => ent[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &after[1..];
    }
    out.push_str(rest);
    out
}

/// 去掉标签、保留文本（支持 CDATA），再解码实体并折叠空白。
fn strip_markup(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(i) = rest.find('<') {
        out.push_str(&rest[..i]);
        let after = &rest[i..];
        if after.starts_with("<![CDATA[") {
            let body = &after[9..];
            if let Some(end) = body.find("]]>") {
                out.push_str(&body[..end]);
                rest = &body[end + 3..];
                continue;
            }
            out.push_str(body);
            rest = "";
            break;
        }
        if let Some(end) = after.find('>') {
            rest = &after[end + 1..];
        } else {
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    let decoded = decode_entities(&out);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 提取指定标签的全部文本内容；支持开标签带属性、标签大小写混写与嵌套内联标签。
fn tag_texts(xml: &str, tag: &str) -> Vec<String> {
    let lower = xml.to_ascii_lowercase();
    let open = format!("<{}", tag.to_ascii_lowercase());
    let close = format!("</{}", tag.to_ascii_lowercase());
    let mut out: Vec<String> = Vec::new();
    let mut pos = 0usize;
    while let Some(rel) = lower[pos..].find(&open) {
        let start = pos + rel;
        let after_open = &lower[start + open.len()..];
        let boundary_ok = after_open
            .chars()
            .next()
            .map(|c| c.is_whitespace() || c == '>' || c == '/')
            .unwrap_or(false);
        if !boundary_ok {
            pos = start + open.len();
            continue;
        }
        let Some(gt_rel) = lower[start..].find('>') else {
            break;
        };
        let gt = start + gt_rel;
        if xml[start..gt].trim_end().ends_with('/') {
            pos = gt + 1;
            continue;
        }
        let Some(close_rel) = lower[gt + 1..].find(&close) else {
            break;
        };
        let cstart = gt + 1 + close_rel;
        let Some(cgt_rel) = lower[cstart..].find('>') else {
            break;
        };
        let text = strip_markup(&xml[gt + 1..cstart]);
        if !text.is_empty() && !out.iter().any(|x| x == &text) {
            out.push(text);
        }
        pos = cstart + cgt_rel + 1;
    }
    out
}

fn first_tag_text(xml: &str, tag: &str) -> Option<String> {
    tag_texts(xml, tag).into_iter().next()
}

/// 读取 `<meta name="..." content="..."/>` 的值（如 calibre:series）。
fn meta_content(xml: &str, name: &str) -> Option<String> {
    let lower = xml.to_ascii_lowercase();
    let mut pos = 0usize;
    while let Some(rel) = lower[pos..].find("<meta") {
        let start = pos + rel;
        let Some(end) = xml[start..].find('>') else {
            break;
        };
        let tag = &xml[start..start + end];
        if attr_value(tag, "name").as_deref() == Some(name) {
            if let Some(content) = attr_value(tag, "content") {
                let text = strip_markup(&content);
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
        pos = start + end + 1;
    }
    None
}

/// 读取 `<meta property="...">text</meta>` 的文本。
fn meta_property_text(xml: &str, property: &str) -> Option<String> {
    let lower = xml.to_ascii_lowercase();
    let mut pos = 0usize;
    while let Some(rel) = lower[pos..].find("<meta") {
        let start = pos + rel;
        let Some(end) = xml[start..].find('>') else {
            break;
        };
        let tag = &xml[start..start + end];
        if attr_value(tag, "property").as_deref() == Some(property) {
            if let Some(close) = lower[start..].find("</meta>") {
                let text = strip_markup(&xml[start + end + 1..start + close]);
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
        pos = start + end + 1;
    }
    None
}

/// 解析 ComicInfo.xml 文本为轻量漫画元数据。
pub fn parse_comic_info(text: &str) -> ComicMeta {
    ComicMeta {
        title: first_tag_text(text, "Title"),
        writer: first_tag_text(text, "Writer"),
        series: first_tag_text(text, "Series"),
        number: first_tag_text(text, "Number"),
        publisher: first_tag_text(text, "Publisher"),
        summary: first_tag_text(text, "Summary"),
        genre: first_tag_text(text, "Genre"),
        year: first_tag_text(text, "Year"),
        month: first_tag_text(text, "Month"),
        language: first_tag_text(text, "LanguageISO"),
        page_flow: first_tag_text(text, "PageFlow")
            .or_else(|| first_tag_text(text, "ReadingDirection")),
        manga: first_tag_text(text, "Manga"),
    }
}

/// 读取并解析包内 ComicInfo.xml；无该清单时返回 `Ok(None)`。
pub fn read_comic_info(path: &Path) -> Result<Option<ComicMeta>, String> {
    read_comic_info_with_password(path, None)
}

/// 读取并解析包内 ComicInfo.xml，加密包可传入口令。
pub fn read_comic_info_with_password(
    path: &Path,
    password: Option<&str>,
) -> Result<Option<ComicMeta>, String> {
    let Some(bytes) = read_named_entry(path, COMIC_INFO_NAME, password)? else {
        return Ok(None);
    };
    let text = String::from_utf8_lossy(&bytes);
    Ok(Some(parse_comic_info(&text)))
}

/// 把 ComicInfo 字段映射为书库展示用的内嵌元数据，供书籍信息面板展示。
pub fn comic_to_embedded(meta: &ComicMeta) -> EmbeddedMeta {
    let published = match (&meta.year, &meta.month) {
        (Some(y), Some(m)) if m != "0" => {
            let m_num = m.parse::<u32>().unwrap_or(0);
            if m_num > 0 {
                Some(format!("{y}-{m_num:02}"))
            } else {
                Some(y.clone())
            }
        }
        (Some(y), _) => Some(y.clone()),
        _ => None,
    };
    let subjects = meta
        .genre
        .as_deref()
        .map(|g| {
            g.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    EmbeddedMeta {
        publisher: meta.publisher.clone(),
        language: meta.language.clone(),
        published,
        description: meta.summary.clone(),
        subjects,
        series: meta.series.clone(),
        series_index: meta.number.clone(),
        identifier: None,
        rights: None,
    }
}

// ---- EPUB 内嵌元数据 ----

/// EPUB 包内 OPF 提取出的字段；缺失为 `None`，入库时回退文件名。
#[derive(Debug, Clone, Default)]
pub struct EpubMeta {
    pub title: Option<String>,
    pub creator: Option<String>,
    pub publisher: Option<String>,
    pub language: Option<String>,
    pub published: Option<String>,
    pub description: Option<String>,
    pub subjects: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<String>,
    pub identifier: Option<String>,
    pub rights: Option<String>,
}

impl EpubMeta {
    pub fn to_embedded(&self) -> EmbeddedMeta {
        EmbeddedMeta {
            publisher: self.publisher.clone(),
            language: self.language.clone(),
            published: self.published.clone(),
            description: self.description.clone(),
            subjects: self.subjects.clone(),
            series: self.series.clone(),
            series_index: self.series_index.clone(),
            identifier: self.identifier.clone(),
            rights: self.rights.clone(),
        }
    }
}

/// 一次打开 EPUB 同时得到的元数据与封面，避免入库时重复解包。
#[derive(Debug, Clone, Default)]
pub struct EpubPackage {
    pub meta: EpubMeta,
    pub cover: Option<(Vec<u8>, String)>,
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
    let idx = tag
        .to_ascii_lowercase()
        .find(&needle.to_ascii_lowercase())?
        + needle.len();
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
        m.as_deref()
            .map(|v| v.starts_with("image/"))
            .unwrap_or(false)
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

/// 从已打开的 ZIP 中定位并读取 OPF 文本；container.xml 缺失时兜底扫描任意 .opf。
fn read_opf_from_archive(archive: &mut ZipArchive<File>) -> Result<Option<String>, String> {
    let mut opf_path: Option<String> = None;
    if let Ok(mut container) = archive.by_name("META-INF/container.xml") {
        let mut buf = String::new();
        container
            .read_to_string(&mut buf)
            .map_err(|e| e.to_string())?;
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

fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect()
    }
}

fn looks_like_isbn(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let digits = value.chars().filter(|c| c.is_ascii_digit()).count();
    lower.contains("isbn") || digits == 10 || digits == 13
}

/// 解析 OPF 中的书名、作者、出版社、日期、简介、分类、系列与标识。
fn parse_epub_opf(opf: &str) -> EpubMeta {
    let title = first_tag_text(opf, "dc:title");
    let creators = tag_texts(opf, "dc:creator");
    let creator = if creators.is_empty() {
        None
    } else {
        Some(creators.join("、"))
    };
    let publisher = first_tag_text(opf, "dc:publisher");
    let language = first_tag_text(opf, "dc:language").map(|l| truncate_chars(&l, 32));

    let raw_date =
        first_tag_text(opf, "dc:date").or_else(|| meta_property_text(opf, "dcterms:modified"));
    let published = raw_date.map(|d| {
        let cut = d.split(['T', ' ']).next().unwrap_or(&d).trim();
        truncate_chars(cut, 32)
    });

    let description = first_tag_text(opf, "dc:description").map(|d| truncate_chars(&d, 2000));
    let mut subjects = tag_texts(opf, "dc:subject");
    subjects.truncate(20);

    // 系列：优先 Calibre 的 calibre:series，其次 EPUB3 belongs-to-collection。
    let series = meta_content(opf, "calibre:series")
        .or_else(|| meta_property_text(opf, "belongs-to-collection"))
        .map(|s| truncate_chars(&s, 120));
    let series_index = meta_content(opf, "calibre:series_index")
        .or_else(|| meta_property_text(opf, "group-position"))
        .map(|s| truncate_chars(&s, 24));

    let identifiers = tag_texts(opf, "dc:identifier");
    let identifier = identifiers
        .iter()
        .find(|v| looks_like_isbn(v))
        .or_else(|| identifiers.first())
        .map(|v| truncate_chars(v.trim(), 80));

    let rights = first_tag_text(opf, "dc:rights").map(|r| truncate_chars(&r, 200));

    EpubMeta {
        title,
        creator,
        publisher,
        language,
        published,
        description,
        subjects,
        series,
        series_index,
        identifier,
        rights,
    }
}

/// 读取 EPUB 内嵌元数据与封面（同一 ZIP 只打开一次）；无 OPF 或解析失败返回 `Ok(None)`。
/// 仅读元数据与封面资源，不解压正文；不回写源文件。
pub fn read_epub_package(path: &Path) -> Result<Option<EpubPackage>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    let Some(opf) = read_opf_from_archive(&mut archive)? else {
        return Ok(None);
    };
    let meta = parse_epub_opf(&opf);

    let items = parse_manifest_items(&opf);
    let cover = pick_cover_href(&items, &opf).and_then(|href| {
        let ext = href.rsplit('.').next().unwrap_or("png").to_lowercase();
        resolve_entry(&mut archive, &href).map(|bytes| (bytes, ext))
    });

    Ok(Some(EpubPackage { meta, cover }))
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
