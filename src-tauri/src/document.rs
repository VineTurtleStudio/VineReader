//! 轻量文档格式转换与元数据读取：HTML、Markdown、RTF、DOCX、ODT。
//!
//! 只读源文件，不修改原件。DOCX / ODT 复用 zip + quick-xml 提取正文结构为安全 HTML 片段，
//! 前端统一做白名单清理与排版；其余格式在前端转换，入库阶段在此读取标题 / 作者等基础信息。

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use quick_xml::events::Event;
use quick_xml::{Reader, XmlVersion};

use crate::library::EmbeddedMeta;

#[derive(Debug, Clone, Default)]
pub struct DocumentMeta {
    pub title: Option<String>,
    pub author: Option<String>,
    pub embedded: EmbeddedMeta,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeDocument {
    pub html: String,
    pub title: Option<String>,
    pub author: Option<String>,
}

fn clean_text(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn decode_entity(raw: &str) -> String {
    let s = raw.trim().trim_start_matches('&').trim_end_matches(';');
    match s {
        "amp" => "&".to_string(),
        "lt" => "<".to_string(),
        "gt" => ">".to_string(),
        "quot" => "\"".to_string(),
        "apos" => "'".to_string(),
        "nbsp" => " ".to_string(),
        _ => {
            if let Some(hex) = s.strip_prefix("#x").or_else(|| s.strip_prefix("#X")) {
                u32::from_str_radix(hex, 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_default()
            } else if let Some(dec) = s.strip_prefix('#') {
                dec.parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_default()
            } else {
                String::new()
            }
        }
    }
}

fn html_unescape(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        if let Some(end) = after.find(';') {
            if end <= 12 {
                out.push_str(&decode_entity(&after[..=end]));
                rest = &after[end + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &after[1..];
    }
    out.push_str(rest);
    out
}

fn attr_from_tag(tag: &str, want: &str) -> Option<String> {
    // 轻量解析标签属性（处理带引号与不带引号的常见写法）。
    let bytes = tag.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let key_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if i == key_start {
            i += 1;
            continue;
        }
        let key = tag[key_start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let start = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                value = tag[start..i.min(tag.len())].to_string();
                if i < bytes.len() {
                    i += 1;
                }
            } else {
                let start = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    i += 1;
                }
                value = tag[start..i].to_string();
            }
        }
        if key == want {
            return Some(html_unescape(&value));
        }
    }
    None
}

/// 从 HTML 文本提取 title / author / description / language（仅入库兜底，不参与渲染）。
fn html_meta(text: &str) -> DocumentMeta {
    let mut meta = DocumentMeta::default();
    let lower = text.to_ascii_lowercase();
    if let Some(start) = lower.find("<title") {
        if let Some(gt) = text[start..].find('>') {
            let content_start = start + gt + 1;
            if let Some(end_rel) = lower[content_start..].find("</title") {
                let title = clean_text(&html_unescape(
                    &text[content_start..content_start + end_rel],
                ));
                if !title.is_empty() {
                    meta.title = Some(title);
                }
            }
        }
    }
    let mut scan = 0usize;
    while let Some(rel) = lower[scan..].find("<meta") {
        let start = scan + rel;
        let Some(gt_rel) = text[start..].find('>') else {
            break;
        };
        let tag = &text[start..start + gt_rel + 1];
        let name = attr_from_tag(tag, "name")
            .or_else(|| attr_from_tag(tag, "property"))
            .unwrap_or_default()
            .to_ascii_lowercase();
        let content = attr_from_tag(tag, "content").unwrap_or_default();
        let content = clean_text(&content);
        if !content.is_empty() {
            match name.as_str() {
                "author" | "dc.creator" => {
                    if meta.author.is_none() {
                        meta.author = Some(content.clone());
                    }
                }
                "description" | "og:description" => {
                    if meta.embedded.description.is_none() {
                        meta.embedded.description = Some(content.clone());
                    }
                }
                "keywords" => {
                    if meta.embedded.subjects.is_empty() {
                        meta.embedded.subjects = content
                            .split([',', ';', '，', '；'])
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                    }
                }
                _ => {}
            }
        }
        if name == "og:title" && meta.title.is_none() && !content.is_empty() {
            meta.title = Some(content);
        }
        scan = start + gt_rel + 1;
    }
    if meta.embedded.language.is_none() {
        let html_pos = lower
            .find("<html")
            .and_then(|i| text[i..].find('>').map(|g| (i, g)));
        if let Some((i, g)) = html_pos {
            let tag = &text[i..i + g + 1];
            if let Some(lang) = attr_from_tag(tag, "lang") {
                let lang = lang.trim().to_string();
                if !lang.is_empty() {
                    meta.embedded.language = Some(lang);
                }
            }
        }
    }
    meta
}

fn md_front_matter(text: &str) -> (HashMap<String, String>, &str) {
    let body = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut map = HashMap::new();
    let normalized = body.replace("\r\n", "\n");
    if !normalized.starts_with("---\n") {
        return (map, body);
    }
    let rest = &normalized[4..];
    let Some(end) = rest.find("\n---") else {
        return (map, body);
    };
    let header = &rest[..end];
    for line in header.lines() {
        if let Some((k, v)) = line.split_once(':') {
            let value = v.trim().trim_matches('"').trim_matches('\'').trim();
            if !value.is_empty() {
                map.insert(k.trim().to_ascii_lowercase(), value.to_string());
            }
        }
    }
    // 返回原始正文的近似切片即可，入库阶段只关心元数据。
    let body_start = body.find("\n---").map(|i| i + 4).unwrap_or(body.len());
    (map, &body[body_start.min(body.len())..])
}

/// 从 Markdown 提取 YAML front matter 或首个一级标题。
fn markdown_meta(text: &str) -> DocumentMeta {
    let (fm, body) = md_front_matter(text);
    let mut meta = DocumentMeta::default();
    meta.title = fm.get("title").cloned().or_else(|| {
        body.lines().find_map(|line| {
            let t = line.trim();
            t.strip_prefix("# ")
                .map(|s| clean_text(s))
                .filter(|s| !s.is_empty())
        })
    });
    meta.author = fm.get("author").or_else(|| fm.get("authors")).cloned();
    if let Some(desc) = fm.get("description").or_else(|| fm.get("summary")) {
        meta.embedded.description = Some(desc.clone());
    }
    if let Some(lang) = fm.get("lang").or_else(|| fm.get("language")) {
        meta.embedded.language = Some(lang.clone());
    }
    if let Some(tags) = fm.get("tags").or_else(|| fm.get("subjects")) {
        meta.embedded.subjects = tags
            .trim_matches(|c| c == '[' || c == ']')
            .split([',', '，'])
            .map(|s| s.trim().trim_matches('"').to_string())
            .filter(|s| !s.is_empty())
            .collect();
    }
    meta
}

fn strip_rtf_plain(raw: &str) -> String {
    let mut out = String::new();
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                if bytes[i] == b'\'' && i + 2 < bytes.len() {
                    out.push(' ');
                    i += 3;
                } else if bytes[i] == b'{' || bytes[i] == b'}' || bytes[i] == b'\\' {
                    out.push(bytes[i] as char);
                    i += 1;
                } else if bytes[i].is_ascii_alphabetic() {
                    let start = i;
                    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let word = &raw[start..i];
                    while i < bytes.len() && (bytes[i] == b'-' || bytes[i].is_ascii_digit()) {
                        i += 1;
                    }
                    if i < bytes.len() && bytes[i] == b' ' {
                        i += 1;
                    }
                    if word == "par" || word == "line" {
                        out.push(' ');
                    }
                } else {
                    i += 1;
                }
            }
            b'{' | b'}' => i += 1,
            b'\r' | b'\n' => i += 1,
            _ => {
                out.push(bytes[i] as char);
                i += 1;
            }
        }
    }
    clean_text(&out)
}

