import { call } from "./tauri";

/** 一条打开失败记录；字段名与后端 camelCase 快照保持一致，不含书籍正文。 */
export interface OpenFailureEntry {
  bookId: string;
  title: string;
  format: string;
  filePath: string;
  phase: string;
  message: string;
  at: number;
}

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
  open_failures: OpenFailureEntry[];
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

/**
 * 上报一次打开失败到后端内存缓冲；仅记录元信息与错误摘要。
 * 上报本身失败不阻断阅读，静默忽略即可。
 */
export function reportOpenFailure(input: {
  bookId: string;
  title: string;
  format: string;
  filePath: string;
  phase: string;
  message: string;
}): void {
  void call("record_open_failure", input).catch(() => {});
}
