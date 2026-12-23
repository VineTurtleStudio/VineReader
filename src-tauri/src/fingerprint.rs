//! 本地条目内容指纹：用于文件改名 / 移动后重关联已有记录。
//!
//! 单文件指纹 = 文件大小 + 头部 4KB 与尾部 4KB 的 SHA-256 摘要；
//! 散图文件夹指纹 = 自然排序后的图片文件名清单摘要。
//! 不做全量哈希，避免大文件扫描卡顿；首尾段 + 大小已足以区分改名/移动的同一本书。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use sha2::{Digest, Sha256};

const HEAD_TAIL: u64 = 4096;

fn hex(digest: &[u8]) -> String {
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn digest_of(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex(&h.finalize())
}

/// 单文件内容指纹；文件不可读时返回 None。
pub fn file_fingerprint(path: &Path) -> Option<String> {
    let size = std::fs::metadata(path).ok()?.len();
    let mut file = File::open(path).ok()?;

    let head_len = std::cmp::min(HEAD_TAIL, size) as usize;
    let mut head = Vec::with_capacity(head_len);
    file.by_ref()
        .take(head_len as u64)
        .read_to_end(&mut head)
        .ok()?;

    let mut tail = Vec::new();
    if size > HEAD_TAIL {
        file.seek(SeekFrom::End(-(HEAD_TAIL as i64))).ok()?;
        file.read_to_end(&mut tail).ok()?;
    }

    Some(format!(
        "{}:{}:{}",
        size,
        digest_of(&head),
        digest_of(&tail)
    ))
}

/// 散图文件夹指纹：图片文件名清单（自然排序）摘要；空目录返回 None。
pub fn folder_fingerprint(dir: &Path) -> Option<String> {
    let names = crate::library::list_directory_images(dir);
    if names.is_empty() {
        return None;
    }
    Some(digest_of(names.join("\n").as_bytes()))
}
