import { useCallback, useEffect, useRef, useState } from "react";
import type { BookMeta, ReadingDirection } from "../types/book";
import type { StageNav } from "../types/view";
import { FoliateStage } from "../stages/FoliateStage";
import type { FoliateViewHandle } from "../lib/reader";
import { FolderStage } from "../stages/FolderStage";
import { PdfStage } from "../stages/PdfStage";
import { ArchiveStage } from "../stages/ArchiveStage";
import { TxtStage } from "../stages/TxtStage";
import { DocumentStage } from "../stages/DocumentStage";
import { isDocumentFormat } from "../lib/documents";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AnnotationPanel } from "../components/AnnotationPanel";
import { MetadataPanel } from "../components/MetadataPanel";
import { CHROME_TOGGLE_EVENT } from "../lib/readerChrome";
import { isTauri } from "../lib/tauri";
import { READING_DIRECTION_LABEL, type ThemeMode } from "../lib/settings";
import { setBookReadingDirection } from "../lib/books";
import { nextReadingDirection, resolveRtl } from "../lib/readingDirection";

type Panel = "none" | "annotations" | "metadata";

/** 切换当前窗口全屏；返回切换后的状态，失败或无桌面环境时返回 null。 */
async function toggleWindowFullscreen(): Promise<boolean | null> {
  if (!isTauri()) return null;
  try {
    const win = getCurrentWindow();
    const current = await win.isFullscreen();
    const next = !current;
    await win.setFullscreen(next);
    return next;
  } catch {
    return null;
  }
}

interface ReaderPageProps {
  book: BookMeta | null;
  onBack: () => void;
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  onProgress?: (bookId: string, progress: number) => void;
  /** 元数据回填成功后回调，便于刷新书架。 */
  onMetadataApplied?: () => void;
  /** 阶段从文件内部补写元数据后回传更新后的完整条目。 */
  onBookUpdated?: (book: BookMeta) => void;
  /** 当前主题模式，透传给文字书阶段做正文配色。 */
  theme: ThemeMode;
  /** 页面是否处于前台；设置覆盖层打开时为 false，避免隐藏的阅读器继续响应方向键。 */
  active?: boolean;
}

