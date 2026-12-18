import { useEffect, useState } from "react";
import {
  applyFileAssociations,
  getFileAssociations,
  type AssociationCategory,
  type AssociationState,
} from "../lib/fileAssociations";
import { isTauri } from "../lib/tauri";

const STORAGE_KEY = "vinereader.associationSetup.v1";

const CATEGORY_ORDER: Array<{ key: AssociationCategory; title: string }> = [
  { key: "ebook", title: "电子书" },
  { key: "comic", title: "漫画与压缩包" },
  { key: "document", title: "文档" },
];

/**
 * 首次启动的文件关联选择弹窗（参考 WinRAR 安装后的关联选择）：
 * 默认不勾选任何格式，也不改动现有默认应用，只有用户明确选择后才会写入当前用户注册表。
 */
export function AssociationSetupDialog() {
  const [state, setState] = useState<AssociationState | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hadRegistered, setHadRegistered] = useState(0);
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!isTauri()) return;
      try {
        if (localStorage.getItem(STORAGE_KEY) === "1") return;
      } catch {
        // 存储不可用时仍允许本次选择。
      }
      try {
        const next = await getFileAssociations();
        if (!alive || !next.supported) return;
        setState(next);
        setHadRegistered(next.items.filter((item) => item.registered).length);
        setVisible(true);
      } catch {
        // 无法读取注册表时不打扰用户。
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!visible || !state) return null;

  const markDone = () => {
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // 忽略本地存储写入失败。
    }
    setVisible(false);
  };

  const toggle = (ext: string) => {
    setError(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  };

  const selectRecommended = () => {
    setError(null);
    setSelected(
      new Set(
        state.items
          .filter((item) => !item.generic)
          .map((item) => item.ext),
      ),
    );
  };

  const skip = async () => {
    setError(null);
    setSaving(true);
    try {
      // 如果旧版本自动登记过关联，选择“不关联”时一并清理掉。
      if (hadRegistered > 0) {
        await applyFileAssociations([]);
      }
      markDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const applySelected = async () => {
    if (selected.size === 0) return;
    setError(null);
    setSaving(true);
    try {
      await applyFileAssociations(Array.from(selected));
      markDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="assoc-setup-backdrop">
      <div
        className="assoc-setup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="assoc-setup-title"
      >
        <header className="assoc-setup-head">
          <h2 id="assoc-setup-title">要用 VineReader 打开哪些文件？</h2>
          <p>
            VineReader 不会自动接管任何文件类型，也不会悄悄修改你的默认应用。
            你可以现在选择需要的格式，之后随时能在「设置 → 文件关联」里修改。
          </p>
        </header>

        {hadRegistered > 0 && (
          <p className="assoc-setup-warning">
            检测到之前登记过 {hadRegistered} 种文件类型。请在下面重新选择想保留的格式；
            未勾选的会在应用选择或选择“不关联”时解除 VineReader 的关联。
          </p>
        )}

        <div className="assoc-setup-tools">
          <button type="button" className="nav-btn" onClick={selectRecommended} disabled={saving}>
            选择常用格式
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => {
              setError(null);
              setSelected(new Set());
            }}
            disabled={saving || selected.size === 0}
          >
            清空选择
          </button>
          <span className="assoc-setup-count">已选 {selected.size} 项</span>
        </div>

        <div className="assoc-setup-groups">
          {CATEGORY_ORDER.map((category) => {
            const items = state.items.filter((item) => item.category === category.key);
            if (!items.length) return null;
            return (
              <section key={category.key} className="assoc-setup-group">
                <h3>{category.title}</h3>
                {category.key === "comic" && (
                  <p className="assoc-setup-note">
                    ZIP / RAR / 7z / TAR / TGZ 是通用压缩包，一般只需要选 CBZ / CBR / CB7 / CBT。
                  </p>
                )}
                <div className="assoc-setup-grid">
                  {items.map((item) => (
                    <label key={item.ext} className="assoc-setup-item">
                      <input
                        type="checkbox"
                        checked={selected.has(item.ext)}
                        disabled={saving}
                        onChange={() => toggle(item.ext)}
                      />
                      <span className="assoc-ext">.{item.ext}</span>
                      <span className="assoc-setup-label">{item.label}</span>
                    </label>
                  ))}
                </div>
              </section>
            );
          })}
        </div>

        {error && (
          <p className="shelf-error" role="alert">
            {error}
          </p>
        )}

        <footer className="assoc-setup-footer">
          <button type="button" className="nav-btn" onClick={() => void skip()} disabled={saving}>
            {hadRegistered > 0 ? "不关联并解除现有" : "暂不关联"}
          </button>
          <button
            type="button"
            className="nav-btn nav-btn--primary"
            onClick={() => void applySelected()}
            disabled={saving || selected.size === 0}
          >
            {saving ? "应用中…" : `应用所选（${selected.size}）`}
          </button>
        </footer>
      </div>
    </div>
  );
}