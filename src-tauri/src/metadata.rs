//! 在线元数据校对：按书名 + 作者匹配免费公开书目源，结果交前端确认后再回填。
//!
//! 边界：
//! - 仅在用户触发单书检索时按需请求，不批量上传书库清单；
//! - 本地已有且可信的字段以本地为准，在线结果只作候选，不静默覆盖；
//! - 封面下载后存入本地缓存，后续展示不依赖网络；
//! - 不接入商业书目与豆瓣（无官方开放 API）。

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

/// 一条在线匹配的元数据候选。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineMeta {
    pub title: String,
    pub author: String,
    pub cover_url: Option<String>,
    pub source: String,
    pub isbn: Option<String>,
}

/// 对查询串做百分号编码：保留 URL 安全字符，其余按 UTF-8 字节编码。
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

const USER_AGENT: &str = "VineReader/0.1 (local ebook reader; contact: VineTurtleStudio)";

/// 联网请求的全局超时：离线或慢网时不长期挂起，超时按失败处理。
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// 单张封面字节上限：避免异常大图占满内存。
const COVER_MAX_BYTES: usize = 5 * 1024 * 1024;

fn build_get(url: &str) -> Result<ureq::http::Response<ureq::Body>, String> {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST_TIMEOUT))
        .build();
    let agent = ureq::Agent::new_with_config(config);
    agent
        .get(url)
        .header("User-Agent", USER_AGENT)
        .call()
        .map_err(|e| e.to_string())
}

/// 解析 Open Library `search.json` 响应。
fn from_openlibrary(v: &Value) -> Option<OnlineMeta> {
    let doc = v.get("docs")?.as_array()?.first()?;
    let title = doc.get("title")?.as_str()?.to_string();
    let author = doc
        .get("author_name")?
        .as_array()?
        .iter()
        .filter_map(|a| a.as_str())
        .collect::<Vec<_>>()
        .join("、");
    let cover_url = doc
        .get("cover_i")
        .and_then(|c| c.as_i64())
        .map(|i| format!("https://covers.openlibrary.org/b/id/{}-M.jpg", i));
    let isbn = doc
        .get("isbn")
        .and_then(|b| b.as_array())
        .and_then(|arr| arr.first())
        .and_then(|s| s.as_str())
        .map(|s| s.to_string());
    Some(OnlineMeta {
        title,
        author,
        cover_url,
        source: "openlibrary".to_string(),
        isbn,
    })
}

/// 解析 Google Books `volumes` 响应。
fn from_google(v: &Value) -> Option<OnlineMeta> {
    let item = v.get("items")?.as_array()?.first()?;
    let info = item.get("volumeInfo")?;
    let title = info.get("title")?.as_str()?.to_string();
    let author = info
        .get("authors")?
        .as_array()?
        .iter()
        .filter_map(|a| a.as_str())
        .collect::<Vec<_>>()
        .join("、");
    let cover_url = info
        .get("imageLinks")
        .and_then(|i| i.get("medium").or_else(|| i.get("thumbnail")))
        .and_then(|u| u.as_str())
        .map(|s| s.replace("http:", "https:"));
    let isbn = info
        .get("industryIdentifiers")
        .and_then(|id| id.as_array())
        .and_then(|arr| {
            arr.iter().find_map(|x| {
                x.get("identifier")
                    .and_then(|s| s.as_str())
                    .map(String::from)
            })
        });
    Some(OnlineMeta {
        title,
        author,
        cover_url,
        source: "google-books".to_string(),
        isbn,
    })
}

/// 查询在线书目；Open Library 优先，未命中再试 Google Books。
/// 匹配不到返回 `Ok(None)`，不抛错打断阅读。
pub fn lookup(title: &str, author: &str) -> Result<Option<OnlineMeta>, String> {
    // Open Library：书名 + 作者检索。
    let ol_url = format!(
        "https://openlibrary.org/search.json?title={}&author={}&limit=1",
        encode_query(title),
        encode_query(author)
    );
    if let Ok(mut resp) = build_get(&ol_url) {
        if let Ok(value) = resp
            .body_mut()
            .with_config()
            .limit(2_000_000)
            .read_json::<Value>()
        {
            if let Some(meta) = from_openlibrary(&value) {
                return Ok(Some(meta));
            }
        }
    }

    // Google Books 兜底：intitle + inauthor。
    let gb_url = format!(
        "https://www.googleapis.com/books/v1/volumes?q=intitle:{}+inauthor:{}&maxResults=1",
        encode_query(title),
        encode_query(author)
    );
    if let Ok(mut resp) = build_get(&gb_url) {
        if let Ok(value) = resp
            .body_mut()
            .with_config()
            .limit(2_000_000)
            .read_json::<Value>()
        {
            if let Some(meta) = from_google(&value) {
                return Ok(Some(meta));
            }
        }
    }

    Ok(None)
}

/// 下载在线封面字节；按 Content-Type 推断扩展名。仅放行 HTTPS，限制单图大小。
pub fn download_cover(url: &str) -> Result<(Vec<u8>, String), String> {
    if !url.starts_with("https://") {
        return Err("封面地址仅支持 HTTPS".to_string());
    }
    let resp = build_get(url)?;
    let content_type = resp.body().mime_type().unwrap_or("image/jpeg").to_string();
    let bytes = resp
        .into_body()
        .with_config()
        .limit((COVER_MAX_BYTES + 1) as u64)
        .read_to_vec()
        .map_err(|e| e.to_string())?;
    if bytes.len() > COVER_MAX_BYTES {
        return Err("封面图片过大，已跳过".to_string());
    }

    let ext = match content_type.as_str() {
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        _ => "jpg",
    };
    Ok((bytes, ext.to_string()))
}
