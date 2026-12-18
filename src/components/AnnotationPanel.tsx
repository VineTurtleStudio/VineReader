import { useCallback, useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import type { Annotation, AnnotationAnchor, AnnotationKind } from "../types/annotation";
import type { StageNav } from "../types/view";
import { deleteAnnotation, listAnnotations, upsertAnnotation } from "../lib/annotations";
import { FOLIATE_SEARCH_PREFIX, type FoliateViewHandle } from "../lib/reader";
import { ConfirmDialog } from "./ConfirmDialog";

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
  const [pendingRemove, setPendingRemove] = useState<Annotation | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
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
    async () => {
      const item = pendingRemove;
      if (!item || removing) return;
      setRemoving(true);
      setRemoveError(null);
      try {
        await deleteAnnotation(item.id);
      } catch (e) {
        setRemoveError(e instanceof Error ? e.message : String(e));
        setRemoving(false);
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
      setPendingRemove(null);
      setRemoving(false);
    },
    [pendingRemove, removing, viewRef],
  );

  return (
    <>
    <aside className="anno-panel">
      <div className="anno-panel-header">
        <span className="anno-panel-title">批注</span>
        <button type="button" className="nav-btn" onClick={addBookmark}>
          添加书签
        </button>
      </div>

      {error && (
        <div className="stage-error" role="alert">
          读取批注失败：{error}
        </div>
      )}

      {annotations.length === 0 && !error && (
        <div className="stage-empty">还没有批注。</div>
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
                onClick={() => {
                  setRemoveError(null);
                  setPendingRemove(item);
                }}
              >
                删除
              </button>
            </div>
            {item.excerpt && <div className="anno-excerpt">{item.excerpt}</div>}
            <textarea
              className="anno-note"
              placeholder="添加笔记…"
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
    {pendingRemove && (
      <ConfirmDialog
        title={`删除这条${KIND_LABEL[pendingRemove.kind]}？`}
        description="删除后无法恢复，不会影响原书文件和其他阅读数据。"
        detail={
          <>
            {pendingRemove.excerpt ? (
              <div className="confirm-target">{pendingRemove.excerpt}</div>
            ) : (
              <p className="confirm-note">位置：{anchorText(pendingRemove.anchor)}</p>
            )}
            {pendingRemove.note && (
              <p className="confirm-note">笔记：{pendingRemove.note}</p>
            )}
          </>
        }
        confirmLabel="删除"
        busyLabel="正在删除…"
        danger
        busy={removing}
        error={removeError}
        onCancel={() => {
          if (removing) return;
          setPendingRemove(null);
          setRemoveError(null);
        }}
        onConfirm={() => void remove()}
      />
    )}
    </>
  );
}
