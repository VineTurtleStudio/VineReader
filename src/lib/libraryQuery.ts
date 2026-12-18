import type { BookMeta } from "../types/book";

/** 格式分组：文字书 / 漫画图集 / PDF / 纯文本 / 文档。 */
export type FormatGroup = "all" | "text" | "comic" | "pdf" | "txt" | "doc";

/** 书架排序键。 */
export type SortKey = "recent" | "title" | "author" | "progress";

/** 阅读状态筛选：全部 / 未读 / 在读 / 已读完。 */
export type ReadStatus = "all" | "unread" | "reading" | "finished";

/** 检索 / 筛选 / 排序的入参快照。 */
export interface ShelfQuery {
  keyword: string;
  group: FormatGroup;
  status: ReadStatus;
  sort: SortKey;
}

const GROUP_FORMATS: Record<Exclude<FormatGroup, "all">, string[]> = {
  text: ["epub", "mobi", "prc", "pdb", "azw3", "azw", "fb2", "fbz"],
  comic: ["folder", "cbz", "cbt", "cb7", "cbr"],
  pdf: ["pdf"],
  txt: ["txt"],
  doc: ["markdown", "html", "rtf", "docx", "odt"],
};

export const GROUP_OPTIONS: Array<{ value: FormatGroup; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "text", label: "文字书" },
  { value: "comic", label: "漫画 / 图集" },
  { value: "pdf", label: "PDF" },
  { value: "txt", label: "纯文本" },
  { value: "doc", label: "文档 / 网页" },
];

export const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: "recent", label: "最近阅读" },
  { value: "title", label: "按标题" },
  { value: "author", label: "按作者" },
  { value: "progress", label: "阅读进度" },
];

export const READ_STATUS_OPTIONS: Array<{ value: ReadStatus; label: string }> = [
  { value: "all", label: "全部状态" },
  { value: "unread", label: "未读" },
  { value: "reading", label: "在读" },
  { value: "finished", label: "已读完" },
];

/** 进度达到 99% 视为已读完（含手动标记已读）。 */
export function isBookFinished(book: BookMeta): boolean {
  return book.progress >= 0.99;
}

/** 判断某格式是否属于指定分组；`all` 恒为真。 */
export function matchesGroup(format: string, group: FormatGroup): boolean {
  if (group === "all") return true;
  return GROUP_FORMATS[group].includes(format.toLowerCase());
}

/** 关键词是否命中书名、作者或源文件名；空关键词恒为真。 */
function matchesKeyword(book: BookMeta, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return true;
  const haystack = [book.title, book.author, book.filePath]
    .join(" ")
    .toLowerCase();
  return haystack.includes(kw);
}

/** 阅读状态是否匹配：已读完优先（含手动标记），其余按进度区分未读 / 在读。 */
function matchesStatus(book: BookMeta, status: ReadStatus): boolean {
  if (status === "all") return true;
  if (isBookFinished(book)) return status === "finished";
  if (status === "finished") return false;
  const started = book.progress > 0.001;
  return status === "reading" ? started : !started;
}

const collator = new Intl.Collator("zh-Hans-CN", {
  numeric: true,
  sensitivity: "base",
});

function compareTitle(a: BookMeta, b: BookMeta): number {
  return collator.compare(a.title || b.title, b.title || a.title);
}

/** 按查询条件过滤并排序；返回新数组，不改动入参。 */
export function filterAndSort(books: BookMeta[], query: ShelfQuery): BookMeta[] {
  const filtered = books.filter(
    (b) =>
      matchesKeyword(b, query.keyword) &&
      matchesGroup(b.format, query.group) &&
      matchesStatus(b, query.status),
  );

  const sorted = [...filtered];
  switch (query.sort) {
    case "title":
      sorted.sort(compareTitle);
      break;
    case "author":
      sorted.sort((a, b) => {
        const cmp = collator.compare(a.author || a.title, b.author || b.title);
        return cmp !== 0 ? cmp : compareTitle(a, b);
      });
      break;
    case "progress":
      sorted.sort((a, b) => {
        const cmp = b.progress - a.progress;
        return cmp !== 0 ? cmp : compareTitle(a, b);
      });
      break;
    case "recent":
    default:
      sorted.sort((a, b) => {
        // 读过的书按最近阅读时间置顶；从未读过的按入库时间排在后面。
        const aRead = a.lastReadAt ?? 0;
        const bRead = b.lastReadAt ?? 0;
        if (aRead !== bRead) return bRead - aRead;
        if (aRead > 0 || bRead > 0) {
          // 两边都有阅读时间但相同，保持标题次序。
          return compareTitle(a, b);
        }
        const cmp = b.addedAt - a.addedAt;
        return cmp !== 0 ? cmp : compareTitle(a, b);
      });
      break;
  }
  return sorted;
}
