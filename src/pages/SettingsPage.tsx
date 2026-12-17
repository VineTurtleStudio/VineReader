import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  COMIC_LAYOUT_LABEL,
  FONT_SIZE_STEPS,
  LINE_HEIGHT_STEPS,
  PDF_LAYOUT_LABEL,
  TEXT_LAYOUT_LABEL,
  TXT_LAYOUT_LABEL,
  getComicLayout,
  getPdfLayout,
  getReadFontSize,
  getReadLineHeight,
  getTextLayout,
  getTxtLayout,
  isOnlineMetadataEnabled,
  setComicLayout,
  setOnlineMetadataEnabled,
  setPdfLayout,
  setReadFontSize,
  setReadLineHeight,
  setTextLayout,
  setTxtLayout,
  type ComicLayout,
  type PdfLayout,
  type TextLayout,
  type ThemeMode,
  type TxtLayout,
} from "../lib/settings";
import { listSources, removeSource, type SourceEntry } from "../lib/sources";
import {
  exportDiagnostic,
  getDiagnosticInfo,
  type OpenFailureEntry,
} from "../lib/diagnostics";
import { isTauri } from "../lib/tauri";

interface SettingsPageProps {
  /** 当前主题模式，受控由 App 持有。 */
  theme: ThemeMode;
  /** 切换主题模式。 */
  onThemeChange: (mode: ThemeMode) => void;
  /** 书库条目被移除后回调，便于回书架刷新。 */
  onLibraryChanged?: () => void;
}

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "auto", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "contrast", label: "高对比" },
];

