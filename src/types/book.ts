/** 文件内部自带的出版元数据（EPUB OPF / ComicInfo / PDF / MOBI 等）。 */
export interface EmbeddedMeta {
  publisher?: string | null;
  language?: string | null;
  published?: string | null;
  description?: string | null;
  subjects?: string[];
  series?: string | null;
  seriesIndex?: string | null;
  identifier?: string | null;
  rights?: string | null;
}

/** 单本书翻页方向设置：自动（按书内信息判断）/ 从左往右 / 从右往左。 */
export type ReadingDirection = "auto" | "ltr" | "rtl";

/** 书库条目元数据（与后端 SQLite 记录对应，字段以方案第 8 章为准）。 */
export interface BookMeta {
  id: string;
  title: string;
  author: string;
  /** 文件格式：folder / cbz / cbr / cb7 / epub / mobi / azw3 / fb2 / pdf / txt ... */
  format: string;
  /** 本地封面缓存路径或在线封面缓存地址；无封面时为 null。 */
  coverPath: string | null;
  /** 源文件绝对路径（批注不回写该文件）。 */
  filePath: string;
  /** 阅读进度 0–1。 */
  progress: number;
  addedAt: number;
  /** 最近一次打开 / 阅读时间（秒）；0 表示从未阅读。 */
  lastReadAt?: number;
  /** 所属导入来源 ID；空串表示未归类。 */
  sourceId: string;
  /** 源文件 / 目录当前是否不存在（仅标注，不自动删除）。 */
  missing: boolean;
  /** 从文件内部读出的出版信息；文件中没有或尚未提取时为 null。 */
  embeddedMeta?: EmbeddedMeta | null;
  /** 单本书翻页方向；旧数据或未设置时为 auto。 */
  readingDirection?: ReadingDirection;
}

/** 阅读器内定位信息（章节 / 页码 / 锚点），批注定位复用。 */
export interface ReadingLocation {
  bookId: string;
  chapterId?: string;
  position: number;
  anchor?: string;
}
