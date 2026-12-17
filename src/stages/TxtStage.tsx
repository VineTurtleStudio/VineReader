import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";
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
  const [loaded, setLoaded] = useState(BATCH);
  const [fontSize] = useState(getReadFontSize);
  const [lineHeight] = useState(getReadLineHeight);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  useEffect(() => {
    let cancelled = false;
    setError(null);
    call<number[]>("read_file_bytes", { path: book.filePath })
      .then((bytes) => {
        if (cancelled) return;
        setText(decodeBytes(Uint8Array.from(bytes)));
        setLoaded(BATCH);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [book.filePath]);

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
        <div className="stage-error" role="alert">
          打开文本失败：{error}
        </div>
      )}
      {!error && (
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
