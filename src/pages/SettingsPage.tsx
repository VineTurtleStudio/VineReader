import { useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { SettingsIcon, THEME_LABEL, ThemeIcon } from "../components/SideBar";
import {
  COMIC_DIRECTION_LABEL,
  COMIC_LAYOUT_LABEL,
  FONT_SIZE_STEPS,
  LINE_HEIGHT_STEPS,
  PDF_LAYOUT_LABEL,
  READ_FONT_LABEL,
  TEXT_LAYOUT_LABEL,
  TXT_LAYOUT_LABEL,
  getComicDirection,
  getComicLayout,
  getPdfLayout,
  getReadFont,
  getReadFontSize,
  getReadLineHeight,
  getTextLayout,
  getTxtLayout,
  isOnlineMetadataEnabled,
  setComicDirection,
  setComicLayout,
  setOnlineMetadataEnabled,
  setPdfLayout,
  setReadFont,
  setReadFontSize,
  setReadLineHeight,
  setTextLayout,
  setTxtLayout,
  type ComicDirection,
  type ComicLayout,
  type PdfLayout,
  type ReadFont,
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
import { FileAssociationPanel } from "../components/FileAssociationPanel";
import { ConfirmDialog } from "../components/ConfirmDialog";

interface SettingsPageProps {
  /** 当前主题模式，受控由 App 持有。 */
  theme: ThemeMode;
  /** 切换主题模式。 */
  onThemeChange: (mode: ThemeMode) => void;
  /** 书库条目被移除后回调，便于回书架刷新。 */
  onLibraryChanged?: () => void;
  /** 关闭设置覆盖层，回到打开设置前的视图。 */
  onClose: () => void;
  /** 切换主题循环（与主侧栏底部主题按钮保持一致）。 */
  onCycleTheme?: () => void;
}

type SettingsSection = "general" | "typography" | "display" | "associations" | "sources" | "diagnostics";

const SETTINGS_SECTIONS: Array<{ id: SettingsSection; label: string; hint: string; desc: string }> = [
  { id: "general", label: "常规", hint: "主题与联网", desc: "界面主题与联网查询开关" },
  { id: "typography", label: "阅读排版", hint: "字号、行距、字体", desc: "正文字号、行距与字体" },
  { id: "display", label: "阅读显示", hint: "各格式布局", desc: "文字书、PDF、漫画与文档的显示方式" },
  { id: "associations", label: "文件关联", hint: "默认打开方式", desc: "手动选择要用 VineReader 打开的文件类型" },
  { id: "sources", label: "导入来源", hint: "已导入的文件夹", desc: "管理已导入的文件夹与文件来源" },
  { id: "diagnostics", label: "诊断记录", hint: "打开失败与导出", desc: "最近打开失败记录与诊断信息导出" },
];

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "auto", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "sepia", label: "护眼" },
  { value: "dark", label: "深色" },
  { value: "contrast", label: "高对比" },
];

