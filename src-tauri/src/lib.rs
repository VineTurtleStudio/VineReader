mod library;

use library::BookEntry;

/// 递归扫描一个本地目录，返回识别到的电子书条目（只读，不修改源文件）。
/// 路径白名单与越界校验在书库目录接入后补齐。
#[tauri::command]
fn scan_directory(dir: String) -> Result<Vec<BookEntry>, String> {
    let path = library::normalize_path(&dir);
    if !path.is_dir() {
        return Err("路径不是有效目录".to_string());
    }
    Ok(library::scan_directory(&path))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|_app, _args, _cwd| {}))
        .setup(|_app| Ok(()))
        .invoke_handler(tauri::generate_handler![scan_directory])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
