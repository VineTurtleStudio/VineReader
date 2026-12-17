# 🌿 VineReader

> 本地优先、跨平台的电子书阅读器 —— 覆盖散图文件夹、CBZ、加密 CBZ、EPUB、MOBI，封面与元数据联网校对并本地缓存，批注默认只存本地、不回写原文件。

`VineTurtleStudio` · `本地阅读器` · `Tauri 2 + Rust + React`

---

## 状态

- **当前阶段**：P0 可运行骨架 + 首批 P1 阅读体验完善。Tauri 2 壳 + React/Vite/TS 前端已可编译起窗；书库扫描入库、SQLite 持久化、阅读阶段（foliate 文字书 / PDF.js / 散图图集 / 漫画包 / TXT）、翻页与目录列图已打通；检索筛选排序、备份导出与合并导入、章节跳转、相邻页预取、离屏回收、大图降采样、选区高亮与回显已落地；字号 / 行距 / 主题配色、书内关键词搜索、长文与大书库分批懒加载、标题作者手动编辑、文件 / 文件夹拖放入库、重新打开恢复阅读位置、PDF 与图集缩放已落地；文件访问经受控白名单校验。
- **版本**：0.1.0
- **目标平台**：Windows / macOS / Linux。
- **分发口径**：开源分发（MIT）。

### 已接入（P0）

- 后端：目录递归扫描与格式识别、散图文件夹归集、SQLite 书库表（保留原进度）、文件字节读取、目录图片清单（自然排序）；按内容指纹在改名 / 移动后重关联条目，保留进度、封面与批注。
- 前端：书架加载书库；按格式分流到 foliate 阶段（EPUB / MOBI / AZW3 / FB2 / FBZ / CBZ）、PDF 阶段（PDF.js，按需动态加载）、图集阶段（散图目录逐页加载）；按钮与键盘左右翻页、目录跳转与页码显示。
- 封面：内核提取内嵌封面、PDF 首页渲染缩略图、散图首张图复制进缓存目录；封面落盘配置目录并回写书库，书架经 asset 协议读取缓存，缺封面给首字占位。
- 进度：三类阶段上报全书进度（0–1），回写本地书库并在书架卡片显示进度条；进度只存本地库，不回写源文件。
- 批注：SQLite 批注表（书签 / 高亮 / 笔记，锚点 JSON）；批注抽屉可加书签、查看位置与摘录、就地记笔记、删除；文字书选区可存为高亮并在 overlayer 回显，删除即时移除。批注默认只存本地，不回写源文件。
- 加密：PDF 打开密码（PDF.js 口令传入，错误重试）；加密 CBZ / ZIP 凭口令在后端按需解压、内存交付不落地；EPUB 标准字体去混淆由 foliate 内核覆盖。商业 / 私有 DRM 不破解，LCP 远期可选。
- 元数据校对：后端按需查询 Open Library（优先）与 Google Books（兜底），候选交用户确认后回填标题 / 作者；标题 / 作者亦可在面板内手动编辑回填；在线封面下载存入本地缓存，不静默覆盖本地记录；联网校对可在面板内关闭，不接入豆瓣与商业书目。
- 包体：后端 release 二进制约 7.5 MB（strip + opt-level z + LTO，含 7z 解码）；前端主包 gzip 约 68 KB，PDF.js 内核与 foliate 各书型模块按需分包，不随首屏加载。
- 安全：文件 / 目录 / 压缩包命令仅放行书库已登记条目，拒绝目录穿越与未登记路径；解密正文经后端内存交付、不落地；封面下载限 HTTPS 与 5MB 上限，压缩包单条目解压限 20MB。
- 备份：书库条目与批注可序列化为 JSON 备份写出到用户选定路径；亦可从备份合并导入，本地已有条目按主键跳过，不覆盖进度、封面与批注；不改动任何源电子书文件。
- 书库管理：条目可从本地书库移除并连带清理其批注，源电子书文件保留；重复扫描按内容指纹重关联，不丢已有进度、封面与批注。

### 尚未接入（后续迭代）

- CBR（RAR）：受受限 unRAR 许可约束，一期不接入。
- 压缩包已接入：ZIP/CBZ（口令 + AES）、TAR/CBT、7z/CB7（sevenz-rust2，裁剪特性，LZMA/LZMA2 + AES-256；其余压缩法待补）。

### 后续迭代（P1）

- 阅读性能：相邻页预取、±1 离屏回收、大图降采样已落地；TXT 长文与书架大书库按批懒加载。
- 阅读体验：文字书字号 / 行距档位调节并持久化偏好；浅色 / 深色 / 跟随系统主题；书内关键词搜索与定位；键盘左右翻页；PDF 与图集缩放复位；重新打开按已存进度恢复阅读位置，均已落地。
- 批注高亮：文字书选区 → 本地 highlight 批注与 overlayer 回显、删除即时移除已落地；书签 / 高亮 / 笔记可在面板点定位回对应位置（文字书按 CFI，PDF / 图集按比例定位页码）。
- 书库管理：文件 / 文件夹拖放入库；书库与批注备份导出、合并导入（本地已有条目跳过，不覆盖进度 / 封面 / 批注）已落地。
- 更多格式：AZW/AZW3、FB2 兼容性补强；DjVu、DOCX/RTF/MD/HTML 远期评估。
- PDF 中文 cmaps / standard_fonts 已随包同步，后续按真实样例补全缺字场景。

