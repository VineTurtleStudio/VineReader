import { call } from "./tauri";

/** 把书库与批注备份写出到目标路径；返回落盘后的绝对路径。 */
export function exportLibrary(targetPath: string): Promise<string> {
  return call<string>("export_library", { targetPath });
}

/** 备份合并导入结果：本地已有条目被跳过，仅统计实际新增的数量。 */
export interface ImportSummary {
  booksAdded: number;
  annotationsAdded: number;
}

/** 从备份 JSON 合并导入书库与批注；不覆盖本地已有进度、封面与批注。 */
export function importLibrary(sourcePath: string): Promise<ImportSummary> {
  return call<ImportSummary>("import_library", { sourcePath });
}
