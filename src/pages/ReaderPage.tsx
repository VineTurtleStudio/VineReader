import { useCallback, useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import type { StageNav } from "../types/view";
import { FoliateStage } from "../stages/FoliateStage";
import type { FoliateViewHandle } from "../lib/reader";
import { FolderStage } from "../stages/FolderStage";
import { PdfStage } from "../stages/PdfStage";
import { ArchiveStage } from "../stages/ArchiveStage";
import { TxtStage } from "../stages/TxtStage";
import { AnnotationPanel } from "../components/AnnotationPanel";
import { MetadataPanel } from "../components/MetadataPanel";
import type { ThemeMode } from "../lib/settings";

type Panel = "none" | "annotations" | "metadata";

interface ReaderPageProps {
  book: BookMeta | null;
  onBack: () => void;
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  onProgress?: (bookId: string, progress: number) => void;
  /** 元数据回填成功后回调，便于刷新书架。 */
  onMetadataApplied?: () => void;
  /** 当前主题模式，透传给文字书阶段做正文配色。 */
  theme: ThemeMode;
}

export function ReaderPage({
  book,
  onBack,
  onCoverSaved,
  onProgress,
  onMetadataApplied,
  theme,
}: ReaderPageProps) {
  const [panel, setPanel] = useState<Panel>("none");
  const [fraction, setFraction] = useState(0);
  const foliateViewRef = useRef<FoliateViewHandle | null>(null);
  const navRef = useRef<StageNav | null>(null);

  // 键盘左右翻页；焦点在输入框 / 文本域内时不拦截，避免打断批注输入。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        navRef.current?.prev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        navRef.current?.next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleProgress = useCallback(
    (bookId: string, progress: number) => {
      setFraction(progress);
      onProgress?.(bookId, progress);
    },
    [onProgress],
  );

  const togglePanel = (next: Panel) =>
    setPanel((cur) => (cur === next ? "none" : next));

  // 切换到另一本书时收起抽屉、重置进度显示，避免沿用上一本的面板状态。
  useEffect(() => {
    setPanel("none");
    setFraction(0);
  }, [book?.id]);

  if (!book) {
    return (
      <main className="page reader-page">
        <div className="stage-empty">未选择书籍</div>
      </main>
    );
  }

  return (
    <main className="page reader-page">
      <div className="reader-toolbar">
        <button type="button" className="nav-btn" onClick={onBack}>
          ← 返回书架
        </button>
        <span className="reader-title">{book.title}</span>
        <span className="reader-progress" aria-label="阅读进度">
          {Math.round(fraction * 100)}%
        </span>
        <button
          type="button"
          className="nav-btn"
          aria-pressed={panel === "annotations"}
          onClick={() => togglePanel("annotations")}
        >
          批注
        </button>
        <button
          type="button"
          className="nav-btn"
          aria-pressed={panel === "metadata"}
          onClick={() => togglePanel("metadata")}
        >
          校对
        </button>
      </div>
      <div className="reader-body">
        <div className="reader-stage">
          {book.format === "pdf" ? (
            <PdfStage
              book={book}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : book.format === "folder" ? (
            <FolderStage
              book={book}
              onProgress={handleProgress}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : book.format === "cbz" ||
            book.format === "cbt" ||
            book.format === "cb7" ||
            book.format === "cbr" ? (
            <ArchiveStage
              book={book}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : book.format === "txt" ? (
            <TxtStage book={book} onProgress={handleProgress} />
          ) : (
            <FoliateStage
              book={book}
              theme={theme}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
              onViewReady={(v) => {
                foliateViewRef.current = v;
              }}
            />
          )}
        </div>
        {panel === "annotations" && (
          <AnnotationPanel
            book={book}
            currentFraction={fraction}
            viewRef={foliateViewRef}
            navRef={navRef}
          />
        )}
        {panel === "metadata" && (
          <MetadataPanel book={book} onApplied={() => onMetadataApplied?.()} />
        )}
      </div>
    </main>
  );
}
