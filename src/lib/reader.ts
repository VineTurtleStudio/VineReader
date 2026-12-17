import { call } from "./tauri";

/** foliate-view 句柄的最小类型声明（自定义元素由 foliate-js/view.js 注册）。 */
export type FoliateViewHandle = HTMLElement & {
  open(file: File | Blob | string): Promise<void>;
  goLeft(): void;
  goRight(): void;
  book: {
    metadata?: FolitateMetadata;
    getCover?: () => Promise<Blob | null>;
  };
};

/** 书籍元数据；字段可能为字符串或结构化对象，读取时需容错。 */
export interface FolitateMetadata {
  title?: unknown;
  creator?: unknown;
  author?: unknown;
  language?: unknown;
}

/** 读取本地文件为 File。P0 经 JSON 字节数组传输，后续按需换二进制通道。 */
export async function readBookFile(filePath: string): Promise<File> {
  const bytes = await call<number[]>("read_file_bytes", { path: filePath });
  const name = filePath.split(/[\\/]/).pop() ?? "book";
  return new File([Uint8Array.from(bytes)], name, { type: inferMime(name) });
}

function inferMime(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "epub":
      return "application/epub+zip";
    case "mobi":
      return "application/x-mobipocket-ebook";
    case "azw3":
    case "azw":
      return "application/vnd.amazon.ebook";
    case "fb2":
      return "application/x-fictionbook+xml";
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
    return raw.filter((x): x is string => typeof x === "string").join("、");
  }
  return "";
}
