import { useState } from "react";

interface StageErrorProps {
  book: { title: string; format: string; filePath: string };
  /** 失败阶段，用于诊断定位。 */
  phase: string;
  /** 后端 / 内核返回的错误消息。 */
  message: string;
  /** 错误条前缀文案，如「打开失败」。 */
  prefix: string;
}

/**
 * 阅读阶段统一错误条：展示可读消息，并支持把标题 / 格式 / 路径 / 阶段 / 错误
 * 复制成结构化文本，便于回传排查；不读取或展示书籍正文。
 */
export function StageError({ book, phase, message, prefix }: StageErrorProps) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    const text = [
      `标题：${book.title}`,
      `格式：${book.format}`,
      `路径：${book.filePath}`,
      `阶段：${phase}`,
      `错误：${message}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 剪贴板不可用时保留错误消息，不阻断阅读。
    }
  };

  return (
    <div className="stage-error" role="alert">
      <div>
        {prefix}：{message}
      </div>
      <button
        type="button"
        className="stage-error-copy"
        onClick={() => void copy()}
      >
        {copied ? "已复制" : "复制详情"}
      </button>
    </div>
  );
}
