# 第三方组件与许可证说明（THIRD_PARTY NOTICES）

> 本文件随应用分发，列明 VineReader 拟使用的第三方组件及其许可证。
> 一期只接入**免费可商用**组件；不引入 AGPL、付费或许可证不明的内核。
> 实际接入时以各组件仓库当期 LICENSE 为准，接入前再次核对。

## 运行时 / 框架

| 组件 | 用途 | 许可证 | 备注 |
|---|---|---|---|
| Tauri 2 | 桌面应用壳（Rust + WebView） | MIT | 框架本体，含构建工具链 |
| serde / serde_json | 序列化与 IPC 数据结构 | MIT / Apache-2.0 | Rust 生态标准库 |

## 阅读器 / 解析内核（一期）

| 组件 | 覆盖格式 | 许可证 | 备注 |
|---|---|---|---|
| foliate-js | EPUB / MOBI / AZW3 / FB2 / CBZ | MIT | 内核库本身为 MIT；注意 Foliate 桌面应用是 GPLv3+，二者许可证不同，选型以库 LICENSE 为准。其 vendored 依赖：zip.js（BSD-3-Clause）、fflate（MIT） |
| PDF.js | PDF | Apache-2.0 | Mozilla 出品；复杂编码与损坏文件兼容性接受相应折中 |
| Rust `zip` crate | 压缩包读写，支持 AES / ZipCrypto | MIT | 用于加密 CBZ / 压缩包口令解压 |

## 预留（二期或按需接入，接入前核对许可证）

| 组件 | 用途 | 许可证 | 注意事项 |
|---|---|---|---|
| 7z 解压库 | CB7 / 7z 容器 | LGPL / BSD 系（以版本为准） | 接入时核对具体版本与分发义务 |
| unrar | CBR / RAR 容器 | 受限 unRAR 许可 | 分发需遵守许可条款，不随应用内置破解能力 |

## 明确不采用

- **MuPDF.js**：AGPL 或付费商业授权，一期不引入；PDF 走 PDF.js。
- 任何商业 / 私有 DRM 的解密、绕过、密钥推导与密码爆破组件。

## 许可证口径（待 P0 前定案）

产品是否开源分发、是否后续商用，需在原型前确定。上表 MIT / Apache / BSD / LGPL 组件对开源与闭源分发均兼容，但需保留许可声明；LGPL 组件的动态链接与再分发义务需在接入时单独评估。
