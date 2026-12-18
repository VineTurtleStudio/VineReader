import { useEffect, useRef, useState } from "react";
import type { BookMeta, EmbeddedMeta } from "../types/book";
import { call } from "../lib/tauri";
import { bytesToUint8, extFromBlob } from "../lib/reader";
import { reportOpenFailure } from "../lib/diagnostics";
import { isRtlLanguage, resolveRtl } from "../lib/readingDirection";
import { StageError } from "../components/StageError";
import {
  PDF_LAYOUT_LABEL,
  getPdfLayout,
  setPdfLayout,
  type PdfLayout,
} from "../lib/settings";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { dispatchChromeToggle } from "../lib/readerChrome";
import type { StageNav } from "../types/view";

type PdfJs = typeof import("pdfjs-dist");

interface PdfStageProps {
  book: BookMeta;
  /** 首页封面提取并缓存成功后回调，便于回书架刷新封面。 */
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
  /** 注册翻页命令，供键盘左右翻页。 */
  onNavReady?: (nav: StageNav | null) => void;
  /** 从 PDF 文档信息提取到内嵌元数据并写回书库后回调。 */
  onBookUpdated?: (book: BookMeta) => void;
  /** 上报按 PDF 语言元数据判断出的方向（true 为从右往左）。 */
  onDirectionResolved?: (autoRtl: boolean) => void;
}

/** 把 PDF 日期字符串（D:YYYYMMDDHHmmSS…）转成 YYYY-MM-DD；无法解析时原样返回。 */
function pdfDate(raw: string): string {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?/.exec(raw.trim());
  if (!m) return raw.trim();
  return [m[1], m[2], m[3]].filter(Boolean).join("-");
}

function pdfText(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
}

/** PDF 缩放系数上下限与步长；系数作用于适应基准之上，1 即完全适应。 */
const PDF_ZOOM_MIN = 0.6;
const PDF_ZOOM_MAX = 2.5;
const PDF_ZOOM_STEP = 0.25;
const PDF_LAYOUTS: PdfLayout[] = ["page", "width", "spread"];
/** 画布容器内边距与双页间隙（与 CSS 保持一致）。 */
const PDF_PAD = 32;
const PDF_GAP = 16;

/** 判断 PDF.js 错误是否由口令缺失 / 错误引起。 */
function isPasswordError(e: unknown): boolean {
  const name = e && typeof e === "object" ? (e as { name?: string }).name : "";
  const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return (
    name === "PasswordException" ||
    msg.includes("password") ||
    msg.includes("encrypted") ||
    msg.includes("wrong")
  );
}

