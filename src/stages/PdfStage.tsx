import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import { extFromBlob } from "../lib/reader";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

type PdfJs = typeof import("pdfjs-dist");

interface PdfStageProps {
  book: BookMeta;
  /** 首页封面提取并缓存成功后回调，便于回书架刷新封面。 */
  onCoverSaved?: (bookId: string, coverPath: string) => void;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
}

export function PdfStage({ book, onCoverSaved, onProgress }: PdfStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<import("pdfjs-dist").PDFDocumentProxy | null>(null);
  const coverSavedRef = useRef(false);
  const onCoverRef = useRef(onCoverSaved);
  onCoverRef.current = onCoverSaved;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const [numPages, setNumPages] = useState(0);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // 按需加载 PDF.js 与文档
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
      const bytes = await call<number[]>("read_file_bytes", { path: book.filePath });
      if (cancelled) return;
      const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(bytes) }).promise;
      if (cancelled) return;
      docRef.current = doc;
      setNumPages(doc.numPages);
      setLoading(false);
    })().catch((e) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    });

    return () => {
      cancelled = true;
    };
  }, [book.filePath]);

  // 渲染当前页；首页渲染成功后截取为封面缓存
  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas) return;
    void (async () => {
      const page = await doc.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1.2 });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport }).promise;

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
  }, [numPages, index, book.id]);

  // 页码变化时回写阅读进度（当前页 / 总页数）
  useEffect(() => {
    if (!numPages) return;
    onProgressRef.current?.(book.id, (index + 1) / numPages);
  }, [numPages, index, book.id]);

  const prev = () => setIndex((i) => Math.max(0, i - 1));
  const next = () => setIndex((i) => Math.min(numPages - 1, i + 1));

  return (
    <div className="stage-wrap">
      {error && (
        <div className="stage-error" role="alert">
          打开 PDF 失败：{error}
        </div>
      )}
      {loading && !error && <div className="stage-empty">正在解析 PDF…</div>}
      {!loading && !error && (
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
