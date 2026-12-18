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
  /** 阶段从文件内部补写元数据后回传更新后的完整条目。 */
  onBookUpdated?: (book: BookMeta) => void;
  /** 当前主题模式，透传给文字书阶段做正文配色。 */
  theme: ThemeMode;
}

export function ReaderPage({
  book,
  onBack,
  onCoverSaved,
  onProgress,
  onMetadataApplied,
  onBookUpdated,
  theme,
}: ReaderPageProps) {
  const [panel, setPanel] = useState<Panel>("none");
  const [fraction, setFraction] = useState(0);
  /** 拖动进度条时的临时进度（0–1）；松开后再真正跳转。 */
  const [scrub, setScrub] = useState<number | null>(null);
  const foliateViewRef = useRef<FoliateViewHandle | null>(null);
  const navRef = useRef<StageNav | null>(null);

  // 键盘翻页：方向键、PageUp/PageDown、空格 / Shift+空格；
  // Home / End 跳到书首 / 书尾。焦点在输入控件或按钮上时不拦截，避免打断输入与按钮激活。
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
      const isSpace = e.key === " ";
      if (isSpace && target instanceof HTMLButtonElement) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const rtl = navRef.current?.isRtl?.() ?? false;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        // RTL 书（日漫等）下一页在左边，左右方向键按页面物理方向映射。
        if (rtl) navRef.current?.next();
        else navRef.current?.prev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (rtl) navRef.current?.prev();
        else navRef.current?.next();
      } else if (e.key === "PageUp" || (isSpace && e.shiftKey)) {
        e.preventDefault();
        navRef.current?.prev();
      } else if (e.key === "PageDown" || (isSpace && !e.shiftKey)) {
        e.preventDefault();
        navRef.current?.next();
      } else if (e.key === "Home") {
        e.preventDefault();
        navRef.current?.goToFraction?.(0);
      } else if (e.key === "End") {
        e.preventDefault();
        navRef.current?.goToFraction?.(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commitScrub = () => {
    if (scrub === null) return;
    navRef.current?.goToFraction?.(scrub);
    setScrub(null);
  };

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
    setScrub(null);
  }, [book?.id]);

  if (!book) {
    return (
      <main className="page reader-page">
        <div className="stage-empty">还没有打开书籍</div>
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
          {Math.round((scrub ?? fraction) * 100)}%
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
          书籍信息
        </button>
      </div>
      <div className="reader-progressbar">
        <input
          type="range"
          min={0}
          max={1000}
          step={1}
          value={Math.round((scrub ?? fraction) * 1000)}
          aria-label="阅读进度条"
          title="拖动跳转"
          onChange={(e) => setScrub(Number(e.target.value) / 1000)}
          onPointerUp={commitScrub}
          onKeyUp={commitScrub}
          onBlur={commitScrub}
        />
      </div>
      <div className="reader-body">
        <div className="reader-stage">
          {book.format === "pdf" ? (
            <PdfStage
              book={book}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onBookUpdated={onBookUpdated}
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
            <TxtStage
              book={book}
              onProgress={handleProgress}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : (
            <FoliateStage
              book={book}
              theme={theme}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onBookUpdated={onBookUpdated}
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
          <MetadataPanel
            book={book}
            onApplied={() => onMetadataApplied?.()}
            onBookUpdated={onBookUpdated}
          />
        )}
      </div>
    </main>
  );
}