export function PdfStage({
  book,
  onCoverSaved,
  onProgress,
  onNavReady,
  onBookUpdated,
  onDirectionResolved,
}: PdfStageProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvas0Ref = useRef<HTMLCanvasElement>(null);
  const canvas1Ref = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<import("pdfjs-dist").PDFDocumentProxy | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  const bytesPathRef = useRef<string | null>(null);
  const renderTasksRef = useRef<Array<{ cancel(): void }>>([]);
  const coverSavedRef = useRef(false);
  const onCoverRef = useRef(onCoverSaved);
  onCoverRef.current = onCoverSaved;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onNavRef = useRef(onNavReady);
  onNavRef.current = onNavReady;
  const onBookUpdatedRef = useRef(onBookUpdated);
  onBookUpdatedRef.current = onBookUpdated;

  const [numPages, setNumPages] = useState(0);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState(false);
  const [autoRtl, setAutoRtl] = useState(false);
  const rtl = resolveRtl(book.readingDirection, autoRtl);
  const rtlRef = useRef(rtl);
  rtlRef.current = rtl;
  const wheelLockRef = useRef(0);
  const [zoom, setZoom] = useState(1);
  const [layout, setLayout] = useState<PdfLayout>(getPdfLayout);
  /** 文档就绪计数：重新加载后自增，驱动下方渲染 effect。 */
  const [docTick, setDocTick] = useState(0);
  /** 画布容器可用尺寸（px），窗口缩放时更新以重新适配页面。 */
  const [size, setSize] = useState({ w: 0, h: 0 });

  const zoomIn = () => setZoom((z) => Math.min(PDF_ZOOM_MAX, Math.round((z + PDF_ZOOM_STEP) * 100) / 100));
  const zoomOut = () => setZoom((z) => Math.max(PDF_ZOOM_MIN, Math.round((z - PDF_ZOOM_STEP) * 100) / 100));
  const resetZoom = () => setZoom(1);

  // 按需加载 PDF.js 与文档；口令变化时重新尝试解锁。
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setLoading(true);
    setPasswordError(false);
    setAutoRtl(false);
    docRef.current = null;
    coverSavedRef.current = false;
    let pdfjsLib: PdfJs | null = null;

    (async () => {
      pdfjsLib = await import("pdfjs-dist");
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
      if (cancelled) return;

      if (!bytesRef.current || bytesPathRef.current !== book.filePath) {
        const bytes = await call<unknown>("read_file_bytes", { path: book.filePath });
        if (cancelled) return;
        bytesRef.current = bytesToUint8(bytes);
        bytesPathRef.current = book.filePath;
      }

      const doc = await pdfjsLib.getDocument({
        data: bytesRef.current,
        password: password || undefined,
        cMapUrl: `${import.meta.env.BASE_URL}pdfjs/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${import.meta.env.BASE_URL}pdfjs/standard_fonts/`,
      }).promise;
      if (cancelled) return;

      // 部分构建会在成功对象上标注仍需口令。
      const stillNeeds = (doc as unknown as { needsPassword?: boolean }).needsPassword;
      if (stillNeeds) {
        setNeedsPassword(true);
        setLoading(false);
        return;
      }

      docRef.current = doc;
      // 重新打开时回到上次阅读页码；进度为 0 或无效时从首页开始。
      const saved = book.progress;
      const startIndex =
        Number.isFinite(saved) && saved > 0.001 && doc.numPages > 1
          ? Math.min(doc.numPages - 1, Math.round(saved * (doc.numPages - 1)))
          : 0;
      setIndex(startIndex);
      setNumPages(doc.numPages);
      setNeedsPassword(false);
      setPasswordError(false);
      setLoading(false);
      setDocTick((t) => t + 1);

      // 读取 PDF 文档信息与 XMP 元数据，补写出版社 / 日期 / 语言 / 简介等出版信息。
      void (async () => {
        try {
          const md = await doc.getMetadata();
          const info = (md.info ?? {}) as unknown as Record<string, unknown>;
          const xmp = md.metadata as unknown as { get?: (name: string) => string } | null;
          const getXmp = (name: string) => {
            try {
              return pdfText(xmp?.get?.(name));
            } catch {
              return "";
            }
          };
          const out: EmbeddedMeta = {};
          const publisher = getXmp("dc:publisher") || pdfText(info.Publisher);
          if (publisher) out.publisher = publisher;
          const publishedRaw =
            getXmp("xmp:CreateDate") || getXmp("dc:date") || pdfText(info.CreationDate);
          if (publishedRaw) out.published = pdfDate(publishedRaw);
          const language = getXmp("dc:language") || pdfText(info.Language);
          if (language) out.language = language;
          if (isRtlLanguage(language)) setAutoRtl(true);
          const description = (getXmp("dc:description") || pdfText(info.Subject)).slice(0, 2000);
          if (description) out.description = description;
          const subjects = pdfText(info.Keywords)
            .split(/[;,，；、]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 20);
          if (subjects.length) out.subjects = subjects;
          const identifier = getXmp("dc:identifier") || pdfText(info.ISBN);
          if (identifier) out.identifier = identifier;
          if (Object.keys(out).length === 0) return;
          const existing = book.embeddedMeta;
          const needsMeta =
            !existing ||
            (!existing.publisher &&
              !existing.description &&
              !existing.language &&
              !(existing.subjects && existing.subjects.length > 0));
          if (!needsMeta) return;
          const updated = await call<BookMeta | null>("save_embedded_meta", {
            bookId: book.id,
            meta: out,
          });
          if (updated && !cancelled) onBookUpdatedRef.current?.(updated);
        } catch {
          // 文档信息缺失或格式特殊时忽略。
        }
      })();
    })().catch((e) => {
      if (cancelled) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (isPasswordError(e)) {
        setNeedsPassword(true);
        setPasswordError(Boolean(password));
        setError(null);
      } else {
        setError(msg);
        reportOpenFailure({
          bookId: book.id,
          title: book.title,
          format: book.format,
          filePath: book.filePath,
          phase: "PDF 解析",
          message: msg,
        });
      }
    });

    return () => {
      cancelled = true;
      for (const task of renderTasksRef.current) {
        try {
          task.cancel();
        } catch {
          // 已结束的任务取消失败可忽略。
        }
      }
      renderTasksRef.current = [];
      void docRef.current?.cleanup().catch(() => {});
      docRef.current = null;
    };
  }, [book.filePath, password]);

  // 设置页修改 PDF 显示方式后即时切换。
  useEffect(() => {
    const onPreferenceChanged = () => setLayout(getPdfLayout());
    window.addEventListener("vinereader:preference-changed", onPreferenceChanged);
    return () => window.removeEventListener("vinereader:preference-changed", onPreferenceChanged);
  }, []);

  useEffect(() => {
    onDirectionResolved?.(autoRtl);
  }, [autoRtl, onDirectionResolved]);

  const ready = !loading && !needsPassword && !error;

  // 监听画布容器尺寸：窗口缩放或抽屉开合后重新按可用空间适配。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !ready) return;
    const update = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  const step = layout === "spread" ? 2 : 1;
  const showSecond = layout === "spread" && numPages > 1 && index + 1 < numPages;

  // 渲染当前页（双页时并排渲染两页）；适配模式默认整页完整显示，不再需要滚动。
  useEffect(() => {
    const doc = docRef.current;
    if (!doc || !size.w || !size.h || !numPages) return;
    let cancelled = false;

    // 取消上一轮未完成的渲染，避免并发写同一 canvas。
    for (const task of renderTasksRef.current) {
      try {
        task.cancel();
      } catch {
        // 已结束的任务取消失败可忽略。
      }
    }
    renderTasksRef.current = [];

    void (async () => {
      const slots =
        layout === "spread"
          ? (rtl ? [index + 1, index] : [index, index + 1]).filter(
              (i) => i >= 0 && i < numPages,
            )
          : [index];
      const availW = Math.max(80, size.w - PDF_PAD - (slots.length > 1 ? PDF_GAP : 0));
      const availH = Math.max(80, size.h - PDF_PAD);
      const perPageW = availW / Math.max(1, slots.length);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvases = [canvas0Ref.current, canvas1Ref.current];

      for (let s = 0; s < slots.length; s++) {
        const canvas = canvases[s];
        const pageNo = slots[s];
        if (!canvas || pageNo === undefined) continue;
        const page = await doc.getPage(pageNo + 1);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const fit =
          layout === "width"
            ? (size.w - PDF_PAD) / base.width
            : Math.min(perPageW / base.width, availH / base.height);
        const scale = Math.max(0.05, fit * zoom);
        const viewport = page.getViewport({ scale: scale * dpr });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
        const task = page.render({ canvas, viewport });
        renderTasksRef.current.push(task);
        await task.promise;
        if (cancelled) return;

        // 首页（第 1 页）渲染成功后截取为封面缓存。
        if (pageNo === 0 && !coverSavedRef.current) {
          coverSavedRef.current = true;
          canvas.toBlob((blob) => {
            if (!blob) return;
            (async () => {
              try {
                const buf = new Uint8Array(await blob.arrayBuffer());
                const path = await call<string>("save_cover", {
                  bookId: book.id,
                  bytes: Array.from(buf),
                  ext: extFromBlob(blob),
                });
                onCoverRef.current?.(book.id, path);
              } catch {
                // 封面提取失败不阻断阅读。
              }
            })();
          }, "image/png");
        }
      }
    })().catch(() => {
      // 取消 / 翻页过快导致的渲染中断属正常情况。
    });

    return () => {
      cancelled = true;
    };
  }, [docTick, numPages, index, layout, zoom, size.w, size.h, book.id, rtl]);

  // 翻页或切换显示方式后回到页面顶部（适应宽度 / 放大后页面可滚动查看细节）。
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = 0;
  }, [index, layout]);

  // 兜底：恢复进度跳到靠后页时，离屏渲染首页截封面，避免书架缺封面。
  useEffect(() => {
    const doc = docRef.current;
    if (!doc || coverSavedRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        const page = await doc.getPage(1);
        const viewport = page.getViewport({ scale: 1.2 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const task = page.render({ canvas, viewport });
        await task.promise;
        if (cancelled) return;
        canvas.toBlob(async (blob) => {
          if (!blob || coverSavedRef.current) return;
          coverSavedRef.current = true;
          try {
            const buf = new Uint8Array(await blob.arrayBuffer());
            const path = await call<string>("save_cover", {
              bookId: book.id,
              bytes: Array.from(buf),
              ext: extFromBlob(blob),
            });
            onCoverRef.current?.(book.id, path);
          } catch {
            // 封面提取失败不阻断阅读。
          }
        }, "image/png");
      } catch {
        // 首页渲染失败进入对应页时不再重试。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [numPages, book.id]);

  // 页码变化时回写阅读进度（当前页 / 总页数）
  useEffect(() => {
    if (!numPages) return;
    onProgressRef.current?.(book.id, (index + 1) / numPages);
  }, [numPages, index, book.id]);

  const prev = () => setIndex((i) => Math.max(0, i - step));
  const next = () => setIndex((i) => Math.min(numPages - 1, i + step));

  // 注册翻页命令供键盘左右翻页调用。
  useEffect(() => {
    onNavRef.current?.({
      prev: () => setIndex((i) => Math.max(0, i - step)),
      next: () => setIndex((i) => Math.min(numPages - 1, i + step)),
      isRtl: () => rtlRef.current,
      goToFraction: (frac) => {
        if (numPages > 1) {
          const raw = Math.round(frac * (numPages - 1));
          const target = step === 2 ? Math.floor(raw / 2) * 2 : raw;
          setIndex(Math.min(numPages - 1, Math.max(0, target)));
        }
      },
    });
    return () => onNavRef.current?.(null);
  }, [numPages, step, rtl]);

  const submitPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput) return;
    setPassword(passwordInput);
  };

  const changeLayout = (nextLayout: PdfLayout) => {
    setLayout(nextLayout);
    setPdfLayout(nextLayout);
  };

  // 点击画布中间切换工具栏，左右两侧按阅读方向翻页；有文字选区（拖选）时忽略。
  const onCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element | null)?.closest?.("a, button, input, select, textarea")) return;
    if (window.getSelection()?.toString().trim()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (e.clientX - rect.left) / rect.width;
    if (ratio >= 1 / 3 && ratio <= 2 / 3) {
      dispatchChromeToggle();
      return;
    }
    const wantsNext = rtlRef.current ? ratio < 1 / 3 : ratio > 2 / 3;
    if (wantsNext) next();
    else prev();
  };

  // 整页模式滚轮直接翻页；适应宽度 / 双页放大后先滚动查看细节，到边缘再翻页。
  const onCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < 4) return;
    if (layout !== "page") {
      const el = scrollRef.current;
      if (el && el.scrollHeight > el.clientHeight + 2) {
        if (delta > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 2) return;
        if (delta < 0 && el.scrollTop > 2) return;
      }
    }
    const now = performance.now();
    if (now - wheelLockRef.current < 220) return;
    wheelLockRef.current = now;
    if (delta > 0) next();
    else prev();
  };

  return (
    <div className="stage-wrap">
      {error && (
        <StageError
          book={book}
          phase="PDF 解析"
          message={error}
          prefix="打开 PDF 失败"
        />
      )}

      {needsPassword && !error && (
        <form className="password-box" onSubmit={submitPassword}>
          <div className="password-title">此 PDF 有密码保护，请输入密码</div>
          {passwordError && <div className="stage-error">密码不正确，请重试</div>}
          <div className="password-row">
            <input
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="密码"
              autoFocus
            />
            <button type="submit" className="nav-btn primary">
              解锁
            </button>
          </div>
        </form>
      )}

      {loading && !needsPassword && !error && (
        <div className="stage-empty">正在打开…</div>
      )}

      {ready && (
        <>
          <div
            ref={scrollRef}
            className={`stage-canvas stage-canvas--pdf stage-canvas--pdf-${layout}`}
            onClick={onCanvasClick}
            onWheel={onCanvasWheel}
          >
            <div className="pdf-pages">
              <canvas ref={canvas0Ref} />
              <canvas ref={canvas1Ref} style={{ display: showSecond ? undefined : "none" }} />
            </div>
          </div>
          <div className="stage-nav stage-nav--cols">
            <div className="stage-nav-main">
              <button type="button" className="nav-btn" onClick={prev} disabled={index === 0}>
                {rtl ? "上一页 →" : "← 上一页"}
              </button>
              <span className="stage-meta">
                {book.title} · {index + 1} / {numPages}
              </span>
              <button
                type="button"
                className="nav-btn"
                onClick={next}
                disabled={index + step >= numPages}
              >
                {rtl ? "← 下一页" : "下一页 →"}
              </button>
            </div>
            <div className="stage-nav-tools">
              <select
                className="shelf-select tool-select tool-select--layout"
                value={layout}
                aria-label="显示方式"
                title="显示方式"
                onChange={(e) => changeLayout(e.target.value as PdfLayout)}
              >
                {PDF_LAYOUTS.map((value) => (
                  <option key={value} value={value}>
                    {PDF_LAYOUT_LABEL[value]}
                  </option>
                ))}
              </select>
              <div className="tool-group" aria-label="PDF 缩放">
                <button type="button" className="tool-btn" aria-label="缩小" onClick={zoomOut}>
                  －
                </button>
                <span className="tool-value" title="缩放比例">
                  {Math.round(zoom * 100)}%
                </span>
                <button type="button" className="tool-btn" aria-label="放大" onClick={zoomIn}>
                  ＋
                </button>
                <button type="button" className="tool-btn" aria-label="复位缩放" onClick={resetZoom}>
                  适应
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}