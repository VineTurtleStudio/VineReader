import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import {
  extFromBlob,
  extractEmbeddedFromFoliate,
  flattenToc,
  FOLIATE_SEARCH_PREFIX,
  metadataCreator,
  metadataTitle,
  mountFoliateView,
  readBookFile,
  readFoliateSelection,
  collectSearchHits,
  type FoliateSearchHit,
  type FoliateSelection,
  type FoliateViewHandle,
  type TocItem,
} from "../lib/reader";
import { listAnnotations, upsertAnnotation } from "../lib/annotations";
import { reportOpenFailure } from "../lib/diagnostics";
import { StageError } from "../components/StageError";
import type { AnnotationAnchor } from "../types/annotation";
import type { StageNav } from "../types/view";
import {
  FONT_SIZE_STEPS,
  LINE_HEIGHT_STEPS,
  TEXT_LAYOUT_LABEL,
  getReadFont,
  getReadFontSize,
  getReadLineHeight,
  getTextLayout,
  readFontStack,
  resolveTheme,
  setReadFontSize,
  setReadLineHeight,
  setTextLayout,
  type ReadFont,
  type ResolvedTheme,
  type TextLayout,
  type ThemeMode,
} from "../lib/settings";
import { dispatchChromeToggle } from "../lib/readerChrome";
import { isRtlLanguage, resolveRtl } from "../lib/readingDirection";

/** foliate-js 可直接解析的格式；其余格式由对应阶段或错误提示兜底。 */
const FOLIATE_FORMATS = new Set(["epub", "mobi", "prc", "pdb", "azw3", "azw", "fb2", "cbz"]);

interface FoliateStageProps {
  book: BookMeta;
  /** 当前主题模式，决定正文明暗配色。 */
  theme: ThemeMode;
  /** 封面提取并缓存成功后回调，便于回书架刷新封面。 */
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
  /** 文字书 view 句柄就绪 / 释放时回调，便于外部联动移除高亮。 */
  onViewReady?: (view: FoliateViewHandle | null) => void;
  /** 注册翻页命令，供键盘左右翻页。 */
  onNavReady?: (nav: StageNav | null) => void;
  /** 打开时从文件提取到新的内嵌元数据并写回书库后回调。 */
  onBookUpdated?: (book: BookMeta) => void;
  /** 上报按书脊方向 / 语言自动判断出的方向（true 为从右往左）。 */
  onDirectionResolved?: (autoRtl: boolean) => void;
}

/** 按阅读顺序翻页：foliate 的 prev/next 会尊重 RTL 与书脊方向。 */
function foliatePrev(view: FoliateViewHandle): void {
  try {
    void Promise.resolve(view.prev()).catch(() => {});
  } catch {
    view.goLeft();
  }
}

function foliateNext(view: FoliateViewHandle): void {
  try {
    void Promise.resolve(view.next()).catch(() => {});
  } catch {
    view.goRight();
  }
}

function isFixedLayoutView(view: FoliateViewHandle): boolean {
  return Boolean(view.isFixedLayout || view.book?.rendition?.layout === "pre-paginated");
}

/** 文字书三套主题的页面配色，画布底色与正文注入共用，保证页与舞台浑然一体。 */
const PAGE_PALETTE: Record<ResolvedTheme, { bg: string; fg: string; link: string }> = {
  light: { bg: "#f6f4ef", fg: "#26221c", link: "#477346" },
  dark: { bg: "#1c1a17", fg: "#ece6da", link: "#8fbf8e" },
  sepia: { bg: "#f4ecd8", fg: "#3b3022", link: "#8a5a1f" },
  contrast: { bg: "#ffffff", fg: "#000000", link: "#005a9c" },
};

/** 文字书显示方式选项（底栏与设置页共用顺序）。 */
const TEXT_LAYOUTS: TextLayout[] = ["single", "spread", "scroll"];

/**
 * 分页模式的页面高度上限：默认栏宽 720px 配 960px 页高（约 3:4），
 * 避免高分屏或竖屏窗口把单栏/双栏拉成过长的 A4 竖条，减少一页塞得过满或底部留白失衡。
 * 滚动模式不使用该上限。
 */
