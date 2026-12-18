import { call } from "./tauri";

export type AssociationCategory = "ebook" | "comic" | "document";
export type AssociationEffective = "vinereader" | "other" | "none" | "unsupported";

export interface AssociationItem {
  ext: string;
  label: string;
  description: string;
  category: AssociationCategory;
  /** 通用压缩包（zip / rar / 7z / tar / tgz）等需要额外提醒的扩展名。 */
  generic: boolean;
  /** VineReader 是否已登记为该扩展名的打开程序。 */
  registered: boolean;
  /** 当前系统实际生效的默认打开程序。 */
  effective: AssociationEffective;
  otherApp?: string | null;
  /** Windows UserChoice 是否固定为其他应用。 */
  userChoice: boolean;
}

export interface AssociationState {
  supported: boolean;
  platform: string;
  exePath: string;
  items: AssociationItem[];
  message?: string | null;
}

export function getFileAssociations(): Promise<AssociationState> {
  return call<AssociationState>("get_file_associations");
}

export function applyFileAssociations(extensions: string[]): Promise<AssociationState> {
  return call<AssociationState>("apply_file_associations", { extensions });
}

export function openDefaultAppsSettings(): Promise<void> {
  return call<void>("open_default_apps_settings");
}