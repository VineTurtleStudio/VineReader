/**
 * 本地设置项（存 localStorage，容错隐私模式等不可写场景）。
 * 仅保存偏好开关，不落任何书库内容。
 */

const ONLINE_METADATA_KEY = "vinereader.online-metadata";

/** 是否允许联网查询公开书目；不可读时默认开启。 */
export function isOnlineMetadataEnabled(): boolean {
  try {
    return localStorage.getItem(ONLINE_METADATA_KEY) !== "off";
  } catch {
    return true;
  }
}

/** 持久化联网校对开关；不可写时静默忽略。 */
export function setOnlineMetadataEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ONLINE_METADATA_KEY, enabled ? "on" : "off");
  } catch {
    // 存储不可用时不阻断阅读。
  }
}
