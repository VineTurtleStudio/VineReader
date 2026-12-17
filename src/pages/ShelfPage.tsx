import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { call, isTauri } from "../lib/tauri";
import type { BookMeta } from "../types/book";

interface ShelfPageProps {
  onOpenBook: (book: BookMeta) => void;
}

export function ShelfPage({ onOpenBook }: ShelfPageProps) {
  const [books, setBooks] = useState<BookMeta[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    if (!isTauri()) return;
    try {
      const list = await call<BookMeta[]>("list_books");
      setBooks(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const pickAndScan = async () => {
    if (!isTauri()) {
      setError("浏览器预览模式不可扫描本地目录，请用 pnpm dev 启动桌面端。");
      return;
    }
    setScanning(true);
    setError(null);
    try {
      const dir = await open({ directory: true, multiple: false });
      if (typeof dir === "string") {
        const result = await call<BookMeta[]>("scan_directory", { dir });
        setBooks(result);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  return (
    <main className="page shelf-page">
      <section className="hero">
        <h1>本地书库，即将就绪</h1>
        <p>
          一期覆盖散图文件夹、CBZ、加密 CBZ、EPUB、MOBI；封面与元数据联网校对并本地缓存，
          批注默认只存本地、不回写原文件。
        </p>
        <div className="hero-actions">
          <button type="button" className="nav-btn primary" onClick={pickAndScan} disabled={scanning}>
            {scanning ? "扫描中…" : "导入文件夹"}
          </button>
        </div>
        {error && <p className="shelf-error" role="alert">{error}</p>}
      </section>

      <section className="shelf-grid" aria-label="书架">
        {books.length === 0 ? (
          <div className="shelf-empty">暂无书籍 — 点击「导入文件夹」扫描本地书库</div>
        ) : (
          books.map((book) => (
            <button
              key={book.id}
              type="button"
              className="shelf-card"
              onClick={() => onOpenBook(book)}
            >
              <div className="shelf-cover">
                {book.coverPath && <img src={book.coverPath} alt="" draggable={false} />}
              </div>
              <div className="shelf-title">{book.title}</div>
              <div className="shelf-author">
                {book.author || book.format.toUpperCase()}
              </div>
            </button>
          ))
        )}
      </section>
    </main>
  );
}
