import { convertFileSrc } from "@tauri-apps/api/core";
import { call } from "./tauri";
// 使用本地 vendor 的 foliate-js：补充了混合版式（部分固定页 + 正文可重排）EPUB 判定。
import "../vendor/foliate-js/view.js";
import type { EmbeddedMeta } from "../types/book";

/** 目录条目（toc 项可能嵌套子项；字段容错读取）。 */
export interface TocItem {
  href: string;
  label: string;
  items?: TocItem[];
}

/** foliate 内部搜索/高亮锚点前缀，与 foliate-js/view.js 保持一致。 */
export const FOLIATE_SEARCH_PREFIX = "foliate-search:";

/** 渲染内容（章节）信息。 */
export interface FoliateContent {
  index: number;
  doc: Document;
}

/** 单条书内搜索命中：CFI 锚点与摘录文本。 */
export interface FoliateSearchHit {
  cfi: string;
  excerpt: string;
}

/** foliate-view 句柄的最小类型声明（自定义元素由 foliate-js/view.js 注册）。 */
export type FoliateViewHandle = HTMLElement & {
  /** 打开书籍；传入 dir 可覆盖书脊声明的翻页方向（仅影响排版顺序与翻页，不改正文书写方向）。 */
  open(file: File | Blob | string, options?: { dir?: "ltr" | "rtl" }): Promise<void>;
  /** 文件自身声明的原始方向（补丁记录，不受手动覆盖影响）。 */
  originalDir?: string;
  /** 释放内核渲染器；部分版本可能未暴露。 */
  close?: () => void;
  goLeft(): void;
  goRight(): void;
  /** 按阅读顺序（尊重 RTL / 书脊方向）翻到上一页 / 下一页。 */
  prev(): Promise<unknown>;
  next(): Promise<unknown>;
  /** 混合版式 EPUB 被判定为固定版式后为 true。 */
  isFixedLayout?: boolean;
  /** 跳转到目录项 href 或章节索引。 */
  goTo(target: string | number): Promise<unknown>;
  /** 按全书进度比例（0–1）定位到对应章节与锚点。 */
  goToFraction(frac: number): Promise<unknown>;
  /** 读取当前已渲染的章节内容；renderer 为 foliate 分页元素，可通过流式属性切换显示方式。 */
  renderer: {
    getContents(): FoliateContent[];
    setStyles(styles: string): void;
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    getAttribute(name: string): string | null;
  };
  /** 按 CFI 锚点绘制/移除高亮；value 带 FOLIATE_SEARCH_PREFIX 走搜索 CFI。 */
  addAnnotation(annotation: { value: string }, remove?: boolean): Promise<unknown>;
  /** 移除已绘制的高亮批注。 */
  deleteAnnotation(annotation: { value: string }): Promise<unknown>;
  /** 由章节索引与 DOM Range 生成 EPUB CFI。 */
  getCFI(index: number, range: Range): string;
  /** 全书 / 章节关键词检索；异步产出命中，结束标记为 'done'。 */
  search(opts: { query: string }): AsyncGenerator<unknown>;
  /** 清除检索高亮与内部结果缓存。 */
  clearSearch(): void;
  book: {
    metadata?: FolitateMetadata;
    getCover?: () => Promise<Blob | null>;
    toc?: TocItem[];
    dir?: string;
    rendition?: { layout?: string };
    sections?: Array<{ linear?: unknown; fixedLayout?: boolean }>;
  };
};

/** 文档内当前有效选区；无选区返回 null。 */
export interface FoliateSelection {
  index: number;
  range: Range;
  excerpt: string;
  cfi: string;
}

/**
 * 读取当前文档内的非空选区，生成 CFI 与摘录；选区已折叠或不存在时返回 null。
 * 仅在 foliate 文字书阶段调用。
 */
