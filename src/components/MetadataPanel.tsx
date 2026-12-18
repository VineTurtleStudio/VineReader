import { useCallback, useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import type { OnlineMeta } from "../types/metadata";
import { applyMetadata, lookupMetadata, saveLocalCover } from "../lib/metadata";
import { call, isTauri } from "../lib/tauri";
import { downsampleBlob } from "../lib/imageDownsample";
import { isOnlineMetadataEnabled, setOnlineMetadataEnabled } from "../lib/settings";

interface MetadataPanelProps {
  book: BookMeta;
  /** 回填成功后回调，便于刷新书架与当前条目。 */
  onApplied: (bookId: string, meta: OnlineMeta) => void;
  /** 从源文件补读出内嵌出版信息后回传最新条目。 */
  onBookUpdated?: (book: BookMeta) => void;
}

const SOURCE_LABEL: Record<string, string> = {
  openlibrary: "Open Library",
  "google-books": "Google Books",
};

const LANGUAGE_LABEL: Record<string, string> = {
  zh: "中文",
  "zh-cn": "简体中文",
  "zh-tw": "繁体中文",
  "zh-hans": "简体中文",
  "zh-hant": "繁体中文",
  ja: "日语",
  jp: "日语",
  en: "英语",
  ko: "韩语",
  fr: "法语",
  de: "德语",
  es: "西班牙语",
  ru: "俄语",
};

/** 把 ISO 语言代码转成中文名称；未知代码保留原文。 */
function languageLabel(code: string): string {
  const key = code.trim().toLowerCase().replace(/_/g, "-");
  return LANGUAGE_LABEL[key] ?? LANGUAGE_LABEL[key.split("-")[0]] ?? code;
}

/** 允许的封面图片扩展名；其余按 MIME 推断，无法识别时回退 jpg。 */
const COVER_EXTS = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"];

function extFromImage(name: string, mime: string): string {
  const byExt = name.split(".").pop()?.toLowerCase() ?? "";
  if (COVER_EXTS.includes(byExt)) return byExt === "jpeg" ? "jpg" : byExt;
  switch (mime) {
    case "image/png":
      return "png";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "image/bmp":
      return "bmp";
    case "image/avif":
      return "avif";
    default:
      return "jpg";
  }
}

export function MetadataPanel({ book, onApplied, onBookUpdated }: MetadataPanelProps) {
  const [meta, setMeta] = useState<OnlineMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(isOnlineMetadataEnabled);
  const [manualTitle, setManualTitle] = useState(book.title);
  const [manualAuthor, setManualAuthor] = useState(book.author);
  const [saving, setSaving] = useState(false);
  const [coverSaving, setCoverSaving] = useState(false);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const embedded = book.embeddedMeta ?? null;
  const hasEmbedded = Boolean(
    embedded &&
      (embedded.publisher ||
        embedded.published ||
        embedded.language ||
        embedded.series ||
        embedded.seriesIndex ||
        embedded.identifier ||
        embedded.description ||
        (embedded.subjects && embedded.subjects.length > 0)),
  );

  // 读取本地选定的图片字节，存入封面缓存并回写书库；不改动源电子书文件。
  const onBookUpdatedRef = useRef(onBookUpdated);
  onBookUpdatedRef.current = onBookUpdated;
  const metaRefreshRef = useRef<string | null>(null);

  // 旧版入库的条目还没保存内嵌出版信息时，打开面板就按需从源文件补读一次（后台线程）。
  useEffect(() => {
    if (!isTauri() || hasEmbedded || metaRefreshRef.current === book.id) return;
    metaRefreshRef.current = book.id;
    let cancelled = false;
    call<BookMeta | null>("refresh_embedded_meta", { bookId: book.id })
      .then((updated) => {
        if (!cancelled && updated) onBookUpdatedRef.current?.(updated);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [book.id, hasEmbedded]);

  const pickCoverFile = async (file: File) => {
    setCoverSaving(true);
    setError(null);
    try {
      const blob = await downsampleBlob(file);
      const buf = new Uint8Array(await blob.arrayBuffer());
      const ext = extFromImage(file.name, blob.type);
      await saveLocalCover(book.id, buf, ext);
      onApplied(book.id, { title: book.title, author: book.author, coverUrl: null, source: "manual", isbn: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCoverSaving(false);
    }
  };

  // 切换书籍时重置手动编辑表单为当前本地信息。
  useEffect(() => {
    setManualTitle(book.title);
    setManualAuthor(book.author);
  }, [book.id, book.title, book.author]);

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

  // 手动回填标题 / 作者；不改源文件、不覆盖本地封面，封面地址传 null。
  const saveManual = async () => {
    const title = manualTitle.trim();
    if (!title) {
      setError("书名不能为空。");
      return;
    }
    const author = manualAuthor.trim();
    setSaving(true);
    setError(null);
    try {
      await applyMetadata(book.id, title, author, null);
      onApplied(book.id, { title, author, coverUrl: null, source: "manual", isbn: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside className="anno-panel">
      <div className="anno-panel-header">
        <span className="anno-panel-title">书籍信息</span>
      </div>

      {embedded && hasEmbedded && (
        <div className="meta-local">
          <div className="anno-panel-subtitle">文件信息</div>
          <dl className="meta-list">
            {embedded.publisher && (
              <div className="meta-row">
                <dt>出版社</dt>
                <dd>{embedded.publisher}</dd>
              </div>
            )}
            {embedded.published && (
              <div className="meta-row">
                <dt>出版日期</dt>
                <dd>{embedded.published}</dd>
              </div>
            )}
            {embedded.language && (
              <div className="meta-row">
                <dt>语言</dt>
                <dd>{languageLabel(embedded.language)}</dd>
              </div>
            )}
            {(embedded.series || embedded.seriesIndex) && (
              <div className="meta-row">
                <dt>系列</dt>
                <dd>
                  {[embedded.series, embedded.seriesIndex ? `#${embedded.seriesIndex}` : null]
                    .filter(Boolean)
                    .join(" ")}
                </dd>
              </div>
            )}
            {embedded.identifier && (
              <div className="meta-row">
                <dt>标识</dt>
                <dd>{embedded.identifier}</dd>
              </div>
            )}
            {embedded.subjects && embedded.subjects.length > 0 && (
              <div className="meta-row">
                <dt>分类</dt>
                <dd>{embedded.subjects.join(" / ")}</dd>
              </div>
            )}
          </dl>
          {embedded.description && (
            <div className="meta-desc">
              <div className="meta-desc-label">简介</div>
              <p>{embedded.description}</p>
            </div>
          )}
        </div>
      )}

      <div className="anno-panel-subtitle">在线书目</div>
      <label className="meta-online">
        <input
          type="checkbox"
          checked={online}
          onChange={(e) => setOnline(e.target.checked)}
        />
        联网查询书籍信息
      </label>

      {!online && <div className="stage-empty">已关闭联网查询。</div>}

      {loading && <div className="stage-empty">正在查询…</div>}

      {error && (
        <div className="stage-error" role="alert">
          查询失败：{error}
        </div>
      )}

      {!loading && !error && !meta && (
        <div className="stage-empty">没有找到匹配的书籍信息。</div>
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
            {busy ? "应用中…" : "使用该信息"}
          </button>
        </div>
      )}

      <div className="meta-manual">
        <div className="anno-panel-subtitle">手动修改</div>
        <label className="meta-field">
          <span>书名</span>
          <input
            className="shelf-search"
            type="text"
            value={manualTitle}
            onChange={(e) => setManualTitle(e.target.value)}
            aria-label="书名"
          />
        </label>
        <label className="meta-field">
          <span>作者</span>
          <input
            className="shelf-search"
            type="text"
            value={manualAuthor}
            onChange={(e) => setManualAuthor(e.target.value)}
            aria-label="作者"
          />
        </label>
        <button
          type="button"
          className="nav-btn primary"
          disabled={saving}
          onClick={() => void saveManual()}
        >
          {saving ? "保存中…" : "保存修改"}
        </button>
        <input
          ref={coverInputRef}
          type="file"
          accept="image/*"
          className="visually-hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void pickCoverFile(file);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          className="nav-btn"
          disabled={coverSaving}
          onClick={() => coverInputRef.current?.click()}
        >
          {coverSaving ? "保存中…" : "选择本地封面"}
        </button>
      </div>
    </aside>
  );
}
