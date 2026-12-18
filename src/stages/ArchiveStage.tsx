import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import { bytesToUint8 } from "../lib/reader";
import { readReadingDirectionHint } from "../lib/books";
import { resolveRtl } from "../lib/readingDirection";
import { reportOpenFailure } from "../lib/diagnostics";
import { StageError } from "../components/StageError";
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

/** 漫画 / 图集显示方式选项顺序（底栏与设置页共用）。 */
const COMIC_LAYOUTS: ComicLayout[] = ["single", "double", "scroll"];

interface ArchiveStageProps {
  book: BookMeta;
  /** 首页封面提取并缓存成功后回调，便于回书架刷新封面。 */
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
  /** 注册翻页命令，供键盘左右翻页。 */
  onNavReady?: (nav: StageNav | null) => void;
  /** 上报按文件内容自动判断出的方向（true 为从右往左）。 */
  onDirectionResolved?: (autoRtl: boolean) => void;
}

const NEEDS_PASSWORD = "NEEDS_PASSWORD";
const WRONG_PASSWORD = "WRONG_PASSWORD";
const UNSUPPORTED = "UNSUPPORTED_CONTAINER";

const UNSUPPORTED_MESSAGE = "当前环境缺少可用的解压组件";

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

function extOf(path: string): string {
  return path.split(".").pop()?.toLowerCase() || "jpg";
}

