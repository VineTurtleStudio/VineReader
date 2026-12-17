import type { ReactElement } from "react";
import type { View } from "../types/view";

interface SideBarProps {
  view: View;
  /** 当前是否已打开书籍；无书时阅读器入口置灰。 */
  hasBook: boolean;
  onNavigate: (view: View) => void;
}

function ShelfIcon() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
      <path
        d="M3.5 4.5h13M3.5 9.5h13M3.5 14.5h13"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M6 4.5v5M10.5 4.5v5M15 4.5v5M7.5 9.5v5M12.5 9.5v5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function BookIcon() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
      <path
        d="M10 5.2c-1.5-1.1-3.6-1.6-6-1.4v11c2.4-.2 4.5.3 6 1.4 1.5-1.1 3.6-1.6 6-1.4v-11c-2.4-.2-4.5.3-6 1.4Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M10 5.2v11" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/** 左侧功能栏：品牌区 + 垂直导航 + 底部状态，布局参考桌面客户端常见竖栏。 */
export function SideBar({ view, hasBook, onNavigate }: SideBarProps) {
  const items: Array<{
    key: View;
    label: string;
    icon: ReactElement;
    disabled?: boolean;
  }> = [
    { key: "shelf", label: "书架", icon: <ShelfIcon /> },
    { key: "reader", label: "阅读器", icon: <BookIcon />, disabled: !hasBook },
  ];

  return (
    <aside className="sidebar" aria-label="功能导航">
      <div className="sidebar-brand">
        <span className="brand-mark" aria-hidden="true">
          🌿
        </span>
        <span className="brand-name">VineReader</span>
      </div>

      <nav className="sidebar-nav">
        {items.map((item) => {
          const active = view === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`sidebar-item${active ? " active" : ""}${item.disabled ? " disabled" : ""}`}
              aria-pressed={active}
              disabled={item.disabled}
              onClick={() => onNavigate(item.key)}
            >
              <span className="sidebar-item-icon">{item.icon}</span>
              <span className="sidebar-item-label">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <span className="sidebar-status-dot" aria-hidden="true" />
        <span>本地优先 · v0.1.0</span>
      </div>
    </aside>
  );
}
