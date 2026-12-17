import { call } from "./tauri";

/** 把书库与批注备份写出到目标路径；返回落盘后的绝对路径。 */
export function exportLibrary(targetPath: string): Promise<string> {
  return call<string>("export_library", { targetPath });
}
