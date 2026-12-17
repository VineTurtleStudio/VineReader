import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
import { bytesToUint8 } from "../lib/reader";
import { reportOpenFailure } from "../lib/diagnostics";
import { StageError } from "../components/StageError";
import { getReadFontSize, getReadLineHeight } from "../lib/settings";

interface TxtStageProps {
  book: BookMeta;
  /** 阅读进度（0–1）变化时回调，便于回写本地书库。 */
  onProgress?: (bookId: string, progress: number) => void;
}

/** 解码文本字节：优先 UTF-8；出现替换符时回退 GBK（兼容旧中文 TXT）。 */
function decodeBytes(bytes: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8", { fatal: false });
  const text = utf8.decode(bytes);
  if (!text.includes("\uFFFD")) return text;
  try {
    return new TextDecoder("gbk").decode(bytes);
  } catch {
    return text;
  }
}

/** 首批与每批渲染的段落数；长文分批追加，避免一次性挂载海量节点。 */
const BATCH = 60;

export function TxtStage({ book, onProgress }: TxtStageProps) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(BATCH);
  const [fontSize, setFontSize] = useState(getReadFontSize);
  const [lineHeight, setLineHeight] = useState(getReadLineHeight);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef(false);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  // 设置页修改字号 / 行距后，重读本地偏好实时重排，无需重新进入文本。
  useEffect(() => {
    const onPreferenceChanged = () => {
      setFontSize(getReadFontSize());
      setLineHeight(getReadLineHeight());
    };
    window.addEventListener("vinereader:preference-changed", onPreferenceChanged);
    return () =>
      window.removeEventListener("vinereader:preference-changed", onPreferenceChanged);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setLoading(true);
    call<unknown>("read_file_bytes", { path: book.filePath })
      .then((raw) => {
        if (cancelled) return;
        restoredRef.current = false;
        const decoded = decodeBytes(bytesToUint8(raw));
        setText(decoded);
        setLoading(false);
        // 重新打开时定位到上次读到的段落；先把批次加载到覆盖目标段落。
        const saved = book.progress;
        const total = decoded.split(/\r?\n/).length;
        if (total > 1 && Number.isFinite(saved) && saved > 0.001) {
          const target = Math.min(total - 1, Math.round(saved * (total - 1)));
          setLoaded(Math.min(total, Math.ceil((target + 1) / BATCH) * BATCH));
        } else {
          setLoaded(BATCH);
        }
      })
      .catch((e) => {
        setLoading(false);
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        reportOpenFailure({
          bookId: book.id,
          title: book.title,
          format: book.format,
          filePath: book.filePath,
          phase: "文本读取",
          message: msg,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [book.filePath]);

  // 内容挂载后按已存滚动比例复位一次；后续滚动由用户交互驱动。
  useEffect(() => {
    if (restoredRef.current || !text) return;
    const el = scrollRef.current;
    if (!el) return;
    const saved = book.progress;
    if (Number.isFinite(saved) && saved > 0.001) {
      const max = el.scrollHeight - el.clientHeight;
      if (max > 0) el.scrollTop = saved * max;
    }
    restoredRef.current = true;
  }, [text, loaded, book.progress]);

  // 滚动接近末尾时追加下一批段落；根容器为滚动区本身。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setLoaded((n) => n + BATCH);
      },
      { root: scrollRef.current, rootMargin: "600px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [loaded]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const fraction = max > 0 ? el.scrollTop / max : 1;
    onProgressRef.current?.(book.id, fraction);
  };

  const paragraphs = text.split(/\r?\n/);
  const visible = paragraphs.slice(0, loaded);
  const hasMore = loaded < paragraphs.length;

  return (
    <div className="stage-wrap">
      {error && (
        <StageError
          book={book}
          phase="文本读取"
          message={error}
          prefix="打开文本失败"
        />
      )}
      {!error && loading && <div className="stage-empty">正在打开文本…</div>}
      {!error && !loading && (
        <div
          ref={scrollRef}
          className="txt-scroll"
          onScroll={handleScroll}
        >
          <div
            className="txt-body"
            style={{ fontSize: `${fontSize}px`, lineHeight }}
          >
            {visible.map((line, i) => (
              <p key={i}>{line || " "}</p>
            ))}
            {hasMore && <div ref={sentinelRef} aria-hidden="true" />}
          </div>
        </div>
      )}
    </div>
  );
}
