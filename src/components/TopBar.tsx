export type View = "shelf" | "reader";

interface TopBarProps {
  view: View;
  onNavigate: (view: View) => void;
}

export function TopBar({ view, onNavigate }: TopBarProps) {
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          🌿
        </span>
        <span className="brand-name">VineReader</span>
      </div>
      <nav className="topnav" aria-label="主视图">
        <button
          type="button"
          className={view === "shelf" ? "nav-btn active" : "nav-btn"}
          onClick={() => onNavigate("shelf")}
        >
          书架
        </button>
        <button
          type="button"
          className={view === "reader" ? "nav-btn active" : "nav-btn"}
          onClick={() => onNavigate("reader")}
        >
          阅读器
        </button>
      </nav>
      <div className="topbar-meta">本地优先 · 跨平台</div>
    </header>
  );
}
