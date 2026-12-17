/** 一条在线匹配的元数据候选。 */
export interface OnlineMeta {
  title: string;
  author: string;
  coverUrl: string | null;
  source: string;
  isbn: string | null;
}