## 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Rust | ≥ 1.77 | Tauri 2 要求（Windows 用 MSVC 工具链） |
| Node.js | ≥ 18 | 配合 pnpm 跑 Vite 与 Tauri CLI（本机 Node 22 / pnpm 12） |
| pnpm | ≥ 10 | 前端包管理；构建放行名单见 `pnpm-workspace.yaml` |
| Tauri CLI | 2.x | 本地 devDependency `@tauri-apps/cli@^2` |

前端栈：React 18 + Vite 5 + TypeScript 5，不引入重型组件库，按需自绘以控制包体与内存。

## 构建与运行

```bash
pnpm install            # 安装前端依赖与本地 Tauri CLI

pnpm dev                # 开发模式（先起 Vite dev server，再起 Tauri 窗口）
pnpm dev:frontend       # 仅起前端 Vite（浏览器预览，无后端能力）
pnpm build:frontend     # 前端类型检查 + 生产打包到 dist/
pnpm build              # 打包当前平台全部目标
pnpm build:windows      # Windows NSIS（x86_64-pc-windows-msvc）
pnpm build:linux        # Linux deb + AppImage
pnpm build:macos        # macOS app + dmg（Apple Silicon）
```

> 图标：首次打包前用 `pnpm tauri icon <图标源图>` 在 `src-tauri/icons/` 生成各平台图标；仓库已内置一套占位图标。

Windows 还需 WebView2 与 MSVC 生成工具；Linux 需 `libwebkit2gtk-4.1-dev` 等常规依赖；macOS 需 Xcode 命令行工具。

## 一期目标格式

- **核心**：散图文件夹、CBZ、加密 CBZ、EPUB、MOBI。
- **兼容项**：CBR / CB7 / CBT、AZW / AZW3、FB2、PDF、TXT。
- **二期 / 远期**：DjVu、DOCX / RTF / MD / HTML、有声书、DAISY。

## 功能取向（一期）

- **书库**：本地文件夹扫描入库，封面墙懒加载；文件移动 / 改名后按哈希重关联，保留进度与批注。
- **阅读**：文字书分页排版，漫画 / 图像叙事固定页与条漫；按需加载、相邻页预渲染、图片降采样、离屏回收。
- **元数据校对**：接 Open Library + Google Books（免费源），按 ISBN 优先、书名+作者次之；结果本地缓存，冲突标记待校对、不静默覆盖；联网为可选开关。
- **批注**：书签 / 高亮 / 笔记默认只存本地书库数据库，**不修改、不回写原文件**；回流原文件为后期主动开启项。
- **加密边界**：一期只实现用户自有口令（PDF 打开密码、加密 CBZ / 压缩包口令解压、EPUB 标准字体去混淆）；不做商业 / 私有 DRM 解密、绕过与爆破。

## 目录结构

```
src/                       前端（React 18 + Vite + TypeScript）
  main.tsx                 应用入口
  App.tsx                  视图切换与全局布局
  pages/                   书架页 / 阅读器页
  stages/                  阅读阶段：foliate 文字书 / PDF / 散图图集 / 漫画包 / TXT
  components/              通用组件（侧边导航栏 / 批注面板 / 元数据校对面板）
  lib/                     Tauri 调用封装、阅读器内核封装、批注与元数据客户端
  types/                   共享类型定义（视图 / 书籍 / 批注 / 在线元数据）
  styles/                  全局样式与主题变量（明暗双色）
src-tauri/
  src/lib.rs               Tauri 入口、命令注册、状态管理与受控校验
  src/library.rs            目录扫描、格式识别、散图归集与列图
  src/archive.rs            压缩包目录与条目读取（口令 / AES）
  src/metadata.rs           在线书目检索与封面下载
  src/db.rs                SQLite 连接、迁移、书库与批注读写
  src/main.rs              二进制入口
  capabilities/default.json 最小化权限声明
  tauri.conf.json           应用配置（产品名 / 标识 / 窗口 / 打包）
  Cargo.toml               Rust 依赖与 release 优化
docs/                      方案与调研基线文档
```

## 隐私与安全口径

- 默认不做遥测；崩溃 / 使用统计必须为可关闭的显式开关，默认关闭，不上传书库清单与阅读内容。
- 解密走后端唯一入口，资源经受控通道交付 WebView；Tauri 权限按最小化声明，前端传入路径做白名单校验与路径规范化。
- 用户资产（进度 / 书签 / 批注 / 偏好）按可导出结构设计；备份不包含解密正文，口令不写明文。

## 已定口径

- **分发**：开源分发，代码以 MIT 发布；第三方组件许可证见 `THIRD_PARTY_NOTICES.md`。
- **前端**：React 18 + Vite 5 + TypeScript 5；不引重型组件库，按需自绘。
- **后端**：Rust + Tauri 2，命令在后端注册，前端经统一封装调用。

> 后续接入 LGPL 类组件（如 7z / unrar 解压）时，再单独评估动态链接与再分发义务。

## 方案基线

完整调研与定稿见 `docs/电子书阅读器设计方案.md`，含格式矩阵、加密四层边界、元数据源、性能红线、技术选型、数据模型、迭代路线与风险质量基线。

## 许可

代码以 [MIT](./LICENSE) 发布；随应用分发的第三方组件许可证见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