/** 统一设置页：左侧分类小页面，每个功能组只展示自己的选项，偏好写入本地存储。 */
export function SettingsPage({
  theme,
  onThemeChange,
  onLibraryChanged,
  onClose,
  onCycleTheme,
}: SettingsPageProps) {
  const [section, setSection] = useState<SettingsSection>("general");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [fontSize, setFontSize] = useState(getReadFontSize);
  const [lineHeight, setLineHeight] = useState(getReadLineHeight);
  const [readFont, setReadFontState] = useState<ReadFont>(getReadFont);
  const [textLayout, setTextLayoutState] = useState<TextLayout>(getTextLayout);
  const [pdfLayout, setPdfLayoutState] = useState<PdfLayout>(getPdfLayout);
  const [comicLayout, setComicLayoutState] = useState<ComicLayout>(getComicLayout);
  const [comicDirection, setComicDirectionState] = useState<ComicDirection>(getComicDirection);
  const [txtLayout, setTxtLayoutState] = useState<TxtLayout>(getTxtLayout);
  const [online, setOnline] = useState(isOnlineMetadataEnabled);
  const [sources, setSources] = useState<SourceEntry[]>([]);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<SourceEntry | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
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
        setNotice("诊断信息已导出");
      }
    } catch (e) {
      setDiagError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [section]);

  useEffect(() => {
    void refreshSources();
    void refreshDiagnostics();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const removeEntry = async () => {
    const entry = pendingRemove;
    if (!entry || busyId) return;
    setBusyId(entry.id);
    setRemoveError(null);
    try {
      await removeSource(entry.id);
      await refreshSources();
      onLibraryChanged?.();
      setPendingRemove(null);
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : String(e));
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

  const pickReadFont = (value: ReadFont) => {
    setReadFontState(value);
    setReadFont(value);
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
  const pickComicDirection = (value: ComicDirection) => {
    setComicDirectionState(value);
    setComicDirection(value);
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

  const currentMeta = SETTINGS_SECTIONS.find((item) => item.id === section);

  return (
    <div className="settings-overlay" role="dialog" aria-modal="true" aria-label="设置">
      <aside className="sidebar settings-sidebar" aria-label="设置导航">
        <div className="sidebar-brand settings-brand">
          <button
            type="button"
            className="settings-sidebar-back"
            onClick={onClose}
            title="返回应用 (Esc)"
            aria-label="关闭设置并返回"
          >
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true">
              <path
                d="M12.2 4.5 6.7 10l5.5 5.5"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <span className="brand-name">设置</span>
        </div>

        <nav className="sidebar-nav settings-nav" aria-label="设置分类">
          {SETTINGS_SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`sidebar-item settings-nav-item${section === item.id ? " active" : ""}`}
              aria-current={section === item.id ? "page" : undefined}
              onClick={() => setSection(item.id)}
            >
              <span className="settings-nav-text">
                <span className="sidebar-item-label">{item.label}</span>
                <span className="settings-nav-hint">{item.hint}</span>
              </span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-item sidebar-settings active"
            aria-pressed="true"
            title="再次点击关闭设置"
            onClick={onClose}
          >
            <span className="sidebar-item-icon"><SettingsIcon /></span>
            <span className="sidebar-item-label">设置</span>
          </button>
          {onCycleTheme && (
            <button
              type="button"
              className="sidebar-theme"
              onClick={onCycleTheme}
              title={`切换主题（当前：${THEME_LABEL[theme]}）`}
            >
              <ThemeIcon mode={theme} />
              <span className="sidebar-item-label">{THEME_LABEL[theme]}</span>
            </button>
          )}
          <span className="sidebar-status">
            <span className="sidebar-status-dot" aria-hidden="true" />
            <span>v0.1.0</span>
          </span>
        </div>
      </aside>

      <main className="settings-main">
        <header className="settings-main-head">
          <div>
            <h1 className="page-title">{currentMeta?.label}</h1>
            <p className="page-sub">{currentMeta?.desc}</p>
          </div>
          <button type="button" className="nav-btn settings-done" onClick={onClose}>
            完成
          </button>
        </header>

        <div className="settings-content" ref={scrollRef}>

          {section === "general" && (
            <>
              <section className="settings-group">
                <h3 className="settings-subtitle">主题</h3>
                <div className="settings-options" role="radiogroup" aria-label="主题">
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
                <label className="settings-toggle">
                  <input type="checkbox" checked={online} onChange={toggleOnline} />
                  <span>联网获取书籍信息（Open Library / Google Books）</span>
                </label>
                <p className="settings-hint">
                  关闭后不会联网查询，只使用本地信息。封面和阅读都只来自本地文件。
                </p>
              </section>
            </>
          )}

          {section === "typography" && (
            <section className="settings-group">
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
              <div className="settings-row">
                <span className="settings-label">字体</span>
                <div className="settings-options" role="radiogroup" aria-label="正文字体">
                  {(Object.keys(READ_FONT_LABEL) as ReadFont[]).map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={readFont === value}
                      className={`settings-option${readFont === value ? " active" : ""}`}
                      onClick={() => pickReadFont(value)}
                    >
                      {READ_FONT_LABEL[value]}
                    </button>
                  ))}
                </div>
              </div>
              <p className="settings-hint">
                适用于文字书、纯文本和文档格式，调整后当前打开的正文会立即重排。
              </p>
            </section>
          )}

          {section === "display" && (
            <section className="settings-group">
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
                <span className="settings-label">漫画 / 图集</span>
                <div className="settings-options" role="radiogroup" aria-label="漫画 / 图集显示方式">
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
                <span className="settings-label">漫画默认方向</span>
                <div className="settings-options" role="radiogroup" aria-label="漫画默认翻页方向">
                  {(Object.keys(COMIC_DIRECTION_LABEL) as ComicDirection[]).map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={comicDirection === value}
                      className={`settings-option${comicDirection === value ? " active" : ""}`}
                      onClick={() => pickComicDirection(value)}
                    >
                      {COMIC_DIRECTION_LABEL[value]}
                    </button>
                  ))}
                </div>
              </div>
              <div className="settings-row">
                <span className="settings-label">纯文本 / 文档</span>
                <div className="settings-options" role="radiogroup" aria-label="纯文本与文档显示方式">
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
                也可以在阅读器底部的工具栏里临时切换。每本书会优先按文件内标记自动判断方向（EPUB / MOBI 书脊方向、ComicInfo 的 Manga / PageFlow），没有标记时漫画 / 图集使用这里的默认方向；单本书可在阅读器顶栏单独改，选择会记住。
              </p>
            </section>
          )}

          {section === "associations" && (
            <section className="settings-group assoc-section">
              <FileAssociationPanel />
            </section>
          )}

          {section === "sources" && (
            <section className="settings-group">
              <p className="settings-hint">
                已导入的文件夹和文件。移除时只删除本地记录和批注，不会删除原文件。
              </p>
              {sourceError && <p className="shelf-error" role="alert">{sourceError}</p>}
              {!isTauri() ? (
                <p className="settings-hint">仅桌面端可用。</p>
              ) : sources.length === 0 ? (
                <p className="settings-hint">还没有导入任何文件夹或文件。</p>
              ) : (
                <ul className="source-list" aria-label="导入来源列表">
                  {sources.map((entry) => (
                    <li key={entry.id} className="source-row">
                      <div className="source-info">
                        <span className="source-path" title={entry.path}>{entry.path}</span>
                        <span className="source-meta">
                          {entry.kind === "dir" ? "文件夹" : entry.kind === "online" ? "在线导入" : "文件"} · {entry.bookCount} 本
                        </span>
                      </div>
                      <button
                        type="button"
                        className="nav-btn"
                        disabled={busyId === entry.id}
                        onClick={() => {
                          setRemoveError(null);
                          setPendingRemove(entry);
                        }}
                      >
                        {busyId === entry.id ? "移除中…" : "移除"}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {section === "diagnostics" && (
            <section className="settings-group">
              <p className="settings-hint">
                最近打开失败的书籍和错误信息，不包含正文和密码。
              </p>
              {diagError && <p className="shelf-error" role="alert">{diagError}</p>}
              {notice && <p className="shelf-notice" role="status">{notice}</p>}
              {!isTauri() ? (
                <p className="settings-hint">仅桌面端可用。</p>
              ) : failures.length === 0 ? (
                <p className="settings-hint">暂无记录。</p>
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
          )}
        </div>
      </main>
      {pendingRemove && (
        <ConfirmDialog
          title="移除导入来源？"
          description={`这个${pendingRemove.kind === "dir" ? "文件夹" : pendingRemove.kind === "online" ? "在线导入" : "文件"}来源将从书库中移除，操作不会影响电脑上的原文件。`}
          detail={
            <>
              <div className="confirm-target" title={pendingRemove.path}>
                {pendingRemove.path}
              </div>
              <p className="confirm-note">
                该来源下的 {pendingRemove.bookCount} 本书的本地书库记录和批注会一并删除；如果只是源文件暂时找不到，可以保留来源，不影响重新关联。
              </p>
            </>
          }
          confirmLabel="移除来源"
          busyLabel="正在移除…"
          danger
          busy={busyId === pendingRemove.id}
          error={removeError}
          onCancel={() => {
            if (busyId) return;
            setPendingRemove(null);
            setRemoveError(null);
          }}
          onConfirm={() => void removeEntry()}
        />
      )}
    </div>
  );
}