import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { call, isTauri } from "../lib/tauri";
import { coverSrc } from "../lib/reader";
import { exportLibrary, importLibrary } from "../lib/backup";
import { exportDiagnostic } from "../lib/diagnostics";
import { addPaths, deleteBook, markBookReadState } from "../lib/books";
import {
  filterAndSort,
  GROUP_OPTIONS,
  isBookFinished,
  READ_STATUS_OPTIONS,
  SORT_OPTIONS,
  type FormatGroup,
  type ReadStatus,
  type SortKey,
} from "../lib/libraryQuery";
import type { BookMeta } from "../types/book";
import { OnlineImportDialog } from "../components/OnlineImportDialog";
import { ConfirmDialog } from "../components/ConfirmDialog";

interface ShelfPageProps {
  books: BookMeta[];
  /** 当前是否显示；从阅读器返回时用于恢复离开前的滚动位置。 */
  active?: boolean;
  onOpenBook: (book: BookMeta) => void;
  /** 在线阅读远程书籍（不加入书架）。 */
  onReadOnline: (book: BookMeta) => void;
  onRefresh: () => Promise<void>;
  /** 标记已读 / 未读后只更新内存中的进度，避免重拉整库。 */
  onReadStateChange?: (bookId: string, progress: number) => void;
}

/** 后端 `import-progress` 事件负载。 */
interface ImportProgress {
  phase: string;
  current: number;
  total: number;
  title: string;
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
  onToggleRead: (book: BookMeta) => void;
}

/** 书架单条卡片；封面加载失败时回退首字占位，避免破裂图标。 */
function ShelfCard({ book, onOpen, onRemove, onToggleRead }: ShelfCardProps) {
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
          className="shelf-read-toggle"
          aria-label={
            isBookFinished(book)
              ? `将《${book.title}》标记为未读`
              : `将《${book.title}》标记为已读完`
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleRead(book);
          }}
        >
          {isBookFinished(book) ? "设为未读" : "标记已读"}
        </button>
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

