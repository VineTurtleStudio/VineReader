import { useState } from "react";
import {
  FONT_SIZE_STEPS,
  LINE_HEIGHT_STEPS,
  getReadFontSize,
  getReadLineHeight,
  isOnlineMetadataEnabled,
  setOnlineMetadataEnabled,
  setReadFontSize,
  setReadLineHeight,
  type ThemeMode,
} from "../lib/settings";

interface SettingsPageProps {
  /** 当前主题模式，受控由 App 持有。 */
  theme: ThemeMode;
  /** 切换主题模式。 */
  onThemeChange: (mode: ThemeMode) => void;
}

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "auto", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "contrast", label: "高对比" },
];

/** 统一设置页：收拢主题、文字排版与在线校对开关；偏好写入本地存储。 */
export function SettingsPage({ theme, onThemeChange }: SettingsPageProps) {
  const [fontSize, setFontSize] = useState(getReadFontSize);
  const [lineHeight, setLineHeight] = useState(getReadLineHeight);
  const [online, setOnline] = useState(isOnlineMetadataEnabled);

  const pickFont = (px: number) => {
    setFontSize(px);
    setReadFontSize(px);
    notifyPreferenceChanged();
  };

  const pickLine = (value: number) => {
    setLineHeight(value);
    setReadLineHeight(value);
    notifyPreferenceChanged();
  };

  const toggleOnline = () => {
    const next = !online;
    setOnline(next);
    setOnlineMetadataEnabled(next);
  };

  /** 通知已打开的阅读阶段重读字号 / 行距偏好并实时重排。 */
  function notifyPreferenceChanged() {
    window.dispatchEvent(new Event("vinereader:preference-changed"));
  }

  return (
    <div className="settings-page">
      <h1 className="settings-title">设置</h1>

      <section className="settings-group">
        <h2 className="settings-subtitle">外观主题</h2>
        <div className="settings-options" role="radiogroup" aria-label="外观主题">
          {THEME_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={theme === option.value}
              className={`settings-option${theme === option.value ? " active" : ""}`}
              onClick={() => onThemeChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-subtitle">文字排版</h2>
        <div className="settings-row">
          <span className="settings-label">字号</span>
          <div className="settings-options">
            {FONT_SIZE_STEPS.map((px) => (
              <button
                key={px}
                type="button"
                className={`settings-option${fontSize === px ? " active" : ""}`}
                aria-pressed={fontSize === px}
                onClick={() => pickFont(px)}
              >
                {px}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <span className="settings-label">行距</span>
          <div className="settings-options">
            {LINE_HEIGHT_STEPS.map((value) => (
              <button
                key={value}
                type="button"
                className={`settings-option${lineHeight === value ? " active" : ""}`}
                aria-pressed={lineHeight === value}
                onClick={() => pickLine(value)}
              >
                {value.toFixed(1)}
              </button>
            ))}
          </div>
        </div>
        <p className="settings-hint">排版偏好作用于文字书与纯文本，修改后已打开的书籍实时重排。</p>
      </section>

      <section className="settings-group">
        <label className="settings-toggle">
          <input type="checkbox" checked={online} onChange={toggleOnline} />
          <span>联网查询公开书目元数据（Open Library / Google Books）</span>
        </label>
        <p className="settings-hint">
          关闭后不再发起在线请求；所有偏好、批注与封面缓存仅保存在本机。
        </p>
      </section>
    </div>
  );
}
