/**
 * 本地设置项（存 localStorage，容错隐私模式等不可写场景）。
 * 仅保存偏好开关，不落任何书库内容。
 */

const ONLINE_METADATA_KEY = "vinereader.online-metadata";
const READ_FONT_SIZE_KEY = "vinereader.read-font-size";
const READ_LINE_HEIGHT_KEY = "vinereader.read-line-height";
const THEME_KEY = "vinereader.theme";

/** 主题模式：浅色 / 深色 / 跟随系统 / 高对比。 */
export type ThemeMode = "light" | "dark" | "auto" | "contrast";

/** 解析后的实际主题；高对比独立成档，供正文配色与变量取用。 */
export type ResolvedTheme = "light" | "dark" | "contrast";

/** 默认主题：跟随系统。 */
const DEFAULT_THEME: ThemeMode = "auto";

/** 文字书可选字号档位（px）。 */
export const FONT_SIZE_STEPS = [14, 16, 18, 20, 22] as const;

/** 默认字号（px）。 */
const DEFAULT_FONT_SIZE = 18;

/** 文字书可选行距档位（倍数）。 */
export const LINE_HEIGHT_STEPS = [1.2, 1.4, 1.6, 1.8, 2.0] as const;

/** 默认行距（倍数）。 */
const DEFAULT_LINE_HEIGHT = 1.6;

/** 是否允许联网查询公开书目；不可读时默认开启。 */
export function isOnlineMetadataEnabled(): boolean {
  try {
    return localStorage.getItem(ONLINE_METADATA_KEY) !== "off";
  } catch {
    return true;
  }
}

/** 持久化联网校对开关；不可写时静默忽略。 */
export function setOnlineMetadataEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ONLINE_METADATA_KEY, enabled ? "on" : "off");
  } catch {
    // 存储不可用时不阻断阅读。
  }
}

/** 读取文字书字号偏好；非法 / 缺失时回退默认档位。 */
export function getReadFontSize(): number {
  try {
    const raw = Number(localStorage.getItem(READ_FONT_SIZE_KEY));
    if (FONT_SIZE_STEPS.includes(raw as (typeof FONT_SIZE_STEPS)[number])) return raw;
  } catch {
    // 读取失败回退默认。
  }
  return DEFAULT_FONT_SIZE;
}

/** 持久化文字书字号偏好；不可写时静默忽略。 */
export function setReadFontSize(px: number): void {
  try {
    localStorage.setItem(READ_FONT_SIZE_KEY, String(px));
  } catch {
    // 存储不可用时不阻断阅读。
  }
}

/** 读取文字书行距偏好；非法 / 缺失时回退默认档位。 */
export function getReadLineHeight(): number {
  try {
    const raw = Number(localStorage.getItem(READ_LINE_HEIGHT_KEY));
    if (LINE_HEIGHT_STEPS.includes(raw as (typeof LINE_HEIGHT_STEPS)[number])) return raw;
  } catch {
    // 读取失败回退默认。
  }
  return DEFAULT_LINE_HEIGHT;
}

/** 持久化文字书行距偏好；不可写时静默忽略。 */
export function setReadLineHeight(value: number): void {
  try {
    localStorage.setItem(READ_LINE_HEIGHT_KEY, String(value));
  } catch {
    // 存储不可用时不阻断阅读。
  }
}

/** 读取主题偏好；非法 / 缺失时回退跟随系统。 */
export function getTheme(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === "light" || raw === "dark" || raw === "auto" || raw === "contrast") return raw;
  } catch {
    // 读取失败回退默认。
  }
  return DEFAULT_THEME;
}

/** 持久化主题偏好；不可写时静默忽略。 */
export function setTheme(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // 存储不可用时不阻断阅读。
  }
}

/** 把主题模式解析成实际明暗 / 高对比；auto 跟随系统配色。 */
export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "light" || mode === "dark" || mode === "contrast") return mode;
  try {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}
