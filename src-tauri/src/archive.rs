//! 压缩包（CBZ / 加密 ZIP）按需解压读取。
//!
//! 一期以 ZIP 容器为主：图片条目按需在内存中读取交付前端，不把整本解压落地到
//! 用户书库目录。口令只在当前会话内存使用，不写明文数据库。商业 / 私有 DRM 不触碰。

use std::io::Read;
use std::path::Path;

use zip::ZipArchive;

use crate::library::{is_image_ext, natural_cmp};

/// 需要口令：包内含加密条目但未提供口令。
pub const ERR_NEEDS_PASSWORD: &str = "NEEDS_PASSWORD";
/// 口令错误：解密校验失败。
pub const ERR_WRONG_PASSWORD: &str = "WRONG_PASSWORD";

/// 列出压缩包内按自然排序的图片条目名。
///
/// 包内存在加密条目且未给口令时返回 `NEEDS_PASSWORD`；前端据此弹口令框后重试。
pub fn list_archive_images(path: &Path, password: Option<&str>) -> Result<Vec<String>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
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
        let ext = name.rsplit('.').next().unwrap_or_default().to_lowercase();
        if is_image_ext(&ext) {
            names.push(name);
        }
    }

    if has_encrypted && password.is_none() {
        return Err(ERR_NEEDS_PASSWORD.to_string());
    }

    names.sort_by(|a, b| {
        natural_cmp(
            Path::new(a).file_name(),
            Path::new(b).file_name(),
        )
    });
    Ok(names)
}

/// 读取压缩包内指定条目字节；加密条目凭口令解密，不解压落地。
pub fn read_archive_entry(
    path: &Path,
    name: &str,
    password: Option<&str>,
) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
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
    Ok(buf)
}
