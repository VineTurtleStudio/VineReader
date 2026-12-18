import type { BookMeta } from "../types/book";
import { call } from "./tauri";

/**
 * 从本地书库移除一条条目，并连带清理其批注。
 * 仅删除本地库记录与缓存元数据，不删除源电子书文件。
 */
export async function deleteBook(bookId: string): Promise<void> {
  return call("delete_book", { bookId });
}

/** 把拖入 / 选择的本地文件或文件夹路径加入书库，返回刷新后的书库列表。 */
export async function addPaths(paths: string[]): Promise<BookMeta[]> {
  return call<BookMeta[]>("add_paths", { paths });
}

/** 手动标记已读（进度置 1）或未读（进度置 0），不改动最近阅读时间与源文件。 */
export async function markBookReadState(bookId: string, read: boolean): Promise<void> {
  return call("mark_book_read_state", { bookId, read });
}
