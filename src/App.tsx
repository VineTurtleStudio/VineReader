import { useState } from "react";
import { TopBar, type View } from "./components/TopBar";
import { ShelfPage } from "./pages/ShelfPage";
import { ReaderPage } from "./pages/ReaderPage";

export default function App() {
  const [view, setView] = useState<View>("shelf");
  const [currentBookId, setCurrentBookId] = useState<string | null>(null);

  const openBook = (id: string) => {
    setCurrentBookId(id);
    setView("reader");
  };

  const backToShelf = () => setView("shelf");

  return (
    <div className="app-shell">
      <TopBar view={view} onNavigate={setView} />
      {view === "shelf" ? (
        <ShelfPage onOpenBook={openBook} />
      ) : (
        <ReaderPage bookId={currentBookId} onBack={backToShelf} />
      )}
    </div>
  );
}
