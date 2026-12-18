import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../lib/tauri";
import {
  importOnlineBook,
  importWebdavBook,
  readOnlineBook,
  readWebdavBook,
  searchGutenberg,
  webdavList,
  type OnlineBook,
  type OnlineFormat,
  type OnlineProgress,
  type WebDavEntry,
} from "../lib/online";
import type { BookMeta } from "../types/book";

interface OnlineImportDialogProps {
  onClose: () => void;
  onImported: (book: BookMeta) => void;
  /** 在线阅读：直接打开远程书籍，不加入书架。 */
  onReadOnline: (book: BookMeta) => void;
}

type Tab = "search" | "link" | "dav";

interface DavCrumb {
  name: string;
  url: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** 从候选格式里挑最适合在线阅读的一种：EPUB 优先，其次 MOBI / PDF / TXT。 */
function pickReadFormat(formats: OnlineFormat[]): OnlineFormat | null {
  for (const name of ["epub", "mobi", "pdf", "txt"]) {
    const hit = formats.find((f) => f.format === name);
    if (hit) return hit;
  }
  return formats[0] ?? null;
}

/** 在线导入弹窗：公版书搜索、直链 / 网盘分享链接，以及 WebDAV 网盘浏览。 */
export function OnlineImportDialog({
  onClose,
  onImported,
  onReadOnline,
}: OnlineImportDialogProps) {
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

  // WebDAV 网盘浏览状态；账号密码只留在当前弹窗内存中，不落盘。
  const [davServer, setDavServer] = useState("");
  const [davUser, setDavUser] = useState("");
  const [davPass, setDavPass] = useState("");
  const [davConnected, setDavConnected] = useState(false);
  const [davLoading, setDavLoading] = useState(false);
  const [davEntries, setDavEntries] = useState<WebDavEntry[]>([]);
  const [davStack, setDavStack] = useState<DavCrumb[]>([{ name: "根目录", url: null }]);

  const busy = busyKey !== null || davLoading;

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

  /** 统一执行远程获取任务：订阅下载进度，按 import / read 两种结果回调。 */
  const startTask = async (
    key: string,
    mode: "import" | "read",
    run: (taskId: string) => Promise<BookMeta>,
  ) => {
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
      // 进度事件不可用时仍继续。
    }
    try {
      const book = await run(taskId);
      if (mode === "import") {
        setMessage(`已导入《${book.title}》`);
        onImported(book);
      } else {
        onReadOnline(book);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      unlisten?.();
      setBusyKey(null);
      setProgress(null);
    }
  };

  const downloadFromLink = (mode: "import" | "read") => {
    const url = linkUrl.trim();
    if (!url) return;
    const filename = linkName.trim() || undefined;
    void startTask("link", mode, (taskId) =>
      mode === "import"
        ? importOnlineBook({ url, filename, taskId })
        : readOnlineBook({ url, filename, taskId }),
    );
  };

  const submitLink = (e: React.FormEvent) => {
    e.preventDefault();
    downloadFromLink("import");
  };

  const readSearchResult = (book: OnlineBook) => {
    const fmt = pickReadFormat(book.formats);
    if (!fmt) return;
    const key = `read-${book.id}`;
    void startTask(key, "read", (taskId) =>
      readOnlineBook({ url: fmt.url, filename: `${book.title}.${fmt.format}`, taskId }),
    );
  };

  const loadDav = async (url: string | null, stack: DavCrumb[]) => {
    if (!isTauri()) {
      setError("此功能仅桌面端可用。");
      return;
    }
    if (!davServer.trim()) {
      setError("请输入 WebDAV 地址。");
      return;
    }
    setDavLoading(true);
    setError(null);
    setMessage(null);
    try {
      const list = await webdavList({
        server: davServer.trim(),
        username: davUser,
        password: davPass,
        currentUrl: url,
      });
      setDavEntries(list);
      setDavStack(stack);
      setDavConnected(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDavLoading(false);
    }
  };

  const connectDav = (e: React.FormEvent) => {
    e.preventDefault();
    void loadDav(null, [{ name: "根目录", url: null }]);
  };

  const openDavFolder = (entry: WebDavEntry) => {
    void loadDav(entry.url, [...davStack, { name: entry.name, url: entry.url }]);
  };

  const goDavCrumb = (index: number) => {
    const target = davStack[index];
    if (!target) return;
    void loadDav(target.url, davStack.slice(0, index + 1));
  };

  const davFileTask = (entry: WebDavEntry, mode: "import" | "read") => {
    const key = `${mode}-${entry.url}`;
    const args = {
      url: entry.url,
      username: davUser,
      password: davPass,
      filename: entry.name,
    };
    void startTask(key, mode, (taskId) =>
      mode === "import"
        ? importWebdavBook({ ...args, taskId })
        : readWebdavBook({ ...args, taskId }),
    );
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
      <div className="modal-card online-dialog" role="dialog" aria-modal="true" aria-label="在线导入">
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
            公版书搜索
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "link"}
            className={`online-tab${tab === "link" ? " active" : ""}`}
            onClick={() => setTab("link")}
            disabled={busy}
          >
            链接 / 网盘分享
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "dav"}
            className={`online-tab${tab === "dav" ? " active" : ""}`}
            onClick={() => setTab("dav")}
            disabled={busy}
          >
            WebDAV 网盘
          </button>
        </div>

        {tab === "search" && (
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
              <button
                type="submit"
                className="btn btn-primary"
                disabled={searching || busy || !query.trim()}
              >
                {searching ? "搜索中…" : "搜索"}
              </button>
            </form>
            <p className="online-hint">
              书源为 Project Gutenberg 公版书库，免费无版权限制，以英文作品和部分中文古籍为主。
              点格式按钮下载并加入书架，点「在线阅读」不下载入库、直接打开。
            </p>

            <div className="online-results">
              {searching && <div className="stage-empty">正在搜索…</div>}
              {!searching && searched && results.length === 0 && (
                <div className="stage-empty">没有找到可下载的书籍。</div>
              )}
              {!searching && results.length > 0 && (
                <ul className="online-list">
                  {results.map((book) => {
                    const readKey = `read-${book.id}`;
                    const canRead = pickReadFormat(book.formats) !== null;
                    return (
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
                                title="下载并加入书架"
                                onClick={() =>
                                  void startTask(key, "import", (taskId) =>
                                    importOnlineBook({
                                      url: f.url,
                                      filename: `${book.title}.${f.format}`,
                                      taskId,
                                    }),
                                  )
                                }
                              >
                                {active ? "下载中…" : f.format.toUpperCase()}
                              </button>
                            );
                          })}
                          {canRead && (
                            <button
                              type="button"
                              className="btn btn-ghost"
                              disabled={busy}
                              title="在线阅读，不加入书架"
                              onClick={() => readSearchResult(book)}
                            >
                              {busyKey === readKey ? "加载中…" : "在线阅读"}
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}

        {tab === "link" && (
          <>
            <form className="online-link-form" onSubmit={submitLink}>
              <label className="online-field">
                <span>下载链接 / 网盘分享链接</span>
                <input
                  className="shelf-search"
                  type="url"
                  placeholder="https://…（EPUB / MOBI / PDF / TXT / CBZ 链接或公开分享链接）"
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
              <div className="online-link-actions">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !linkUrl.trim()}
                >
                  {busyKey === "link" ? "处理中…" : "下载并导入"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !linkUrl.trim()}
                  onClick={() => downloadFromLink("read")}
                >
                  在线阅读
                </button>
              </div>
            </form>
            <p className="online-hint">
              支持电子书文件直链，以及 Google Drive、Dropbox、OneDrive 等公开分享链接，会自动转换成直接下载地址。
              需要登录或验证码的网盘分享页（如百度网盘、夸克网盘）无法在应用内直接下载：可以改用「WebDAV 网盘」标签连接
              坚果云、Nextcloud 或 Alist（Alist 可挂载常见网盘），或在网盘客户端下载后用「导入文件夹」添加。
              「下载并导入」会保存到系统下载目录的 VineReader 文件夹；「在线阅读」只下载到缓存直接打开，不加入书架。
            </p>
          </>
        )}

        {tab === "dav" && (
          <>
            <form className="online-link-form" onSubmit={connectDav}>
              <label className="online-field">
                <span>WebDAV 地址</span>
                <input
                  className="shelf-search"
                  type="url"
                  placeholder="https://dav.jianguoyun.com/dav/ 或 http://…"
                  value={davServer}
                  autoFocus
                  onChange={(e) => {
                    setDavServer(e.target.value);
                    setDavConnected(false);
                  }}
                  aria-label="WebDAV 地址"
                />
              </label>
              <div className="online-dav-auth">
                <label className="online-field">
                  <span>账号</span>
                  <input
                    className="shelf-search"
                    type="text"
                    autoComplete="username"
                    value={davUser}
                    onChange={(e) => setDavUser(e.target.value)}
                    aria-label="WebDAV 账号"
                  />
                </label>
                <label className="online-field">
                  <span>密码 / 应用密码</span>
                  <input
                    className="shelf-search"
                    type="password"
                    autoComplete="current-password"
                    value={davPass}
                    onChange={(e) => setDavPass(e.target.value)}
                    aria-label="WebDAV 密码"
                  />
                </label>
              </div>
              <div className="online-link-actions">
                <button type="submit" className="btn btn-primary" disabled={busy || !davServer.trim()}>
                  {davLoading ? "正在读取目录…" : davConnected ? "刷新目录" : "连接并浏览"}
                </button>
                {davConnected && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={busy}
                    onClick={() => {
                      setDavConnected(false);
                      setDavEntries([]);
                      setDavStack([{ name: "根目录", url: null }]);
                    }}
                  >
                    断开
                  </button>
                )}
              </div>
            </form>

            <p className="online-hint">
              支持坚果云、Nextcloud、群晖、OwnCloud、Alist 等标准 WebDAV 服务。这里只列出文件夹和可阅读的电子书；
              账号密码仅用于本次连接，不会保存。点「在线阅读」直接打开，点「导入」下载到本地书架。
            </p>

            {davConnected && (
              <div className="dav-browser">
                <div className="dav-crumbs" aria-label="当前目录">
                  {davStack.map((crumb, index) => (
                    <span key={`${crumb.url ?? "root"}-${index}`} className="dav-crumb">
                      {index > 0 && <span className="dav-crumb-sep">/</span>}
                      <button
                        type="button"
                        className="dav-crumb-btn"
                        disabled={busy || index === davStack.length - 1}
                        onClick={() => goDavCrumb(index)}
                      >
                        {crumb.name}
                      </button>
                    </span>
                  ))}
                </div>
                {davEntries.length === 0 ? (
                  <div className="stage-empty">当前目录没有子文件夹或支持的电子书文件。</div>
                ) : (
                  <ul className="online-list dav-list">
                    {davEntries.map((entry) => {
                      const importKey = `import-${entry.url}`;
                      const readKey = `read-${entry.url}`;
                      return (
                        <li key={entry.url} className="online-item dav-item">
                          {entry.isDir ? (
                            <>
                              <span className="dav-icon" aria-hidden="true">
                                📁
                              </span>
                              <button
                                type="button"
                                className="dav-folder"
                                disabled={busy}
                                onClick={() => openDavFolder(entry)}
                              >
                                {entry.name}
                              </button>
                            </>
                          ) : (
                            <>
                              <span className="dav-icon" aria-hidden="true">
                                📄
                              </span>
                              <div className="online-info">
                                <div className="online-book-title" title={entry.name}>
                                  {entry.name}
                                </div>
                                <div className="online-book-meta">
                                  {(entry.format ?? "").toUpperCase()}
                                  {entry.size > 0 ? ` · ${formatBytes(entry.size)}` : ""}
                                </div>
                              </div>
                            </>
                          )}
                          {!entry.isDir && (
                            <div className="online-formats">
                              <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={busy}
                                onClick={() => davFileTask(entry, "read")}
                              >
                                {busyKey === readKey ? "加载中…" : "在线阅读"}
                              </button>
                              <button
                                type="button"
                                className="btn"
                                disabled={busy}
                                onClick={() => davFileTask(entry, "import")}
                              >
                                {busyKey === importKey ? "下载中…" : "导入"}
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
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