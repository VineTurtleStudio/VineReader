mod archive;
mod db;
mod fingerprint;
mod library;
mod metadata;
mod online;

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::ipc::Response;
use tauri::{Emitter, Manager};

use db::{Annotation, AnnotationInput, DbState, ImportSummary, OpenFailure, SourceEntry};
use library::BookEntry;
use metadata::OnlineMeta;

/// 启动时待打开的外部文件路径（双击文件 / 命令行传入）；取出一次即清空。
pub struct PendingOpen(Mutex<Option<String>>);

/// 从命令行参数提取首个存在的文件 / 目录路径，跳过可执行文件自身与 `-` 开头的开关。
fn extract_pending_path() -> Option<String> {
    let mut args = std::env::args();
    args.next();
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        if Path::new(&arg).exists() {
            return Some(arg);
        }
    }
    None
}

/// 取出（并清空）启动时待打开的外部文件路径；无则返回 `None`。
#[tauri::command]
fn take_pending_open(state: tauri::State<'_, PendingOpen>) -> Result<Option<String>, String> {
    Ok(state.0.lock().map_err(|e| e.to_string())?.take())
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 把一条归集条目写入书库：散图文件夹先缓存首张封面，再按内容指纹重关联。
/// 复用目录扫描与拖放 / 选文件两条入库入口。
fn ingest_entry(
    state: &DbState,
    entry: &mut BookEntry,
    added_at: i64,
    source_id: &str,
) -> Result<(), String> {
    entry.source_id = source_id.to_string();

    // 散图文件夹：归集时已算出首张图路径，直接复制进封面缓存目录，书架经 asset 协议读取缓存。
    if entry.format == "folder" {
        if let Some(src_image) = entry.cover_path.clone() {
            if let Ok(cached) = state.cache_copy_cover(&entry.id, &Path::new(&src_image)) {
                entry.cover_path = Some(cached);
            }
        }
    }

    // 漫画压缩包：优先读取包内 ComicInfo.xml 作为标题 / 作者兜底；
    // 已存在本地手动标题不被覆盖（入库指纹重关联仅刷新格式与路径）。
    const COMIC_FORMATS: &[&str] = &["cbz", "cbt", "cb7", "cbr"];
    if COMIC_FORMATS.contains(&entry.format.as_str()) {
        let p = library::normalize_path(&entry.file_path);
        if let Ok(Some(meta)) = archive::read_comic_info(&p) {
            if let Some(title) = meta.title.filter(|t| !t.trim().is_empty()) {
                entry.title = title;
            }
            if let Some(writer) = meta.writer.filter(|w| !w.trim().is_empty()) {
                entry.author = writer;
            }
        }
    }

    // EPUB：读取包内 OPF 的内嵌书名 / 作者作为兜底，并提取内嵌封面落入本地缓存；
    // 解析失败沿用文件名 / 既有封面。封面限 8MB，避免异常大包压垮缓存目录。
    if entry.format == "epub" {
        let p = library::normalize_path(&entry.file_path);
        if let Ok(Some(meta)) = archive::read_epub_meta(&p) {
            if let Some(title) = meta.title.filter(|t| !t.trim().is_empty()) {
                entry.title = title;
            }
            if let Some(creator) = meta.creator.filter(|w| !w.trim().is_empty()) {
                entry.author = creator;
            }
        }
        if let Ok(Some((cover, ext))) = archive::read_epub_cover(&p) {
            const COVER_MAX_BYTES: usize = 8 * 1024 * 1024;
            if !cover.is_empty() && cover.len() <= COVER_MAX_BYTES {
                if let Ok(cached) = state.cache_cover_bytes(&entry.id, &cover, &ext) {
                    entry.cover_path = Some(cached);
                }
            }
        }
    }

    // 内容指纹：改名 / 移动后按指纹重关联，保留进度、封面与批注。
    let fp = if entry.format == "folder" {
        fingerprint::folder_fingerprint(&library::normalize_path(&entry.file_path))
    } else {
        fingerprint::file_fingerprint(&library::normalize_path(&entry.file_path))
    };
    state.upsert_book(entry, added_at, fp.as_deref())
}

/// 扫描本地目录，将识别到的条目写入书库，并返回当前书库列表。
/// 扫描只读源文件，不修改、不回写；路径白名单与越界校验在书库目录接入后补齐。
#[tauri::command]
async fn scan_directory(
    state: tauri::State<'_, DbState>,
    dir: String,
) -> Result<Vec<BookEntry>, String> {
    let path = library::normalize_path(&dir);
    if !path.is_dir() {
        return Err("不是有效的文件夹".to_string());
    }
    let added_at = now_secs();
    let source_id = state.upsert_source(&path.to_string_lossy(), "dir", added_at)?;
    let mut entries = library::scan_directory(&path);
    for entry in &mut entries {
        // 单条入库失败不阻断其余条目：坏文件 / 权限问题仅跳过并留痕，待诊断排查。
        if let Err(e) = ingest_entry(&state, entry, added_at, &source_id) {
            eprintln!("[VineReader] 入库失败，已跳过：{}", e);
        }
    }
    state.list_books()
}

/// 把拖入 / 选择的本地文件或文件夹路径加入书库；不可识别或不存在的路径跳过。
/// 只读源文件，不修改、不回写；与目录扫描共用同一套指纹重关联与封面缓存。
#[tauri::command]
async fn add_paths(
    state: tauri::State<'_, DbState>,
    paths: Vec<String>,
) -> Result<Vec<BookEntry>, String> {
    let added_at = now_secs();
    for raw in paths {
        if library::path_traverses(&raw) {
            continue;
        }
        let p = library::normalize_path(&raw);
        if !p.exists() {
            continue;
        }
        let p_str = p.to_string_lossy().into_owned();
        if p.is_dir() {
            let source_id = state.upsert_source(&p_str, "dir", added_at)?;
            let mut entries = library::scan_directory(&p);
            for entry in &mut entries {
                if let Err(e) = ingest_entry(&state, entry, added_at, &source_id) {
                    eprintln!("[VineReader] 入库失败，已跳过：{}", e);
                }
            }
        } else if p.is_file() {
            if let Some(format) = library::detect_format(&p) {
                let source_id = state.upsert_source(&p_str, "file", added_at)?;
                let mut entry = library::make_file_entry(&p, format);
                if let Err(e) = ingest_entry(&state, &mut entry, added_at, &source_id) {
                    eprintln!("[VineReader] 入库失败，已跳过：{}", e);
                }
            }
        }
    }
    state.list_books()
}

/// 返回当前书库全部条目。
/// 返回当前书库全部条目；逐条标注源文件 / 目录是否已不存在（仅标注，不自动删除）。
#[tauri::command]
async fn list_books(state: tauri::State<'_, DbState>) -> Result<Vec<BookEntry>, String> {
    let mut entries = state.list_books()?;
    for entry in &mut entries {
        entry.missing = !Path::new(&entry.file_path).exists();
    }
    Ok(entries)
}

/// 校验路径已入库且不含穿越组件；未登记路径（或已登记散图目录之外的文件）拒绝访问。
fn ensure_tracked(state: &tauri::State<'_, DbState>, raw: &str) -> Result<(), String> {
    if library::path_traverses(raw) {
        return Err("无效的文件路径".to_string());
    }
    let tracked = state.path_is_tracked(raw)? || state.path_under_tracked_dir(raw)?;
    if !tracked {
        return Err("该文件不在书库中，无法读取".to_string());
    }
    Ok(())
}

/// 直读整本电子书（PDF / EPUB / MOBI 等）的字节上限：超过则明确报错，避免超大文件
/// 经 IPC 序列化与前端解析把主线程 / 内存压垮。压缩包单条目另有更小上限。
const BOOK_FILE_MAX_BYTES: u64 = 300 * 1024 * 1024;

/// 读取本地文件的全部字节，供前端内核（foliate-js / PDF.js）加载。
/// 仅允许读取书库已登记条目；路径经白名单与穿越校验。
#[tauri::command]
async fn read_file_bytes(
    state: tauri::State<'_, DbState>,
    path: String,
) -> Result<Response, String> {
    ensure_tracked(&state, &path)?;
    let p = library::normalize_path(&path);
    if !p.is_file() {
        eprintln!("[read_file_bytes] 不可读：{path}");
        return Err("文件不存在或不可读".to_string());
    }
    let meta = p.metadata().map_err(|e| {
        eprintln!("[read_file_bytes] 元数据失败：{path} -> {e}");
        e.to_string()
    })?;
    if meta.len() > BOOK_FILE_MAX_BYTES {
        eprintln!("[read_file_bytes] 过大：{path} ({} bytes)", meta.len());
        return Err("文件超过 300MB，无法打开".to_string());
    }
    // 以原始字节（ArrayBuffer）经 IPC 返回，避免 JSON 数字数组把大文件序列化 / 解析卡死。
    let bytes = std::fs::read(&p).map_err(|e| {
        eprintln!("[read_file_bytes] 读取失败：{path} -> {e}");
        e.to_string()
    })?;
    Ok(Response::new(bytes))
}

/// 列出散图文件夹内按自然排序的图片路径，供漫画/图集阶段渲染。
#[tauri::command]
fn list_directory_images(
    state: tauri::State<'_, DbState>,
    dir: String,
) -> Result<Vec<String>, String> {
    ensure_tracked(&state, &dir)?;
    let p = library::normalize_path(&dir);
    if !p.is_dir() {
        return Err("不是有效的文件夹".to_string());
    }
    Ok(library::list_directory_images(&p))
}

/// 保存封面图片到本地缓存目录并回写书库记录，返回缓存绝对路径。
/// 封面来自内核提取或首页渲染，不落回源电子书文件；重复保存按书 ID 覆盖同一张封面。
#[tauri::command]
fn save_cover(
    state: tauri::State<'_, DbState>,
    book_id: String,
    bytes: Vec<u8>,
    ext: String,
) -> Result<String, String> {
    let ext = ext.to_lowercase();
    if !library::COVER_EXTS.contains(&ext.as_str()) {
        return Err("不支持的封面图片格式".to_string());
    }
    if bytes.is_empty() {
        return Err("封面数据为空".to_string());
    }
    const COVER_MAX_BYTES: usize = 8 * 1024 * 1024;
    if bytes.len() > COVER_MAX_BYTES {
        return Err("封面图片过大".to_string());
    }
    let file_name = format!("{}.{}", library::safe_file_name(&book_id), ext);
    let cover_path = state.covers_dir().join(file_name);
    std::fs::write(&cover_path, &bytes).map_err(|e| e.to_string())?;
    let abs = cover_path.to_string_lossy().into_owned();
    state.set_cover(&book_id, &abs)?;
    Ok(abs)
}

/// 回写阅读进度（0–1）；仅存本地书库，不改动源文件。
#[tauri::command]
fn update_progress(
    state: tauri::State<'_, DbState>,
    book_id: String,
    progress: f64,
) -> Result<(), String> {
    state.set_progress(&book_id, progress)
}

/// 列出某本书的本地批注（书签 / 高亮 / 笔记）。
#[tauri::command]
fn list_annotations(
    state: tauri::State<'_, DbState>,
    book_id: String,
) -> Result<Vec<Annotation>, String> {
    state.list_annotations(&book_id)
}

/// 新建或更新一条本地批注；不回写源电子书文件。
#[tauri::command]
fn upsert_annotation(
    state: tauri::State<'_, DbState>,
    input: AnnotationInput,
) -> Result<Annotation, String> {
    state.upsert_annotation(input)
}

/// 删除一条本地批注。
#[tauri::command]
fn delete_annotation(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<(), String> {
    state.delete_annotation(&id)
}

/// 移除一条书库条目并连带清理其批注；仅删本地库记录，不动源电子书文件。
#[tauri::command]
fn delete_book(
    state: tauri::State<'_, DbState>,
    book_id: String,
) -> Result<(), String> {
    state.delete_book(&book_id)
}

/// 列出全部导入来源（目录 / 单独文件），附各自归集条目数。
#[tauri::command]
fn list_sources(state: tauri::State<'_, DbState>) -> Result<Vec<SourceEntry>, String> {
    state.list_sources()
}

/// 移除一条导入来源及其归集的全部条目与批注；源文件 / 目录保持不动。
#[tauri::command]
fn remove_source(
    state: tauri::State<'_, DbState>,
    source_id: String,
) -> Result<(), String> {
    state.remove_source(&source_id)
}

/// 列出压缩包内按自然排序的图片条目；加密包无口令时返回 NEEDS_PASSWORD。
#[tauri::command]
fn list_archive_images(
    state: tauri::State<'_, DbState>,
    path: String,
    password: Option<String>,
) -> Result<Vec<String>, String> {
    ensure_tracked(&state, &path)?;
    let p = library::normalize_path(&path);
    archive::list_archive_images(&p, password.as_deref()).map_err(|e| {
        eprintln!("[list_archive_images] 失败：{path} -> {e}");
        e
    })
}

/// 读取压缩包内指定条目字节；加密条目凭口令解密。
#[tauri::command]
async fn read_archive_entry(
    state: tauri::State<'_, DbState>,
    path: String,
    name: String,
    password: Option<String>,
) -> Result<Response, String> {
    ensure_tracked(&state, &path)?;
    if name.contains("..") {
        return Err("压缩包内的条目路径无效".to_string());
    }
    let p = library::normalize_path(&path);
    let bytes = archive::read_archive_entry(&p, &name, password.as_deref()).map_err(|e| {
        eprintln!("[read_archive_entry] 失败：{path}::{name} -> {e}");
        e
    })?;
    Ok(Response::new(bytes))
}

/// 在线查询某本书的元数据候选（Open Library 优先，Google Books 兜底）。
/// 仅在用户触发时按需请求；匹配不到返回 `Ok(None)`，不静默覆盖本地记录。
#[tauri::command]
fn lookup_metadata(
    state: tauri::State<'_, DbState>,
    book_id: String,
) -> Result<Option<OnlineMeta>, String> {
    let book = state
        .get_book(&book_id)?
        .ok_or_else(|| "书库条目不存在".to_string())?;
    metadata::lookup(&book.title, &book.author)
}

/// 回填在线校对后的标题 / 作者；若提供封面地址则下载存入本地缓存。
/// 不回写源电子书文件；未确认前不会改动本地记录。
#[tauri::command]
fn apply_metadata(
    state: tauri::State<'_, DbState>,
    book_id: String,
    title: String,
    author: String,
    cover_url: Option<String>,
) -> Result<(), String> {
    state.apply_metadata(&book_id, &title, &author)?;

    // 封面为可选附加项：下载 / 写盘失败只留痕，不回滚已回填的标题作者，也不覆盖本地封面。
    if let Some(url) = cover_url.as_deref() {
        if !url.trim().is_empty() {
            match metadata::download_cover(url) {
                Ok((bytes, ext)) => {
                    let file_name = format!("{}.{}", library::safe_file_name(&book_id), ext);
                    let cover_path = state.covers_dir().join(file_name);
                    if let Err(e) = std::fs::write(&cover_path, &bytes) {
                        eprintln!("[VineReader] 封面缓存写入失败：{}", e);
                    } else if let Some(abs) = cover_path.to_str() {
                        if let Err(e) = state.set_cover(&book_id, abs) {
                            eprintln!("[VineReader] 封面回写失败：{}", e);
                        }
                    }
                }
                Err(e) => eprintln!("[VineReader] 在线封面下载失败，保留本地封面：{}", e),
            }
        }
    }
    Ok(())
}

/// 把书库与批注序列化为 JSON 备份，写出到用户选定的路径；不改动任何源电子书文件。
#[tauri::command]
fn export_library(
    state: tauri::State<'_, DbState>,
    target_path: String,
) -> Result<String, String> {
    if library::path_traverses(&target_path) {
        return Err("无效的导出路径".to_string());
    }
    let dump = state.export_dump()?;
    let json = serde_json::to_string_pretty(&dump).map_err(|e| e.to_string())?;
    let p = library::normalize_path(&target_path);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, json).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into_owned())
}

