import { useEffect, useRef, useState } from "react";
import { call } from "../lib/tauri";
import { bytesToUint8 } from "../lib/reader";
import { readReadingDirectionHint } from "../lib/books";
import { resolveRtl } from "../lib/readingDirection";
import { reportOpenFailure } from "../lib/diagnostics";
import { StageError } from "../components/StageError";
import type { BookMeta } from "../types/book";
import { downsampleBlob } from "../lib/imageDownsample";
import type { StageNav } from "../types/view";
import { useImageZoom } from "../lib/useImageZoom";
import {
  COMIC_LAYOUT_LABEL,
  getComicDirection,
  getComicLayout,
  setComicLayout,
  type ComicDirection,
  type ComicLayout,
} from "../lib/settings";
import { dispatchChromeToggle } from "../lib/readerChrome";

const COMIC_LAYOUTS: ComicLayout[] = ["single", "double", "scroll"];

interface FolderStageProps {
  book: BookMeta;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
  /** 注册翻页命令，供键盘左右翻页。 */
  onNavReady?: (nav: StageNav | null) => void;
  /** 上报按文件内容自动判断出的方向（true 为从右往左）。 */
  onDirectionResolved?: (autoRtl: boolean) => void;
}

function mimeByPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "avif":
      return "image/avif";
    default:
      return "image/jpeg";
  }
}

