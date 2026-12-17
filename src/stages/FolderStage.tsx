import { useEffect, useRef, useState } from "react";
import { call } from "../lib/tauri";
import { bytesToUint8 } from "../lib/reader";
import { reportOpenFailure } from "../lib/diagnostics";
import { StageError } from "../components/StageError";
import type { BookMeta } from "../types/book";
import { downsampleBlob } from "../lib/imageDownsample";
import type { StageNav } from "../types/view";
import { useImageZoom } from "../lib/useImageZoom";

interface FolderStageProps {
  book: BookMeta;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
  /** 注册翻页命令，供键盘左右翻页。 */
  onNavReady?: (nav: StageNav | null) => void;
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

export function FolderStage({ book, onProgress, onNavReady }: FolderStageProps) {
  const [images, setImages] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState(true);
  const [spread, setSpread] = useState(false);
  /** 缓存命中后触发重渲染的内部计数。 */
  const [, setTick] = useState(0);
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

  /** 并排模式下显示当前页与下一页；单页只显示当前页。 */
  const visible = spread
    ? [index, index + 1].filter((i) => i >= 0 && i < images.length)
    : [index].filter((i) => i >= 0 && i < images.length);
  const step = spread ? 2 : 1;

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
  }, [images, index, spread]);

  // 离屏回收：仅保留可见页 ±1 窗口，超出的 blob URL 释放。
  useEffect(() => {
    if (images.length === 0) return;
    const keep = new Set(
      [index - 1, index, index + 1, index + 2].filter(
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
  }, [images, index]);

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

  const prev = () => setIndex((i) => Math.max(0, i - step));
  const next = () => setIndex((i) => Math.min(images.length - 1, i + step));

  // 注册翻页命令供键盘左右翻页调用。
  useEffect(() => {
    onNavReady?.({
      prev,
      next,
      goToFraction: (frac) => {
        if (images.length > 1) {
          const target = Math.round(frac * (images.length - 1));
          setIndex(Math.min(images.length - 1, Math.max(0, target)));
        }
      },
    });
    return () => onNavReady?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onNavReady, images.length, step]);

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
        <div className="stage-empty">该文件夹内未识别到图片</div>
      )}
      {!error && !listing && images.length > 0 && (
        <>
          <div className={`stage-canvas${spread ? " stage-canvas--spread" : " stage-canvas--comic"}`}>
            {visible.map((i) => {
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
          <div className="stage-nav">
            <button type="button" className="nav-btn" onClick={prev} disabled={index === 0}>
              ← 上一页
            </button>
            <span className="stage-meta">
              {book.title} · {index + 1} / {images.length}
            </span>
            <div className="font-size-group" aria-label="图像缩放">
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
              aria-pressed={spread}
              onClick={() => setSpread((s) => !s)}
            >
              {spread ? "单页" : "双页"}
            </button>
            <button
              type="button"
              className="nav-btn"
              onClick={next}
              disabled={index === images.length - 1}
            >
              下一页 →
            </button>
          </div>
        </>
      )}
    </div>
  );
}
