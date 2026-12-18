import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import { bytesToUint8 } from "../lib/reader";
import { detectRtlText, resolveRtl } from "../lib/readingDirection";
import { reportOpenFailure } from "../lib/diagnostics";
import { StageError } from "../components/StageError";
import {
  TXT_LAYOUT_LABEL,
  getReadFont,
  getReadFontSize,
  getReadLineHeight,
  getTxtLayout,
  readFontStack,
  setTxtLayout,
  type ReadFont,
  type TxtLayout,
} from "../lib/settings";
import { dispatchChromeToggle } from "../lib/readerChrome";
import type { StageNav } from "../types/view";

interface TxtStageProps {
  book: BookMeta;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
  /** 注册翻页命令，供键盘左右翻页调用。 */
  onNavReady?: (nav: StageNav | null) => void;
  /** 上报按正文语言粗略判断出的方向（true 为从右往左）。 */
  onDirectionResolved?: (autoRtl: boolean) => void;
}

/** 常用简体汉字集合，用于在 GB18030 / Big5 / Shift_JIS 等候选解码中挑选最像正常文本的一种。 */
const COMMON_HAN =
  "的一是了我不人在他有这上们来到时大地为子中你说生国年着就那和要她出也得里后自以会家可下而过天去能对小多然于心学么之都好看起发当没成只如事把还用第样道想作种开美总从无情己面最女但现前些所同日手又行意动方期它头经长儿回位分爱老因很给名法间斯知世什两次使身者被高已亲其进此话常与活正感";

function scoreDecoded(text: string): number {
  let score = 0;
  const sample = text.slice(0, 3000);
  for (const ch of sample) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\uFFFD") score -= 6;
    else if (code < 0x20 && ch !== "\n" && ch !== "\r" && ch !== "\t") score -= 3;
    else if (COMMON_HAN.includes(ch)) score += 3;
    else if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff)) score += 1;
    else if (code >= 0x20 && code <= 0x7e) score += 0.4;
    else if (ch === "\n" || ch === "\r" || ch === "\t") score += 0.2;
  }
  return score;
}

function decodeWith(bytes: Uint8Array, encoding: string, fatal = false): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 解码文本字节：优先识别 BOM 与 UTF-16 零字节特征，再在 UTF-8 / GB18030 / Big5 / Shift_JIS
 * 候选中按可读程度评分选择；中文旧 TXT 常见 GBK / Big5，避免统一按 UTF-8 解出乱码。
 */
function decodeBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      const text = decodeWith(bytes.subarray(2), "utf-16le");
      if (text !== null) return text;
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      const text = decodeWith(bytes.subarray(2), "utf-16be");
      if (text !== null) return text;
    }
  }
  // 无 BOM 的 UTF-16：ASCII / 换行在奇偶位留下大量零字节。
  if (bytes.length >= 8) {
    const head = bytes.subarray(0, Math.min(512, bytes.length));
    let evenZero = 0;
    let oddZero = 0;
    for (let i = 0; i < head.length; i++) {
      if (head[i] === 0) {
        if (i % 2 === 0) evenZero += 1;
        else oddZero += 1;
      }
    }
    const half = head.length / 2;
    if (oddZero / half > 0.35 && evenZero / half < 0.05) {
      const text = decodeWith(bytes, "utf-16le");
      if (text !== null) return text.replace(/^\uFEFF/, "");
    }
    if (evenZero / half > 0.35 && oddZero / half < 0.05) {
      const text = decodeWith(bytes, "utf-16be");
      if (text !== null) return text.replace(/^\uFEFF/, "");
    }
  }

  const utf8 = decodeWith(bytes, "utf-8", true);
  if (utf8 !== null) return utf8.replace(/^\uFEFF/, "");

  let best = "";
  let bestScore = -Infinity;
  for (const encoding of ["utf-8", "gb18030", "big5", "shift_jis"]) {
    const text = decodeWith(bytes, encoding);
    if (text === null) continue;
    const score = scoreDecoded(text);
    if (score > bestScore) {
      bestScore = score;
      best = text;
    }
  }
  return best.replace(/^\uFEFF/, "");
}

/** 首批与每批渲染的段落数；长文分批追加，避免一次性挂载海量节点。 */
const BATCH = 60;
/** 翻页排版时正文区的左右内边距之和（与 CSS 保持一致），用于计算单页列宽。 */
const TXT_PAGE_PAD_H = 80;
const TXT_LAYOUTS: TxtLayout[] = ["paged", "scroll"];

