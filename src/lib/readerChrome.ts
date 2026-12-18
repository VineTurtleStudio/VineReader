/** 阅读器全局界面事件：目前用于点击页面中间切换工具栏（沉浸模式）。 */
export const CHROME_TOGGLE_EVENT = "vinereader:toggle-chrome";

/** 请求阅读器显示 / 隐藏工具栏；各阅读阶段在中间三分之一点击时调用。 */
export function dispatchChromeToggle(): void {
  window.dispatchEvent(new Event(CHROME_TOGGLE_EVENT));
}