import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { loadDocumentHtml } from "../lib/documents";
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

interface DocumentStageProps {
  book: BookMeta;
  onProgress?: (bookId: string, progress: number) => void;
  onNavReady?: (nav: StageNav | null) => void;
  onDirectionResolved?: (autoRtl: boolean) => void;
}

const TXT_PAGE_PAD_H = 80;
const LAYOUTS: TxtLayout[] = ["paged", "scroll"];

/** HTML / Markdown / RTF / DOCX / ODT 等文档的阅读阶段，沿用纯文本的多列翻页与连续滚动。 */
export function DocumentStage({
  book,
  onProgress,
  onNavReady,
  onDirectionResolved,
}: DocumentStageProps) {
  const [html, setHtml] = useState("");
  const [autoRtl, setAutoRtl] = useState(false);
  const rtl = resolveRtl(book.readingDirection, autoRtl);
  const rtlRef = useRef(rtl);
  rtlRef.current = rtl;
  const wheelLockRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fontSize, setFontSize] = useState(getReadFontSize);
  const [lineHeight, setLineHeight] = useState(getReadLineHeight);
  const [font, setFont] = useState<ReadFont>(getReadFont);
  const [layout, setLayout] = useState<TxtLayout>(getTxtLayout);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [percent, setPercent] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fractionRef = useRef(0);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onNavRef = useRef(onNavReady);
  onNavRef.current = onNavReady;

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
    setHtml("");
    loadDocumentHtml(book.filePath, book.format)
      .then((result) => {
        if (cancelled) return;
        setHtml(result);
        const plain = new DOMParser().parseFromString(result, "text/html").body.textContent ?? "";
        setAutoRtl(detectRtlText(plain));
        const saved = book.progress;
        fractionRef.current = Number.isFinite(saved) && saved > 0.001 ? saved : 0;
        // 纯文本类文档没有章节信息，以段落数粗略映射进度时也使用比例恢复。
        const blocks = new DOMParser().parseFromString(result, "text/html").body.childElementCount;
        if (blocks > 0 && fractionRef.current > 0) {
          setPercent(Math.round(fractionRef.current * 100));
        }
        setLoading(false);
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
          phase: "文档读取",
          message: msg,
        });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.filePath, book.format]);

  const ready = !error && !loading;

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

  const pageWidth = () => Math.max(240, size.w - TXT_PAGE_PAD_H);

  const measurePaged = (el: HTMLDivElement) => {
    const stride = Math.max(240, size.w);
    const max = Math.max(0, el.scrollWidth - el.clientWidth);
    const count = Math.max(1, Math.round(max / stride) + 1);
    const cur = Math.min(count - 1, Math.max(0, Math.round(el.scrollLeft / stride)));
    return { count, cur, stride };
  };

  // 内容渲染、切换显示方式、字号 / 行距变化或窗口缩放后，按当前进度比例还原位置。
  useEffect(() => {
    if (!ready || !html || size.w === 0) return;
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
  }, [ready, html, layout, size.w, size.h, fontSize, lineHeight]);

  useEffect(() => {
    if (!ready || !html || layout !== "paged" || size.w === 0) return;
    const raf = window.requestAnimationFrame(() => handleScroll());
    const timer = window.setTimeout(() => handleScroll(), 350);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, html, layout, size.w, size.h, fontSize, lineHeight]);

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
  }, [ready, html, size.w, rtl]);

  const changeLayout = (nextLayout: TxtLayout) => {
    setLayout(nextLayout);
    setTxtLayout(nextLayout);
  };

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

  const paged = layout === "paged";

  return (
    <div className="stage-wrap">
      {error && (
        <StageError
          book={book}
          phase="文档读取"
          message={error}
          prefix="打开文档失败"
        />
      )}
      {!error && loading && <div className="stage-empty">正在打开…</div>}
      {ready && (
        <>
          <div
            ref={scrollRef}
            className={`txt-scroll doc-scroll${paged ? " txt-scroll--paged" : ""}`}
            onScroll={handleScroll}
            onClick={onCanvasClick}
            onWheel={onCanvasWheel}
          >
            <div
              className={`txt-body doc-body${paged ? " txt-body--paged" : ""}`}
              style={{
                fontSize: `${fontSize}px`,
                lineHeight,
                fontFamily: readFontStack(font),
                ...(paged && size.w > 0 ? { columnWidth: `${pageWidth()}px` } : {}),
              }}
              dangerouslySetInnerHTML={{ __html: html }}
            />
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
              {LAYOUTS.map((value) => (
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