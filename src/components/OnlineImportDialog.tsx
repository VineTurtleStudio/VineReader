import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../lib/tauri";
import {
  importOnlineBook,
  searchGutenberg,
  type OnlineBook,
  type OnlineProgress,
} from "../lib/online";
import type { BookMeta } from "../types/book";

interface OnlineImportDialogProps {
  onClose: () => void;
  onImported: (book: BookMeta) => void;
}

type Tab = "search" | "link";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** 在线导入弹窗：搜索公版书源，或粘贴电子书直链下载入库。 */
export function OnlineImportDialog({ onClose, onImported }: OnlineImportDialogProps) {
  const [tab, setTab] = useState<Tab>("search");
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<OnlineBook[]>([]);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkName, setLinkName] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [progress, setProgress] = useState<OnlineProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const busy = busyKey !== null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const runSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    if (!query.trim()) return;
    setSearching(true);
    setError(null);
    setMessage(null);
    try {
      const list = await searchGutenberg(query.trim());
      setResults(list);
      setSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const runDownload = async (url: string, filename: string | undefined, key: string) => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setBusyKey(key);
    setError(null);
    setMessage(null);
    setProgress({ taskId, downloaded: 0, total: 0 });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<OnlineProgress>("online-import-progress", (event) => {
        if (event.payload.taskId === taskId) setProgress(event.payload);
      });
    } catch {
      // 进度事件不可用时仍继续下载。
    }
    try {
      const book = await importOnlineBook({ url, filename, taskId });
      setMessage(`已导入《${book.title}》`);
      onImported(book);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      unlisten?.();
      setBusyKey(null);
      setProgress(null);
    }
  };

  const submitLink = (e: React.FormEvent) => {
    e.preventDefault();
    const url = linkUrl.trim();
    if (!url) return;
    const name = linkName.trim() || undefined;
    void runDownload(url, name, "link");
  };

  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : 0;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="在线导入">
        <div className="modal-head">
          <h2 className="modal-title">在线导入</h2>
          <button type="button" className="nav-btn" onClick={onClose} disabled={busy}>
            关闭
          </button>
        </div>

        <div className="online-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "search"}
            className={`online-tab${tab === "search" ? " active" : ""}`}
            onClick={() => setTab("search")}
            disabled={busy}
          >
            搜索公版书
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "link"}
            className={`online-tab${tab === "link" ? " active" : ""}`}
            onClick={() => setTab("link")}
            disabled={busy}
          >
            链接导入
          </button>
        </div>

        {tab === "search" ? (
          <>
            <form className="online-search" onSubmit={runSearch}>
              <input
                className="shelf-search"
                type="search"
                placeholder="输入书名或作者"
                value={query}
                autoFocus
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索书名或作者"
              />
              <button type="submit" className="btn btn-primary" disabled={searching || busy || !query.trim()}>
                {searching ? "搜索中…" : "搜索"}
              </button>
            </form>
            <p className="online-hint">
              书源为 Project Gutenberg 公版书库，免费无版权限制，以英文作品和部分中文古籍为主。
            </p>

            <div className="online-results">
              {searching && <div className="stage-empty">正在搜索…</div>}
              {!searching && searched && results.length === 0 && (
                <div className="stage-empty">没有找到可下载的书籍。</div>
              )}
              {!searching && results.length > 0 && (
                <ul className="online-list">
                  {results.map((book) => (
                    <li key={book.id} className="online-item">
                      {book.coverUrl ? (
                        <img
                          className="online-cover"
                          src={book.coverUrl}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                        />
                      ) : (
                        <div className="online-cover online-cover--empty" aria-hidden="true" />
                      )}
                      <div className="online-info">
                        <div className="online-book-title" title={book.title}>
                          {book.title}
                        </div>
                        <div className="online-book-meta">
                          {book.author || "作者未知"}
                          {book.language ? ` · ${book.language}` : ""}
                        </div>
                      </div>
                      <div className="online-formats">
                        {book.formats.map((f) => {
                          const key = `${book.id}-${f.format}`;
                          const active = busyKey === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              className="btn"
                              disabled={busy}
                              onClick={() =>
                                void runDownload(f.url, `${book.title}.${f.format}`, key)
                              }
                            >
                              {active ? "下载中…" : f.format.toUpperCase()}
                            </button>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : (
          <>
            <form className="online-link-form" onSubmit={submitLink}>
              <label className="online-field">
                <span>下载链接</span>
                <input
                  className="shelf-search"
                  type="url"
                  placeholder="https://…（EPUB / MOBI / PDF / TXT / CBZ 直链）"
                  value={linkUrl}
                  autoFocus
                  onChange={(e) => setLinkUrl(e.target.value)}
                  aria-label="下载链接"
                />
              </label>
              <label className="online-field">
                <span>文件名（可选）</span>
                <input
                  className="shelf-search"
                  type="text"
                  placeholder="链接里看不出格式时填写，如 书名.epub"
                  value={linkName}
                  onChange={(e) => setLinkName(e.target.value)}
                  aria-label="文件名"
                />
              </label>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !linkUrl.trim()}
              >
                {busyKey === "link" ? "下载中…" : "下载并导入"}
              </button>
            </form>
            <p className="online-hint">
              支持直接返回电子书文件的链接，例如网盘直链、Google Drive 分享链接或其他网站的文件地址。
              需要登录或验证码的网盘分享页无法直接导入，请先用网盘客户端下载到本地，再用「导入文件夹」添加。
              文件保存在系统下载目录的 VineReader 文件夹中。
            </p>
          </>
        )}

        {progress && (
          <div className="online-progress" role="status">
            <div className="online-progress-track">
              <div
                className={`online-progress-bar${progress.total > 0 ? "" : " is-indeterminate"}`}
                style={progress.total > 0 ? { width: `${percent}%` } : undefined}
              />
            </div>
            <span className="online-progress-text">
              {progress.total > 0
                ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}（${percent}%）`
                : `已下载 ${formatBytes(progress.downloaded)}`}
            </span>
          </div>
        )}

        {error && (
          <p className="shelf-error online-message" role="alert">
            {error}
          </p>
        )}
        {message && (
          <p className="shelf-notice online-message" role="status">
            {message}
          </p>
        )}
      </div>
    </div>
  );
}