/// 从备份 JSON 合并导入书库与批注：本地已有条目按主键跳过，不覆盖本地进度、
/// 封面与批注；不改动任何源电子书文件。
#[tauri::command]
fn import_library(
    state: tauri::State<'_, DbState>,
    source_path: String,
) -> Result<ImportSummary, String> {
    if library::path_traverses(&source_path) {
        return Err("无效的导入路径".to_string());
    }
    let p = library::normalize_path(&source_path);
    if !p.is_file() {
        return Err("备份文件不存在或不可读".to_string());
    }
    let text = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    let dump: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| "备份文件不是有效 JSON".to_string())?;
    let app = dump.get("app").and_then(|v| v.as_str()).unwrap_or("");
    if app != "VineReader" {
        return Err("不是 VineReader 备份文件".to_string());
    }
    state.import_dump(&dump)
}

/// 组装排障诊断信息：版本、平台、书库 / 批注条数、配置目录等；不读取书籍正文内容。
fn collect_diagnostic(
    app: &tauri::AppHandle,
    state: &DbState,
) -> Result<serde_json::Value, String> {
    let books = state.count_books()?;
    let annotations = state.count_annotations()?;
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "app": "VineReader",
        "version": env!("CARGO_PKG_VERSION"),
        "identifier": "com.vineturtle.vinereader",
        "platform": format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH),
        "config_dir": config_dir.to_string_lossy().into_owned(),
        "covers_dir": state.covers_dir().to_string_lossy().into_owned(),
        "books": books,
        "annotations": annotations,
        "open_failures": state.open_failures(),
        "generated_at": now_secs(),
    }))
}

