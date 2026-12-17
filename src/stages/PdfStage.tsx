import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import { bytesToUint8, extFromBlob } from "../lib/reader";
import { reportOpenFailure } from "../lib/diagnostics";
import { StageError } from "../components/StageError";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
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
}

/** PDF 缩放系数上下限与步长。 */
const PDF_ZOOM_MIN = 0.6;
const PDF_ZOOM_MAX = 2.5;
const PDF_ZOOM_STEP = 0.25;

/** 判断 PDF.js 错误是否由口令缺失 / 错误引起。 */
function isPasswordError(e: unknown): boolean {
  const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return msg.includes("password") || msg.includes("encrypted") || msg.includes("wrong");
}

export function PdfStage({ book, onCoverSaved, onProgress, onNavReady }: PdfStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<import("pdfjs-dist").PDFDocumentProxy | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  const bytesPathRef = useRef<string | null>(null);
  const renderTaskRef = useRef<{ cancel(): void } | null>(null);
  const coverSavedRef = useRef(false);
  const onCoverRef = useRef(onCoverSaved);
  onCoverRef.current = onCoverSaved;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  const [numPages, setNumPages] = useState(0);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [zoom, setZoom] = useState(1);

  const zoomIn = () => setZoom((z) => Math.min(PDF_ZOOM_MAX, Math.round((z + PDF_ZOOM_STEP) * 100) / 100));
  const zoomOut = () => setZoom((z) => Math.max(PDF_ZOOM_MIN, Math.round((z - PDF_ZOOM_STEP) * 100) / 100));
  const resetZoom = () => setZoom(1);

  // 按需加载 PDF.js 与文档；口令变化时重新尝试解锁。
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setLoading(true);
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
      setLoading(false);
    })().catch((e) => {
      if (cancelled) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (isPasswordError(e)) {
        setNeedsPassword(true);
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
      void renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
      void docRef.current?.cleanup().catch(() => {});
      docRef.current = null;
    };
  }, [book.filePath, password]);

  // 渲染当前页；首页渲染成功后截取为封面缓存
  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas) return;
    let cancelled = false;

    void (async () => {
      // 取消上一页未完成的渲染，避免并发写同一 canvas。
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        if (cancelled) return;
      }
      const page = await doc.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1.2 * zoom });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const task = page.render({ canvas, viewport });
      renderTaskRef.current = task;
      await task.promise;
      if (cancelled) return;

      if (index === 0 && !coverSavedRef.current) {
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
    })().catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [numPages, index, book.id, zoom]);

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

  const prev = () => setIndex((i) => Math.max(0, i - 1));
  const next = () => setIndex((i) => Math.min(numPages - 1, i + 1));

  // 注册翻页命令供键盘左右翻页调用。
  useEffect(() => {
    onNavReady?.({
      prev: () => setIndex((i) => Math.max(0, i - 1)),
      next: () => setIndex((i) => Math.min(numPages - 1, i + 1)),
      goToFraction: (frac) => {
        if (numPages > 1) {
          const target = Math.round(frac * (numPages - 1));
          setIndex(Math.min(numPages - 1, Math.max(0, target)));
        }
      },
    });
    return () => onNavReady?.(null);
  }, [onNavReady, numPages]);

  const submitPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput) return;
    setPassword(passwordInput);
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
          <div className="password-title">该 PDF 已加密，请输入打开口令</div>
          <div className="password-row">
            <input
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="打开口令"
              autoFocus
            />
            <button type="submit" className="nav-btn primary">
              解锁
            </button>
          </div>
        </form>
      )}

      {loading && !needsPassword && !error && (
        <div className="stage-empty">正在解析 PDF…</div>
      )}

      {!loading && !needsPassword && !error && (
        <>
          <div className="stage-canvas stage-canvas--pdf">
            <canvas ref={canvasRef} />
          </div>
          <div className="stage-nav">
            <button type="button" className="nav-btn" onClick={prev} disabled={index === 0}>
              ← 上一页
            </button>
            <span className="stage-meta">
              {book.title} · {index + 1} / {numPages}
            </span>
            <div className="font-size-group" aria-label="PDF 缩放">
              <button type="button" className="nav-btn" aria-label="缩小" onClick={zoomOut}>
                －
              </button>
              <span className="font-size-value" title="缩放比例">
                {Math.round(zoom * 100)}%
              </span>
              <button type="button" className="nav-btn" aria-label="放大" onClick={zoomIn}>
                ＋
              </button>
              <button type="button" className="nav-btn" aria-label="复位缩放" onClick={resetZoom}>
                适应
              </button>
            </div>
            <button
              type="button"
              className="nav-btn"
              onClick={next}
              disabled={index === numPages - 1}
            >
              下一页 →
            </button>
          </div>
        </>
      )}
    </div>
  );
}
