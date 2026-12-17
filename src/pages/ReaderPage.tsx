interface ReaderPageProps {
  bookId: string | null;
  onBack: () => void;
}

export function ReaderPage({ bookId, onBack }: ReaderPageProps) {
  return (
    <main className="page reader-page">
      <div className="reader-toolbar">
        <button type="button" className="nav-btn" onClick={onBack}>
          ← 返回书架
        </button>
        <span className="reader-title">{bookId ?? "未选择书籍"}</span>
      </div>
      <div className="reader-stage">
        阅读器占位：后续接入 foliate-js / PDF.js，落地文字书分页、漫画固定页与条漫渲染。
      </div>
    </main>
  );
}
