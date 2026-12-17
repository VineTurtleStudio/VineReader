import { invoke } from "@tauri-apps/api/core";

/** 判断当前是否运行在 Tauri 桌面环境（浏览器预览时为 false）。 */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * 调用后端 Tauri 命令的统一封装。
 * 命令名与参数在后端 `generate_handler!` 中注册；错误由后端结构化返回。
 */
export function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(cmd, args);
}
