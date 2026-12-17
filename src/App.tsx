import { useCallback, useEffect, useState } from "react";
import { SideBar } from "./components/SideBar";
import type { View } from "./types/view";
import { ShelfPage } from "./pages/ShelfPage";
import { ReaderPage } from "./pages/ReaderPage";
import { call, isTauri } from "./lib/tauri";
import type { BookMeta } from "./types/book";

export default function App() {
  const [view, setView] = useState<View>("shelf");
  const [currentBook, setCurrentBook] = useState<BookMeta | null>(null);
  const [books, setBooks] = useState<BookMeta[]>([]);

  const refreshBooks = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const list = await call<BookMeta[]>("list_books");
      setBooks(list);
      // 同步当前打开条目，避免阅读器停留回填前的旧快照。
      setCurrentBook((cur) => {
        if (!cur) return cur;
        return list.find((b) => b.id === cur.id) ?? cur;
      });
    } catch {
      // 书架拉取失败保留现有列表，待下次刷新。
    }
  }, []);

  useEffect(() => {
    void refreshBooks();
  }, [refreshBooks]);

  const openBook = (book: BookMeta) => {
    setCurrentBook(book);
    setView("reader");
  };

  // 封面提取缓存成功后，同步更新书架与当前条目记录。
  const handleCoverSaved = useCallback((bookId: string, coverPath: string) => {
    setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, coverPath } : b)));
    setCurrentBook((prev) => (prev && prev.id === bookId ? { ...prev, coverPath } : prev));
  }, []);

  // 阅读进度回写本地书库（不回写源文件），同步更新书架展示。
  const handleProgress = useCallback((bookId: string, progress: number) => {
    void call("update_progress", { bookId, progress }).catch(() => {});
    setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, progress } : b)));
    setCurrentBook((prev) => (prev && prev.id === bookId ? { ...prev, progress } : prev));
  }, []);

  const backToShelf = () => setView("shelf");

  return (
    <div className="app-shell">
      <SideBar view={view} hasBook={currentBook !== null} onNavigate={setView} />
      <main className="main-area">
        {view === "shelf" ? (
          <ShelfPage books={books} onOpenBook={openBook} onRefresh={refreshBooks} />
        ) : (
          <ReaderPage
            book={currentBook}
            onBack={backToShelf}
            onCoverSaved={handleCoverSaved}
            onProgress={handleProgress}
            onMetadataApplied={refreshBooks}
          />
        )}
      </main>
    </div>
  );
}
