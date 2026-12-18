import { useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { call, isTauri } from "../lib/tauri";
import { coverSrc } from "../lib/reader";
import { exportLibrary, importLibrary } from "../lib/backup";
import { exportDiagnostic } from "../lib/diagnostics";
import { addPaths, deleteBook } from "../lib/books";
import {
  filterAndSort,
  GROUP_OPTIONS,
  SORT_OPTIONS,
  type FormatGroup,
  type SortKey,
} from "../lib/libraryQuery";
import type { BookMeta } from "../types/book";
import { OnlineImportDialog } from "../components/OnlineImportDialog";

interface ShelfPageProps {
  books: BookMeta[];
  onOpenBook: (book: BookMeta) => void;
  onRefresh: () => Promise<void>;
}

/** 首批与每批渲染的卡片数；大书库分批追加，控制首屏 DOM 与图片并发。 */
const PAGE_SIZE = 60;

/** 取书名首字符作占位封面字符；空书名回退为 📖。 */
function coverInitial(title: string): string {
  const t = title.trim();
  return t ? t.slice(0, 1) : "📖";
}

/** 按书名哈希挑选一套柔和封面底色（仅作区分，文字始终跟随主题色）。 */
function coverTone(title: string): string {
  const t = title.trim();
  if (!t) return "0";
  let h = 0;
  for (const ch of t) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return String(h % 6);
}

interface ShelfCardProps {
  book: BookMeta;
  onOpen: (book: BookMeta) => void;
  onRemove: (book: BookMeta) => void;
}

/** 书架单条卡片；封面加载失败时回退首字占位，避免破裂图标。 */
function ShelfCard({ book, onOpen, onRemove }: ShelfCardProps) {
  const [coverError, setCoverError] = useState(false);
  const src = !coverError ? coverSrc(book.coverPath) : null;
  const open = () => {
    // 源文件已失效时不再进入阅读器，避免阶段读取报错；条目可手动移除。
    if (book.missing) return;
    onOpen(book);
  };
  return (
    <div
      className={`shelf-card${book.missing ? " is-missing" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={book.missing ? `《${book.title}》文件已失效` : `打开《${book.title}》`}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      }}
    >
      <div className="shelf-cover">
        {src ? (
          <img
            src={src}
            alt=""
            draggable={false}
            loading="lazy"
            onError={() => setCoverError(true)}
          />
        ) : (
          <div
            className={`shelf-cover-placeholder tone-${coverTone(book.title)}`}
            aria-hidden="true"
          >
            <span className="sp-title">
              {book.title.trim() || coverInitial(book.title)}
            </span>
            {book.author.trim() && (
              <span className="sp-author">{book.author.trim()}</span>
            )}
          </div>
        )}
        {book.missing && <span className="shelf-missing-badge">已失效</span>}
      </div>
      <div className="shelf-title">{book.title}</div>
      <div className="shelf-author">
        {book.missing ? "源文件不存在" : book.author || book.format.toUpperCase()}
      </div>
      {book.progress > 0 && (
        <div
          className="shelf-progress"
          aria-label={`阅读进度 ${Math.round(book.progress * 100)}%`}
        >
          <div
            className="shelf-progress-bar"
            style={{ width: `${Math.round(book.progress * 100)}%` }}
          />
        </div>
      )}
      <div className="shelf-card-actions">
        <button
          type="button"
          className="anno-remove"
          aria-label={`从书库移除《${book.title}》`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(book);
          }}
        >
          移除
        </button>
      </div>
    </div>
  );
}

export function ShelfPage({ books, onOpenBook, onRefresh }: ShelfPageProps) {
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [group, setGroup] = useState<FormatGroup>("all");
  const [sort, setSort] = useState<SortKey>("recent");
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [onlineOpen, setOnlineOpen] = useState(false);
  const pageRef = useRef<HTMLElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const visible = filterAndSort(books, { keyword, group, sort });
  const hasMore = limit < visible.length;

  // 筛选 / 排序 / 关键词变化时重置分批。
  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [keyword, group, sort]);

  // 滚动接近末尾时追加下一批卡片，避免大书库一次性挂载全部 DOM。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setLimit((n) => n + PAGE_SIZE);
      },
      { root: pageRef.current, rootMargin: "600px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [limit]);

  const exportBackup = async () => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const target = await save({
        defaultPath: "vine-reader-backup.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof target === "string") {
        await exportLibrary(target);
        setNotice("备份已导出");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  const importBackup = async () => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      const source = await open({
        multiple: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof source === "string") {
        const summary = await importLibrary(source);
        await onRefresh();
        if (summary.booksAdded === 0 && summary.annotationsAdded === 0) {
          setNotice("备份里的书籍和批注本地都有，没有新增内容。");
        } else {
          setNotice(
            `已导入 ${summary.booksAdded} 本书、${summary.annotationsAdded} 条批注`,
          );
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  };

  const exportDiagnosticInfo = async () => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    setDiagnosing(true);
    setError(null);
    setNotice(null);
    try {
      const target = await save({
        defaultPath: "vine-reader-diagnostic.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof target === "string") {
        await exportDiagnostic(target);
        setNotice("诊断信息已导出");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDiagnosing(false);
    }
  };

  const handleDrop = async (paths: string[]) => {
    if (paths.length === 0) return;
    setError(null);
    setNotice(null);
    try {
      const beforeIds = new Set(books.map((b) => b.id));
      const list = await addPaths(paths);
      const added = list.filter((b) => !beforeIds.has(b.id)).length;
      await onRefresh();
      setNotice(added > 0 ? `已导入 ${added} 本` : "没有新的书籍可导入");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // 监听 Tauri 原生拖放：进入 / 悬停显示高亮，松开入库，离开清除。
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
        } else if (payload.type === "leave") {
          setDragging(false);
        } else if (payload.type === "drop") {
          setDragging(false);
          void handleDrop(payload.paths);
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const removeBook = async (book: BookMeta) => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    const ok = window.confirm(
      `从书库移除《${book.title}》？\n该书的批注会一并删除，原文件不会被删除。`,
    );
    if (!ok) return;
    try {
      await deleteBook(book.id);
      await onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const pickAndScan = async () => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    setScanning(true);
    setError(null);
    try {
      const dir = await open({ directory: true, multiple: false });
      if (typeof dir === "string") {
        await call("scan_directory", { dir });
        await onRefresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  return (
    <main
      ref={pageRef}
      className={`page shelf-page${dragging ? " is-dragging" : ""}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
    >
      <header className="page-head">
        <div>
          <h1 className="page-title">书架</h1>
          <p className="page-sub">本地书库</p>
        </div>
        <div className="page-head-actions">
          <button
            type="button"
            className="btn"
            onClick={() => setOnlineOpen(true)}
          >
            在线导入
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={pickAndScan}
            disabled={scanning}
          >
            {scanning ? "扫描中…" : "导入文件夹"}
          </button>
        </div>
      </header>
      {error && (
        <p className="shelf-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="shelf-notice" role="status">
          {notice}
        </p>
      )}

      <section className="shelf-toolbar" aria-label="书库筛选与排序">
        <input
          className="shelf-search"
          type="search"
          placeholder="搜索书名 / 作者…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          aria-label="搜索书名或作者"
        />
        <select
          className="shelf-select"
          value={group}
          onChange={(e) => setGroup(e.target.value as FormatGroup)}
          aria-label="按类型筛选"
        >
          {GROUP_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select
          className="shelf-select"
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          aria-label="排序方式"
        >
          {SORT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </section>

      <div className="shelf-bar">
        <span className="shelf-count" aria-label="书库条目数">
          {visible.length === books.length
            ? `共 ${books.length} 本`
            : `显示 ${visible.length} / 共 ${books.length} 本`}
        </span>
        <div className="shelf-bar-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={importBackup}
            disabled={importing}
          >
            {importing ? "导入中…" : "导入备份"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={exportBackup}
            disabled={exporting}
          >
            {exporting ? "导出中…" : "导出备份"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={exportDiagnosticInfo}
            disabled={diagnosing}
          >
            {diagnosing ? "导出中…" : "导出诊断"}
          </button>
        </div>
      </div>

      <section className="shelf-grid" aria-label="书架">
        {visible.length === 0 ? (
          <div className="shelf-empty">
            {books.length === 0
              ? "还没有书籍，点击「导入文件夹」添加"
              : "没有找到符合条件的书籍"}
          </div>
        ) : (
          <>
          {visible.slice(0, limit).map((book) => (
            <ShelfCard
              key={book.id}
              book={book}
              onOpen={onOpenBook}
              onRemove={removeBook}
            />
          ))}
          {hasMore && <div ref={sentinelRef} aria-hidden="true" />}
          </>
        )}
      </section>
      {onlineOpen && (
        <OnlineImportDialog
          onClose={() => setOnlineOpen(false)}
          onImported={(book) => {
            setError(null);
            setNotice(`已导入《${book.title}》`);
            void onRefresh();
          }}
        />
      )}
    </main>
  );
}