export function ReaderPage({
  book,
  onBack,
  onCoverSaved,
  onProgress,
  onMetadataApplied,
  onBookUpdated,
  theme,
  active = true,
}: ReaderPageProps) {
  const [panel, setPanel] = useState<Panel>("none");
  const [fraction, setFraction] = useState(0);
  /** 拖动进度条时的临时进度（0–1）；松开后再真正跳转。 */
  const [scrub, setScrub] = useState<number | null>(null);
  /** 沉浸模式：隐藏侧栏、顶部工具栏与阶段底栏，只留阅读区域。 */
  const [chromeHidden, setChromeHidden] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  /** 单本书翻页方向的本地即时值；打开另一本时清空，读回该书记录。 */
  const [directionDraft, setDirectionDraft] = useState<ReadingDirection | null>(null);
  /** 当前阶段按文件内容自动判断出的方向（用于顶栏提示“自动”时实际生效的方向）。 */
  const [stageAutoRtl, setStageAutoRtl] = useState(false);
  const chromeHiddenRef = useRef(chromeHidden);
  chromeHiddenRef.current = chromeHidden;
  const activeRef = useRef(active);
  activeRef.current = active;
  const foliateViewRef = useRef<FoliateViewHandle | null>(null);
  const navRef = useRef<StageNav | null>(null);

  // 点击页面中间切换沉浸模式；进入沉浸时收起右侧面板，避免遮挡正文。
  useEffect(() => {
    const onToggleChrome = () => setChromeHidden((hidden) => !hidden);
    window.addEventListener(CHROME_TOGGLE_EVENT, onToggleChrome);
    return () => window.removeEventListener(CHROME_TOGGLE_EVENT, onToggleChrome);
  }, []);

  useEffect(() => {
    if (chromeHidden) setPanel("none");
  }, [chromeHidden]);

  // 同步窗口初始全屏状态（例如通过系统按钮进入全屏）。
  useEffect(() => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .isFullscreen()
      .then(setFullscreen)
      .catch(() => {});
  }, []);

  // 键盘翻页：方向键、PageUp/PageDown、空格 / Shift+空格；
  // Home / End 跳到书首 / 书尾；Esc 退出沉浸或关闭面板；F11 切换全屏。
  // 焦点在输入控件或按钮上时不拦截，避免打断输入与按钮激活。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      const isSpace = e.key === " ";
      if (isSpace && target instanceof HTMLButtonElement) return;
      if (e.key === "F11") {
        e.preventDefault();
        void toggleWindowFullscreen().then((next) => {
          if (next !== null) setFullscreen(next);
        });
        return;
      }
      if (e.key === "Escape") {
        if (chromeHiddenRef.current) {
          e.preventDefault();
          setChromeHidden(false);
        } else {
          setPanel("none");
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const rtl = navRef.current?.isRtl?.() ?? false;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        // RTL 书（日漫等）下一页在左边，左右方向键按页面物理方向映射。
        if (rtl) navRef.current?.next();
        else navRef.current?.prev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (rtl) navRef.current?.prev();
        else navRef.current?.next();
      } else if (e.key === "PageUp" || (isSpace && e.shiftKey)) {
        e.preventDefault();
        navRef.current?.prev();
      } else if (e.key === "PageDown" || (isSpace && !e.shiftKey)) {
        e.preventDefault();
        navRef.current?.next();
      } else if (e.key === "Home") {
        e.preventDefault();
        navRef.current?.goToFraction?.(0);
      } else if (e.key === "End") {
        e.preventDefault();
        navRef.current?.goToFraction?.(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commitScrub = () => {
    if (scrub === null) return;
    navRef.current?.goToFraction?.(scrub);
    setScrub(null);
  };

  const handleProgress = useCallback(
    (bookId: string, progress: number) => {
      setFraction(progress);
      onProgress?.(bookId, progress);
    },
    [onProgress],
  );

  const togglePanel = (next: Panel) =>
    setPanel((cur) => (cur === next ? "none" : next));

  // 切换到另一本书时收起抽屉、重置进度显示，避免沿用上一本的面板状态。
  useEffect(() => {
    setPanel("none");
    setFraction(0);
    setScrub(null);
    setChromeHidden(false);
    setDirectionDraft(null);
    // stageAutoRtl 不在这里清零：阶段挂载后的上报 effect 晚于父级 effect 执行，清零会覆盖新书的方向上报。
  }, [book?.id]);

  const directionSetting: ReadingDirection = directionDraft ?? book?.readingDirection ?? "auto";
  const effectiveRtl = resolveRtl(directionSetting, stageAutoRtl);

  // 单本书翻页方向：自动 → 从左往右 → 从右往左 → 自动；本地书库持久化，临时在线阅读仅本次会话生效。
  const cycleDirection = () => {
    if (!book) return;
    const next = nextReadingDirection(directionSetting);
    setDirectionDraft(next);
    if (book.id.startsWith("online-")) return;
    void setBookReadingDirection(book.id, next)
      .then((updated) => {
        if (updated) onBookUpdated?.(updated);
      })
      .catch(() => {
        // 写入失败保留本次会话选择，不阻断阅读。
      });
  };

  const directionTitle =
    directionSetting === "auto"
      ? `翻页方向（仅这本书，点击切换）：自动（当前${effectiveRtl ? "从右往左" : "从左往右"}）`
      : `翻页方向（仅这本书，点击切换）：${effectiveRtl ? "从右往左" : "从左往右"}`;

  if (!book) {
    return (
      <main className="page reader-page">
        <div className="stage-empty">还没有打开书籍</div>
      </main>
    );
  }

  return (
    <main className={`page reader-page${chromeHidden ? " is-immersive" : ""}`}>
      {chromeHidden && (
        <button
          type="button"
          className="immersive-exit"
          title="显示工具栏（Esc）"
          onClick={() => setChromeHidden(false)}
        >
          显示工具栏
        </button>
      )}
      <div className="reader-toolbar">
        <button type="button" className="nav-btn" onClick={onBack}>
          ← 返回书架
        </button>
        <span className="reader-title">{book.title}</span>
        <span className="reader-progress" aria-label="阅读进度">
          {Math.round((scrub ?? fraction) * 100)}%
        </span>
        <button
          type="button"
          className="nav-btn"
          aria-pressed={panel === "annotations"}
          onClick={() => togglePanel("annotations")}
        >
          批注
        </button>
        <button
          type="button"
          className="nav-btn"
          aria-pressed={panel === "metadata"}
          onClick={() => togglePanel("metadata")}
        >
          书籍信息
        </button>
        <button
          type="button"
          className="nav-btn"
          title={directionTitle}
          onClick={cycleDirection}
        >
          翻页：{READING_DIRECTION_LABEL[directionSetting]}
        </button>
        <button
          type="button"
          className="nav-btn"
          aria-pressed={chromeHidden}
          title="隐藏工具栏（也可以点击页面中间切换，Esc 退出）"
          onClick={() => setChromeHidden(true)}
        >
          沉浸
        </button>
        <button
          type="button"
          className="nav-btn"
          aria-pressed={fullscreen}
          title="切换全屏（F11）"
          onClick={() => {
            void toggleWindowFullscreen().then((next) => {
              if (next !== null) setFullscreen(next);
            });
          }}
        >
          {fullscreen ? "退出全屏" : "全屏"}
        </button>
      </div>
      <div className="reader-progressbar">
        <input
          type="range"
          min={0}
          max={1000}
          step={1}
          value={Math.round((scrub ?? fraction) * 1000)}
          aria-label="阅读进度条"
          title="拖动跳转"
          onChange={(e) => setScrub(Number(e.target.value) / 1000)}
          onPointerUp={commitScrub}
          onKeyUp={commitScrub}
          onBlur={commitScrub}
        />
      </div>
      <div className="reader-body">
        <div className="reader-stage">
          {book.format === "pdf" ? (
            <PdfStage
              key={book.id}
              book={book}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onBookUpdated={onBookUpdated}
              onDirectionResolved={setStageAutoRtl}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : book.format === "folder" ? (
            <FolderStage
              key={book.id}
              book={book}
              onProgress={handleProgress}
              onDirectionResolved={setStageAutoRtl}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : book.format === "cbz" ||
            book.format === "cbt" ||
            book.format === "cb7" ||
            book.format === "cbr" ? (
            <ArchiveStage
              key={book.id}
              book={book}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onDirectionResolved={setStageAutoRtl}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : isDocumentFormat(book.format) ? (
            <DocumentStage
              key={book.id}
              book={book}
              onProgress={handleProgress}
              onDirectionResolved={setStageAutoRtl}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : book.format === "txt" ? (
            <TxtStage
              key={book.id}
              book={book}
              onProgress={handleProgress}
              onDirectionResolved={setStageAutoRtl}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
            />
          ) : (
            <FoliateStage
              key={book.id}
              book={book}
              theme={theme}
              onCoverSaved={onCoverSaved}
              onProgress={handleProgress}
              onBookUpdated={onBookUpdated}
              onDirectionResolved={setStageAutoRtl}
              onNavReady={(nav) => {
                navRef.current = nav;
              }}
              onViewReady={(v) => {
                foliateViewRef.current = v;
              }}
            />
          )}
        </div>
        {panel === "annotations" && (
          <AnnotationPanel
            book={book}
            currentFraction={fraction}
            viewRef={foliateViewRef}
            navRef={navRef}
          />
        )}
        {panel === "metadata" && (
          <MetadataPanel
            book={book}
            onApplied={() => onMetadataApplied?.()}
            onBookUpdated={onBookUpdated}
          />
        )}
      </div>
    </main>
  );
}
