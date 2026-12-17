import { useEffect, useRef, useState } from "react";
import "foliate-js/view.js";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import {
  extFromBlob,
  flattenToc,
  mountFoliateView,
  metadataCreator,
  metadataTitle,
  readBookFile,
  type FoliateViewHandle,
  type TocItem,
} from "../lib/reader";

/** foliate-js 可直接解析的格式；其余格式由对应阶段或错误提示兜底。 */
const FOLIATE_FORMATS = new Set(["epub", "mobi", "azw3", "azw", "fb2", "cbz"]);

interface FoliateStageProps {
  book: BookMeta;
  /** 封面提取并缓存成功后回调，便于回书架刷新封面。 */
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
}

export function FoliateStage({ book, onCoverSaved, onProgress }: FoliateStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewHandle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ title: string; author: string } | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [tocHref, setTocHref] = useState("");
  const onCoverRef = useRef(onCoverSaved);
  onCoverRef.current = onCoverSaved;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  useEffect(() => {
    let cancelled = false;
    let relocateHandler: ((e: Event) => void) | null = null;
    const container = containerRef.current;
    if (!container) return;

    setError(null);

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

    (async () => {
      try {
        const file = await readBookFile(book.filePath);
        if (cancelled) return;
        const view = mountFoliateView(container);
        viewRef.current = view;

        relocateHandler = (e: Event) => {
          const detail = (e as CustomEvent<{ fraction?: number }>).detail;
          const fraction = detail?.fraction;
          if (typeof fraction === "number" && Number.isFinite(fraction)) {
            onProgressRef.current?.(book.id, fraction);
          }
        };
        view.addEventListener("relocate", relocateHandler);

        await view.open(file);
        if (cancelled) return;
        const m = view.book?.metadata;
        setMeta({ title: metadataTitle(m), author: metadataCreator(m) });
        setToc(flattenToc(view.book?.toc));
        setTocHref("");
        const cover = await view.book?.getCover?.();
        if (cover && cover.size > 0) void saveCover(book.id, cover);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      if (relocateHandler) viewRef.current?.removeEventListener("relocate", relocateHandler);
      container.replaceChildren();
      viewRef.current = null;
    };
  }, [book.filePath, book.id]);

  const unsupported = !FOLIATE_FORMATS.has(book.format);

  return (
    <div className="stage-wrap">
      {error && (
        <div className="stage-error" role="alert">
          {unsupported
            ? `「${book.format.toUpperCase()}」暂未接入解析，当前提示：${error}`
            : `打开失败：${error}`}
        </div>
      )}
      {!error && (
        <>
          <div className="stage-canvas" ref={containerRef} />
          <div className="stage-nav">
            <button
              type="button"
              className="nav-btn"
              onClick={() => viewRef.current?.goLeft()}
            >
              ← 上一页
            </button>
            <span className="stage-meta">
              {meta?.title || book.title}
              {meta?.author ? ` · ${meta.author}` : book.author ? ` · ${book.author}` : ""}
            </span>
            {toc.length > 0 && (
              <select
                className="shelf-select"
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
            <button
              type="button"
              className="nav-btn"
              onClick={() => viewRef.current?.goRight()}
            >
              下一页 →
            </button>
          </div>
        </>
      )}
    </div>
  );
}
