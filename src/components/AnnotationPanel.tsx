import { useCallback, useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import type { Annotation, AnnotationAnchor, AnnotationKind } from "../types/annotation";
import { deleteAnnotation, listAnnotations, upsertAnnotation } from "../lib/annotations";

interface AnnotationPanelProps {
  book: BookMeta;
  /** 当前阅读进度 0–1，用于书签锚点。 */
  currentFraction: number;
}

const KIND_LABEL: Record<AnnotationKind, string> = {
  bookmark: "书签",
  highlight: "高亮",
  note: "笔记",
};

function anchorOf(anchor: string): AnnotationAnchor {
  try {
    return JSON.parse(anchor) as AnnotationAnchor;
  } catch {
    return {};
  }
}

function anchorText(anchor: string): string {
  const a = anchorOf(anchor);
  if (typeof a.page === "number") return `第 ${a.page} 页`;
  if (typeof a.fraction === "number") return `${Math.round(a.fraction * 100)}%`;
  return "当前位置";
}

export function AnnotationPanel({ book, currentFraction }: AnnotationPanelProps) {
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const currentFractionRef = useRef(currentFraction);
  currentFractionRef.current = currentFraction;

  const refresh = useCallback(async () => {
    try {
      const list = await listAnnotations(book.id);
      setAnnotations(list);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [book.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const addBookmark = useCallback(async () => {
    const anchor = JSON.stringify({ fraction: currentFractionRef.current });
    await upsertAnnotation({
      bookId: book.id,
      kind: "bookmark",
      anchor,
      excerpt: "",
      note: "",
    });
    void refresh();
  }, [book.id, refresh]);

  const saveNote = useCallback(async (item: Annotation, note: string) => {
    await upsertAnnotation({
      id: item.id,
      bookId: book.id,
      kind: item.kind,
      anchor: item.anchor,
      excerpt: item.excerpt,
      note,
    });
    setAnnotations((prev) => prev.map((a) => (a.id === item.id ? { ...a, note } : a)));
  }, [book.id]);

  const remove = useCallback(async (id: string) => {
    await deleteAnnotation(id);
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
  }, []);

  return (
    <aside className="anno-panel">
      <div className="anno-panel-header">
        <span className="anno-panel-title">批注 · {book.title}</span>
        <button type="button" className="nav-btn" onClick={addBookmark}>
          + 加书签
        </button>
      </div>

      {error && (
        <div className="stage-error" role="alert">
          批注读取失败：{error}
        </div>
      )}

      {annotations.length === 0 && !error && (
        <div className="stage-empty">还没有批注，可在当前位置添加书签。</div>
      )}

      <ul className="anno-list">
        {annotations.map((item) => (
          <li key={item.id} className="anno-item">
            <div className="anno-item-head">
              <span className="anno-kind">{KIND_LABEL[item.kind]}</span>
              <span className="anno-loc">{anchorText(item.anchor)}</span>
              <button
                type="button"
                className="anno-remove"
                aria-label="删除批注"
                onClick={() => remove(item.id)}
              >
                删
              </button>
            </div>
            {item.excerpt && <div className="anno-excerpt">{item.excerpt}</div>}
            <textarea
              className="anno-note"
              placeholder="记点笔记…"
              defaultValue={item.note}
              rows={2}
              onBlur={(e) => {
                const next = e.target.value;
                if (next !== item.note) void saveNote(item, next);
              }}
            />
          </li>
        ))}
      </ul>
    </aside>
  );
}
