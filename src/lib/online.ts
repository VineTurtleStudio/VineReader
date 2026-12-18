import { call } from "./tauri";
import type { BookMeta } from "../types/book";

/** 在线书目候选（目前来自 Project Gutenberg）。 */
export interface OnlineBook {
  id: number;
  title: string;
  author: string;
  coverUrl: string | null;
  language: string;
  formats: OnlineFormat[];
}

export interface OnlineFormat {
  format: string;
  url: string;
}

/** 下载进度事件载荷（与后端 `online-import-progress` 对齐）。 */
export interface OnlineProgress {
  taskId: string;
  downloaded: number;
  total: number;
}

/** 搜索公版书源。 */
export function searchGutenberg(query: string): Promise<OnlineBook[]> {
  return call<OnlineBook[]>("search_gutenberg", { query });
}

/** 按直链下载电子书到下载目录并入库，返回入库后的书籍。 */
export function importOnlineBook(input: {
  url: string;
  filename?: string;
  taskId: string;
}): Promise<BookMeta> {
  return call<BookMeta>("import_online_book", {
    url: input.url,
    filename: input.filename ?? null,
    taskId: input.taskId,
  });
}