export function readFoliateSelection(view: FoliateViewHandle): FoliateSelection | null {
  const contents = view.renderer?.getContents?.() ?? [];
  for (const content of contents) {
    const sel = content.doc.defaultView?.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) continue;
    const range = sel.getRangeAt(0);
    const excerpt = range.toString().trim();
    if (!excerpt) continue;
    const cfi = view.getCFI(content.index, range);
    return { index: content.index, range, excerpt, cfi };
  }
  return null;
}

/**
 * 收集 foliate 检索器产出的全部命中；兼容全书模式（subitems 分组）与章节模式（单条 cfi）。
 * 结果按产出顺序保留，供结果列表渲染与跳转。
 */
export async function collectSearchHits(
  iter: AsyncGenerator<unknown>,
): Promise<FoliateSearchHit[]> {
  const hits: FoliateSearchHit[] = [];
  for await (const res of iter) {
    if (!res || typeof res !== "object") continue;
    const r = res as Record<string, unknown>;
    if (Array.isArray(r.subitems)) {
      for (const sub of r.subitems as Array<Partial<FoliateSearchHit>>) {
        if (sub && typeof sub.cfi === "string") {
          hits.push({ cfi: sub.cfi, excerpt: sub.excerpt ?? "" });
        }
      }
    } else if (typeof r.cfi === "string") {
      hits.push({ cfi: r.cfi, excerpt: typeof r.excerpt === "string" ? r.excerpt : "" });
    }
  }
  return hits;
}

/** 书籍元数据；字段可能为字符串或结构化对象，读取时需容错。 */
export interface FolitateMetadata {
  title?: unknown;
  creator?: unknown;
  author?: unknown;
  language?: unknown;
  publisher?: unknown;
  published?: unknown;
  description?: unknown;
  subject?: unknown;
  belongsTo?: unknown;
  identifier?: unknown;
  rights?: unknown;
}

/** 读取本地文件为 File。后端以原始字节（ArrayBuffer）经二进制 IPC 返回。 */
export async function readBookFile(filePath: string): Promise<File> {
  const raw = await call<unknown>("read_file_bytes", { path: filePath });
  const bytes = bytesToUint8(raw);
  const name = filePath.split(/[\\/]/).pop() ?? "book";
  return new File([bytes], name, { type: inferMime(name) });
}

/**
 * 把后端返回的字节载荷统一转成 Uint8Array。
 * 兼容 number[]（JSON 数组）、Uint8Array / ArrayBuffer（二进制通道预留）与 base64 字符串。
 * 集中在此处，避免各阶段重复逐字节构造。
 */
export function bytesToUint8(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (typeof raw === "string") {
    return Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0));
  }
  if (Array.isArray(raw)) {
    return Uint8Array.from(raw as number[]);
  }
  return new Uint8Array();
}

function inferMime(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".fb2.zip")) return "application/x-zip-compressed-fb2";
  const ext = lower.split(".").pop();
  switch (ext) {
    case "epub":
      return "application/epub+zip";
    case "mobi":
      return "application/x-mobipocket-ebook";
    case "prc":
    case "pdb":
      return "application/x-palm-database";
    case "azw3":
    case "azw":
      return "application/vnd.amazon.ebook";
    case "fb2":
      return "application/x-fictionbook+xml";
    case "fbz":
      return "application/x-zip-compressed-fb2";
    case "cbz":
      return "application/vnd.comicbook+zip";
    case "pdf":
      return "application/pdf";
    default:
      return "application/octet-stream";
  }
}

/** 挂载 foliate-view 到容器并返回句柄；容器内容由调用方在卸载时清空。 */
export function mountFoliateView(container: HTMLElement): FoliateViewHandle {
  const el = document.createElement("foliate-view") as unknown as FoliateViewHandle;
  el.style.display = "block";
  el.style.width = "100%";
  el.style.height = "100%";
  container.appendChild(el);
  return el;
}

/** 从元数据容错提取标题。 */
export function metadataTitle(m?: FolitateMetadata): string {
  const raw = m?.title;
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object" && Array.isArray((raw as { main?: unknown[] }).main)) {
    const main = (raw as { main: unknown[] }).main;
    if (typeof main[0] === "string") return main[0];
  }
  return "";
}

