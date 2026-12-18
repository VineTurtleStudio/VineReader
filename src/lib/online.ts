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

export interface WebDavEntry {
  name: string;
  url: string;
  isDir: boolean;
  size: number;
  format: string | null;
}

/** 在线阅读：下载到本地缓存后直接打开，不加入书架。 */
export function readOnlineBook(input: {
  url: string;
  filename?: string;
  taskId: string;
}): Promise<BookMeta> {
  return call<BookMeta>("read_online_book", {
    url: input.url,
    filename: input.filename ?? null,
    taskId: input.taskId,
  });
}

/** 列出 WebDAV 目录；`currentUrl` 为空时读取服务器根目录。 */
export function webdavList(input: {
  server: string;
  username: string;
  password: string;
  currentUrl?: string | null;
}): Promise<WebDavEntry[]> {
  return call<WebDavEntry[]>("webdav_list", {
    server: input.server,
    username: input.username,
    password: input.password,
    currentUrl: input.currentUrl ?? null,
  });
}

/** 从 WebDAV 下载并导入书库。 */
export function importWebdavBook(input: {
  url: string;
  username: string;
  password: string;
  filename?: string;
  taskId: string;
}): Promise<BookMeta> {
  return call<BookMeta>("import_webdav_book", {
    url: input.url,
    username: input.username,
    password: input.password,
    filename: input.filename ?? null,
    taskId: input.taskId,
  });
}

/** 从 WebDAV 在线阅读（缓存后直接打开，不加入书架）。 */
export function readWebdavBook(input: {
  url: string;
  username: string;
  password: string;
  filename?: string;
  taskId: string;
}): Promise<BookMeta> {
  return call<BookMeta>("read_webdav_book", {
    url: input.url,
    username: input.username,
    password: input.password,
    filename: input.filename ?? null,
    taskId: input.taskId,
  });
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