export function ArchiveStage({
  book,
  onCoverSaved,
  onProgress,
  onNavReady,
  onDirectionResolved,
}: ArchiveStageProps) {
  const [images, setImages] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState(true);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordError, setPasswordError] = useState(false);
  const [password, setPassword] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState("");
  const [layout, setLayout] = useState<ComicLayout>(getComicLayout);
  const [direction, setDirection] = useState<ComicDirection>(getComicDirection);
  /** 来自 ComicInfo.xml 的方向提示；auto 表示文件未声明。 */
  const [metaDirection, setMetaDirection] = useState<"auto" | "ltr" | "rtl">("auto");
  const autoRtl = metaDirection !== "auto" ? metaDirection === "rtl" : direction === "rtl";
  const rtl = resolveRtl(book.readingDirection, autoRtl);
  const rtlRef = useRef(rtl);
  rtlRef.current = rtl;
  /** 轮播节流时间戳，避免一次轻扫连续翻多页。 */
  const wheelLockRef = useRef(0);
  /** 缓存命中后触发重渲染的内部计数。 */
  const [, setTick] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);

  const urlCache = useRef(new Map<string, string>());
  const bytesCache = useRef(new Map<string, Uint8Array>());
  const coverSavedRef = useRef(false);
  const restoredRef = useRef(false);
  const onCoverRef = useRef(onCoverSaved);
  onCoverRef.current = onCoverSaved;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const { zoom, onLoad, zoomIn, zoomOut, reset, imgStyle } = useImageZoom();

  const reportFailure = (phase: string, message: string) =>
    reportOpenFailure({
      bookId: book.id,
      title: book.title,
      format: book.format,
      filePath: book.filePath,
      phase,
      message,
    });

  // 读取压缩包图片清单；口令变化时重新尝试解锁。
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setPasswordError(false);
    setListing(true);

    call<string[]>("list_archive_images", { path: book.filePath, password })
      .then((list) => {
        if (cancelled) return;
        setImages(list);
        setNeedsPassword(false);
        // 首次解锁后回到上次阅读的页；口令重试不覆盖已翻到的位置。
        if (!restoredRef.current && list.length > 1) {
          restoredRef.current = true;
          const saved = book.progress;
          if (Number.isFinite(saved) && saved > 0.001) {
            setIndex(Math.min(list.length - 1, Math.round(saved * (list.length - 1))));
          }
        }
      })
      .catch((e) => {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === NEEDS_PASSWORD) {
          setImages([]);
          setNeedsPassword(true);
        } else if (msg === WRONG_PASSWORD) {
          setImages([]);
          setNeedsPassword(true);
          setPasswordError(true);
        } else if (msg === UNSUPPORTED) {
          setError(UNSUPPORTED_MESSAGE);
        } else {
          setError(msg);
          reportFailure("压缩包清单", msg);
        }
      })
      .finally(() => {
        if (!cancelled) setListing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [book.filePath, password]);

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

  // 读取压缩包内 ComicInfo.xml 的方向标记；加密包解锁后用口令重试。
  useEffect(() => {
    let cancelled = false;
    setMetaDirection("auto");
    readReadingDirectionHint(book.id, password)
      .then((hint) => {
        if (!cancelled) setMetaDirection(hint === "rtl" || hint === "ltr" ? hint : "auto");
      })
      .catch(() => {
        // 元数据不可读时回退全局默认方向，不阻断阅读。
      });
    return () => {
      cancelled = true;
    };
  }, [book.id, password]);

  // 把自动判断结果同步给阅读器顶栏；手动覆盖由顶栏按本书保存。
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

  // 按需加载可见条目并缓存 blob URL；首张落为封面缓存。
  useEffect(() => {
    if (images.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const i of visible) {
        const name = images[i];
        if (!name || urlCache.current.has(name)) continue;
        let bytes = bytesCache.current.get(name);
        if (!bytes) {
          const raw = await call<number[]>("read_archive_entry", {
            path: book.filePath,
            name,
            password,
          });
          if (cancelled) return;
          bytes = bytesToUint8(raw);
          bytesCache.current.set(name, bytes);
        }
        const blob = await downsampleBlob(new Blob([bytes], { type: mimeByPath(name) }));
        urlCache.current.set(name, URL.createObjectURL(blob));
        setTick((t) => t + 1);

        // 首张条目作为封面落盘缓存（不回写源压缩包）。
        if (i === 0 && !coverSavedRef.current) {
          coverSavedRef.current = true;
          try {
            const path = await call<string>("save_cover", {
              bookId: book.id,
              bytes: Array.from(bytes),
              ext: extOf(name),
            });
            onCoverRef.current?.(book.id, path);
          } catch {
            // 封面提取失败不阻断阅读。
          }
        }
      }
    })().catch((e) => {
      if (cancelled) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === WRONG_PASSWORD) {
        setImages([]);
        setNeedsPassword(true);
        setPasswordError(true);
      } else if (msg === UNSUPPORTED) setError(UNSUPPORTED_MESSAGE);
      else {
        setError(msg);
        reportFailure("压缩包条目", msg);
      }
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images, index, layout, book.id, book.filePath, password]);

  // 离屏回收：滚动画布保留当前页 ±4 窗口，翻页模式仅保留可见页 ±1；超出的 blob URL 与字节缓存释放。
  useEffect(() => {
    if (images.length === 0) return;
    const reach = layout === "scroll" ? 4 : 2;
    const keep = new Set(
      [index - reach, index - 1, index, index + 1, index + reach].filter(
        (i) => i >= 0 && i < images.length,
      ),
    );
    const urls = urlCache.current;
    const bytes = bytesCache.current;
    for (const [name, url] of Array.from(urls.entries())) {
      const pos = images.indexOf(name);
      if (pos < 0 || !keep.has(pos)) {
        URL.revokeObjectURL(url);
        urls.delete(name);
        bytes.delete(name);
      }
    }
  }, [images, index, layout]);

  // 兜底：恢复进度跳到靠后页时，补取首页条目落封面，避免书架缺封面。
  useEffect(() => {
    if (images.length === 0 || coverSavedRef.current) return;
    let cancelled = false;
    (async () => {
      const first = images[0];
      let bytes = bytesCache.current.get(first);
      if (!bytes) {
        const raw = await call<number[]>("read_archive_entry", {
          path: book.filePath,
          name: first,
          password,
        });
        if (cancelled) return;
        bytes = bytesToUint8(raw);
        bytesCache.current.set(first, bytes);
      }
      coverSavedRef.current = true;
      try {
        const path = await call<string>("save_cover", {
          bookId: book.id,
          bytes: Array.from(bytes),
          ext: extOf(first),
        });
        onCoverRef.current?.(book.id, path);
      } catch {
        // 封面提取失败不阻断阅读。
      }
    })().catch(() => {
      // 口令未解锁 / 读取失败进入对应页时再按需加载。
    });
    return () => {
      cancelled = true;
    };
  }, [images, book.id, book.filePath, password]);

  // 后台预取相邻页，命中缓存后翻页无需再等待；失败不阻断当前页。
  useEffect(() => {
    if (images.length === 0 || needsPassword) return;
    let cancelled = false;
    const targets = [index - 1, index + 1, index + 2].filter(
      (i) => i >= 0 && i < images.length,
    );
    (async () => {
      for (const i of targets) {
        const name = images[i];
        if (cancelled || urlCache.current.has(name)) continue;
        try {
          let bytes = bytesCache.current.get(name);
          if (!bytes) {
            const raw = await call<number[]>("read_archive_entry", {
              path: book.filePath,
              name,
              password,
            });
            if (cancelled) return;
            bytes = bytesToUint8(raw);
            bytesCache.current.set(name, bytes);
          }
          const blob = await downsampleBlob(new Blob([bytes], { type: mimeByPath(name) }));
          urlCache.current.set(name, URL.createObjectURL(blob));
          setTick((t) => t + 1);
        } catch {
          // 预取失败进入该页时再按需加载。
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [images, index, book.filePath, password, needsPassword]);

  // 离开阶段时释放全部 blob URL。
  useEffect(() => {
    const cache = urlCache.current;
    return () => {
      cache.forEach((url) => URL.revokeObjectURL(url));
      cache.clear();
    };
  }, []);

  // 页码变化时回写阅读进度（当前页 / 总页数）。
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

  const submitPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput) return;
    setPassword(passwordInput);
  };

  return (
    <div className="stage-wrap">
      {error && (
        <StageError
          book={book}
          phase="压缩包"
          message={error}
          prefix="打开压缩包失败"
        />
      )}

      {needsPassword && !error && (
        <form className="password-box" onSubmit={submitPassword}>
          <div className="password-title">此压缩包已加密，请输入密码</div>
          {passwordError && <div className="stage-error">密码不正确，请重试</div>}
          <div className="password-row">
            <input
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="密码"
              autoFocus
            />
            <button type="submit" className="nav-btn primary">
              解锁
            </button>
          </div>
        </form>
      )}

      {!needsPassword && !error && listing && (
        <div className="stage-empty">正在读取压缩包…</div>
      )}

      {!needsPassword && !error && !listing && images.length === 0 && (
        <div className="stage-empty">压缩包中没有图片</div>
      )}

      {!needsPassword && !error && !listing && images.length > 0 && (
        <>
          {layout === "scroll" ? (
            <div
              ref={scrollRef}
              className="stage-canvas stage-canvas--scroll"
              onScroll={handleScroll}
              onClick={onCanvasClick}
            >
              {images.map((name, i) => {
                const url = urlCache.current.get(name);
                return (
                  <div key={name} className="comic-scroll-item" data-page-index={i}>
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
                const name = images[i];
                const url = urlCache.current.get(name);
                return url ? (
                  <img
                    key={name}
                    src={url}
                    alt={`第 ${i + 1} 页`}
                    draggable={false}
                    onLoad={onLoad}
                    style={imgStyle}
                  />
                ) : (
                  <div className="stage-empty" key={name}>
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