export function TxtStage({ book, onProgress, onNavReady, onDirectionResolved }: TxtStageProps) {
  const [text, setText] = useState("");
  const [autoRtl, setAutoRtl] = useState(false);
  const rtl = resolveRtl(book.readingDirection, autoRtl);
  const rtlRef = useRef(rtl);
  rtlRef.current = rtl;
  const wheelLockRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(BATCH);
  const [fontSize, setFontSize] = useState(getReadFontSize);
  const [lineHeight, setLineHeight] = useState(getReadLineHeight);
  const [font, setFont] = useState<ReadFont>(getReadFont);
  const [layout, setLayout] = useState<TxtLayout>(getTxtLayout);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [percent, setPercent] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const fractionRef = useRef(0);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const totalRef = useRef(0);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onNavRef = useRef(onNavReady);
  onNavRef.current = onNavReady;

  // 设置页修改字号 / 行距 / 显示方式后，重读本地偏好实时重排，无需重新进入文本。
  useEffect(() => {
    const onPreferenceChanged = () => {
      setFontSize(getReadFontSize());
      setLineHeight(getReadLineHeight());
      setFont(getReadFont());
      setLayout(getTxtLayout());
    };
    window.addEventListener("vinereader:preference-changed", onPreferenceChanged);
    return () =>
      window.removeEventListener("vinereader:preference-changed", onPreferenceChanged);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setLoading(true);
    call<unknown>("read_file_bytes", { path: book.filePath })
      .then((raw) => {
        if (cancelled) return;
        const decoded = decodeBytes(bytesToUint8(raw));
        setText(decoded);
        setAutoRtl(detectRtlText(decoded));
        setLoading(false);
        const total = decoded.split(/\r?\n/).length;
        totalRef.current = total;
        const saved = book.progress;
        fractionRef.current = Number.isFinite(saved) && saved > 0.001 ? saved : 0;
        // 重新打开时定位到上次读到的段落；先把批次加载到覆盖目标段落。
        if (total > 1 && Number.isFinite(saved) && saved > 0.001) {
          const target = Math.min(total - 1, Math.round(saved * (total - 1)));
          setLoaded(Math.min(total, Math.max(BATCH, Math.ceil((target + 1) / BATCH) * BATCH)));
        } else {
          setLoaded(BATCH);
        }
      })
      .catch((e) => {
        setLoading(false);
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        reportOpenFailure({
          bookId: book.id,
          title: book.title,
          format: book.format,
          filePath: book.filePath,
          phase: "文本读取",
          message: msg,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [book.filePath]);

  const ready = !error && !loading;

  // 监听正文容器尺寸：翻页列宽与窗口宽度绑定，窗口缩放后重排。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !ready) return;
    const update = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  /** 当前布局下单页正文的列宽（px）。 */
  const pageWidth = () => Math.max(240, size.w - TXT_PAGE_PAD_H);

  /**
   * 根据滚动容器当前尺寸估算翻页总页数与当前页码。
   * 多列布局每页内容宽 = 容器宽 − 左右内边距，列间距 = 左右内边距之和，
   * 因此相邻两页起点间距（翻页步长 stride）恰好等于容器宽度，下一页不会露出边缘。
   */
  const measurePaged = (el: HTMLDivElement) => {
    const stride = Math.max(240, size.w);
    const max = Math.max(0, el.scrollWidth - el.clientWidth);
    const count = Math.max(1, Math.round(max / stride) + 1);
    const cur = Math.min(count - 1, Math.max(0, Math.round(el.scrollLeft / stride)));
    return { count, cur, stride };
  };

  // 按当前进度比例恢复位置：首次打开、切换显示方式、字号 / 行距重排、窗口缩放后都尽量回到原处。
  useEffect(() => {
    if (!ready || !text || size.w === 0) return;
    const el = scrollRef.current;
    if (!el) return;
    const frac = Math.min(1, Math.max(0, fractionRef.current));
    if (layout === "paged") {
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      el.scrollLeft = frac * max;
    } else {
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = frac * max;
    }
  }, [ready, text, layout, size.w, size.h, fontSize, lineHeight, loaded === BATCH]);

  // 滚动接近末尾时追加下一批段落；根容器为滚动区本身（仅连续滚动模式使用哨兵）。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || layout !== "scroll") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setLoaded((n) => n + BATCH);
      },
      { root: scrollRef.current, rootMargin: "600px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [loaded, layout]);

  // 翻页模式下页面很少时自动追加下一批，直到形成可翻的多页或加载完毕。
  useEffect(() => {
    if (!ready || !text || layout !== "paged" || size.w === 0) return;
    const el = scrollRef.current;
    if (!el) return;
    const { count } = measurePaged(el);
    if (count <= 2 && loadedRef.current < totalRef.current) {
      setLoaded((n) => Math.min(totalRef.current || n + BATCH, n + BATCH));
    }
  }, [ready, text, layout, size.w, loaded]);

  // 翻页排版完成后主动同步页码 / 总页数（不依赖用户滚动触发）；
// 字体加载 / 重排可能延后改变总列数，补一次延迟测量。
  useEffect(() => {
    if (!ready || !text || layout !== "paged" || size.w === 0) return;
    const raf = window.requestAnimationFrame(() => handleScroll());
    const timer = window.setTimeout(() => handleScroll(), 350);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, text, layout, size.w, size.h, fontSize, lineHeight, loaded]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (layoutRef.current === "paged") {
      const { count, cur } = measurePaged(el);
      setPages(count);
      setPage(cur);
      const frac = count > 1 ? cur / (count - 1) : 1;
      fractionRef.current = frac;
      onProgressRef.current?.(book.id, frac);
      if (count - cur <= 2 && loadedRef.current < totalRef.current) {
        setLoaded((n) => Math.min(totalRef.current || n + BATCH, n + BATCH));
      }
    } else {
      const max = el.scrollHeight - el.clientHeight;
      const frac = max > 0 ? el.scrollTop / max : 1;
      fractionRef.current = frac;
      setPercent(Math.round(frac * 100));
      onProgressRef.current?.(book.id, frac);
    }
  };

  const prev = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (layoutRef.current === "paged") {
      const { stride, cur } = measurePaged(el);
      el.scrollLeft = Math.max(0, cur - 1) * stride;
    } else {
      el.scrollBy({ top: -el.clientHeight * 0.9, behavior: "smooth" });
    }
  };
  const next = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (layoutRef.current === "paged") {
      const { stride, cur, count } = measurePaged(el);
      el.scrollLeft = Math.min(count - 1, cur + 1) * stride;
    } else {
      el.scrollBy({ top: el.clientHeight * 0.9, behavior: "smooth" });
    }
  };

  useEffect(() => {
    onDirectionResolved?.(autoRtl);
  }, [autoRtl, onDirectionResolved]);

  // 注册翻页命令供键盘左右翻页调用。
  useEffect(() => {
    onNavRef.current?.({
      prev: () => prev(),
      next: () => next(),
      isRtl: () => rtl,
      goToFraction: (frac) => {
        const el = scrollRef.current;
        if (!el) return;
        const f = Math.min(1, Math.max(0, frac));
        if (layoutRef.current === "paged") {
          el.scrollLeft = f * Math.max(0, el.scrollWidth - el.clientWidth);
        } else {
          el.scrollTop = f * Math.max(0, el.scrollHeight - el.clientHeight);
        }
      },
    });
    return () => onNavRef.current?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, text, size.w, rtl]);

  const changeLayout = (nextLayout: TxtLayout) => {
    setLayout(nextLayout);
    setTxtLayout(nextLayout);
  };

  // 点击页面中间切换工具栏；翻页模式下点击左右两侧按阅读方向翻页，有选区时忽略。
  const onCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element | null)?.closest?.("a, button, input, select, textarea")) return;
    if (window.getSelection()?.toString().trim()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (e.clientX - rect.left) / rect.width;
    if (ratio >= 1 / 3 && ratio <= 2 / 3) {
      dispatchChromeToggle();
      return;
    }
    if (layoutRef.current !== "paged") return;
    const wantsNext = rtlRef.current ? ratio < 1 / 3 : ratio > 2 / 3;
    if (wantsNext) next();
    else prev();
  };

  // 翻页模式滚轮 / 触控板轻扫翻页；连续滚动模式保留原生滚动。
  const onCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (layoutRef.current !== "paged") return;
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < 4) return;
    const now = performance.now();
    if (now - wheelLockRef.current < 220) return;
    wheelLockRef.current = now;
    if (delta > 0) next();
    else prev();
  };

  const paragraphs = text.split(/\r?\n/);
  const visible = paragraphs.slice(0, loaded);
  const hasMore = loaded < paragraphs.length;
  const paged = layout === "paged";

  return (
    <div className="stage-wrap">
      {error && (
        <StageError
          book={book}
          phase="文本读取"
          message={error}
          prefix="打开文本失败"
        />
      )}
      {!error && loading && <div className="stage-empty">正在打开…</div>}
      {ready && (
        <>
          <div
            ref={scrollRef}
            className={`txt-scroll${paged ? " txt-scroll--paged" : ""}`}
            onScroll={handleScroll}
            onClick={onCanvasClick}
            onWheel={onCanvasWheel}
          >
            <div
              className={`txt-body${paged ? " txt-body--paged" : ""}`}
              style={{
                fontSize: `${fontSize}px`,
                lineHeight,
                fontFamily: readFontStack(font),
                ...(paged && size.w > 0 ? { columnWidth: `${pageWidth()}px` } : {}),
              }}
            >
              {visible.map((line, i) => (
                <p key={i}>{line || " "}</p>
              ))}
              {hasMore && !paged && <div ref={sentinelRef} aria-hidden="true" />}
            </div>
          </div>
          <div className="stage-nav">
            <button type="button" className="nav-btn" onClick={prev} disabled={paged && page === 0}>
              {rtl ? "上一页 →" : "← 上一页"}
            </button>
            <span className="stage-meta">
              {book.title} · {paged ? `${page + 1} / ${pages}` : `${percent}%`}
            </span>
            <select
              className="shelf-select tool-select tool-select--layout"
              value={layout}
              aria-label="显示方式"
              title="显示方式"
              onChange={(e) => changeLayout(e.target.value as TxtLayout)}
            >
              {TXT_LAYOUTS.map((value) => (
                <option key={value} value={value}>
                  {TXT_LAYOUT_LABEL[value]}
                </option>
              ))}
            </select>
            <button type="button" className="nav-btn" onClick={next}>
              {rtl ? "← 下一页" : "下一页 →"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}