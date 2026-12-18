import { useEffect, useRef, type ReactNode } from "react";

interface ConfirmDialogProps {
  /** 弹窗标题。 */
  title: string;
  /** 简短说明文字，可选。 */
  description?: ReactNode;
  /** 额外详情（用于显示路径、书名和影响范围），可选。 */
  detail?: ReactNode;
  confirmLabel?: string;
  busyLabel?: string;
  cancelLabel?: string;
  /** 确认按钮是否使用警示色（危险操作）。 */
  danger?: boolean;
  busy?: boolean;
  /** 执行失败时显示在弹窗内的错误信息。 */
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * 应用内确认弹窗：替代原生 window.confirm，
 * 在 Tauri WebView 中也能稳定工作，并跟随当前主题与圆角风格。
 * 默认聚焦“取消”，支持 Esc 取消、背景点击取消与 Tab 焦点循环。
 */
export function ConfirmDialog({
  title,
  description,
  detail,
  confirmLabel = "确认",
  busyLabel = "处理中…",
  cancelLabel = "取消",
  danger = false,
  busy = false,
  error,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(busy);
  const onCancelRef = useRef(onCancel);
  busyRef.current = busy;
  onCancelRef.current = onCancel;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // 阻止事件继续传给设置页 / 阅读器的全局 Esc 处理，确保只关闭当前确认弹窗。
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!busyRef.current) onCancelRef.current();
        return;
      }
      if (event.key !== "Tab") {
        // 拦截会穿透到阅读器的翻页与全屏快捷键，弹窗期间不操作下层界面。
        if (["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", "F11"].includes(event.key)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      } else if (!dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    // 捕获阶段挂在 window：比设置页 / 阅读器的 window 冒泡监听更早，避免 Esc 穿透关闭底层页面。
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      previous?.focus();
    };
  }, []);

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className={`confirm-dialog${danger ? " confirm-dialog--danger" : ""}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={description || detail ? "confirm-dialog-desc" : undefined}
      >
        <div className="confirm-icon" aria-hidden="true">
          {danger ? "!" : "?"}
        </div>
        <div className="confirm-content">
          <h2 id="confirm-dialog-title">{title}</h2>
          {description && (
            <p id="confirm-dialog-desc" className="confirm-desc">
              {description}
            </p>
          )}
          {detail && <div className="confirm-detail">{detail}</div>}
          {error && (
            <p className="confirm-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="confirm-footer">
          <button
            ref={cancelRef}
            type="button"
            className="nav-btn"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`nav-btn${danger ? " confirm-btn--danger" : " nav-btn--primary"}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}