const PAGED_MAX_BLOCK = "960px";

/**
 * 把显示方式写入 foliate 分页元素：单栏翻页 = 分页流 + 最多 1 栏；双栏翻页 = 最多 2 栏（宽屏并排）；
 * 连续滚动 = flow="scrolled"。属性未变化时不重复写入，避免触发多余的整章重排。
 */
function applyTextLayout(view: FoliateViewHandle, layout: TextLayout): void {
  try {
    // 固定版式 / 混合版式按图片原比例整页显示，不能被栏宽、流式属性干预。
    if (isFixedLayoutView(view)) return;
    const renderer = view.renderer;
    if (!renderer || typeof renderer.setAttribute !== "function") return;
    if (layout === "scroll") {
      if (renderer.getAttribute("flow") !== "scrolled") renderer.setAttribute("flow", "scrolled");
      if (renderer.getAttribute("max-inline-size") !== null) {
        renderer.removeAttribute("max-inline-size");
      }
      if (renderer.getAttribute("max-block-size") !== null) {
        renderer.removeAttribute("max-block-size");
      }
    } else {
      if (renderer.getAttribute("flow") === "scrolled") renderer.removeAttribute("flow");
      if (renderer.getAttribute("max-block-size") !== PAGED_MAX_BLOCK) {
        renderer.setAttribute("max-block-size", PAGED_MAX_BLOCK);
      }
      const cols = layout === "spread" ? "2" : "1";
      if (renderer.getAttribute("max-column-count") !== cols) {
        renderer.setAttribute("max-column-count", cols);
      }
      // 双栏时把单栏最大宽度收窄到 600px：常见窗口宽度下两栏才能并排放下，
      // 单栏则移除覆盖，恢复内核默认的 720px 舒适行宽。
      if (layout === "spread") {
        if (renderer.getAttribute("max-inline-size") !== "600px") {
          renderer.setAttribute("max-inline-size", "600px");
        }
      } else if (renderer.getAttribute("max-inline-size") !== null) {
        renderer.removeAttribute("max-inline-size");
      }
    }
  } catch {
    // 属性切换失败保留当前显示方式，不阻断阅读。
  }
}

/** 把字号 / 行距 / 字体 / 正文配色注入当前文字书样式；失败不阻断阅读。 */
function applyTypography(
  view: FoliateViewHandle,
  px: number,
  lineHeight: number,
  resolved: ResolvedTheme,
  font: ReadFont,
): void {
  try {
    // 固定版式页面有自带配色与字体，不注入正文字号 / 主题色，避免破坏整页画面。
    if (isFixedLayoutView(view)) return;
    const { bg, fg, link } = PAGE_PALETTE[resolved];
    const fontFamily = readFontStack(font);
    // 背景必须带 !important：paginator 会把 body 背景改成 none 并把页底交给分页层绘制，
    // 而分页层捕获的是注入样式的旧背景（常为书内白色），深色主题下会出现“白底浅字”。
    // 同时覆盖书内自带的深色字 / 浅色底，保证正文在任意主题下可读。
    view.renderer?.setStyles?.(
      `
      html { background: ${bg} !important; color-scheme: ${resolved === "dark" ? "dark" : "light"}; }
      body {
        font-size: ${px}px;
        line-height: ${lineHeight};
        background: ${bg} !important;
        color: ${fg} !important;
      }
      body, body * { font-family: ${fontFamily} !important; }
      body *:not(a) { color: inherit !important; background-color: transparent !important; }
      a, a * { color: ${link} !important; }
      `,
    );
  } catch {
    // 样式注入失败沿用内核默认排版。
  }
}

