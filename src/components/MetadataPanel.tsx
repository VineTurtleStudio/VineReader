import { useCallback, useEffect, useState } from "react";
import type { BookMeta } from "../types/book";
import type { OnlineMeta } from "../types/metadata";
import { applyMetadata, lookupMetadata } from "../lib/metadata";
import { isOnlineMetadataEnabled, setOnlineMetadataEnabled } from "../lib/settings";

interface MetadataPanelProps {
  book: BookMeta;
  /** 回填成功后回调，便于刷新书架与当前条目。 */
  onApplied: (bookId: string, meta: OnlineMeta) => void;
}

const SOURCE_LABEL: Record<string, string> = {
  openlibrary: "Open Library",
  "google-books": "Google Books",
};

export function MetadataPanel({ book, onApplied }: MetadataPanelProps) {
  const [meta, setMeta] = useState<OnlineMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(isOnlineMetadataEnabled);

  useEffect(() => {
    setOnlineMetadataEnabled(online);
    if (!online) {
      setMeta(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    lookupMetadata(book.id)
      .then((m) => {
        if (cancelled) return;
        setMeta(m);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [book.id, online]);

  const apply = useCallback(async () => {
    if (!meta) return;
    setBusy(true);
    try {
      await applyMetadata(book.id, meta.title, meta.author, meta.coverUrl || null);
      onApplied(book.id, meta);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [book.id, meta, onApplied]);

  return (
    <aside className="anno-panel">
      <div className="anno-panel-header">
        <span className="anno-panel-title">元数据校对 · {book.title}</span>
      </div>

      <label className="meta-online">
        <input
          type="checkbox"
          checked={online}
          onChange={(e) => setOnline(e.target.checked)}
        />
        允许联网查询公开书目
      </label>

      {!online && <div className="stage-empty">已关闭联网校对，仅保留本地信息。</div>}

      {loading && <div className="stage-empty">正在查询公开书目…</div>}

      {error && (
        <div className="stage-error" role="alert">
          查询失败：{error}
        </div>
      )}

      {!loading && !error && !meta && (
        <div className="stage-empty">未匹配到在线书目，已保留本地信息。</div>
      )}

      {!loading && !error && meta && (
        <div className="meta-candidate">
          {meta.coverUrl && (
            <img className="meta-cover" src={meta.coverUrl} alt="" draggable={false} />
          )}
          <div className="meta-fields">
            <div className="meta-title">{meta.title}</div>
            <div className="meta-author">{meta.author || "作者未知"}</div>
            <div className="meta-source">
              来源：{SOURCE_LABEL[meta.source] ?? meta.source}
              {meta.isbn ? ` · ISBN ${meta.isbn}` : ""}
            </div>
          </div>
          <button
            type="button"
            className="nav-btn primary"
            disabled={busy}
            onClick={apply}
          >
            {busy ? "回填中…" : "采用在线信息"}
          </button>
        </div>
      )}
    </aside>
  );
}
