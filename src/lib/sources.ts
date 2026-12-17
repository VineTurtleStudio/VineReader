import { call } from "./tauri";

/** 一条导入来源（被扫入的根目录或单独拖入的文件）。 */
export interface SourceEntry {
  id: string;
  /** 源文件 / 目录绝对路径。 */
  path: string;
  /** `dir`（整目录扫入）或 `file`（单独文件）。 */
  kind: "dir" | "file" | string;
  addedAt: number;
  /** 该来源当前归集的书库条目数。 */
  bookCount: number;
}

/** 列出全部导入来源，附各自归集条目数。 */
export async function listSources(): Promise<SourceEntry[]> {
  return call<SourceEntry[]>("list_sources");
}

/** 移除一条导入来源及其归集的全部条目与批注；源文件 / 目录保持不动。 */
export async function removeSource(sourceId: string): Promise<void> {
  return call("remove_source", { sourceId });
}
