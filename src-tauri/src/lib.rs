mod db;
mod library;

use std::time::{SystemTime, UNIX_EPOCH};

use tauri::Manager;

use db::DbState;
use library::BookEntry;

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 扫描本地目录，将识别到的条目写入书库，并返回当前书库列表。
/// 扫描只读源文件，不修改、不回写；路径白名单与越界校验在书库目录接入后补齐。
#[tauri::command]
fn scan_directory(state: tauri::State<'_, DbState>, dir: String) -> Result<Vec<BookEntry>, String> {
    let path = library::normalize_path(&dir);
    if !path.is_dir() {
        return Err("路径不是有效目录".to_string());
    }
    let entries = library::scan_directory(&path);
    let added_at = now_secs();
    for entry in &entries {
        state.upsert_book(entry, added_at)?;
    }
    state.list_books()
}

/// 返回当前书库全部条目。
#[tauri::command]
fn list_books(state: tauri::State<'_, DbState>) -> Result<Vec<BookEntry>, String> {
    state.list_books()
}

/// 读取本地文件的全部字节，供前端内核（foliate-js / PDF.js）加载。
/// 受控读取；后续接入书库目录白名单与路径规范化校验。
#[tauri::command]
fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
    let p = library::normalize_path(&path);
    if !p.is_file() {
        return Err("文件不存在或不可读".to_string());
    }
    std::fs::read(&p).map_err(|e| e.to_string())
}

/// 列出散图文件夹内按自然排序的图片路径，供漫画/图集阶段渲染。
#[tauri::command]
fn list_directory_images(dir: String) -> Result<Vec<String>, String> {
    let p = library::normalize_path(&dir);
    if !p.is_dir() {
        return Err("路径不是有效目录".to_string());
    }
    Ok(library::list_directory_images(&p))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|_app, _args, _cwd| {}))
        .setup(|app| {
            let db_path = app
                .path()
                .app_config_dir()
                .map_err(|e| e.to_string())?
                .join("vine-reader.db");
            let db = DbState::open(&db_path)?;
            app.manage(db);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_directory,
            list_books,
            read_file_bytes,
            list_directory_images
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
