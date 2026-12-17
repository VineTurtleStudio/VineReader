import { useState } from "react";
import { TopBar, type View } from "./components/TopBar";
import { ShelfPage } from "./pages/ShelfPage";
import { ReaderPage } from "./pages/ReaderPage";
import type { BookMeta } from "./types/book";

export default function App() {
  const [view, setView] = useState<View>("shelf");
  const [currentBook, setCurrentBook] = useState<BookMeta | null>(null);

  const openBook = (book: BookMeta) => {
    setCurrentBook(book);
    setView("reader");
  };

  const backToShelf = () => setView("shelf");

  return (
    <div className="app-shell">
      <TopBar view={view} onNavigate={setView} />
      {view === "shelf" ? (
        <ShelfPage onOpenBook={openBook} />
      ) : (
        <ReaderPage book={currentBook} onBack={backToShelf} />
      )}
    </div>
  );
}
