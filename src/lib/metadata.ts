import { call } from "./tauri";
import type { OnlineMeta } from "../types/metadata";

/** 在线查询某本书的元数据候选；未匹配到返回 null。 */
export async function lookupMetadata(bookId: string): Promise<OnlineMeta | null> {
  return call<OnlineMeta | null>("lookup_metadata", { bookId });
}

/** 回填在线校对后的标题 / 作者；封面地址非空时下载存入本地缓存。 */
export async function applyMetadata(
  bookId: string,
  title: string,
  author: string,
  coverUrl: string | null,
): Promise<void> {
  return call("apply_metadata", { bookId, title, author, coverUrl });
}

/** 把本地选定的封面图片字节存入缓存目录并回写书库；不改动源电子书文件。 */
export async function saveLocalCover(
  bookId: string,
  bytes: Uint8Array,
  ext: string,
): Promise<string> {
  return call<string>("save_cover", {
    bookId,
    bytes: Array.from(bytes),
    ext,
  });
}
