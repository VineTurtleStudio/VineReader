/**
 * 阅读图片的前端降采样工具。
 *
 * 漫画/图集原图可能很大（扫描页、高清壁纸），浏览器会按原图尺寸解码并占用
 * GPU 纹理；这里在显示前把超长边压到上限以内，降低解码内存与翻页压力。
 * 本地手动指定的封面同样经此压缩到上限内缓存，避免超大图落盘。
 */

/** 阅读图允许的最长边（px），超出才缩放。 */
const MAX_EDGE = 1600;

/** 需要保留透明通道的格式；GIF 为动图，降采样会丢帧，直接跳过。 */
const TRANSPARENT_TYPES = new Set(["image/png", "image/webp"]);

function decodeImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = url;
  });
}

/**
 * 若图片最长边超出上限，缩放到上限内并重新编码；否则原样返回。
 * 降采样失败时回退原始 blob，不阻断阅读。
 */
export async function downsampleBlob(blob: Blob): Promise<Blob> {
  if (!blob.type.startsWith("image/")) return blob;
  if (blob.type === "image/gif") return blob;
  if (blob.size === 0) return blob;

  const src = URL.createObjectURL(blob);
  try {
    const img = await decodeImage(src);
    const { naturalWidth, naturalHeight } = img;
    if (naturalWidth <= MAX_EDGE && naturalHeight <= MAX_EDGE) return blob;

    const scale = MAX_EDGE / Math.max(naturalWidth, naturalHeight);
    const w = Math.max(1, Math.round(naturalWidth * scale));
    const h = Math.max(1, Math.round(naturalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return blob;
    ctx.drawImage(img, 0, 0, w, h);

    const keepTransparent = TRANSPARENT_TYPES.has(blob.type);
    const type = keepTransparent ? blob.type : "image/jpeg";
    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), type, 0.88),
    );
    return encoded ?? blob;
  } catch {
    return blob;
  } finally {
    URL.revokeObjectURL(src);
  }
}
