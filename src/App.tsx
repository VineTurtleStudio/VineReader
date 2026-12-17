import { useCallback, useEffect, useState } from "react";
import { SideBar } from "./components/SideBar";
import type { View } from "./types/view";
import { ShelfPage } from "./pages/ShelfPage";
import { ReaderPage } from "./pages/ReaderPage";
import { call, isTauri } from "./lib/tauri";
import { addPaths } from "./lib/books";
import type { BookMeta } from "./types/book";
import { getTheme, resolveTheme, setTheme, type ThemeMode } from "./lib/settings";

/** 主题循环顺序：跟随系统 → 浅色 → 深色 → 高对比。 */
const THEME_ORDER: ThemeMode[] = ["auto", "light", "dark", "contrast"];

export default function App() {
  const [view, setView] = useState<View>("shelf");
  const [currentBook, setCurrentBook] = useState<BookMeta | null>(null);
  const [books, setBooks] = useState<BookMeta[]>([]);
  const [theme, setThemeState] = useState<ThemeMode>(getTheme);

  // 应用主题到根节点；auto 模式跟随系统配色变化。
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(theme);
    };
    apply();
    if (theme !== "auto") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => apply();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  const cycleTheme = useCallback(() => {
    setThemeState((cur) => {
      const next = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
      setTheme(next);
      return next;
    });
  }, []);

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
    void (async () => {
      await refreshBooks();
      if (!isTauri()) return;
      // 双击外部文件 / 命令行传入：先入库，再自动打开对应条目。
      try {
        const pending = await call<string | null>("take_pending_open");
        if (!pending) return;
        const added = await addPaths([pending]);
        const target = added.find((b) => b.filePath === pending);
        if (target) openBook(target);
      } catch {
        // 启动参数读取失败不阻断书架。
      }
    })();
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
      <SideBar view={view} hasBook={currentBook !== null} onNavigate={setView} theme={theme} onToggleTheme={cycleTheme} />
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
            theme={theme}
          />
        )}
      </main>
    </div>
  );
}
