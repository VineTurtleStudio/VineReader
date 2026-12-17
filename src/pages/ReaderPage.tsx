import { useCallback, useState } from "react";
import type { BookMeta } from "../types/book";
import { FoliateStage } from "../stages/FoliateStage";
import { FolderStage } from "../stages/FolderStage";
import { PdfStage } from "../stages/PdfStage";
import { ArchiveStage } from "../stages/ArchiveStage";
import { TxtStage } from "../stages/TxtStage";
import { AnnotationPanel } from "../components/AnnotationPanel";

interface ReaderPageProps {
  book: BookMeta | null;
  onBack: () => void;
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  onProgress?: (bookId: string, progress: number) => void;
}

export function ReaderPage({ book, onBack, onCoverSaved, onProgress }: ReaderPageProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [fraction, setFraction] = useState(0);

  const handleProgress = useCallback(
    (bookId: string, progress: number) => {
      setFraction(progress);
      onProgress?.(bookId, progress);
    },
    [onProgress],
  );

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
        <button
          type="button"
          className="nav-btn"
          aria-pressed={panelOpen}
          onClick={() => setPanelOpen((v) => !v)}
        >
          批注
        </button>
      </div>
      <div className="reader-body">
        <div className="reader-stage">
          {book.format === "pdf" ? (
            <PdfStage book={book} onCoverSaved={onCoverSaved} onProgress={handleProgress} />
          ) : book.format === "folder" ? (
            <FolderStage book={book} onProgress={handleProgress} />
          ) : book.format === "cbz" ? (
            <ArchiveStage book={book} onCoverSaved={onCoverSaved} onProgress={handleProgress} />
          ) : book.format === "txt" ? (
            <TxtStage book={book} onProgress={handleProgress} />
          ) : (
            <FoliateStage book={book} onCoverSaved={onCoverSaved} onProgress={handleProgress} />
          )}
        </div>
        {panelOpen && <AnnotationPanel book={book} currentFraction={fraction} />}
      </div>
    </main>
  );
}