export function FolderStage({ book, onProgress, onNavReady, onDirectionResolved }: FolderStageProps) {
  const [images, setImages] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState(true);
  const [layout, setLayout] = useState<ComicLayout>(getComicLayout);
  const [direction, setDirection] = useState<ComicDirection>(getComicDirection);
  /** 来自文件夹内 ComicInfo.xml 的方向提示；auto 表示未声明。 */
  const [metaDirection, setMetaDirection] = useState<"auto" | "ltr" | "rtl">("auto");
  const autoRtl = metaDirection !== "auto" ? metaDirection === "rtl" : direction === "rtl";
  const rtl = resolveRtl(book.readingDirection, autoRtl);
  const rtlRef = useRef(rtl);
  rtlRef.current = rtl;
  const wheelLockRef = useRef(0);
  /** 缓存命中后触发重渲染的内部计数。 */
  const [, setTick] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const urlCache = useRef(new Map<string, string>());
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const { zoom, onLoad, zoomIn, zoomOut, reset, imgStyle } = useImageZoom();

  // 加载目录图片清单
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setListing(true);
    call<string[]>("list_directory_images", { dir: book.filePath })
      .then((list) => {
        if (cancelled) return;
        setImages(list);
        // 重新打开时回到上次阅读的页；进度为 0 或无效时从首页开始。
        const saved = book.progress;
        if (list.length > 1 && Number.isFinite(saved) && saved > 0.001) {
          setIndex(Math.min(list.length - 1, Math.round(saved * (list.length - 1))));
        }
      })
      .catch((e) => {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        reportOpenFailure({
          bookId: book.id,
          title: book.title,
          format: book.format,
          filePath: book.filePath,
          phase: "图集目录",
          message: msg,
        });
      })
      .finally(() => {
        if (!cancelled) setListing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [book.filePath]);

  /** 单页显示当前页；双页并排显示当前页与下一页；纵向滚动按当前页前后窗口按需加载。 */
  const visible =
    layout === "scroll"
      ? [index - 1, index, index + 1, index + 2].filter((i) => i >= 0 && i < images.length)
      : layout === "double"
        ? [index, index + 1].filter((i) => i >= 0 && i < images.length)
        : [index].filter((i) => i >= 0 && i < images.length);
  const step = layout === "double" ? 2 : 1;
  // 双页模式下，日漫从右往左看：当前页排在右侧、下一页排在左侧。
  const displayed = layout === "double" && rtl ? [...visible].reverse() : visible;

  // 读取文件夹内 ComicInfo.xml 的方向标记。
  useEffect(() => {
    let cancelled = false;
    setMetaDirection("auto");
    readReadingDirectionHint(book.id)
      .then((hint) => {
        if (!cancelled) setMetaDirection(hint === "rtl" || hint === "ltr" ? hint : "auto");
      })
      .catch(() => {
        // 读取失败回退全局默认方向。
      });
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  useEffect(() => {
    onDirectionResolved?.(autoRtl);
  }, [autoRtl, onDirectionResolved]);

  // 设置页修改漫画 / 图集显示方式或翻页方向后即时切换。
  useEffect(() => {
    const onPreferenceChanged = () => {
      setLayout(getComicLayout());
      setDirection(getComicDirection());
    };
    window.addEventListener("vinereader:preference-changed", onPreferenceChanged);
    return () => window.removeEventListener("vinereader:preference-changed", onPreferenceChanged);
  }, []);

  // 按需加载可见页图片并缓存 blob URL
  useEffect(() => {
    if (images.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const i of visible) {
        const path = images[i];
        if (!path || urlCache.current.has(path)) continue;
        try {
          const raw = await call<number[]>("read_file_bytes", { path });
          if (cancelled) return;
          const blob = await downsampleBlob(
            new Blob([bytesToUint8(raw)], { type: mimeByPath(path) }),
          );
          urlCache.current.set(path, URL.createObjectURL(blob));
          setTick((t) => t + 1);
        } catch {
          // 加载失败进入该页时再按需重试。
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images, index, layout]);

  // 离屏回收：滚动画布保留当前页 ±4 窗口，翻页模式保留可见页附近；超出的 blob URL 释放。
  useEffect(() => {
    if (images.length === 0) return;
    const reach = layout === "scroll" ? 4 : 2;
    const keep = new Set(
      [index - reach, index - 1, index, index + 1, index + reach].filter(
        (i) => i >= 0 && i < images.length,
      ),
    );
    const urls = urlCache.current;
    for (const [path, url] of Array.from(urls.entries())) {
      const pos = images.indexOf(path);
      if (pos < 0 || !keep.has(pos)) {
        URL.revokeObjectURL(url);
        urls.delete(path);
      }
    }
  }, [images, index, layout]);

  // 后台预取相邻页，命中缓存后翻页无需再等待；失败不阻断当前页。
  useEffect(() => {
    if (images.length === 0) return;
    let cancelled = false;
    const targets = [index - 1, index + 1, index + 2].filter(
      (i) => i >= 0 && i < images.length,
    );
    (async () => {
      for (const i of targets) {
        const path = images[i];
        if (cancelled || urlCache.current.has(path)) continue;
        try {
          const raw = await call<number[]>("read_file_bytes", { path });
          if (cancelled) return;
          const blob = await downsampleBlob(
            new Blob([bytesToUint8(raw)], { type: mimeByPath(path) }),
          );
          urlCache.current.set(path, URL.createObjectURL(blob));
          setTick((t) => t + 1);
        } catch {
          // 预取失败进入该页时再按需加载。
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [images, index]);

  // 离开阶段时释放全部 blob URL
  useEffect(() => {
    const cache = urlCache.current;
    return () => {
      cache.forEach((url) => URL.revokeObjectURL(url));
      cache.clear();
    };
  }, []);

  // 页码变化时回写阅读进度（当前页 / 总页数）
  useEffect(() => {
    if (images.length === 0) return;
    onProgressRef.current?.(book.id, (index + 1) / images.length);
  }, [images.length, index, book.id]);

  // 纵向滚动模式下，根据视口中线所在页同步当前页码，驱动按需加载与进度回写。
  const handleScroll = () => {
    if (layout !== "scroll" || scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const mid = el.scrollTop + el.clientHeight / 2;
      const items = el.querySelectorAll<HTMLElement>("[data-page-index]");
      let current = index;
      for (const item of items) {
        if (mid >= item.offsetTop && mid < item.offsetTop + item.offsetHeight) {
          current = Number(item.dataset.pageIndex);
          break;
        }
      }
      setIndex((prev) => (prev === current ? prev : current));
    });
  };

  // 切换到纵向滚动时定位到当前页所在位置。
  useEffect(() => {
    if (layout !== "scroll") return;
    const el = scrollRef.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>(`[data-page-index="${index}"]`);
    if (target) el.scrollTop = Math.max(0, target.offsetTop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, images.length]);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  const prev = () => {
    if (layout === "scroll") {
      const el = scrollRef.current;
      if (el) el.scrollBy({ top: -el.clientHeight * 0.9, behavior: "smooth" });
      return;
    }
    setIndex((i) => Math.max(0, i - step));
  };
  const next = () => {
    if (layout === "scroll") {
      const el = scrollRef.current;
      if (el) el.scrollBy({ top: el.clientHeight * 0.9, behavior: "smooth" });
      return;
    }
    setIndex((i) => Math.min(images.length - 1, i + step));
  };

  // 注册翻页命令供键盘左右翻页调用。
  useEffect(() => {
    onNavReady?.({
      prev,
      next,
      isRtl: () => rtl,
      goToFraction: (frac) => {
        if (layout === "scroll") {
          const el = scrollRef.current;
          if (!el) return;
          const max = el.scrollHeight - el.clientHeight;
          if (max > 0) el.scrollTop = frac * max;
          return;
        }
        if (images.length > 1) {
          const raw = Math.round(frac * (images.length - 1));
          const target = step === 2 ? Math.floor(raw / 2) * 2 : raw;
          setIndex(Math.min(images.length - 1, Math.max(0, target)));
        }
      },
    });
    return () => onNavReady?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onNavReady, images.length, step, layout, rtl]);

  const changeLayout = (nextLayout: ComicLayout) => {
    setLayout(nextLayout);
    setComicLayout(nextLayout);
  };

  // 单击页面中间切换工具栏；翻页模式下左右两侧按阅读方向翻页，纵向滚动模式仅响应中间点击。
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
    if (layout === "scroll") return;
    const wantsNext = rtlRef.current ? ratio < 1 / 3 : ratio > 2 / 3;
    if (wantsNext) next();
    else prev();
  };

  // 翻页模式滚轮 / 触控板轻扫翻页；纵向滚动模式保留原生滚动。
  const onCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (layout === "scroll") return;
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < 4) return;
    const now = performance.now();
    if (now - wheelLockRef.current < 220) return;
    wheelLockRef.current = now;
    if (delta > 0) next();
    else prev();
  };

  return (
    <div className="stage-wrap">
      {error && (
        <StageError
          book={book}
          phase="图集目录"
          message={error}
          prefix="打开图集失败"
        />
      )}
      {!error && listing && <div className="stage-empty">正在读取文件夹…</div>}
      {!error && !listing && images.length === 0 && (
        <div className="stage-empty">文件夹中没有图片</div>
      )}
      {!error && !listing && images.length > 0 && (
        <>
          {layout === "scroll" ? (
            <div
              ref={scrollRef}
              className="stage-canvas stage-canvas--scroll"
              onScroll={handleScroll}
              onClick={onCanvasClick}
            >
              {images.map((path, i) => {
                const url = urlCache.current.get(path);
                return (
                  <div key={path} className="comic-scroll-item" data-page-index={i}>
                    {url ? (
                      <img src={url} alt={`第 ${i + 1} 页`} draggable={false} />
                    ) : (
                      <span>第 {i + 1} 页加载中…</span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={`stage-canvas${layout === "double" ? " stage-canvas--spread" : " stage-canvas--comic"}`}
              onClick={onCanvasClick}
              onWheel={onCanvasWheel}
            >
              {displayed.map((i) => {
                const path = images[i];
                const url = urlCache.current.get(path);
                return url ? (
                  <img
                    key={path}
                    src={url}
                    alt={`第 ${i + 1} 页`}
                    draggable={false}
                    onLoad={onLoad}
                    style={imgStyle}
                  />
                ) : (
                  <div className="stage-empty" key={path}>
                    加载中…
                  </div>
                );
              })}
            </div>
          )}
          <div className="stage-nav">
            <button
              type="button"
              className="nav-btn"
              onClick={prev}
              disabled={layout !== "scroll" && index === 0}
            >
              {rtl ? "上一页 →" : "← 上一页"}
            </button>
            <span className="stage-meta">
              {book.title} · {index + 1} / {images.length}
            </span>
            <select
              className="shelf-select tool-select tool-select--layout"
              value={layout}
              aria-label="显示方式"
              title="显示方式"
              onChange={(e) => changeLayout(e.target.value as ComicLayout)}
            >
              {COMIC_LAYOUTS.map((value) => (
                <option key={value} value={value}>
                  {COMIC_LAYOUT_LABEL[value]}
                </option>
              ))}
            </select>
            <div
              className="font-size-group"
              aria-label="图像缩放"
              style={layout === "scroll" ? { opacity: 0.4, pointerEvents: "none" } : undefined}
            >
              <button type="button" className="nav-btn" aria-label="缩小" onClick={zoomOut}>
                －
              </button>
              <span className="font-size-value" title="缩放比例">
                {Math.round(zoom * 100)}%
              </span>
              <button type="button" className="nav-btn" aria-label="放大" onClick={zoomIn}>
                ＋
              </button>
              <button type="button" className="nav-btn" aria-label="复位缩放" onClick={reset}>
                适应
              </button>
            </div>
            <button
              type="button"
              className="nav-btn"
              onClick={next}
              disabled={layout !== "scroll" && index + step >= images.length}
            >
              {rtl ? "← 下一页" : "下一页 →"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
