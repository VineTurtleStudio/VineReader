//! 文件打开方式管理（Windows 当前用户注册表）。
//!
//! VineReader 默认不关联、也不接管任何文件类型：只有用户在首次启动引导或设置页里明确勾选并应用后，
//! 才写入 HKCU\Software\Classes 下的独立 ProgID 与当前用户能力注册，不请求管理员权限。取消时只清理由
//! VineReader 写入的关联并尽量恢复原默认值；同时会清理旧版安装器自动登记的友好 ProgID。
//! Windows 10/11 的 UserChoice 由系统保护，若用户已在系统里指定其他默认应用，会如实展示但无法绕过。

use serde::Serialize;

#[derive(Debug, Clone, Copy)]
pub struct AssocSpec {
    pub ext: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    /// ebook / comic / document
    pub category: &'static str,
    /// 通用压缩包等可能影响日常使用的扩展名，界面会额外提示。
    pub generic: bool,
}

/// 应用可以打开的全部扩展名及其关联显示信息（顺序即设置页展示顺序）。
pub const ASSOC_SPECS: &[AssocSpec] = &[
    AssocSpec {
        ext: "epub",
        label: "EPUB 电子书",
        description: "EPUB 2 / EPUB 3，含固定版式与加密字体去混淆",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "mobi",
        label: "MOBI 电子书",
        description: "Mobipocket 电子书，兼容无 DRM 的 Kindle 文件",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "azw3",
        label: "AZW3 电子书",
        description: "Kindle KF8 格式（不含商业 DRM）",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "azw",
        label: "AZW 电子书",
        description: "早期 Kindle 格式（不含商业 DRM）",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "prc",
        label: "PRC 电子书",
        description: "PalmDOC / Mobipocket 容器",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "pdb",
        label: "PDB 电子书",
        description: "Palm 数据库容器，按 BOOKMOBI 魔数识别",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "fb2",
        label: "FB2 电子书",
        description: "FictionBook 2 电子书",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "fbz",
        label: "FBZ 电子书",
        description: "压缩的 FictionBook 电子书",
        category: "ebook",
        generic: false,
    },
    AssocSpec {
        ext: "cbz",
        label: "CBZ 漫画包",
        description: "ZIP 打包的漫画 / 图集，支持加密与 ComicInfo",
        category: "comic",
        generic: false,
    },
    AssocSpec {
        ext: "cbr",
        label: "CBR 漫画包",
        description: "RAR 打包的漫画 / 图集，通过系统 7-Zip 解压",
        category: "comic",
        generic: false,
    },
    AssocSpec {
        ext: "cb7",
        label: "CB7 漫画包",
        description: "7z 打包的漫画 / 图集",
        category: "comic",
        generic: false,
    },
    AssocSpec {
        ext: "cbt",
        label: "CBT 漫画包",
        description: "TAR 打包的漫画 / 图集",
        category: "comic",
        generic: false,
    },
    AssocSpec {
        ext: "zip",
        label: "ZIP 压缩包",
        description: "按漫画包读取 ZIP 内的图片",
        category: "comic",
        generic: true,
    },
    AssocSpec {
        ext: "rar",
        label: "RAR 压缩包",
        description: "按漫画包读取 RAR 内的图片（需要系统 7-Zip）",
        category: "comic",
        generic: true,
    },
    AssocSpec {
        ext: "7z",
        label: "7z 压缩包",
        description: "按漫画包读取 7z 内的图片",
        category: "comic",
        generic: true,
    },
    AssocSpec {
        ext: "tar",
        label: "TAR 压缩包",
        description: "按漫画包读取 TAR 内的图片",
        category: "comic",
        generic: true,
    },
    AssocSpec {
        ext: "tgz",
        label: "TGZ 压缩包",
        description: "按漫画包读取 tar.gz 内的图片",
        category: "comic",
        generic: true,
    },
    AssocSpec {
        ext: "pdf",
        label: "PDF 文档",
        description: "PDF.js 渲染，支持打开密码与双页 / 适应宽度",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "txt",
        label: "纯文本",
        description: "UTF-8 / UTF-16 / GB18030 / Big5 等编码自动识别",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "md",
        label: "Markdown 文档",
        description: "标题、列表、引用、代码块、表格等常用语法",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "markdown",
        label: "Markdown 文档",
        description: "Markdown 长扩展名",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "html",
        label: "HTML 文档",
        description: "网页 / HTML 电子书正文，过滤脚本与样式",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "htm",
        label: "HTML 文档",
        description: "HTML 短扩展名",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "xhtml",
        label: "XHTML 文档",
        description: "XHTML 正文",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "rtf",
        label: "RTF 文档",
        description: "富文本格式，提取段落与基础样式",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "docx",
        label: "DOCX 文档",
        description: "Word 文档，读取正文、标题、列表与表格",
        category: "document",
        generic: false,
    },
    AssocSpec {
        ext: "odt",
        label: "ODT 文档",
        description: "OpenDocument 文本文档",
        category: "document",
        generic: false,
    },
];

