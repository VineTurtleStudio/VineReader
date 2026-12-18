# 第三方组件与许可证说明（THIRD_PARTY NOTICES）

> 本文件随应用分发，列明 VineReader 拟使用的第三方组件及其许可证。
> 一期只接入**免费可商用**组件；不引入 AGPL、付费或许可证不明的内核。
> 实际接入时以各组件仓库当期 LICENSE 为准，接入前再次核对。

## 运行时 / 框架

| 组件 | 用途 | 许可证 | 备注 |
|---|---|---|---|
| Tauri 2 | 桌面应用壳（Rust + WebView） | MIT | 框架本体，含构建工具链 |
| React / React DOM | 前端 UI 运行时 | MIT | 随前端产物分发 |
| @tauri-apps/api | 前端调用 Tauri 核心能力的封装 | MIT / Apache-2.0 | 与 Rust 侧插件对应 |
| serde / serde_json | 序列化与 IPC 数据结构 | MIT / Apache-2.0 | Rust 生态标准库 |
| rusqlite | 本地书库与批注持久化（bundled SQLite） | MIT / Apache-2.0 | SQLite 本体为公有领域；编译进二进制 |
| ureq + rustls | 在线元数据检索的同步 HTTP 客户端（纯 Rust TLS） | MIT / Apache-2.0 | 仅按需单书请求；不内置系统 TLS 依赖 |
| Rust `sha2` crate | 内容指纹哈希（改名 / 移动后重关联条目） | MIT / Apache-2.0 | RustCrypto 纯 Rust 实现 |

> 构建工具（Vite、TypeScript、@vitejs/plugin-react）仅用于开发期打包，不随应用产物分发。

## 阅读器 / 解析内核（一期）

| 组件 | 覆盖格式 | 许可证 | 备注 |
|---|---|---|---|
| foliate-js | EPUB / MOBI / AZW3 / FB2 / CBZ | MIT | 内核库本身为 MIT；注意 Foliate 桌面应用是 GPLv3+，二者许可证不同，选型以库 LICENSE 为准。其 vendored 依赖：zip.js（BSD-3-Clause）、fflate（MIT） |
| PDF.js | PDF | Apache-2.0 | Mozilla 出品；复杂编码与损坏文件兼容性接受相应折中 |
| Rust `zip` crate | 压缩包读写，支持 AES / ZipCrypto | MIT | 用于加密 CBZ / 压缩包口令解压 |
| Rust `tar` crate | TAR / CBT 归档条目读取（纯 Rust） | MIT / Apache-2.0 | 一期无口令；条目按需内存交付 |
| sevenz-rust2 | CB7 / 7z 容器纯 Rust 解码（LZMA/LZMA2 / AES-256） | Apache-2.0 | 已裁剪多余编解码特性，release 包体增量约 0.2MB；min Rust 1.93 |
| quick-xml | DOCX / ODT 文档 XML 解析 | MIT | 纯 Rust；用于提取正文、标题、列表与表格 |
| winreg | Windows 当前用户文件关联读写 | MIT | 仅 Windows 目标，写 HKCU 不请求管理员权限 |

## 预留（二期或按需接入，接入前核对许可证）

| 组件 | 用途 | 许可证 | 注意事项 |
|---|---|---|---|
| unrar | CBR / RAR 容器 | 受限 unRAR 许可 | 分发需遵守许可条款，不随应用内置破解能力 |

## 明确不采用

- **MuPDF.js**：AGPL 或付费商业授权，一期不引入；PDF 走 PDF.js。
- 任何商业 / 私有 DRM 的解密、绕过、密钥推导与密码爆破组件。

## 许可证口径（已定案）

产品**开源分发**，代码以 MIT 发布。上表 MIT / Apache / BSD / LGPL 组件均兼容开源再分发，但需保留许可声明；后续接入 LGPL 组件时，其动态链接与再分发义务需在接入时单独评估。