fn rtf_meta(bytes: &[u8]) -> DocumentMeta {
    let text = String::from_utf8_lossy(bytes);
    let Some(info_pos) = text.find("{\\info") else {
        return DocumentMeta::default();
    };
    let tail = &text[info_pos..];
    let pick = |key: &str| -> Option<String> {
        let marker = format!("{{\\{key}", key = key);
        let start = tail.find(&marker)?;
        let rest = &tail[start + marker.len()..];
        let end = rest.find('}')?;
        let val = clean_text(&strip_rtf_plain(&rest[..end]));
        if val.is_empty() {
            None
        } else {
            Some(val)
        }
    };
    DocumentMeta {
        title: pick("title"),
        author: pick("author"),
        embedded: EmbeddedMeta::default(),
    }
}

fn read_zip_entry(path: &Path, name: &str) -> Result<String, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("无法解析文档包：{e}"))?;
    let mut entry = zip
        .by_name(name)
        .map_err(|_| format!("文档缺少必要内容：{name}"))?;
    if entry.size() > 40 * 1024 * 1024 {
        return Err("文档内容过大，无法解析".to_string());
    }
    let mut buf = String::new();
    entry.read_to_string(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

fn read_zip_entry_optional(path: &Path, name: &str) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut zip = zip::ZipArchive::new(file).ok()?;
    let mut entry = zip.by_name(name).ok()?;
    if entry.size() > 4 * 1024 * 1024 {
        return None;
    }
    let mut buf = String::new();
    entry.read_to_string(&mut buf).ok()?;
    Some(buf)
}