/** 统一设置页：收拢主题、文字排版与在线校对开关；偏好写入本地存储。 */
export function SettingsPage({ theme, onThemeChange, onLibraryChanged }: SettingsPageProps) {
  const [fontSize, setFontSize] = useState(getReadFontSize);
  const [lineHeight, setLineHeight] = useState(getReadLineHeight);
  const [textLayout, setTextLayoutState] = useState<TextLayout>(getTextLayout);
  const [pdfLayout, setPdfLayoutState] = useState<PdfLayout>(getPdfLayout);
  const [comicLayout, setComicLayoutState] = useState<ComicLayout>(getComicLayout);
  const [txtLayout, setTxtLayoutState] = useState<TxtLayout>(getTxtLayout);
  const [online, setOnline] = useState(isOnlineMetadataEnabled);
  const [sources, setSources] = useState<SourceEntry[]>([]);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failures, setFailures] = useState<OpenFailureEntry[]>([]);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshSources = async () => {
    if (!isTauri()) return;
    try {
      setSourceError(null);
      setSources(await listSources());
    } catch (e) {
      setSourceError(e instanceof Error ? e.message : String(e));
    }
  };

  const refreshDiagnostics = async () => {
    if (!isTauri()) return;
    try {
      const info = await getDiagnosticInfo();
      setFailures(info.open_failures ?? []);
    } catch (e) {
      setDiagError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportDiag = async () => {
    if (!isTauri()) return;
    setExporting(true);
    setDiagError(null);
    setNotice(null);
    try {
      const target = await save({
        defaultPath: "vine-reader-diagnostic.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof target === "string") {
        await exportDiagnostic(target);
        setNotice("诊断信息已导出到所选文件。");
      }
    } catch (e) {
      setDiagError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    void refreshSources();
    void refreshDiagnostics();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const removeEntry = async (entry: SourceEntry) => {
    const ok = window.confirm(
      `从书库移除该${entry.kind === "dir" ? "文件夹" : "文件"}下的全部条目？\n批注将一并清理，源文件 / 目录保留。`,
    );
    if (!ok) return;
    setBusyId(entry.id);
    try {
      await removeSource(entry.id);
      await refreshSources();
      onLibraryChanged?.();
    } catch (e) {
      setSourceError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const pickFont = (px: number) => {
    setFontSize(px);
    setReadFontSize(px);
    notifyPreferenceChanged();
  };

  const pickLine = (value: number) => {
    setLineHeight(value);
    setReadLineHeight(value);
    notifyPreferenceChanged();
  };

  const pickTextLayout = (value: TextLayout) => {
    setTextLayoutState(value);
    setTextLayout(value);
    notifyPreferenceChanged();
  };
  const pickPdfLayout = (value: PdfLayout) => {
    setPdfLayoutState(value);
    setPdfLayout(value);
    notifyPreferenceChanged();
  };
  const pickComicLayout = (value: ComicLayout) => {
    setComicLayoutState(value);
    setComicLayout(value);
    notifyPreferenceChanged();
  };
  const pickTxtLayout = (value: TxtLayout) => {
    setTxtLayoutState(value);
    setTxtLayout(value);
    notifyPreferenceChanged();
  };

  const toggleOnline = () => {
    const next = !online;
    setOnline(next);
    setOnlineMetadataEnabled(next);
  };

  /** 通知已打开的阅读阶段重读字号 / 行距偏好并实时重排。 */
  function notifyPreferenceChanged() {
    window.dispatchEvent(new Event("vinereader:preference-changed"));
  }

  return (
    <div className="settings-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-sub">外观、排版与本地数据 · 所有改动即时生效</p>
        </div>
      </header>

      <section className="settings-group">
        <h2 className="settings-subtitle">外观主题</h2>
        <div className="settings-options" role="radiogroup" aria-label="外观主题">
          {THEME_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={theme === option.value}
              className={`settings-option${theme === option.value ? " active" : ""}`}
              onClick={() => onThemeChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-subtitle">文字排版</h2>
        <div className="settings-row">
          <span className="settings-label">字号</span>
          <div className="settings-options">
            {FONT_SIZE_STEPS.map((px) => (
              <button
                key={px}
                type="button"
                className={`settings-option${fontSize === px ? " active" : ""}`}
                aria-pressed={fontSize === px}
                onClick={() => pickFont(px)}
              >
                {px}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <span className="settings-label">行距</span>
          <div className="settings-options">
            {LINE_HEIGHT_STEPS.map((value) => (
              <button
                key={value}
                type="button"
                className={`settings-option${lineHeight === value ? " active" : ""}`}
                aria-pressed={lineHeight === value}
                onClick={() => pickLine(value)}
              >
                {value.toFixed(1)}
              </button>
            ))}
          </div>
        </div>
        <p className="settings-hint">排版偏好作用于文字书与纯文本，修改后已打开的书籍实时重排。</p>
      </section>

      <section className="settings-group">
        <h2 className="settings-subtitle">阅读显示</h2>
        <div className="settings-row">
          <span className="settings-label">文字书</span>
          <div className="settings-options" role="radiogroup" aria-label="文字书显示方式">
            {(Object.keys(TEXT_LAYOUT_LABEL) as TextLayout[]).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={textLayout === value}
                className={`settings-option${textLayout === value ? " active" : ""}`}
                onClick={() => pickTextLayout(value)}
              >
                {TEXT_LAYOUT_LABEL[value]}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <span className="settings-label">PDF</span>
          <div className="settings-options" role="radiogroup" aria-label="PDF 显示方式">
            {(Object.keys(PDF_LAYOUT_LABEL) as PdfLayout[]).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={pdfLayout === value}
                className={`settings-option${pdfLayout === value ? " active" : ""}`}
                onClick={() => pickPdfLayout(value)}
              >
                {PDF_LAYOUT_LABEL[value]}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <span className="settings-label">漫画图集</span>
          <div className="settings-options" role="radiogroup" aria-label="漫画图集显示方式">
            {(Object.keys(COMIC_LAYOUT_LABEL) as ComicLayout[]).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={comicLayout === value}
                className={`settings-option${comicLayout === value ? " active" : ""}`}
                onClick={() => pickComicLayout(value)}
              >
                {COMIC_LAYOUT_LABEL[value]}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <span className="settings-label">纯文本</span>
          <div className="settings-options" role="radiogroup" aria-label="纯文本显示方式">
            {(Object.keys(TXT_LAYOUT_LABEL) as TxtLayout[]).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={txtLayout === value}
                className={`settings-option${txtLayout === value ? " active" : ""}`}
                onClick={() => pickTxtLayout(value)}
              >
                {TXT_LAYOUT_LABEL[value]}
              </button>
            ))}
          </div>
        </div>
        <p className="settings-hint">
          默认均为翻页阅读：文字书单栏翻页、PDF 与漫画整页适应窗口、纯文本按页分栏；也可改为双栏 / 双页或连续滚动。阅读器底栏可随时临时切换。
        </p>
      </section>

      <section className="settings-group">
        <label className="settings-toggle">
          <input type="checkbox" checked={online} onChange={toggleOnline} />
          <span>联网查询公开书目元数据（Open Library / Google Books）</span>
        </label>
        <p className="settings-hint">
          关闭后不再发起在线请求；所有偏好、批注与封面缓存仅保存在本机。
        </p>
      </section>

      <section className="settings-group">
        <h2 className="settings-subtitle">导入来源</h2>
        <p className="settings-hint">
          这里列出扫入书库的文件夹与单独文件；移除来源只清本地库记录与批注，不删除源文件。
        </p>
        {sourceError && <p className="shelf-error" role="alert">{sourceError}</p>}
        {!isTauri() ? (
          <p className="settings-hint">浏览器预览不可管理本地来源，请用桌面端启动。</p>
        ) : sources.length === 0 ? (
          <p className="settings-hint">暂无导入来源。</p>
        ) : (
          <ul className="source-list" aria-label="导入来源列表">
            {sources.map((entry) => (
              <li key={entry.id} className="source-row">
                <div className="source-info">
                  <span className="source-path" title={entry.path}>{entry.path}</span>
                  <span className="source-meta">
                    {entry.kind === "dir" ? "文件夹" : "文件"} · {entry.bookCount} 本
                  </span>
                </div>
                <button
                  type="button"
                  className="nav-btn"
                  disabled={busyId === entry.id}
                  onClick={() => void removeEntry(entry)}
                >
                  {busyId === entry.id ? "移除中…" : "移除"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="settings-group">
        <h2 className="settings-subtitle">诊断 · 最近打开失败</h2>
        <p className="settings-hint">
          这里记录最近打开失败的书籍、阶段与错误摘要（不含正文与口令）；复现问题后可导出诊断信息便于反馈。
        </p>
        {diagError && <p className="shelf-error" role="alert">{diagError}</p>}
        {notice && <p className="shelf-notice" role="status">{notice}</p>}
        {!isTauri() ? (
          <p className="settings-hint">浏览器预览不可读取本地诊断，请用桌面端启动。</p>
        ) : failures.length === 0 ? (
          <p className="settings-hint">最近没有打开失败记录。</p>
        ) : (
          <ul className="source-list" aria-label="最近打开失败记录">
            {failures.map((f, i) => (
              <li key={`${f.bookId}-${i}`} className="source-row">
                <div className="source-info">
                  <span className="source-path" title={f.filePath}>
                    {f.title || f.filePath}
                  </span>
                  <span className="source-meta">
                    {f.format.toUpperCase()} · {f.phase} ·{" "}
                    {f.at > 0 ? new Date(f.at * 1000).toLocaleString() : ""}
                  </span>
                  <span className="source-meta failure-message">{f.message}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="nav-btn"
          disabled={!isTauri() || exporting}
          onClick={() => void exportDiag()}
        >
          {exporting ? "导出中…" : "导出诊断信息"}
        </button>
      </section>
    </div>
  );
}
