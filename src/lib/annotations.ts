import { call } from "./tauri";
import type { Annotation, AnnotationPayload } from "../types/annotation";

/** 读取某本书的全部本地批注。 */
export async function listAnnotations(bookId: string): Promise<Annotation[]> {
  return call<Annotation[]>("list_annotations", { bookId });
}

/** 新建或更新一条本地批注；不回写源电子书文件。 */
export async function upsertAnnotation(payload: AnnotationPayload): Promise<Annotation> {
  return call<Annotation>("upsert_annotation", {
    input: {
      id: payload.id ?? null,
      book_id: payload.bookId,
      kind: payload.kind,
      anchor: payload.anchor,
      excerpt: payload.excerpt,
      note: payload.note,
    },
  });
}

/** 删除一条本地批注。 */
export async function deleteAnnotation(id: string): Promise<void> {
  return call("delete_annotation", { id });
}
