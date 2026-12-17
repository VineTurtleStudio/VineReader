import type { BookMeta } from "../types/book";
import { FoliateStage } from "../stages/FoliateStage";
import { FolderStage } from "../stages/FolderStage";
import { PdfStage } from "../stages/PdfStage";

interface ReaderPageProps {
  book: BookMeta | null;
  onBack: () => void;
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  onProgress?: (bookId: string, progress: number) => void;
}

export function ReaderPage({ book, onBack, onCoverSaved, onProgress }: ReaderPageProps) {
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
      </div>
      {book.format === "pdf" ? (
        <PdfStage book={book} onCoverSaved={onCoverSaved} onProgress={onProgress} />
      ) : book.format === "folder" ? (
        <FolderStage book={book} onProgress={onProgress} />
      ) : (
        <FoliateStage book={book} onCoverSaved={onCoverSaved} onProgress={onProgress} />
      )}
    </main>
  );
}
