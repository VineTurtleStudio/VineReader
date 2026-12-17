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
