/** 顶层视图：书架（书库）/ 阅读器（打开书后的阅读态）/ 设置（偏好收拢）。 */
export type View = "shelf" | "reader" | "settings";

/** 阅读阶段注册的翻页命令，供键盘 / 外部调用。 */
export interface StageNav {
  prev(): void;
  next(): void;
  /** 按全书进度比例（0–1）定位到对应页；不支持的阶段可不提供。 */
  goToFraction?(fraction: number): void;
  /** 当前内容是否为从右往左阅读（RTL），用于左右方向键按物理方向映射。 */
  isRtl?: () => boolean;
}
