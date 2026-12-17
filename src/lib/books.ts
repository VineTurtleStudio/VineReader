import { call } from "./tauri";

/**
 * 从本地书库移除一条条目，并连带清理其批注。
 * 仅删除本地库记录与缓存元数据，不删除源电子书文件。
 */
export async function deleteBook(bookId: string): Promise<void> {
  return call("delete_book", { bookId });
}
