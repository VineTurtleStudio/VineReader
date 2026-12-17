/** 批注类型：书签、高亮、笔记。 */
export type AnnotationKind = "bookmark" | "highlight" | "note";

/**
 * 阅读锚点。结构随阅读内核而定，序列化为 JSON 字符串存本地库。
 * - fraction：全书进度 0–1（foliate / 通用）
 * - page：页码（PDF / 图集，1 起）
 * - loc：内核原始位置对象（如 foliate location）
 * - fragment：高亮片段或文本定位
 */
export interface AnnotationAnchor {
  fraction?: number;
  page?: number;
  loc?: unknown;
  fragment?: string;
}

/** 一条本地批注记录。 */
export interface Annotation {
  id: string;
  bookId: string;
  kind: AnnotationKind;
  anchor: string;
  excerpt: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

/** 新建或更新批注的入参。 */
export interface AnnotationPayload {
  id?: string;
  bookId: string;
  kind: AnnotationKind;
  anchor: string;
  excerpt: string;
  note: string;
}
