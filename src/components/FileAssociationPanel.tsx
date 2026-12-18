import { useEffect, useMemo, useState } from "react";
import {
  applyFileAssociations,
  getFileAssociations,
  openDefaultAppsSettings,
  type AssociationCategory,
  type AssociationItem,
  type AssociationState,
} from "../lib/fileAssociations";
import { isTauri } from "../lib/tauri";

const CATEGORY_ORDER: Array<{ key: AssociationCategory; title: string; hint?: string }> = [
  { key: "ebook", title: "电子书" },
  { key: "comic", title: "漫画与压缩包" },
  { key: "document", title: "文档" },
];

function statusText(item: AssociationItem): string {
  if (item.effective === "vinereader") return "当前默认";
  if (item.effective === "other") {
    const app = item.otherApp ? `：${item.otherApp}` : "";
    return item.userChoice ? `系统默认${app}（已锁定）` : `系统默认${app}`;
  }
  if (item.effective === "none") {
    return item.registered ? "已登记，未设为默认" : "未设置默认程序";
  }
  return "当前平台不支持";
}

function statusClass(item: AssociationItem): string {
  if (item.effective === "vinereader") return "assoc-status assoc-status--active";
  if (item.effective === "other") return "assoc-status assoc-status--other";
  return "assoc-status";
}

/** WinRAR 风格的文件关联管理：默认不关联任何格式，用户勾选并点“应用”后才写入当前用户注册表。 */
export function FileAssociationPanel() {
  const [state, setState] = useState<AssociationState | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    if (!isTauri()) {
      setLoading(false);
      setState(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await getFileAssociations();
      setState(next);
      setSelected(new Set(next.items.filter((item) => item.registered).map((item) => item.ext)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const registeredSet = useMemo(
    () => new Set((state?.items ?? []).filter((item) => item.registered).map((item) => item.ext)),
    [state],
  );

  const dirty = useMemo(() => {
    if (!state) return false;
    if (selected.size !== registeredSet.size) return true;
    for (const ext of selected) {
      if (!registeredSet.has(ext)) return true;
    }
    return false;
  }, [selected, registeredSet, state]);

  const toggle = (ext: string) => {
    setNotice(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  };

  const setAll = (category: AssociationCategory | "all", checked: boolean) => {
    if (!state) return;
    setNotice(null);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of state.items) {
        if (category !== "all" && item.category !== category) continue;
        if (checked) next.add(item.ext);
        else next.delete(item.ext);
      }
      return next;
    });
  };

  const selectRecommended = () => {
    if (!state) return;
    setNotice(null);
    setSelected(new Set(state.items.filter((item) => !item.generic).map((item) => item.ext)));
  };

  const apply = async () => {
    if (!state) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = await applyFileAssociations(Array.from(selected));
      setState(next);
      setSelected(new Set(next.items.filter((item) => item.registered).map((item) => item.ext)));
      setNotice("文件关联已更新。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const openSystemSettings = async () => {
    setError(null);
    try {
      await openDefaultAppsSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  if (loading) {
    return <p className="settings-hint">正在读取当前文件关联…</p>;
  }

  if (!isTauri()) {
    return <p className="settings-hint">文件关联管理仅在桌面端可用。</p>;
  }

  if (!state) {
    return (
      <>
        {error && <p className="shelf-error" role="alert">{error}</p>}
        <button type="button" className="nav-btn" onClick={() => void load()}>重试</button>
      </>
    );
  }

  if (!state.supported) {
    return (
      <p className="settings-hint">
        {state.message || "文件关联自动接管目前仅支持 Windows；其他平台请在系统设置中指定默认应用。"}
      </p>
    );
  }

  return (
    <div className="assoc-panel">
      <p className="settings-hint">
        VineReader 默认不关联任何文件类型。只有在这里勾选并点击“应用”后，才会把对应格式登记到当前用户注册表，
        不需要管理员权限。取消勾选并应用只会移除 VineReader 自己的登记，不会改其他程序的关联。
      </p>

      <div className="assoc-toolbar">
        <button type="button" className="nav-btn" onClick={selectRecommended} disabled={saving}>
          常用格式
        </button>
        <button type="button" className="nav-btn" onClick={() => setAll("all", true)} disabled={saving}>
          全选
        </button>
        <button type="button" className="nav-btn" onClick={() => setAll("all", false)} disabled={saving}>
          全部取消
        </button>
        <span className="assoc-count">已勾选 {selected.size} / {state.items.length}</span>
        <button
          type="button"
          className="nav-btn nav-btn--primary"
          onClick={() => void apply()}
          disabled={!dirty || saving}
        >
          {saving ? "应用中…" : "应用"}
        </button>
      </div>

      <div className="assoc-notice">
        <p>
          Windows 10/11 会优先使用系统“默认应用”里记住的选择（UserChoice）。
          有些格式即使已登记到 VineReader，系统当前默认仍可能是其他程序；
          列表右侧会如实显示当前生效的程序，需要时请到系统默认应用设置里修改。
        </p>
        <button type="button" className="nav-btn" onClick={() => void openSystemSettings()}>
          打开 Windows 默认应用设置
        </button>
      </div>

      {error && <p className="shelf-error" role="alert">{error}</p>}
      {notice && <p className="shelf-notice" role="status">{notice}</p>}

      {CATEGORY_ORDER.map((category) => {
        const items = state.items.filter((item) => item.category === category.key);
        if (!items.length) return null;
        const allChecked = items.every((item) => selected.has(item.ext));
        const anyChecked = items.some((item) => selected.has(item.ext));
        return (
          <section key={category.key} className="settings-group assoc-group">
            <div className="assoc-group-head">
              <h2 className="settings-subtitle">{category.title}</h2>
              <label className="assoc-inline-check">
                <input
                  type="checkbox"
                  checked={allChecked}
                  ref={(el) => {
                    if (el) el.indeterminate = anyChecked && !allChecked;
                  }}
                  disabled={saving}
                  onChange={(e) => setAll(category.key, e.target.checked)}
                />
                <span>{allChecked ? "取消本组" : "选中本组"}</span>
              </label>
            </div>
            {category.key === "comic" && (
              <p className="settings-hint">
                ZIP、RAR、7z、TAR、TGZ 属于通用压缩包：接管后双击普通压缩文件也会用 VineReader 打开，
                通常只需勾选 CBZ / CBR / CB7 / CBT。
              </p>
            )}
            <ul className="assoc-list">
              {items.map((item) => (
                <li key={item.ext} className="assoc-row">
                  <label className="assoc-check">
                    <input
                      type="checkbox"
                      checked={selected.has(item.ext)}
                      disabled={saving}
                      onChange={() => toggle(item.ext)}
                    />
                    <span className="assoc-ext">.{item.ext}</span>
                    <span className="assoc-text">
                      <span className="assoc-label">
                        {item.label}
                        {item.generic && <span className="assoc-tag">通用压缩包</span>}
                      </span>
                      <span className="assoc-desc">{item.description}</span>
                    </span>
                  </label>
                  <span className={statusClass(item)} title={item.description}>
                    {statusText(item)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}