/// 旧版安装器通过 tauri.conf.json 的 fileAssociations 静默写入的友好 ProgID 名称。
/// 新版安装器不再声明任何关联，这些遗留类键仅在指向 VineReader 且不再被引用时清理。
const LEGACY_FRIENDLY_PROGIDS: &[&str] = &[
    "EPUB 电子书",
    "Kindle / MOBI 电子书",
    "FB2 电子书",
    "PDF 文档",
    "纯文本",
    "漫画 / 图集压缩包",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssociationItem {
    pub ext: String,
    pub label: String,
    pub description: String,
    pub category: String,
    pub generic: bool,
    /// VineReader 是否已登记为该扩展名的打开程序（包含旧版安装器写入的关联）。
    pub registered: bool,
    /// 当前系统实际生效的默认程序：vinereader / other / none / unsupported。
    pub effective: String,
    /// 生效程序为其他应用时的可读名称（如 exe 文件名）。
    pub other_app: Option<String>,
    /// Windows UserChoice 是否固定为其他应用。
    pub user_choice: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssociationState {
    pub supported: bool,
    pub platform: String,
    pub exe_path: String,
    pub items: Vec<AssociationItem>,
    pub message: Option<String>,
}

pub fn association_state() -> AssociationState {
    #[cfg(windows)]
    {
        win::state()
    }
    #[cfg(not(windows))]
    {
        AssociationState {
            supported: false,
            platform: std::env::consts::OS.to_string(),
            exe_path: String::new(),
            items: ASSOC_SPECS
                .iter()
                .map(|spec| AssociationItem {
                    ext: spec.ext.to_string(),
                    label: spec.label.to_string(),
                    description: spec.description.to_string(),
                    category: spec.category.to_string(),
                    generic: spec.generic,
                    registered: false,
                    effective: "unsupported".to_string(),
                    other_app: None,
                    user_choice: false,
                })
                .collect(),
            message: Some(
                "文件关联设置目前仅在 Windows 上可用；其他平台请使用系统默认应用设置。".to_string(),
            ),
        }
    }
}

pub fn apply_associations(selected: &[String]) -> Result<AssociationState, String> {
    #[cfg(windows)]
    {
        win::apply(selected)?;
        Ok(win::state())
    }
    #[cfg(not(windows))]
    {
        let _ = selected;
        Err("文件关联设置目前仅在 Windows 上可用".to_string())
    }
}

pub fn open_default_apps_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:defaultapps"])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开系统默认应用设置：{e}"))
    }
    #[cfg(not(windows))]
    {
        Err("当前平台没有统一的默认应用设置入口".to_string())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use winreg::enums::*;
    use winreg::RegKey;

    #[test]
    fn add_and_remove_single_extension() {
        // 仅在原本没有 VineReader 注册表键、且测试前没有 HKCU .odt 默认值时运行，避免影响真实环境。
        // 条件不满足时安静跳过，不当作失败：开发机上几乎总有 .odt 关联。
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if hkcu.open_subkey("Software\\VineReader").is_ok() {
            eprintln!("已有 VineReader 注册表状态，跳过单扩展名写入测试");
            return;
        }
        if hkcu.open_subkey("Software\\Classes\\.odt").is_ok() {
            eprintln!("已有 HKCU .odt 键，跳过单扩展名写入测试");
            return;
        }

        let classes = hkcu
            .open_subkey_with_flags("Software\\Classes", KEY_READ | KEY_WRITE)
            .unwrap();
        let (backup, _) = hkcu
            .create_subkey("Software\\VineReader\\DefaultsBackup")
            .unwrap();
        let (file_assoc, _) = hkcu
            .create_subkey("Software\\VineReader\\Capabilities\\FileAssociations")
            .unwrap();
        let spec = ASSOC_SPECS.iter().find(|s| s.ext == "odt").unwrap();

        super::win::add_association(&hkcu, &backup, &file_assoc, spec);

        let ext_key = hkcu.open_subkey("Software\\Classes\\.odt").unwrap();
        let default: String = ext_key.get_value("").unwrap();
        assert_eq!(default, "VineReader.odt");
        let cmd_key = hkcu
            .open_subkey("Software\\Classes\\VineReader.odt\\shell\\open\\command")
            .unwrap();
        let cmd: String = cmd_key.get_value("").unwrap();
        assert!(cmd.to_lowercase().contains(".exe"), "cmd = {cmd}");
        assert!(cmd.contains("\"%1\""), "cmd = {cmd}");
        let cap: String = file_assoc.get_value(".odt").unwrap();
        assert_eq!(cap, "VineReader.odt");

        super::win::remove_association(&hkcu, &classes, &backup, &file_assoc, "odt");

        assert!(hkcu
            .open_subkey("Software\\Classes\\VineReader.odt")
            .is_err());
        let ext_key_after = hkcu.open_subkey("Software\\Classes\\.odt").unwrap();
        assert!(ext_key_after.get_value::<String, _>("").is_err());
        assert!(file_assoc.get_value::<String, _>(".odt").is_err());

        // 清理测试创建的键。
        let _ = classes.delete_subkey_all(".odt");
        let _ = hkcu.delete_subkey_all("Software\\VineReader");
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::borrow::Cow;
    use std::path::Path;
    use winreg::enums::*;
    use winreg::{RegKey, RegValue};

    fn exe_path() -> String {
        std::env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    fn own_prog_id(ext: &str) -> String {
        format!("VineReader.{}", ext)
    }

    fn read_default(hive: &RegKey, path: &str) -> Option<String> {
        hive.open_subkey(path)
            .ok()?
            .get_value::<String, _>("")
            .ok()
            .filter(|s| !s.trim().is_empty())
    }

    fn class_default(progid: &str) -> Option<String> {
        if progid.is_empty() || progid.contains('\\') {
            return None;
        }
        let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
        read_default(&hkcr, progid)
    }

    fn command_for_progid(progid: &str) -> Option<String> {
        if progid.is_empty() || progid.contains('\\') {
            return None;
        }
        let sub = format!("{}\\shell\\open\\command", progid);
        let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
        read_default(&hkcr, &sub)
    }

    fn exe_name_from_command(command: &str) -> Option<String> {
        let trimmed = command.trim();
        let exe = if let Some(rest) = trimmed.strip_prefix('"') {
            rest.split('"').next().unwrap_or("")
        } else {
            trimmed.split_whitespace().next().unwrap_or("")
        };
        let name = Path::new(exe).file_name()?.to_string_lossy().into_owned();
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    fn points_to_vine(progid: &str) -> bool {
        if progid.is_empty() {
            return false;
        }
        if progid.to_ascii_lowercase().starts_with("vinereader.") {
            return true;
        }
        let Some(cmd) = command_for_progid(progid) else {
            return false;
        };
        let lower = cmd.to_lowercase();
        if lower.contains("vinereader.exe") {
            return true;
        }
        let exe = exe_path().to_lowercase();
        !exe.is_empty() && lower.contains(&exe)
    }

    fn other_app_name(progid: &str) -> Option<String> {
        if let Some(cmd) = command_for_progid(progid) {
            if let Some(name) = exe_name_from_command(&cmd) {
                return Some(name);
            }
        }
        // 如 `Applications\quark.exe` 这类 ProgID 直接取可执行文件名。
        if progid.to_ascii_lowercase().ends_with(".exe") {
            if let Some(name) = Path::new(progid).file_name() {
                return Some(name.to_string_lossy().into_owned());
            }
        }
        if let Some(name) = class_default(progid) {
            return Some(name);
        }
        let trimmed = progid.trim_start_matches("Applications\\");
        if !trimmed.is_empty() && trimmed.len() <= 48 {
            Some(trimmed.to_string())
        } else {
            None
        }
    }

    fn default_prog_id(ext: &str) -> Option<String> {
        let sub = format!("Software\\Classes\\.{}", ext);
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Some(v) = read_default(&hkcu, &sub) {
            return Some(v);
        }
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        read_default(&hklm, &sub)
    }

    fn user_choice_prog_id(ext: &str) -> Option<String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let sub = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{}\\UserChoice",
            ext
        );
        hkcu.open_subkey(sub)
            .ok()?
            .get_value::<String, _>("ProgId")
            .ok()
            .filter(|s| !s.trim().is_empty())
    }

    fn capabilities_has(ext: &str) -> bool {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let path = "Software\\VineReader\\Capabilities\\FileAssociations";
        hkcu.open_subkey(path)
            .ok()
            .and_then(|k| k.get_value::<String, _>(format!(".{}", ext)).ok())
            .map(|v| v.eq_ignore_ascii_case(&own_prog_id(ext)))
            .unwrap_or(false)
    }

    fn item_for(spec: &AssocSpec) -> AssociationItem {
        let ext = spec.ext;
        let default_pid = default_prog_id(ext);
        let user_choice_pid = user_choice_prog_id(ext);
        let class_exists = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(format!("Software\\Classes\\VineReader.{}", ext))
            .is_ok();
        let registered = default_pid.as_deref().map(points_to_vine).unwrap_or(false)
            || class_exists
            || capabilities_has(ext);

        let (effective, other_app, locked) = if let Some(uc) = user_choice_pid.as_deref() {
            if points_to_vine(uc) {
                ("vinereader".to_string(), None, false)
            } else {
                ("other".to_string(), other_app_name(uc), true)
            }
        } else if let Some(def) = default_pid.as_deref() {
            if points_to_vine(def) {
                ("vinereader".to_string(), None, false)
            } else {
                ("other".to_string(), other_app_name(def), false)
            }
        } else {
            ("none".to_string(), None, false)
        };

        AssociationItem {
            ext: ext.to_string(),
            label: spec.label.to_string(),
            description: spec.description.to_string(),
            category: spec.category.to_string(),
            generic: spec.generic,
            registered,
            effective,
            other_app,
            user_choice: locked,
        }
    }

    pub fn state() -> AssociationState {
        AssociationState {
            supported: true,
            platform: "windows".to_string(),
            exe_path: exe_path(),
            items: ASSOC_SPECS.iter().map(item_for).collect(),
            message: None,
        }
    }

    fn set_backup(backup: &RegKey, ext: &str, prev: &str) {
        if prev.trim().is_empty() || points_to_vine(prev) {
            return;
        }
        if backup.get_value::<String, _>(ext).is_err() {
            let _ = backup.set_value(ext, &prev.to_string());
        }
    }

    pub(super) fn remove_association(
        hkcu: &RegKey,
        classes: &RegKey,
        backup: &RegKey,
        file_assoc: &RegKey,
        ext: &str,
    ) {
        let pid = own_prog_id(ext);
        let _ = classes.delete_subkey_all(format!("VineReader.{}", ext));
        let ext_path = format!("Software\\Classes\\.{}", ext);
        if let Ok(ext_key) = hkcu.open_subkey_with_flags(&ext_path, KEY_READ | KEY_WRITE) {
            if let Ok(owp) = ext_key.open_subkey_with_flags("OpenWithProgids", KEY_WRITE) {
                let _ = owp.delete_value(&pid);
                for legacy in LEGACY_FRIENDLY_PROGIDS {
                    let _ = owp.delete_value(*legacy);
                }
            }
            let current = ext_key.get_value::<String, _>("").ok();
            let is_ours = current
                .as_deref()
                .map(|v| v.eq_ignore_ascii_case(&pid) || points_to_vine(v))
                .unwrap_or(false);
            if is_ours {
                let _ = ext_key.delete_value("");
                if let Ok(prev) = backup.get_value::<String, _>(ext) {
                    if !prev.is_empty() && !points_to_vine(&prev) {
                        let _ = ext_key.set_value("", &prev);
                    }
                }
                let _ = backup.delete_value(ext);
            }
        }
        let _ = file_assoc.delete_value(format!(".{}", ext));
    }

    pub(super) fn add_association(
        hkcu: &RegKey,
        backup: &RegKey,
        file_assoc: &RegKey,
        spec: &AssocSpec,
    ) {
        let ext = spec.ext;
        let pid = own_prog_id(ext);
        let exe = exe_path();
        let ext_path = format!("Software\\Classes\\.{}", ext);
        if let Ok((ext_key, _)) = hkcu.create_subkey(&ext_path) {
            if let Ok(prev) = ext_key.get_value::<String, _>("") {
                set_backup(backup, ext, &prev);
            }
            let _ = ext_key.set_value("", &pid);
            if let Ok((owp, _)) = ext_key.create_subkey("OpenWithProgids") {
                for legacy in LEGACY_FRIENDLY_PROGIDS {
                    let _ = owp.delete_value(*legacy);
                }
                // OpenWithProgids 的值按惯例是 REG_NONE 空值，通知资源管理器“可出现在打开方式”。
                let _ = owp.set_raw_value(
                    &pid,
                    &RegValue {
                        bytes: Cow::Borrowed(&[]),
                        vtype: REG_NONE,
                    },
                );
            }
        }
        if let Ok((class_key, _)) =
            hkcu.create_subkey(format!("Software\\Classes\\VineReader.{}", ext))
        {
            let _ = class_key.set_value("", &format!("VineReader {} 文件", ext.to_uppercase()));
            if let Ok((icon_key, _)) = class_key.create_subkey("DefaultIcon") {
                let _ = icon_key.set_value("", &format!("\"{}\",0", exe));
            }
            if let Ok((cmd_key, _)) = class_key.create_subkey("shell\\open\\command") {
                let _ = cmd_key.set_value("", &format!("\"{}\" \"%1\"", exe));
            }
            if let Ok((open_key, _)) = class_key.create_subkey("shell\\open") {
                let _ = open_key.set_value("", &"用 VineReader 打开");
            }
        }
        let _ = file_assoc.set_value(format!(".{}", ext), &pid);
    }

    fn progid_referenced_by_active(hkcu: &RegKey, pid: &str) -> bool {
        // 仍被任一已知扩展名的当前默认值或 UserChoice 引用时不能删除类键，否则会破坏用户现有打开方式。
        let _ = hkcu;
        for spec in ASSOC_SPECS {
            if default_prog_id(spec.ext)
                .as_deref()
                .map(|v| v.eq_ignore_ascii_case(pid))
                .unwrap_or(false)
            {
                return true;
            }
            if user_choice_prog_id(spec.ext)
                .as_deref()
                .map(|v| v.eq_ignore_ascii_case(pid))
                .unwrap_or(false)
            {
                return true;
            }
        }
        false
    }

    fn cleanup_all(hkcu: &RegKey, classes: &RegKey) -> Result<(), String> {
        {
            let (backup, _) = hkcu
                .create_subkey("Software\\VineReader\\DefaultsBackup")
                .map_err(|e| format!("无法写入注册表：{e}"))?;
            let (caps, _) = hkcu
                .create_subkey("Software\\VineReader\\Capabilities")
                .map_err(|e| format!("无法写入注册表：{e}"))?;
            let (file_assoc, _) = caps
                .create_subkey("FileAssociations")
                .map_err(|e| format!("无法写入注册表：{e}"))?;
            for spec in ASSOC_SPECS {
                remove_association(hkcu, classes, &backup, &file_assoc, spec.ext);
            }
            // 临时键句柄在块结束时释放，之后才能删除 Software\VineReader 根键。
        }

        if let Ok(registered) =
            hkcu.open_subkey_with_flags("Software\\RegisteredApplications", KEY_SET_VALUE)
        {
            let _ = registered.delete_value("VineReader");
        }

        for pid in LEGACY_FRIENDLY_PROGIDS {
            if progid_referenced_by_active(hkcu, pid) {
                continue;
            }
            if points_to_vine(pid) {
                let _ = classes.delete_subkey_all(*pid);
            }
        }

        let _ = hkcu.delete_subkey_all("Software\\VineReader");
        Ok(())
    }

    pub fn apply(selected: &[String]) -> Result<(), String> {
        let selected_lower: Vec<String> = selected
            .iter()
            .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|s| ASSOC_SPECS.iter().any(|spec| spec.ext == s))
            .collect();

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let classes = hkcu
            .open_subkey_with_flags("Software\\Classes", KEY_READ | KEY_WRITE)
            .map_err(|e| format!("无法访问当前用户文件类型注册表：{e}"))?;

        if selected_lower.is_empty() {
            return cleanup_all(&hkcu, &classes);
        }

        let (backup, _) = hkcu
            .create_subkey("Software\\VineReader\\DefaultsBackup")
            .map_err(|e| format!("无法写入注册表：{e}"))?;
        let (caps, _) = hkcu
            .create_subkey("Software\\VineReader\\Capabilities")
            .map_err(|e| format!("无法写入注册表：{e}"))?;
        let (file_assoc, _) = caps
            .create_subkey("FileAssociations")
            .map_err(|e| format!("无法写入注册表：{e}"))?;
        let _ = caps.set_value("ApplicationName", &"VineReader");
        let _ = caps.set_value("ApplicationDescription", &"本地优先的电子书阅读器");
        let _ = caps.set_value("ApplicationIcon", &format!("\"{}\",0", exe_path()));

        if let Ok((registered, _)) = hkcu.create_subkey("Software\\RegisteredApplications") {
            let _ = registered.set_value("VineReader", &"Software\\VineReader\\Capabilities");
        }

        for spec in ASSOC_SPECS {
            if selected_lower.iter().any(|s| s == spec.ext) {
                add_association(&hkcu, &backup, &file_assoc, spec);
            } else {
                remove_association(&hkcu, &classes, &backup, &file_assoc, spec.ext);
            }
        }
        for pid in LEGACY_FRIENDLY_PROGIDS {
            if !progid_referenced_by_active(&hkcu, pid) && points_to_vine(pid) {
                let _ = classes.delete_subkey_all(*pid);
            }
        }
        Ok(())
    }
}
