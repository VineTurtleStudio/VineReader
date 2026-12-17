/**
 * 把 pdfjs-dist 自带的 cmaps 与 standard_fonts 同步到 public/pdfjs。
 *
 * 这些静态资源不随源码入库，由安装的 pdfjs-dist 版本提供；构建 / 启动前端前运行，
 * 保证中文 PDF 的字符映射与标准字体可被 worker 按需加载。
 */
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const src = join(root, "node_modules", "pdfjs-dist");
const dest = join(root, "public", "pdfjs");

for (const dir of ["cmaps", "standard_fonts"]) {
  mkdirSync(join(dest, dir), { recursive: true });
  cpSync(join(src, dir), join(dest, dir), { recursive: true });
}

console.log("PDF.js cmaps / standard_fonts 已同步到 public/pdfjs");