/// 收集排障诊断信息并返回前端；不读取书籍正文内容。
#[tauri::command]
fn diagnostic_info(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<serde_json::Value, String> {
    collect_diagnostic(&app, &state)
}

/// 把诊断信息序列化为 JSON 写出到用户选定路径；不改动任何源电子书文件。
#[tauri::command]
fn export_diagnostic(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    target_path: String,
) -> Result<String, String> {
    if library::path_traverses(&target_path) {
        return Err("无效的导出路径".to_string());
    }
    let info = collect_diagnostic(&app, &state)?;
    let json = serde_json::to_string_pretty(&info).map_err(|e| e.to_string())?;
    let p = library::normalize_path(&target_path);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, json).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into_owned())
}

/// 前端上报一次打开失败，落入内存环形缓冲并随诊断导出；仅记录元信息与错误摘要，不读取正文。
#[tauri::command]
fn record_open_failure(
    state: tauri::State<'_, DbState>,
    book_id: String,
    title: String,
    format: String,
    file_path: String,
    phase: String,
    message: String,
) -> Result<(), String> {
    let at = now_secs();
    // 错误摘要限 500 字节，按字符边界截断，避免中文报错拦腰截断触发 panic。
    let summary = library::truncate_on_char_boundary(&message, 500).to_string();
    state.record_failure(OpenFailure {
        book_id,
        title,
        format,
        file_path,
        phase,
        message: summary,
        at,
    });
    Ok(())
}