fn xml_attr(e: &quick_xml::events::BytesStart, key: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if attr.key.local_name().as_ref() == key {
            return attr
                .normalized_value(XmlVersion::Implicit1_0)
                .ok()
                .map(|v| v.into_owned());
        }
    }
    None
}

fn local_name(e: &quick_xml::events::BytesStart<'_>) -> String {
    e.local_name().as_ref().to_string()
}

fn collect_xml_fields(xml: &str) -> HashMap<String, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut fields: HashMap<String, String> = HashMap::new();
    let mut current: Option<String> = None;
    let mut buf = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.local_name().as_ref().to_ascii_lowercase();
                current = Some(name);
                buf.clear();
            }
            Ok(Event::Text(t)) => {
                if current.is_some() {
                    buf.push_str(&t.xml10_content());
                }
            }
            Ok(Event::CData(t)) => {
                if current.is_some() {
                    buf.push_str(&t.into_inner());
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if current.is_some() {
                    buf.push_str(&decode_entity(&r.xml_content(XmlVersion::Implicit1_0)));
                }
            }
            Ok(Event::End(e)) => {
                let name = e.local_name().as_ref().to_ascii_lowercase();
                if current.as_deref() == Some(name.as_str()) {
                    let value = clean_text(&html_unescape(&buf));
                    if !value.is_empty() {
                        fields.entry(name).or_insert(value);
                    }
                    current = None;
                    buf.clear();
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    fields
}

fn meta_from_fields(fields: &HashMap<String, String>) -> DocumentMeta {
    let mut meta = DocumentMeta::default();
    meta.title = fields.get("title").cloned();
    meta.author = fields
        .get("creator")
        .or_else(|| fields.get("initial-creator"))
        .cloned();
    if let Some(desc) = fields.get("description").or_else(|| fields.get("subject")) {
        meta.embedded.description = Some(desc.clone());
    }
    if let Some(lang) = fields.get("language") {
        meta.embedded.language = Some(lang.clone());
    }
    if let Some(subject) = fields.get("subject") {
        if meta.embedded.description.is_none() || meta.embedded.subjects.is_empty() {
            meta.embedded.subjects = subject
                .split([';', ',', '，', '；'])
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }
    if let Some(keywords) = fields.get("keywords").or_else(|| fields.get("keyword")) {
        let list: Vec<String> = keywords
            .split([';', ',', '，', '；'])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if !list.is_empty() && meta.embedded.subjects.is_empty() {
            meta.embedded.subjects = list;
        }
    }
    meta
}

fn docx_meta(path: &Path) -> DocumentMeta {
    let fields = read_zip_entry_optional(path, "docProps/core.xml")
        .map(|xml| collect_xml_fields(&xml))
        .unwrap_or_default();
    meta_from_fields(&fields)
}

fn odt_meta(path: &Path) -> DocumentMeta {
    let fields = read_zip_entry_optional(path, "meta.xml")
        .map(|xml| collect_xml_fields(&xml))
        .unwrap_or_default();
    meta_from_fields(&fields)
}

/// 入库 / 补写元数据时读取新文档格式的基础信息。
pub fn read_document_meta(path: &Path, format: &str) -> DocumentMeta {
    match format {
        "docx" => docx_meta(path),
        "odt" => odt_meta(path),
        "markdown" => std::fs::read(path)
            .map(|b| markdown_meta(&String::from_utf8_lossy(&b)))
            .unwrap_or_default(),
        "html" => std::fs::read(path)
            .map(|b| html_meta(&String::from_utf8_lossy(&b)))
            .unwrap_or_default(),
        "rtf" => std::fs::read(path)
            .map(|b| rtf_meta(&b))
            .unwrap_or_default(),
        _ => DocumentMeta::default(),
    }
}

fn run_wrap(inner: String, bold: bool, italic: bool, underline: bool) -> String {
    if inner.is_empty() {
        return inner;
    }
    let mut out = inner;
    if bold {
        out = format!("<strong>{}</strong>", out);
    }
    if italic {
        out = format!("<em>{}</em>", out);
    }
    if underline {
        out = format!("<u>{}</u>", out);
    }
    out
}

fn heading_from_style(style: &str) -> Option<u8> {
    let s = style.to_ascii_lowercase().replace(' ', "");
    if s == "title" {
        return Some(1);
    }
    if s == "subtitle" {
        return Some(2);
    }
    if let Some(rest) = s.strip_prefix("heading") {
        if let Ok(level) = rest.parse::<u8>() {
            if (1..=6).contains(&level) {
                return Some(level);
            }
        }
    }
    None
}

fn docx_paragraph_block(inner: &str, style: Option<&str>, is_list: bool) -> String {
    let inner = inner.trim();
    if inner.is_empty() {
        return String::new();
    }
    if let Some(level) = style.and_then(heading_from_style) {
        return format!("<h{l}>{inner}</h{l}>", l = level);
    }
    if is_list {
        return format!("<p class=\"doc-li\">• {inner}</p>");
    }
    format!("<p>{inner}</p>")
}

fn docx_to_html(path: &Path) -> Result<String, String> {
    let xml = read_zip_entry(path, "word/document.xml")?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(false);

    let mut html = String::new();
    let mut in_paragraph = false;
    let mut paragraph_style: Option<String> = None;
    let mut paragraph_is_list = false;
    let mut paragraph_html = String::new();
    let mut in_run = false;
    let mut run_html = String::new();
    let mut run_bold = false;
    let mut run_italic = false;
    let mut run_underline = false;
    let mut in_t = false;
    let mut in_tc = false;
    let mut tc_blocks: Vec<String> = Vec::new();
    let mut in_table = false;
    let mut row_html = String::new();
    let mut table_html = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = local_name(&e);
                match name.as_str() {
                    "p" => {
                        in_paragraph = true;
                        paragraph_style = None;
                        paragraph_is_list = false;
                        paragraph_html.clear();
                    }
                    "r" => {
                        in_run = true;
                        run_html.clear();
                        run_bold = false;
                        run_italic = false;
                        run_underline = false;
                    }
                    "pStyle" => {
                        if let Some(v) = xml_attr(&e, "val") {
                            paragraph_style = Some(v);
                        }
                    }
                    "numPr" => paragraph_is_list = true,
                    "b" => {
                        let off = xml_attr(&e, "val")
                            .map(|v| v == "0" || v.eq_ignore_ascii_case("false"))
                            .unwrap_or(false);
                        if !off {
                            run_bold = true;
                        }
                    }
                    "i" => {
                        let off = xml_attr(&e, "val")
                            .map(|v| v == "0" || v.eq_ignore_ascii_case("false"))
                            .unwrap_or(false);
                        if !off {
                            run_italic = true;
                        }
                    }
                    "u" => {
                        let off = xml_attr(&e, "val")
                            .map(|v| v.eq_ignore_ascii_case("none") || v == "0")
                            .unwrap_or(false);
                        if !off {
                            run_underline = true;
                        }
                    }
                    "t" => in_t = true,
                    "tbl" => {
                        in_table = true;
                        table_html.clear();
                    }
                    "tr" => row_html.push_str("<tr>"),
                    "tc" => {
                        in_tc = true;
                        tc_blocks.clear();
                    }
                    "tab" => {
                        if in_run && in_paragraph {
                            run_html.push(' ');
                        }
                    }
                    "br" | "cr" => {
                        if in_run && in_paragraph {
                            run_html.push_str("<br/>");
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let name = local_name(&e);
                match name.as_str() {
                    "pStyle" => {
                        if let Some(v) = xml_attr(&e, "val") {
                            paragraph_style = Some(v);
                        }
                    }
                    "numPr" => paragraph_is_list = true,
                    "b" => {
                        let off = xml_attr(&e, "val")
                            .map(|v| v == "0" || v.eq_ignore_ascii_case("false"))
                            .unwrap_or(false);
                        if !off {
                            run_bold = true;
                        }
                    }
                    "i" => {
                        let off = xml_attr(&e, "val")
                            .map(|v| v == "0" || v.eq_ignore_ascii_case("false"))
                            .unwrap_or(false);
                        if !off {
                            run_italic = true;
                        }
                    }
                    "u" => {
                        let off = xml_attr(&e, "val")
                            .map(|v| v.eq_ignore_ascii_case("none") || v == "0")
                            .unwrap_or(false);
                        if !off {
                            run_underline = true;
                        }
                    }
                    "tab" => {
                        if in_run && in_paragraph {
                            run_html.push(' ');
                        }
                    }
                    "br" | "cr" => {
                        if in_run && in_paragraph {
                            run_html.push_str("<br/>");
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(t)) => {
                if in_t && in_run {
                    run_html.push_str(&escape_html(&t.xml10_content()));
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if in_t && in_run {
                    run_html.push_str(&escape_html(&decode_entity(
                        &r.xml_content(XmlVersion::Implicit1_0),
                    )));
                }
            }
            Ok(Event::End(e)) => {
                let name = e.local_name().as_ref().to_string();
                match name.as_str() {
                    "t" => in_t = false,
                    "r" => {
                        if in_run {
                            let wrapped = run_wrap(
                                std::mem::take(&mut run_html),
                                run_bold,
                                run_italic,
                                run_underline,
                            );
                            paragraph_html.push_str(&wrapped);
                        }
                        in_run = false;
                    }
                    "p" => {
                        if in_paragraph {
                            let block = docx_paragraph_block(
                                &paragraph_html,
                                paragraph_style.as_deref(),
                                paragraph_is_list,
                            );
                            if !block.is_empty() {
                                if in_tc {
                                    tc_blocks.push(block);
                                } else if !in_table {
                                    html.push_str(&block);
                                }
                            }
                        }
                        in_paragraph = false;
                        paragraph_html.clear();
                    }
                    "tc" => {
                        if in_tc {
                            row_html.push_str("<td>");
                            row_html.push_str(&tc_blocks.join(""));
                            row_html.push_str("</td>");
                        }
                        in_tc = false;
                        tc_blocks.clear();
                    }
                    "tr" => {
                        row_html.push_str("</tr>");
                        table_html.push_str(&row_html);
                        row_html.clear();
                    }
                    "tbl" => {
                        if in_table {
                            html.push_str("<table><tbody>");
                            html.push_str(&table_html);
                            html.push_str("</tbody></table>");
                        }
                        in_table = false;
                        table_html.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 DOCX 失败：{e}")),
            _ => {}
        }
    }
    Ok(html)
}

fn odt_block(inner: &str, level: Option<u8>, is_list: bool) -> String {
    let inner = inner.trim();
    if inner.is_empty() {
        return String::new();
    }
    if let Some(l) = level {
        let l = l.clamp(1, 6);
        return format!("<h{l}>{inner}</h{l}>", l = l);
    }
    if is_list {
        return format!("<p class=\"doc-li\">• {inner}</p>");
    }
    format!("<p>{inner}</p>")
}

fn odt_to_html(path: &Path) -> Result<String, String> {
    let xml = read_zip_entry(path, "content.xml")?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(false);

    let mut html = String::new();
    let mut block_html = String::new();
    let mut in_block = false;
    let mut block_level: Option<u8> = None;
    let mut in_list = 0usize;
    let mut in_tc = false;
    let mut tc_blocks: Vec<String> = Vec::new();
    let mut in_table = false;
    let mut row_html = String::new();
    let mut table_html = String::new();
    let mut list_item_blocks: Vec<String> = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = local_name(&e);
                match name.as_str() {
                    "h" => {
                        in_block = true;
                        block_html.clear();
                        block_level = xml_attr(&e, "outline-level")
                            .and_then(|v| v.parse::<u8>().ok())
                            .or(Some(1));
                    }
                    "p" => {
                        in_block = true;
                        block_html.clear();
                        block_level = None;
                    }
                    "list" => in_list += 1,
                    "list-item" => list_item_blocks.clear(),
                    "s" => {
                        let count = xml_attr(&e, "c")
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(1)
                            .clamp(1, 40);
                        if in_block {
                            block_html.push_str(&" ".repeat(count));
                        }
                    }
                    "tab" => {
                        if in_block {
                            block_html.push(' ');
                        }
                    }
                    "line-break" => {
                        if in_block {
                            block_html.push_str("<br/>");
                        }
                    }
                    "table" => {
                        in_table = true;
                        table_html.clear();
                    }
                    "table-row" => row_html.push_str("<tr>"),
                    "table-cell" | "covered-table-cell" => {
                        in_tc = true;
                        tc_blocks.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let name = local_name(&e);
                match name.as_str() {
                    "s" => {
                        let count = xml_attr(&e, "c")
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(1)
                            .clamp(1, 40);
                        if in_block {
                            block_html.push_str(&" ".repeat(count));
                        }
                    }
                    "tab" => {
                        if in_block {
                            block_html.push(' ');
                        }
                    }
                    "line-break" => {
                        if in_block {
                            block_html.push_str("<br/>");
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(t)) => {
                if in_block {
                    block_html.push_str(&escape_html(&t.xml10_content()));
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if in_block {
                    block_html.push_str(&escape_html(&decode_entity(
                        &r.xml_content(XmlVersion::Implicit1_0),
                    )));
                }
            }
            Ok(Event::End(e)) => {
                let name = e.local_name().as_ref().to_string();
                match name.as_str() {
                    "h" | "p" => {
                        if in_block {
                            let block = odt_block(
                                &block_html,
                                block_level,
                                in_list > 0 && block_level.is_none(),
                            );
                            if !block.is_empty() {
                                if in_tc {
                                    tc_blocks.push(block);
                                } else if in_list > 0 {
                                    list_item_blocks.push(block);
                                } else if !in_table {
                                    html.push_str(&block);
                                }
                            }
                        }
                        in_block = false;
                        block_html.clear();
                        block_level = None;
                    }
                    "list-item" => {
                        if !list_item_blocks.is_empty() {
                            let content = list_item_blocks.join("");
                            if in_tc {
                                tc_blocks.push(content);
                            } else if !in_table {
                                html.push_str("<div class=\"doc-list-item\">");
                                html.push_str(&content);
                                html.push_str("</div>");
                            }
                        }
                        list_item_blocks.clear();
                    }
                    "list" => in_list = in_list.saturating_sub(1),
                    "table-cell" | "covered-table-cell" => {
                        if in_tc {
                            row_html.push_str("<td>");
                            row_html.push_str(&tc_blocks.join(""));
                            row_html.push_str("</td>");
                        }
                        in_tc = false;
                        tc_blocks.clear();
                    }
                    "table-row" => {
                        row_html.push_str("</tr>");
                        table_html.push_str(&row_html);
                        row_html.clear();
                    }
                    "table" => {
                        if in_table {
                            html.push_str("<table><tbody>");
                            html.push_str(&table_html);
                            html.push_str("</tbody></table>");
                        }
                        in_table = false;
                        table_html.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 ODT 失败：{e}")),
            _ => {}
        }
    }
    Ok(html)
}

/// 把 DOCX / ODT 转为 HTML 片段并顺带返回内嵌标题 / 作者。
pub fn extract_office_document(path: &Path, format: &str) -> Result<OfficeDocument, String> {
    let (html, meta) = match format {
        "docx" => (docx_to_html(path)?, docx_meta(path)),
        "odt" => (odt_to_html(path)?, odt_meta(path)),
        _ => return Err("当前格式不需要文档结构转换".to_string()),
    };
    if html.trim().is_empty() {
        return Err("文档中没有可显示的正文".to_string());
    }
    Ok(OfficeDocument {
        html,
        title: meta.title,
        author: meta.author,
    })
}
