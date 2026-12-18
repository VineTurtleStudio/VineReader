import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { SideBar } from "./components/SideBar";
import type { View } from "./types/view";
import { ShelfPage } from "./pages/ShelfPage";
import { ReaderPage } from "./pages/ReaderPage";
import { SettingsPage } from "./pages/SettingsPage";
import { AssociationSetupDialog } from "./components/AssociationSetupDialog";
import { call, isTauri } from "./lib/tauri";
import { addPaths } from "./lib/books";
import type { BookMeta } from "./types/book";
import { getTheme, resolveTheme, setTheme, type ThemeMode } from "./lib/settings";

/** 主题循环顺序：跟随系统 → 浅色 → 护眼 → 深色 → 高对比。 */
const THEME_ORDER: ThemeMode[] = ["auto", "light", "sepia", "dark", "contrast"];

export default function App() {
  const [view, setView] = useState<View>("shelf");
  /** 设置作为覆盖层独立开关：打开时占满窗口并用自己的侧栏覆盖原左侧栏，原视图保持挂载。 */
  const [settingsOpen, setSettingsOpen] = useState(false);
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

  // 桌面端交互收口：屏蔽浏览器式右键菜单（输入框 / 可编辑区域除外）与刷新、打印快捷键，
  // 避免误触重载丢失阅读状态，弱化“网页容器”的观感。
  useEffect(() => {
    if (!isTauri()) return;
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target;
      if (
        target instanceof Element &&
        target.closest("input, textarea, [contenteditable='true']")
      ) {
        return;
      }
      e.preventDefault();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key === "f5" || ((e.ctrlKey || e.metaKey) && (key === "r" || key === "p"))) {
        e.preventDefault();
      }
    };
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const cycleTheme = useCallback(() => {
    setThemeState((cur) => {
      const next = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
      setTheme(next);
      return next;
    });
  }, []);

  /** 设置页直接选定主题模式并持久化。 */
  const applyTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
    setTheme(mode);
  }, []);

  const refreshBooks = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const list = await call<BookMeta[]>("list_books");
      setBooks(list);
      // 同步当前打开条目；条目已被移除时清空快照，避免阅读器停留失效记录。
      setCurrentBook((cur) => {
        if (!cur) return cur;
        return list.find((b) => b.id === cur.id) ?? null;
      });
    } catch {
      // 书架拉取失败保留现有列表，待下次刷新。
    }
  }, []);

  const openBook = useCallback((book: BookMeta) => {
    const now = Math.floor(Date.now() / 1000);
    // 打开即记为最近阅读：本地先更新，书架返回时立刻按新顺序呈现；在线临时书不写库。
    if (!book.id.startsWith("online-")) {
      void call("touch_book_read", { bookId: book.id }).catch(() => {});
      const stamped = { ...book, lastReadAt: now };
      setBooks((prev) =>
        prev.map((b) => (b.id === book.id ? { ...b, lastReadAt: now } : b)),
      );
      setCurrentBook(stamped);
    } else {
      setCurrentBook(book);
    }
    setView("reader");
  }, []);

  // 外部文件路径入库并打开：启动参数与二次实例唤起共用。
  const openExternalPath = useCallback(
    async (path: string) => {
      try {
        const added = await addPaths([path]);
        const target = added.find((b) => b.filePath === path);
        if (target) {
          setSettingsOpen(false);
          openBook(target);
        }
      } catch {
        // 入库失败不阻断当前书架。
      }
    },
    [openBook],
  );

  useEffect(() => {
    void (async () => {
      await refreshBooks();
      if (!isTauri()) return;
      try {
        const pending = await call<string | null>("take_pending_open");
        if (pending) await openExternalPath(pending);
      } catch {
        // 启动参数读取失败不阻断书架。
      }
    })();
  }, [refreshBooks, openExternalPath]);

  // 已在运行时再次唤起：监听后端转发的外部文件路径。
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    listen<string>("open-external", (e) => void openExternalPath(e.payload))
      .then((u) => {
        unlisten = u;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [openExternalPath]);

  // 封面提取缓存成功后，同步更新书架与当前条目记录。
  const handleCoverSaved = useCallback((bookId: string, coverPath: string) => {
    setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, coverPath } : b)));
    setCurrentBook((prev) => (prev && prev.id === bookId ? { ...prev, coverPath } : prev));
  }, []);

  // 阶段从文件内部补写元数据后，用最新条目替换书架与当前记录；保留内存里的实时进度。
  const handleBookUpdated = useCallback((updated: BookMeta) => {
    setBooks((prev) => prev.map((b) => (b.id === updated.id ? { ...b, ...updated } : b)));
    setCurrentBook((prev) =>
      prev && prev.id === updated.id ? { ...prev, ...updated, progress: prev.progress } : prev,
    );
  }, []);

  // 阅读进度回写本地书库（不回写源文件），同步更新书架展示。
  const handleProgress = useCallback((bookId: string, progress: number) => {
    if (!bookId.startsWith("online-")) {
      void call("update_progress", { bookId, progress }).catch(() => {});
    }
    const now = Math.floor(Date.now() / 1000);
    setBooks((prev) =>
      prev.map((b) => (b.id === bookId ? { ...b, progress, lastReadAt: now } : b)),
    );
    setCurrentBook((prev) =>
      prev && prev.id === bookId ? { ...prev, progress, lastReadAt: now } : prev,
    );
  }, []);

  const backToShelf = () => setView("shelf");

  // Esc 关闭设置覆盖层；设置页内按 Esc 不会触发被覆盖的阅读器快捷键。
  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [settingsOpen]);

  // 手动标记已读 / 未读后只更新内存里的进度，避免为一张卡片重拉整个书库。
  const handleReadState = useCallback((bookId: string, progress: number) => {
    setBooks((prev) =>
      prev.map((b) => (b.id === bookId ? { ...b, progress } : b)),
    );
    setCurrentBook((prev) =>
      prev && prev.id === bookId ? { ...prev, progress } : prev,
    );
  }, []);

  return (
    <div className="app-shell">
      <div className="app-shell-layer" style={{ display: settingsOpen ? "none" : "contents" }}>
        <SideBar
          view={view}
          hasBook={currentBook !== null}
          onNavigate={setView}
          onOpenSettings={() => setSettingsOpen(true)}
          theme={theme}
          onToggleTheme={cycleTheme}
        />
        <main className="main-area">
          {/* 书架常驻挂载：切到阅读器 / 设置时仅隐藏，保留滚动位置、分批数量与筛选条件。 */}
          <div
            className="view-host"
            style={{ display: view === "shelf" ? "contents" : "none" }}
          >
            <ShelfPage
              books={books}
              active={view === "shelf" && !settingsOpen}
              onOpenBook={openBook}
              onReadOnline={openBook}
              onRefresh={refreshBooks}
              onReadStateChange={handleReadState}
            />
          </div>
          {view === "reader" && (
            <ReaderPage
              book={currentBook}
              active={!settingsOpen}
              onBack={backToShelf}
              onCoverSaved={handleCoverSaved}
              onProgress={handleProgress}
              onMetadataApplied={refreshBooks}
              onBookUpdated={handleBookUpdated}
              theme={theme}
            />
          )}
        </main>
      </div>

      {settingsOpen && (
        <SettingsPage
          theme={theme}
          onThemeChange={applyTheme}
          onCycleTheme={cycleTheme}
          onClose={() => setSettingsOpen(false)}
          onLibraryChanged={refreshBooks}
        />
      )}

      <AssociationSetupDialog />
    </div>
  );
}