/// 搜索 Project Gutenberg 公版书目；网络请求放到阻塞线程池，避免卡住界面。
#[tauri::command]
async fn search_gutenberg(query: String) -> Result<Vec<online::OnlineBook>, String> {
    tauri::async_runtime::spawn_blocking(move || online::search_gutenberg(&query))
        .await
        .map_err(|e| e.to_string())?
}

/// 按直链下载电子书到用户下载目录 `VineReader/` 并入库；下载过程上报进度事件。
#[tauri::command]
async fn import_online_book(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    url: String,
    filename: Option<String>,
    task_id: String,
) -> Result<BookEntry, String> {
    let dest_dir = app
        .path()
        .download_dir()
        .map(|d| d.join("VineReader"))
        .or_else(|_| app.path().app_config_dir().map(|d| d.join("downloads")))
        .map_err(|e| e.to_string())?;
    let app_clone = app.clone();
    let task = task_id.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        online::download_to_file(&url, filename.as_deref(), &dest_dir, &task, &app_clone)
    })
    .await
    .map_err(|e| e.to_string())??;

    let p = library::normalize_path(&saved.to_string_lossy());
    let format = match library::detect_format(&p) {
        Some(f) if f != "cbr" => f,
        _ => {
            let _ = std::fs::remove_file(&p);
            return Err("不支持的文件格式".to_string());
        }
    };
    let added_at = now_secs();
    let source_id = state.upsert_source(&p.to_string_lossy(), "online", added_at)?;
    let mut entry = library::make_file_entry(&p, format);
    if let Err(e) = ingest_entry(&state, &mut entry, added_at, &source_id) {
        let _ = state.remove_source(&source_id);
        let _ = std::fs::remove_file(&p);
        return Err(e);
    }
    let book_id = entry.id.clone();
    Ok(state.get_book(&book_id)?.unwrap_or(entry))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // 已在运行时再次唤起：把外部文件路径经事件转发给前端入库并打开。
            if let Some(path) = argv
                .into_iter()
                .find(|a| !a.starts_with('-') && Path::new(a).exists())
            {
                let _ = app.emit("open-external", path);
            }
        }))
        .setup(|app| {
            let db_path = app
                .path()
                .app_config_dir()
                .map_err(|e| e.to_string())?
                .join("vine-reader.db");
            let db = DbState::open(&db_path)?;
            app.manage(db);
            app.manage(PendingOpen(Mutex::new(extract_pending_path())));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_directory,
            list_books,
            read_file_bytes,
            list_directory_images,
            save_cover,
            update_progress,
            list_annotations,
            upsert_annotation,
            delete_annotation,
            delete_book,
            list_archive_images,
            read_archive_entry,
            lookup_metadata,
            apply_metadata,
            export_library,
            import_library,
            add_paths,
            list_sources,
            remove_source,
            diagnostic_info,
            export_diagnostic,
            record_open_failure,
            take_pending_open,
            search_gutenberg,
            import_online_book
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