export function FoliateStage({
  book,
  theme,
  onCoverSaved,
  onProgress,
  onViewReady,
  onNavReady,
  onBookUpdated,
  onDirectionResolved,
}: FoliateStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewHandle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [meta, setMeta] = useState<{ title: string; author: string } | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [tocHref, setTocHref] = useState("");
  const [fraction, setFraction] = useState(0);
  const [selection, setSelection] = useState<FoliateSelection | null>(null);
  const [fontSize, setFontSize] = useState(getReadFontSize);
  const [lineHeight, setLineHeight] = useState(getReadLineHeight);
  const [font, setFont] = useState<ReadFont>(getReadFont);
  const [layout, setLayout] = useState<TextLayout>(getTextLayout);
  const [fixedLayout, setFixedLayout] = useState(false);
  /** 文件自身声明的方向（书脊 page-progression-direction / 语言）；手动覆盖不改变它。 */
  const [autoRtl, setAutoRtl] = useState(false);
  const directionSetting = book.readingDirection ?? "auto";
  const rtl = resolveRtl(directionSetting, autoRtl);
  const rtlRef = useRef(rtl);
  rtlRef.current = rtl;
  /** 正文书写方向探测结果（竖排 / RTL），与书脊和语言元数据共同决定自动方向。 */
  const docRtlRef = useRef(false);
  const directionSettingRef = useRef(directionSetting);
  directionSettingRef.current = directionSetting;
  /** 固定版式改翻页方向时需要重新打开以重建双页排布；用计数触发重开。 */
  const [reloadTick, setReloadTick] = useState(0);
  const lastBookIdRef = useRef<string | null>(null);
  const prevDirectionSettingRef = useRef(directionSetting);
  const wheelLockRef = useRef(0);

  // 外层画布空白区（固定版式留白、页边距）也响应点击翻页；iframe 内的点击由内核文档监听处理。
  const onStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element | null)?.closest?.("a, button, input, select, textarea")) return;
    if (window.getSelection()?.toString().trim()) return;
    const current = viewRef.current;
    if (!current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (e.clientX - rect.left) / rect.width;
    if (ratio >= 1 / 3 && ratio <= 2 / 3) {
      dispatchChromeToggle();
      return;
    }
    if (current.renderer?.getAttribute("flow") === "scrolled") return;
    const next = rtlRef.current ? ratio < 1 / 3 : ratio > 2 / 3;
    if (next) foliateNext(current);
    else foliatePrev(current);
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<FoliateSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeCfi, setActiveCfi] = useState<string | null>(null);
  const onCoverRef = useRef(onCoverSaved);
  onCoverRef.current = onCoverSaved;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onViewReadyRef = useRef(onViewReady);
  onViewReadyRef.current = onViewReady;
  const onNavReadyRef = useRef(onNavReady);
  onNavReadyRef.current = onNavReady;
  const onBookUpdatedRef = useRef(onBookUpdated);
  onBookUpdatedRef.current = onBookUpdated;
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const lineHeightRef = useRef(lineHeight);
  lineHeightRef.current = lineHeight;
  const fontRef = useRef(font);
  fontRef.current = font;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const fractionRef = useRef(fraction);
  fractionRef.current = fraction;
  const resolved = resolveTheme(theme);
  const resolvedRef = useRef(resolved);
  resolvedRef.current = resolved;
  const searchingRef = useRef(false);

  // 设置页修改字号 / 行距 / 显示方式后，重读本地偏好并触发下方重排 effect，无需重新进入书籍。
  useEffect(() => {
    const onPreferenceChanged = () => {
      setFontSize(getReadFontSize());
      setLineHeight(getReadLineHeight());
      setFont(getReadFont());
      setLayout(getTextLayout());
    };
    window.addEventListener("vinereader:preference-changed", onPreferenceChanged);
    return () =>
      window.removeEventListener("vinereader:preference-changed", onPreferenceChanged);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let relocateHandler: ((e: Event) => void) | null = null;
    let loadHandler: ((e: Event) => void) | null = null;
    const docHandlers: Array<{ doc: Document; type: string; handler: EventListener }> = [];
    const container = containerRef.current;
    if (!container) return;

    const sameBook = lastBookIdRef.current === book.id;
    if (!sameBook) {
      fractionRef.current = 0;
      setAutoRtl(false);
    }
    docRtlRef.current = false;
    // 同一本书因方向变化重新打开时沿用当前进度；首次打开读本地书库里的进度。
    const resumeFraction =
      sameBook && fractionRef.current > 0.001 ? fractionRef.current : book.progress;
    lastBookIdRef.current = book.id;

    setError(null);
    setLoading(true);
    setFixedLayout(false);

    /** 翻页模式下滚轮 / 触控板轻扫翻一页；连续滚动模式放行原生滚动。 */
    const applyWheel = (delta: number): boolean => {
      const current = viewRef.current;
      if (!current) return false;
      if (current.renderer?.getAttribute("flow") === "scrolled") return false;
      if (Math.abs(delta) < 4) return false;
      const now = performance.now();
      if (now - wheelLockRef.current < 220) return true;
      wheelLockRef.current = now;
      if (delta > 0) foliateNext(current);
      else foliatePrev(current);
      return true;
    };
    const onOuterWheel: EventListener = (raw) => {
      const ev = raw as WheelEvent;
      if (ev.ctrlKey) return;
      const delta = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
      if (applyWheel(delta)) ev.preventDefault();
    };
    container.addEventListener("wheel", onOuterWheel, { passive: false });

    const saveCover = async (bookId: string, cover: Blob) => {
      try {
        const buf = new Uint8Array(await cover.arrayBuffer());
        const ext = extFromBlob(cover);
        const path = await call<string>("save_cover", {
          bookId,
          bytes: Array.from(buf),
          ext,
        });
        if (!cancelled) onCoverRef.current?.(bookId, path);
      } catch {
        // 封面缺失或提取失败不阻断阅读，后续可手动重新提取。
      }
    };

    // 回显已保存的高亮批注；锚点失效的条目跳过，不阻断阅读。
    const restoreHighlights = async (view: FoliateViewHandle) => {
      try {
        const list = await listAnnotations(book.id);
        for (const item of list) {
          if (item.kind !== "highlight") continue;
          let anchor: AnnotationAnchor = {};
          try {
            anchor = JSON.parse(item.anchor) as AnnotationAnchor;
          } catch {
            continue;
          }
          if (typeof anchor.loc !== "string" || !anchor.loc) continue;
          try {
            await view.addAnnotation({ value: FOLIATE_SEARCH_PREFIX + anchor.loc });
          } catch {
            // 锚点随版本失效，忽略。
          }
        }
      } catch {
        // 批注读取失败不阻断阅读。
      }
    };

    (async () => {
      try {
        const file = await readBookFile(book.filePath);
        if (cancelled) return;
        const view = mountFoliateView(container);
        viewRef.current = view;
        onViewReadyRef.current?.(view);
        onNavReadyRef.current?.({
          prev: () => {
            const current = viewRef.current;
            if (current) foliatePrev(current);
          },
          next: () => {
            const current = viewRef.current;
            if (current) foliateNext(current);
          },
          isRtl: () => rtlRef.current,
          goToFraction: (frac) => {
            void viewRef.current?.goToFraction(Math.min(1, Math.max(0, frac)))?.catch?.(() => {});
          },
        });

        relocateHandler = (e: Event) => {
          const detail = (e as CustomEvent<{
            fraction?: number;
            tocItem?: { href?: string };
          }>).detail;
          const frac = detail?.fraction;
          if (typeof frac === "number" && Number.isFinite(frac)) {
            setFraction(frac);
            onProgressRef.current?.(book.id, frac);
          }
          // 目录下拉跟随当前章节；tocItem 缺失时保持原选中态。
          const tocHref = detail?.tocItem?.href;
          if (tocHref) setTocHref(tocHref);
        };
        view.addEventListener("relocate", relocateHandler);

        // 章节文档内 mouseup 读取当前选区；click 在左右两侧空白区翻页（RTL 自动对调方向）。
        loadHandler = (e: Event) => {
          const detail = (e as CustomEvent<{ doc: Document }>).detail;
          const doc = detail?.doc;
          if (!doc) return;
          // 章节样式加载后再做一次方向探测：部分竖排（vertical-rl）或阿拉伯 / 希伯来
          // EPUB 的 OPF 没写 page-progression-direction，只能从正文书写方向判断。
          try {
            const body = doc.body || doc.documentElement;
            const cs = body && doc.defaultView ? doc.defaultView.getComputedStyle(body) : null;
            const writingMode = cs?.writingMode || "";
            const direction = cs?.direction || "";
            if (direction === "rtl" || (writingMode.includes("vertical") && writingMode.includes("rl"))) {
              docRtlRef.current = true;
              setAutoRtl(true);
            }
          } catch {
            // 样式不可读时沿用书脊 / 语言元数据判断。
          }
          // 切换章节后旧选区已失效，清掉残留的浮动条。
          setSelection(null);
          const mouseupHandler: EventListener = () => setSelection(readFoliateSelection(view));
          const clickHandler: EventListener = (rawEvent) => {
            const ev = rawEvent as MouseEvent;
            if (ev.defaultPrevented || ev.button !== 0) return;
            if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
            const target = ev.target as Element | null;
            if (
              target?.closest?.(
                "a, button, input, textarea, select, label, summary, audio, video, [contenteditable='true']",
              )
            ) {
              return;
            }
            // 正在拖选文字或已有选区时不翻页。
            const sel = doc.defaultView?.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim()) return;
            const current = viewRef.current;
            if (!current) return;
            const width = doc.documentElement?.clientWidth || 0;
            if (width <= 0) return;
            const ratio = ev.clientX / width;
            if (ratio >= 1 / 3 && ratio <= 2 / 3) {
              dispatchChromeToggle();
              return;
            }
            if (current.renderer?.getAttribute("flow") === "scrolled") return;
            // 阅读顺序：LTR 右/左三分区 = 下一页/上一页；RTL 相反（支持单本书手动覆盖）。
            const next = rtlRef.current ? ratio < 1 / 3 : ratio > 2 / 3;
            if (next) foliateNext(current);
            else foliatePrev(current);
          };
          const wheelHandler: EventListener = (rawEvent) => {
            const ev = rawEvent as WheelEvent;
            if (ev.ctrlKey) return;
            const delta = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
            if (applyWheel(delta)) ev.preventDefault();
          };
          doc.addEventListener("mouseup", mouseupHandler);
          doc.addEventListener("click", clickHandler);
          doc.addEventListener("wheel", wheelHandler, { passive: false });
          docHandlers.push({ doc, type: "mouseup", handler: mouseupHandler });
          docHandlers.push({ doc, type: "click", handler: clickHandler });
          docHandlers.push({ doc, type: "wheel", handler: wheelHandler });
          applyTypography(
            view,
            fontSizeRef.current,
            lineHeightRef.current,
            resolvedRef.current,
            fontRef.current,
          );
        };
        view.addEventListener("load", loadHandler);

        const override = directionSettingRef.current;
        await view.open(
          file,
          override === "ltr" || override === "rtl" ? { dir: override } : undefined,
        );
        if (cancelled) return;
        // 先写入显示方式（默认单栏翻页），再定位到上次阅读位置。
        applyTextLayout(view, layoutRef.current);

        // 重新打开时回到上次阅读位置；进度为 0 / 无效 / 接近末尾时从首页开始。
        // foliate 的 open() 只完成装载，必须再导航一次才会真正渲染出首屏内容。
        const saved = resumeFraction;
        if (Number.isFinite(saved) && saved > 0.001 && saved < 0.999) {
          try {
            await view.goToFraction(saved);
          } catch {
            // 进度锚点失效时回退首页，不阻断阅读。
            await view.goTo(0);
          }
        } else {
          await view.goTo(0);
        }
        if (cancelled) return;
        void restoreHighlights(view);

        const m = view.book?.metadata;
        // 自动方向：书脊 page-progression-direction 优先，其次语言元数据；
        // originalDir 保留文件原始声明，不受手动覆盖影响。
        const originalRtl =
          view.originalDir === "rtl" || isRtlLanguage(m?.language) || docRtlRef.current;
        setFixedLayout(isFixedLayoutView(view));
        setAutoRtl(originalRtl);
        setMeta({ title: metadataTitle(m), author: metadataCreator(m) });
        setToc(flattenToc(view.book?.toc));
        setTocHref("");
        setLoading(false);
        // 旧入库记录可能还没保存出版信息，打开时从内核解析结果补写回库（空值不覆盖已有字段）。
        const embedded = extractEmbeddedFromFoliate(m);
        const existing = book.embeddedMeta;
        const needsMeta =
          !existing ||
          (!existing.publisher &&
            !existing.description &&
            !existing.language &&
            !(existing.subjects && existing.subjects.length > 0));
        if (embedded && needsMeta) {
          void (async () => {
            try {
              const updated = await call<BookMeta | null>("save_embedded_meta", {
                bookId: book.id,
                meta: embedded,
              });
              if (updated && !cancelled) onBookUpdatedRef.current?.(updated);
            } catch {
              // 元数据补写失败不阻断阅读。
            }
          })();
        }
        const cover = await view.book?.getCover?.();
        if (cover && cover.size > 0) void saveCover(book.id, cover);
      } catch (e) {
        setLoading(false);
        const msg = e instanceof Error ? e.message : String(e);
        if (!cancelled) {
          setError(msg);
          reportOpenFailure({
            bookId: book.id,
            title: book.title,
            format: book.format,
            filePath: book.filePath,
            phase: "foliate 打开",
            message: msg,
          });
          // 打开失败时释放内核实例并清空画布，避免残留半渲染内容。
          try {
            viewRef.current?.close?.();
          } catch {
            // 释放失败不影响错误提示。
          }
          viewRef.current = null;
          container.replaceChildren();
        }
      }
    })();

    return () => {
      cancelled = true;
      container.removeEventListener("wheel", onOuterWheel);
      if (relocateHandler) viewRef.current?.removeEventListener("relocate", relocateHandler);
      if (loadHandler) viewRef.current?.removeEventListener("load", loadHandler);
      for (const { doc, type, handler } of docHandlers) {
        doc.removeEventListener(type, handler);
      }
      viewRef.current?.clearSearch();
      onViewReadyRef.current?.(null);
      onNavReadyRef.current?.(null);
      container.replaceChildren();
      viewRef.current = null;
    };
  }, [book.filePath, book.id, reloadTick]);

  // 单本书翻页方向变化：流式书立即生效；固定版式书重建双页排布，保留当前进度。
  useEffect(() => {
    const prevSetting = prevDirectionSettingRef.current;
    prevDirectionSettingRef.current = directionSetting;
    const view = viewRef.current;
    if (view?.book) {
      view.book.dir = rtl ? "rtl" : "ltr";
      if (prevSetting !== directionSetting && fixedLayout) {
        setReloadTick((t) => t + 1);
      }
    }
    onDirectionResolved?.(autoRtl);
  }, [directionSetting, rtl, autoRtl, fixedLayout, onDirectionResolved]);

  // 字号 / 行距 / 主题变化时重新注入当前章节样式。
  useEffect(() => {
    const view = viewRef.current;
    if (view) applyTypography(view, fontSize, lineHeight, resolved, font);
  }, [fontSize, lineHeight, resolved, font]);

  // 显示方式变化时切换分页属性；切换后重排并尽量回到切换前的阅读进度。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const keep = fractionRef.current;
    applyTextLayout(view, layout);
    if (keep > 0.001 && keep < 0.999) {
      const timer = window.setTimeout(() => {
        if (viewRef.current !== view) return;
        try {
          void Promise.resolve(view.goToFraction(keep)).catch(() => {});
        } catch {
          // 锚点失效时停留在内核重排后的位置。
        }
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [layout]);

  const stepFontSize = (dir: 1 | -1) => {
    const current = FONT_SIZE_STEPS.indexOf(fontSize as (typeof FONT_SIZE_STEPS)[number]);
    const base = current < 0 ? 2 : current;
    const nextIdx = Math.min(FONT_SIZE_STEPS.length - 1, Math.max(0, base + dir));
    const px = FONT_SIZE_STEPS[nextIdx];
    setFontSize(px);
    setReadFontSize(px);
  };

  const stepLineHeight = (dir: 1 | -1) => {
    const current = LINE_HEIGHT_STEPS.indexOf(lineHeight as (typeof LINE_HEIGHT_STEPS)[number]);
    const base = current < 0 ? 2 : current;
    const nextIdx = Math.min(LINE_HEIGHT_STEPS.length - 1, Math.max(0, base + dir));
    const value = LINE_HEIGHT_STEPS[nextIdx];
    setLineHeight(value);
    setReadLineHeight(value);
  };

  // 全书检索：收集命中并由内核绘制高亮；检索中忽略重复触发。
  const runSearch = async (raw: string) => {
    const view = viewRef.current;
    const q = raw.trim();
    if (!view || !q || searchingRef.current) return;
    searchingRef.current = true;
    setSearching(true);
    setActiveCfi(null);
    try {
      setHits(await collectSearchHits(view.search({ query: q })));
    } catch {
      setHits([]);
    } finally {
      searchingRef.current = false;
      setSearching(false);
    }
  };

  const jumpToHit = (hit: FoliateSearchHit) => {
    setActiveCfi(hit.cfi);
    void viewRef.current?.goTo(hit.cfi);
  };

  const closeSearch = () => {
    viewRef.current?.clearSearch();
    setSearchOpen(false);
    setHits([]);
    setQuery("");
    setActiveCfi(null);
  };

  const saveHighlight = async () => {
    const sel = selection;
    const view = viewRef.current;
    if (!sel || !view) return;
    try {
      await upsertAnnotation({
        bookId: book.id,
        kind: "highlight",
        anchor: JSON.stringify({ loc: sel.cfi, fraction }),
        excerpt: sel.excerpt,
        note: "",
      });
      await view.addAnnotation({ value: FOLIATE_SEARCH_PREFIX + sel.cfi });
      setSelection(null);
    } catch {
      // 保存失败不阻断阅读，可重新选区。
    }
  };

  const unsupported = !FOLIATE_FORMATS.has(book.format);

  const sizeIndex = FONT_SIZE_STEPS.indexOf(fontSize as (typeof FONT_SIZE_STEPS)[number]);
  const isMinSize = sizeIndex <= 0;
  const isMaxSize = sizeIndex >= FONT_SIZE_STEPS.length - 1;

  const lineIndex = LINE_HEIGHT_STEPS.indexOf(lineHeight as (typeof LINE_HEIGHT_STEPS)[number]);
  const isMinLine = lineIndex <= 0;
  const isMaxLine = lineIndex >= LINE_HEIGHT_STEPS.length - 1;

  const changeLayout = (next: TextLayout) => {
    setLayout(next);
    setTextLayout(next);
  };

  return (
    <div className="stage-wrap">
      {!error && !loading && (
        <>
          {selection && (
            <div className="selection-bar">
              <span className="selection-excerpt" title={selection.excerpt}>
                {selection.excerpt}
              </span>
              <button type="button" className="nav-btn primary" onClick={saveHighlight}>
                添加高亮
              </button>
              <button type="button" className="nav-btn" onClick={() => setSelection(null)}>
                取消
              </button>
            </div>
          )}
          {searchOpen && (
            <div className="search-panel">
              <div className="search-bar">
                <input
                  className="shelf-search"
                  type="search"
                  placeholder="搜索本书内容"
                  value={query}
                  autoFocus
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void runSearch(query);
                  }}
                  aria-label="书内搜索关键词"
                />
                <button
                  type="button"
                  className="nav-btn primary"
                  disabled={searching}
                  onClick={() => void runSearch(query)}
                >
                  {searching ? "搜索中…" : "搜索"}
                </button>
                <span className="search-count">{hits.length > 0 ? `${hits.length} 条` : ""}</span>
                <button type="button" className="nav-btn" aria-label="关闭搜索" onClick={closeSearch}>
                  ✕
                </button>
              </div>
              {hits.length > 0 && (
                <ul className="search-results">
                  {hits.map((hit, i) => (
                    <li key={`${hit.cfi}-${i}`}>
                      <button
                        type="button"
                        className={`search-result${activeCfi === hit.cfi ? " active" : ""}`}
                        onClick={() => jumpToHit(hit)}
                      >
                        <span className="search-result-excerpt" title={hit.excerpt}>
                          {hit.excerpt}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      {/* 画布容器始终挂载：foliate-view 必须挂在真实 DOM 上才能打开与排版。
          加载中 / 失败时仅隐藏（失败时折叠占位），loading 态改为覆盖层，避免首屏容器缺失导致永远停在打开中。 */}
      <div
        className="stage-canvas stage-canvas--reader"
        ref={containerRef}
        onClick={onStageClick}
        style={{
          visibility: !error && !loading ? "visible" : "hidden",
          display: error ? "none" : undefined,
          background: PAGE_PALETTE[resolved].bg,
        }}
        aria-busy={loading}
      />
      {error && (
        <StageError
          book={book}
          phase="foliate 打开"
          message={error}
          prefix={
            unsupported
              ? `暂不支持 ${book.format.toUpperCase()} 格式`
              : "打开失败"
          }
        />
      )}
      {!error && loading && (
        <div className="stage-loading" role="status">
          正在打开…
        </div>
      )}
      {!error && !loading && (
        <>
          <div className="stage-nav stage-nav--cols">
            <div className="stage-nav-main">
              <button
                type="button"
                className="nav-btn"
                onClick={() => {
                  const v = viewRef.current;
                  if (v) foliatePrev(v);
                }}
              >
                {rtl ? "上一页 →" : "← 上一页"}
              </button>
              <span
                className="stage-meta"
                title={[
                  meta?.title || book.title,
                  meta?.author || book.author,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                {meta?.title || book.title}
                {meta?.author ? ` · ${meta.author}` : book.author ? ` · ${book.author}` : ""}
              </span>
              <button
                type="button"
                className="nav-btn"
                onClick={() => {
                  const v = viewRef.current;
                  if (v) foliateNext(v);
                }}
              >
                {rtl ? "← 下一页" : "下一页 →"}
              </button>
            </div>
            <div className="stage-nav-tools">
              {!fixedLayout && (
                <>
              <div className="tool-group" aria-label="字号调节">
                <button
                  type="button"
                  className="tool-btn"
                  aria-label="减小字号"
                  disabled={isMinSize}
                  onClick={() => stepFontSize(-1)}
                >
                  A−
                </button>
                <span className="tool-value" title="字号">{fontSize}</span>
                <button
                  type="button"
                  className="tool-btn"
                  aria-label="增大字号"
                  disabled={isMaxSize}
                  onClick={() => stepFontSize(1)}
                >
                  A+
                </button>
              </div>
              <div className="tool-group" aria-label="行距调节">
                <span className="tool-label">行距</span>
                <button
                  type="button"
                  className="tool-btn"
                  aria-label="减小行距"
                  disabled={isMinLine}
                  onClick={() => stepLineHeight(-1)}
                >
                  −
                </button>
                <span className="tool-value" title="行距">{lineHeight.toFixed(1)}</span>
                <button
                  type="button"
                  className="tool-btn"
                  aria-label="增大行距"
                  disabled={isMaxLine}
                  onClick={() => stepLineHeight(1)}
                >
                  +
                </button>
              </div>
              <select
                className="shelf-select tool-select tool-select--layout"
                value={layout}
                aria-label="显示方式"
                title="显示方式"
                onChange={(e) => changeLayout(e.target.value as TextLayout)}
              >
                {TEXT_LAYOUTS.map((value) => (
                  <option key={value} value={value}>
                    {TEXT_LAYOUT_LABEL[value]}
                  </option>
                ))}
              </select>
                </>
              )}
              <button
                type="button"
                className="nav-btn"
                aria-pressed={searchOpen}
                onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
              >
                搜索
              </button>
              {toc.length > 0 && (
                <select
                  className="shelf-select tool-select"
                  value={tocHref}
                  aria-label="章节目录"
                  onChange={(e) => {
                    const href = e.target.value;
                    setTocHref(href);
                    void viewRef.current?.goTo(href);
                  }}
                >
                  <option value="">目录</option>
                  {toc.map((it, i) => (
                    <option key={i} value={it.href}>
                      {it.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
