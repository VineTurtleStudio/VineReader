import { useCallback, useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import type { Annotation, AnnotationAnchor, AnnotationKind } from "../types/annotation";
import type { StageNav } from "../types/view";
import { deleteAnnotation, listAnnotations, upsertAnnotation } from "../lib/annotations";
import { FOLIATE_SEARCH_PREFIX, type FoliateViewHandle } from "../lib/reader";

interface AnnotationPanelProps {
  book: BookMeta;
  /** 当前阅读进度 0–1，用于书签锚点。 */
  currentFraction: number;
  /** 文字书 view 句柄，用于删除高亮时即时移除 overlayer 绘制。 */
  viewRef: React.MutableRefObject<FoliateViewHandle | null>;
  /** 阶段翻页 / 按比例定位命令，供 PDF / 图集书签跳转。 */
  navRef: React.MutableRefObject<StageNav | null>;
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

export function AnnotationPanel({ book, currentFraction, viewRef, navRef }: AnnotationPanelProps) {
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
    const fraction = currentFractionRef.current;
    const exists = annotations.some((a) => {
      if (a.kind !== "bookmark") return false;
      const f = anchorOf(a.anchor).fraction;
      return typeof f === "number" && Math.abs(f - fraction) < 0.005;
    });
    if (exists) {
      setError("当前位置已有书签。");
      return;
    }
    const anchor = JSON.stringify({ fraction });
    try {
      await upsertAnnotation({
        bookId: book.id,
        kind: "bookmark",
        anchor,
        excerpt: "",
        note: "",
      });
      void refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [book.id, refresh, annotations]);

  const saveNote = useCallback(async (item: Annotation, note: string) => {
    try {
      await upsertAnnotation({
        id: item.id,
        bookId: book.id,
        kind: item.kind,
        anchor: item.anchor,
        excerpt: item.excerpt,
        note,
      });
      setAnnotations((prev) => prev.map((a) => (a.id === item.id ? { ...a, note } : a)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [book.id]);

  // 跳转到批注位置：文字书优先按 CFI 锚点，否则按全书进度比例；PDF / 图集走阶段导航。
  const jumpTo = useCallback(
    async (item: Annotation) => {
      const anchor = anchorOf(item.anchor);
      const view = viewRef.current;
      try {
        if (view && typeof anchor.loc === "string" && anchor.loc) {
          await view.goTo(anchor.loc);
        } else if (typeof anchor.fraction === "number") {
          if (view) {
            await view.goToFraction(anchor.fraction);
          } else {
            navRef.current?.goToFraction?.(anchor.fraction);
          }
        }
      } catch {
        // 锚点随版本失效时忽略，沿用当前位置。
      }
    },
    [viewRef, navRef],
  );

  const remove = useCallback(
    async (item: Annotation) => {      try {
        await deleteAnnotation(item.id);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      if (item.kind === "highlight") {
        const anchor = anchorOf(item.anchor);
        if (typeof anchor.loc === "string" && anchor.loc) {
          try {
            await viewRef.current?.deleteAnnotation({
              value: FOLIATE_SEARCH_PREFIX + anchor.loc,
            });
          } catch {
            // 高亮在其他章节尚未绘制时忽略，下次打开不再回显。
          }
        }
      }
      setAnnotations((prev) => prev.filter((a) => a.id !== item.id));
    },
    [viewRef],
  );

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
                aria-label="跳转到批注位置"
                onClick={() => void jumpTo(item)}
              >
                定位
              </button>
              <button
                type="button"
                className="anno-remove"
                aria-label="删除批注"
                onClick={() => remove(item)}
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
