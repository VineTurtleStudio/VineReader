import type { ReactElement } from "react";
import type { View } from "../types/view";
import type { ThemeMode } from "../lib/settings";

interface SideBarProps {
  view: View;
  /** 当前是否已打开书籍；无书时阅读器入口置灰。 */
  hasBook: boolean;
  onNavigate: (view: View) => void;
  /** 打开设置覆盖层；在设置页再次点击设置按钮即可关闭。 */
  onOpenSettings: () => void;
  /** 当前主题模式。 */
  theme: ThemeMode;
  /** 循环切换主题。 */
  onToggleTheme: () => void;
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

export function SettingsIcon() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="3" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M10 2.8l.7 1.6 1.9.4 1.3 1.5-.3 1.9 1.3 1.5-1.3 1.5.3 1.9-1.3 1.5-1.9.4L10 17.2l-.7-1.6-1.9-.4-1.3-1.5.3-1.9-1.3-1.5 1.3-1.5-.3-1.9 1.3-1.5 1.9-.4L10 2.8Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ThemeIcon({ mode }: { mode: ThemeMode }) {
  if (mode === "light") {
    return (
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="3.2" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M10 3.2v1.6M10 15.2v1.6M3.2 10h1.6M15.2 10h1.6M5.2 5.2l1.1 1.1M13.7 13.7l1.1 1.1M14.8 5.2l-1.1 1.1M6.3 13.7l-1.1 1.1"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (mode === "dark") {
    return (
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
        <path
          d="M13.5 11.2A6 6 0 0 1 8.8 4.5 6 6 0 1 0 15.5 13a6 6 0 0 1-2-1.8Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (mode === "sepia") {
    return (
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
        <path
          d="M15.6 4.4C9.6 4.4 5.6 7.2 5.6 12.2c0 1.6 1.2 2.8 2.8 2.8 5 0 7.2-4 7.2-10.6Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="M4.5 16c1.6-2.6 3.7-4.6 6.5-6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (mode === "contrast") {
    return (
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="6.5" stroke="currentColor" strokeWidth="1.6" />
        <path d="M10 3.5a6.5 6.5 0 0 1 0 13Z" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
      <rect x="3" y="4.5" width="14" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7.5 16.5h5M10 13.5v3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

const THEME_LABEL: Record<ThemeMode, string> = {
  auto: "跟随系统",
  light: "浅色",
  dark: "深色",
  sepia: "护眼",
  contrast: "高对比",
};

export { THEME_LABEL };

/** 左侧功能栏：品牌区 + 垂直导航 + 底部状态，布局参考桌面客户端常见竖栏。
 *  书架 / 阅读器在顶部主导航，设置固定在左下角底部区。 */
export function SideBar({ view, hasBook, onNavigate, onOpenSettings, theme, onToggleTheme }: SideBarProps) {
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
        <button
          type="button"
          className="sidebar-item sidebar-settings"
          aria-pressed={false}
          aria-haspopup="dialog"
          title="设置"
          onClick={onOpenSettings}
        >
          <span className="sidebar-item-icon"><SettingsIcon /></span>
          <span className="sidebar-item-label">设置</span>
        </button>
        <button
          type="button"
          className="sidebar-theme"
          onClick={onToggleTheme}
          title={`主题：${THEME_LABEL[theme]}`}
        >
          <ThemeIcon mode={theme} />
          <span className="sidebar-item-label">{THEME_LABEL[theme]}</span>
        </button>
        <span className="sidebar-status">
          <span className="sidebar-status-dot" aria-hidden="true" />
          <span>v0.1.0</span>
        </span>
      </div>
    </aside>
  );
}
