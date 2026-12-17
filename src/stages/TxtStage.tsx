import { useEffect, useRef, useState } from "react";
import type { BookMeta } from "../types/book";
import { call } from "../lib/tauri";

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

export function TxtStage({ book, onProgress }: TxtStageProps) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  useEffect(() => {
    let cancelled = false;
    setError(null);
    call<number[]>("read_file_bytes", { path: book.filePath })
      .then((bytes) => {
        if (cancelled) return;
        setText(decodeBytes(Uint8Array.from(bytes)));
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [book.filePath]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const fraction = max > 0 ? el.scrollTop / max : 1;
    onProgressRef.current?.(book.id, fraction);
  };

  const paragraphs = text.split(/\r?\n/);

  return (
    <div className="stage-wrap">
      {error && (
        <div className="stage-error" role="alert">
          打开文本失败：{error}
        </div>
      )}
      {!error && (
        <div ref={scrollRef} className="txt-scroll" onScroll={handleScroll}>
          <div className="txt-body">
            {paragraphs.map((line, i) => (
              <p key={i}>{line || " "}</p>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
