import type { ReadingDirection } from "../types/book";

/** 常见从右往左书写的语言代码前缀；用于在书内未声明方向时做保守判断。 */
const RTL_LANGUAGE = /^(ar|he|iw|fa|ur|ps|yi|dv|sd|ug)(?:[-_]|$)/i;

/** 从语言标签（字符串 / 数组 / foliate 语言映射）中判断是否为 RTL 书写语言。 */
export function isRtlLanguage(raw: unknown): boolean {
  if (typeof raw === "string") {
    return raw
      .split(/[\s,;/]+/)
      .some((part) => RTL_LANGUAGE.test(part.trim()));
  }
  if (Array.isArray(raw)) return raw.some(isRtlLanguage);
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const key of ["name", "value", "zh", "en", "ja"]) {
      if (isRtlLanguage(o[key])) return true;
    }
    return Object.values(o).some(isRtlLanguage);
  }
  return false;
}

/** 解析单本书的方向设置与实际是否从右往左。 */
export function resolveRtl(setting: string | undefined | null, autoRtl: boolean): boolean {
  if (setting === "rtl") return true;
  if (setting === "ltr") return false;
  return autoRtl;
}

/** 顶栏按钮循环顺序：自动 → 从左往右 → 从右往左 → 自动。 */
export function nextReadingDirection(current: ReadingDirection | undefined): ReadingDirection {
  if (current === "auto" || !current) return "ltr";
  if (current === "ltr") return "rtl";
  return "auto";
}

/** 按正文中 RTL 字母占比粗略判断文本方向（阿拉伯语 / 希伯来语等）。 */
export function detectRtlText(text: string): boolean {
  const sample = text.slice(0, 4000);
  let letters = 0;
  let rtl = 0;
  for (const ch of sample) {
    if (!/\p{L}/u.test(ch)) continue;
    letters += 1;
    if (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u.test(ch)) rtl += 1;
  }
  return letters >= 20 && rtl / letters >= 0.35;
}