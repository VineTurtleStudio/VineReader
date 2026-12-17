/** 顶层视图：书架（书库）/ 阅读器（打开书后的阅读态）。 */
export type View = "shelf" | "reader";

/** 阅读阶段注册的翻页命令，供键盘 / 外部调用。 */
export interface StageNav {
  prev(): void;
  next(): void;
}