/** 从元数据容错提取作者。 */
export function metadataCreator(m?: FolitateMetadata): string {
  const raw = m?.creator ?? m?.author;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((x) => (typeof x === "string" ? x : pickMetaText(x)))
      .filter(Boolean)
      .join("、");
  }
  return pickMetaText(raw);
}

/** 从 foliate 的元数据值（字符串 / 对象 / 语言映射）中取一段可读文本。 */
function pickMetaText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw)) return raw.map(pickMetaText).filter(Boolean).join("、");
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const key of ["name", "value", "zh", "en", "ja"]) {
      const v = pickMetaText(o[key]);
      if (v) return v;
    }
    const first = Object.values(o).map(pickMetaText).find(Boolean);
    if (first) return first;
  }
  return "";
}

function pickMetaList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map(pickMetaText).filter(Boolean);
  }
  const one = pickMetaText(raw);
  return one ? [one] : [];
}

function stripHtmlTags(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 从 foliate 解析出的 EPUB/MOBI/FB2 元数据中提取出版信息，无内容时返回 null。 */
export function extractEmbeddedFromFoliate(m?: FolitateMetadata): EmbeddedMeta | null {
  if (!m) return null;
  const raw = m as unknown as Record<string, unknown>;
  const publisher = pickMetaText(raw.publisher);
  const languages = pickMetaList(raw.language);
  const published = pickMetaText(raw.published);
  const description = stripHtmlTags(pickMetaText(raw.description)).slice(0, 2000);
  const subjects = pickMetaList(raw.subject).slice(0, 20);
  const belongs = (raw.belongsTo ?? {}) as {
    series?: Array<Record<string, unknown>>;
    collection?: Array<Record<string, unknown>>;
  };
  const seriesItem = belongs.series?.[0] ?? belongs.collection?.[0];
  const series = seriesItem ? pickMetaText(seriesItem.name) : "";
  const positionRaw = seriesItem?.position;
  const seriesIndex =
    typeof positionRaw === "number" && Number.isFinite(positionRaw)
      ? String(positionRaw)
      : pickMetaText(positionRaw);
  const identifier = pickMetaText(raw.identifier);
  const rights = pickMetaText(raw.rights);
  const out: EmbeddedMeta = {};
  if (publisher) out.publisher = publisher;
  if (languages[0]) out.language = languages[0];
  if (published) out.published = published;
  if (description) out.description = description;
  if (subjects.length) out.subjects = subjects;
  if (series) out.series = series;
  if (seriesIndex) out.seriesIndex = seriesIndex;
  if (identifier) out.identifier = identifier;
  if (rights) out.rights = rights;
  return Object.keys(out).length ? out : null;
}

/** 把后端返回的本地封面绝对路径转成 WebView 可访问的 asset 协议地址。 */
export function coverSrc(absPath: string | null): string | null {
  if (!absPath) return null;
  return convertFileSrc(absPath);
}

/** 从 Blob 推断封面缓存扩展名；无法识别时回退 png。 */
export function extFromBlob(blob: Blob): string {
  const mime = blob.type || "";
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "image/avif":
      return "avif";
    default:
      return "png";
  }
}

/** 递归拍平目录树，仅保留带合法 href 与标题的条目；保留层级深度用于缩进展示。 */
export function flattenToc(toc: TocItem[] | undefined): TocItem[] {
  const out: TocItem[] = [];
  const walk = (items: TocItem[], depth: number) => {
    for (const it of items ?? []) {
      const href = typeof it?.href === "string" ? it.href : "";
      const label = typeof it?.label === "string" ? it.label : "";
      if (href && label) {
        out.push({ href, label: depth > 0 ? `　${label}` : label, items: it.items });
      }
      if (Array.isArray(it?.items)) walk(it.items, depth + 1);
    }
  };
  walk(toc ?? [], 0);
  return out;
}
