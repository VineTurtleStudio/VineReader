import { useEffect, useRef, useState } from "react";
import "foliate-js/view.js";
import type { BookMeta } from "../types/book";
import {
  mountFoliateView,
  metadataCreator,
  metadataTitle,
  readBookFile,
  type FoliateViewHandle,
} from "../lib/reader";

/** foliate-js 可直接解析的格式；其余格式由对应阶段或错误提示兜底。 */
const FOLIATE_FORMATS = new Set(["epub", "mobi", "azw3", "azw", "fb2", "cbz"]);

interface FoliateStageProps {
  book: BookMeta;
}

export function FoliateStage({ book }: FoliateStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewHandle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ title: string; author: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const container = containerRef.current;
    if (!container) return;

    setError(null);

    (async () => {
      try {
        const file = await readBookFile(book.filePath);
        if (cancelled) return;
        const view = mountFoliateView(container);
        viewRef.current = view;
        await view.open(file);
        if (cancelled) return;
        const m = view.book?.metadata;
        setMeta({ title: metadataTitle(m), author: metadataCreator(m) });
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      container.replaceChildren();
      viewRef.current = null;
    };
  }, [book.filePath]);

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
