import { call } from "./tauri";

/** 排障诊断信息；字段名与后端 json! 快照保持一致（snake_case），不含书籍正文。 */
export interface DiagnosticInfo {
  app: string;
  version: string;
  identifier: string;
  platform: string;
  config_dir: string;
  covers_dir: string;
  books: number;
  annotations: number;
  generated_at: number;
}

/** 读取本地诊断信息：版本、平台、书库 / 批注条数与配置目录。 */
export function getDiagnosticInfo(): Promise<DiagnosticInfo> {
  return call<DiagnosticInfo>("diagnostic_info");
}

/** 把诊断信息写出到选定路径；返回落盘后的绝对路径。 */
export function exportDiagnostic(targetPath: string): Promise<string> {
  return call<string>("export_diagnostic", { targetPath });
}
