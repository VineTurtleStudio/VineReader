/**
 * 本地设置项（存 localStorage，容错隐私模式等不可写场景）。
 * 仅保存偏好开关，不落任何书库内容。
 */

const ONLINE_METADATA_KEY = "vinereader.online-metadata";
const READ_FONT_SIZE_KEY = "vinereader.read-font-size";
const READ_LINE_HEIGHT_KEY = "vinereader.read-line-height";
const THEME_KEY = "vinereader.theme";
const TEXT_LAYOUT_KEY = "vinereader.layout-text";
const PDF_LAYOUT_KEY = "vinereader.layout-pdf";
const COMIC_LAYOUT_KEY = "vinereader.layout-comic";
const COMIC_DIRECTION_KEY = "vinereader.comic-direction";
const TXT_LAYOUT_KEY = "vinereader.layout-txt";
const READ_FONT_KEY = "vinereader.read-font";

/** 文字书（EPUB / MOBI / FB2 等）显示方式：单栏翻页 / 双栏翻页 / 连续滚动。 */
export type TextLayout = "single" | "spread" | "scroll";

/** PDF 显示方式：适应页面 / 适应宽度 / 双页。 */
export type PdfLayout = "page" | "width" | "spread";

/** 漫画 / 图集显示方式：单页 / 双页 / 纵向连续滚动。 */
export type ComicLayout = "single" | "double" | "scroll";

/** 漫画 / 图集翻页方向：从左往右（常规）/ 从右往左（日漫）。 */
export type ComicDirection = "ltr" | "rtl";

/** 单本书翻页方向选项（自动 / 从左往右 / 从右往左）。 */
export type ReadingDirectionSetting = "auto" | "ltr" | "rtl";

/** 翻页方向统一界面文案（阅读器顶栏与设置页共用）。 */
export const READING_DIRECTION_LABEL: Record<ReadingDirectionSetting, string> = {
  auto: "自动",
  ltr: "左→右",
  rtl: "右→左",
};

/** 文字书正文字体：无衬线 / 衬线。 */
export type ReadFont = "sans" | "serif";

/** 纯文本显示方式：翻页 / 连续滚动。 */
export type TxtLayout = "paged" | "scroll";

/** 各显示方式的界面文案（阅读器底栏与设置页共用）。 */
export const TEXT_LAYOUT_LABEL: Record<TextLayout, string> = {
  single: "单栏翻页",
  spread: "双栏翻页",
  scroll: "连续滚动",
};

export const PDF_LAYOUT_LABEL: Record<PdfLayout, string> = {
  page: "适应页面",
  width: "适应宽度",
  spread: "双页",
};

export const COMIC_LAYOUT_LABEL: Record<ComicLayout, string> = {
  single: "单页",
  double: "双页",
  scroll: "纵向滚动",
};

export const TXT_LAYOUT_LABEL: Record<TxtLayout, string> = {
  paged: "翻页",
  scroll: "连续滚动",
};

export const COMIC_DIRECTION_LABEL: Record<ComicDirection, string> = {
  ltr: "从左往右",
  rtl: "从右往左",
};

export const READ_FONT_LABEL: Record<ReadFont, string> = {
  sans: "无衬线",
  serif: "衬线",
};

/** 各字体的系统字体栈；不内置字体文件，避免增加安装包体积。 */
export function readFontStack(font: ReadFont): string {
  if (font === "serif") {
    return '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", SimSun, serif';
  }
  return '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
}

/** 通用读取：值不在合法集合内时回退默认。 */
function readEnum<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {
    // 读取失败回退默认。
  }
  return fallback;
}

function writeEnum(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 存储不可用时不阻断阅读。
  }
}

/** 读取文字书显示方式；默认单栏翻页。 */
export function getTextLayout(): TextLayout {
  return readEnum(TEXT_LAYOUT_KEY, ["single", "spread", "scroll"] as const, "single");
}

/** 持久化文字书显示方式。 */
export function setTextLayout(value: TextLayout): void {
  writeEnum(TEXT_LAYOUT_KEY, value);
}

/** 读取 PDF 显示方式；默认适应页面（整页翻页，无需滚动）。 */
export function getPdfLayout(): PdfLayout {
  return readEnum(PDF_LAYOUT_KEY, ["page", "width", "spread"] as const, "page");
}

/** 持久化 PDF 显示方式。 */
export function setPdfLayout(value: PdfLayout): void {
  writeEnum(PDF_LAYOUT_KEY, value);
}

/** 读取漫画 / 图集显示方式；默认单页适应窗口。 */
export function getComicLayout(): ComicLayout {
  return readEnum(COMIC_LAYOUT_KEY, ["single", "double", "scroll"] as const, "single");
}

/** 持久化漫画 / 图集显示方式。 */
export function setComicLayout(value: ComicLayout): void {
  writeEnum(COMIC_LAYOUT_KEY, value);
}

/** 读取纯文本显示方式；默认翻页。 */
export function getTxtLayout(): TxtLayout {
  return readEnum(TXT_LAYOUT_KEY, ["paged", "scroll"] as const, "paged");
}

/** 持久化纯文本显示方式。 */
export function setTxtLayout(value: TxtLayout): void {
  writeEnum(TXT_LAYOUT_KEY, value);
}

/** 读取漫画翻页方向；默认从左往右。 */
export function getComicDirection(): ComicDirection {
  return readEnum(COMIC_DIRECTION_KEY, ["ltr", "rtl"] as const, "ltr");
}

/** 持久化漫画翻页方向。 */
export function setComicDirection(value: ComicDirection): void {
  writeEnum(COMIC_DIRECTION_KEY, value);
}

/** 读取正文字体；默认无衬线。 */
export function getReadFont(): ReadFont {
  return readEnum(READ_FONT_KEY, ["sans", "serif"] as const, "sans");
}

/** 持久化正文字体。 */
export function setReadFont(value: ReadFont): void {
  writeEnum(READ_FONT_KEY, value);
}

/** 主题模式：浅色 / 深色 / 护眼 / 跟随系统 / 高对比。 */
export type ThemeMode = "light" | "dark" | "sepia" | "auto" | "contrast";

/** 解析后的实际主题；高对比与护眼独立成档，供正文配色与变量取用。 */
export type ResolvedTheme = "light" | "dark" | "sepia" | "contrast";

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
    if (
      raw === "light" ||
      raw === "dark" ||
      raw === "sepia" ||
      raw === "auto" ||
      raw === "contrast"
    ) {
      return raw;
    }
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
  if (mode === "light" || mode === "dark" || mode === "sepia" || mode === "contrast") {
    return mode;
  }
  try {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}
