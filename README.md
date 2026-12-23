<div align="center">

🍇 **葡叶酱 · VineTurtle Studio**

# VineReader

本地优先、跨平台的电子书与漫画阅读器

`阅读器` · `现役` · `Tauri 2 + Rust + React`

</div>

---

**VineReader** 把本地书库、多格式阅读和批注收在一个应用里。书库、阅读进度、书签、高亮和笔记都保存在本机，原始电子书文件不会被修改。

## 能做什么

- **本地书库**：导入文件夹或单个文件，支持拖放入库、封面墙、搜索、筛选与排序；默认按最近阅读排列；文件移动或改名后按内容指纹重新关联，保留进度、封面与批注。
- **多格式阅读**：文字书分页排版，PDF 与图集可缩放，漫画支持单页 / 双页并排和阅读方向切换。
- **阅读体验**：字号、行距、字体与主题调节，护眼 / 深色 / 高对比主题，沉浸模式与全屏，键盘翻页，章节目录跳转，书内搜索，重新打开自动恢复进度。
- **批注**：书签、高亮和笔记统一保存在本地书库数据库，可在批注面板中定位、查看、编辑和删除；默认不回写原文件。
- **元数据与封面**：读取内嵌信息与封面，支持手动修改标题、作者和封面；可选联网查询 Open Library / Google Books，结果先在本地缓存并由用户确认回填，不静默覆盖。
- **在线导入**：搜索 Project Gutenberg 公版书，粘贴电子书直链或分享链接下载，或通过 WebDAV 浏览并导入 / 在线阅读。
- **加密内容**：支持用户自有口令的 PDF、加密 ZIP / CBZ 及其他压缩包；不破解商业或私有 DRM。
- **备份与恢复**：书库条目、批注和导入来源可导出为 JSON 备份，并支持合并导入；不覆盖本地已有条目。
- **文件关联**：首次启动可选择是否接管常见电子书后缀；默认不修改系统关联，可在设置中调整。

## 支持的格式

| 类型 | 格式 |
|---|---|
| 文字书 | EPUB、MOBI / PRC / PDB、AZW / AZW3、FB2 / FBZ / `.fb2.zip`、TXT、Markdown、HTML、RTF、DOCX、ODT |
| 文档与固定版式 | PDF |
| 漫画与图集 | 散图文件夹、CBZ / ZIP、CBR / RAR、CBT / TAR、CB7 / 7z，支持带口令的压缩包 |
| 说明 | CBR 依赖系统 7-Zip；加密 CBR 的解压效果取决于环境。Kindle KFX、Adobe ADEPT 等商业 DRM 不在支持范围。 |

## 下载安装

- **Windows x64 安装包**：[VineReader-Setup.exe](https://github.com/VineTurtleStudio/vine-releases/releases/latest/download/VineReader-Setup.exe)（NSIS，约 6.1 MB，适用于 Windows 10 / 11）
- **发行说明与校验值**：[VineReader Releases](https://github.com/VineTurtleStudio/VineReader/releases)

安装包未做代码签名，首次运行时 Windows SmartScreen 可能提示未知发布者，选择「更多信息 → 仍要运行」即可。Linux 与 macOS 安装包尚未提供，可按下方说明从源码构建。

## 从源码运行

需要 Rust ≥ 1.77、Node.js ≥ 18、pnpm ≥ 10，以及对应平台的 Tauri 依赖（Windows 需 WebView2 与 MSVC 生成工具，Linux 需 WebKitGTK 等，macOS 需 Xcode 命令行工具）。

```bash
pnpm install
pnpm dev                 # 开发模式
pnpm build:frontend      # 构建前端
pnpm build               # 打包当前平台
pnpm build:windows       # Windows NSIS 安装包
pnpm build:linux         # Linux deb + AppImage
pnpm build:macos         # macOS app + dmg（Apple Silicon）
```

## 隐私说明

- 默认不启用遥测，也不上传书库列表或阅读内容。
- 联网元数据校对、在线导入均为用户主动操作；下载的封面与元数据只保存在本机缓存。
- 书库、进度与批注保存在本机数据库；备份不包含解密正文，口令不写入明文。

## 许可与致谢

代码以 [MIT](./LICENSE) 发布，随应用分发的第三方组件许可见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。更完整的设计与格式边界说明见 [docs/电子书阅读器设计方案.md](./docs/电子书阅读器设计方案.md)。