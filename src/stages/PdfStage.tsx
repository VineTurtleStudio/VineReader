import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

type PdfJs = typeof import("pdfjs-dist");

interface PdfStageProps {
  book: BookMeta;
}

export function PdfStage({ book }: PdfStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<import("pdfjs-dist").PDFDocumentProxy | null>(null);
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

  // 渲染当前页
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
    })().catch(() => {});
  }, [numPages, index]);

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