export function ShelfPage({
  books,
  active = true,
  onOpenBook,
  onReadOnline,
  onRefresh,
  onReadStateChange,
}: ShelfPageProps) {
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [group, setGroup] = useState<FormatGroup>("all");
  const [status, setStatus] = useState<ReadStatus>("all");
  const [sort, setSort] = useState<SortKey>("recent");
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importingFiles, setImportingFiles] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [onlineOpen, setOnlineOpen] = useState(false);
  const [pendingRemoveBook, setPendingRemoveBook] = useState<BookMeta | null>(null);
  const [removingBookId, setRemovingBookId] = useState<string | null>(null);
  const [removeBookError, setRemoveBookError] = useState<string | null>(null);
  const pageRef = useRef<HTMLElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  /** 离开书架前的滚动位置；书架隐藏期间 DOM 滚动值可能被重置，返回时按此恢复。 */
  const savedScrollRef = useRef(0);
  /** 导入进行中标记（ref 供原生拖放回调读取最新值，避免闭包过期）。 */
  const busyRef = useRef(false);
  const booksRef = useRef(books);
  booksRef.current = books;

  const visible = filterAndSort(books, { keyword, group, status, sort });
  const hasMore = limit < visible.length;
  const importBusy = scanning || importingFiles;
  const importTotal = progress?.phase === "ingesting" ? progress.total : 0;
  const importPct =
    importTotal > 0 ? Math.min(100, Math.round(((progress?.current ?? 0) / importTotal) * 100)) : 0;

  // 订阅后端导入进度：扫描阶段显示状态，解析入库阶段显示 x / 总数与当前书名。
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    listen<ImportProgress>("import-progress", (event) => {
      if (cancelled) return;
      setProgress(event.payload);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // 筛选 / 排序 / 关键词变化时重置分批。
  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [keyword, group, status, sort]);

  // 返回书架时恢复离开前的滚动位置；等当前批次渲染完成后再设置，避免高度不足被截断。
  useEffect(() => {
    if (!active) return;
    const el = pageRef.current;
    if (!el) return;
    const target = savedScrollRef.current;
    if (target <= 0) return;
    const raf = requestAnimationFrame(() => {
      if (pageRef.current) pageRef.current.scrollTop = target;
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);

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
    if (paths.length === 0 || busyRef.current) return;
    busyRef.current = true;
    setImportingFiles(true);
    setError(null);
    setNotice(null);
    setProgress(null);
    try {
      const beforeIds = new Set(booksRef.current.map((b) => b.id));
      const list = await addPaths(paths);
      const added = list.filter((b) => !beforeIds.has(b.id)).length;
      await onRefresh();
      setNotice(added > 0 ? `已导入 ${added} 本` : "没有新的书籍可导入");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busyRef.current = false;
      setImportingFiles(false);
      setProgress(null);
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

  const removeBook = async () => {
    const book = pendingRemoveBook;
    if (!book || removingBookId) return;
    if (!isTauri()) {
      setRemoveBookError("此功能仅桌面端可用。");
      return;
    }
    setRemovingBookId(book.id);
    setRemoveBookError(null);
    try {
      await deleteBook(book.id);
      await onRefresh();
      setPendingRemoveBook(null);
    } catch (e) {
      setRemoveBookError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemovingBookId(null);
    }
  };

  const toggleBookRead = async (book: BookMeta) => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    const nextRead = !isBookFinished(book);
    setError(null);
    try {
      await markBookReadState(book.id, nextRead);
      setNotice(
        nextRead
          ? `已将《${book.title}》标记为已读完`
          : `已将《${book.title}》设为未读`,
      );
      onReadStateChange?.(book.id, nextRead ? 1 : 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const pickAndScan = async () => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true;
    setScanning(true);
    setError(null);
    setNotice(null);
    setProgress(null);
    try {
      const dir = await open({ directory: true, multiple: false });
      if (typeof dir === "string") {
        await call("scan_directory", { dir });
        await onRefresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busyRef.current = false;
      setScanning(false);
      setProgress(null);
    }
  };

  return (
    <main
      ref={pageRef}
      className={`page shelf-page${dragging ? " is-dragging" : ""}`}
      onScroll={(e) => {
        if (active) savedScrollRef.current = e.currentTarget.scrollTop;
      }}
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
            disabled={importBusy}
          >
            {scanning ? "导入中…" : "导入文件夹"}
          </button>
        </div>
      </header>
      {/* 有进度事件或正在导入时展示，避免命令收尾与事件到达的时间差导致闪烁。 */}
      {(importBusy || progress) && (
        <div className="import-progress" role="status" aria-live="polite">
          <div className="import-progress-row">
            <span className="import-progress-text">
              {!progress
                ? "正在准备导入…"
                : progress.phase === "scanning"
                  ? "正在扫描文件夹…"
                  : progress.phase === "ingesting"
                    ? importTotal > 0
                      ? `正在解析并入库 ${progress.current} / ${importTotal}`
                      : "正在准备入库…"
                    : "正在导入…"}
            </span>
            {progress?.phase === "ingesting" && progress.title && (
              <span className="import-progress-title" title={progress.title}>
                {progress.title}
              </span>
            )}
            {importTotal > 0 && <span className="import-progress-pct">{importPct}%</span>}
          </div>
          <div
            className={`import-progress-track${importTotal > 0 ? "" : " is-indeterminate"}`}
          >
            <div
              className="import-progress-bar"
              style={importTotal > 0 ? { width: `${importPct}%` } : undefined}
            />
          </div>
        </div>
      )}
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
          value={status}
          onChange={(e) => setStatus(e.target.value as ReadStatus)}
          aria-label="按阅读状态筛选"
        >
          {READ_STATUS_OPTIONS.map((o) => (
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
              onRemove={(book) => {
                setRemoveBookError(null);
                setPendingRemoveBook(book);
              }}
              onToggleRead={toggleBookRead}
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
          onReadOnline={(book) => {
            setOnlineOpen(false);
            onReadOnline(book);
          }}
        />
      )}
      {pendingRemoveBook && (
        <ConfirmDialog
          title="从书库移除这本书？"
          description="不会删除电脑里的原文件，只清理 VineReader 书库中的本条记录与阅读数据。"
          detail={
            <>
              <div className="confirm-target" title={pendingRemoveBook.filePath}>
                《{pendingRemoveBook.title}》
              </div>
              <p className="confirm-note">
                该书对应的阅读进度、书签、高亮和笔记会一并删除，且无法恢复。
              </p>
            </>
          }
          confirmLabel="移除书籍"
          busyLabel="正在移除…"
          danger
          busy={removingBookId === pendingRemoveBook.id}
          error={removeBookError}
          onCancel={() => {
            if (removingBookId) return;
            setPendingRemoveBook(null);
            setRemoveBookError(null);
          }}
          onConfirm={() => void removeBook()}
        />
      )}
    </main>
  );
}
