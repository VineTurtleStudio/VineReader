/** 文本解码与简单文字方向判断，纯文本 / Markdown / RTF / HTML 等共用。 */

/** 常用简体汉字集合，用于在 GB18030 / Big5 / Shift_JIS 等候选解码中挑选最像正常文本的一种。 */
const COMMON_HAN =
  "的一是了我不人在他有这上们来到时大地为子中你说生国年着就那和要她出也得里后自以会家可下而过天去能对小多然于心学么之都好看起发当没成只如事把还用第样道想作种开美总从无情己面最女但现前些所同日手又行意动方期它头经长儿回位分爱老因很给名法间斯知世什两次使身者被高已亲其进此话常与活正感";

function scoreDecoded(text: string): number {
  let score = 0;
  const sample = text.slice(0, 3000);
  for (const ch of sample) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\uFFFD") score -= 6;
    else if (code < 0x20 && ch !== "\n" && ch !== "\r" && ch !== "\t") score -= 3;
    else if (COMMON_HAN.includes(ch)) score += 3;
    else if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff)) score += 1;
    else if (code >= 0x20 && code <= 0x7e) score += 0.4;
    else if (ch === "\n" || ch === "\r" || ch === "\t") score += 0.2;
  }
  return score;
}

function decodeWith(bytes: Uint8Array, encoding: string, fatal = false): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 解码文本字节：优先识别 BOM 与 UTF-16 零字节特征，再在 UTF-8 / GB18030 / Big5 / Shift_JIS
 * 候选中按可读程度评分选择；中文旧 TXT 常见 GBK / Big5，避免统一按 UTF-8 解出乱码。
 */
export function decodeBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      const text = decodeWith(bytes.subarray(2), "utf-16le");
      if (text !== null) return text;
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      const text = decodeWith(bytes.subarray(2), "utf-16be");
      if (text !== null) return text;
    }
  }
  // 无 BOM 的 UTF-16：ASCII / 换行在奇偶位留下大量零字节。
  if (bytes.length >= 8) {
    const head = bytes.subarray(0, Math.min(512, bytes.length));
    let evenZero = 0;
    let oddZero = 0;
    for (let i = 0; i < head.length; i++) {
      if (head[i] === 0) {
        if (i % 2 === 0) evenZero += 1;
        else oddZero += 1;
      }
    }
    const half = head.length / 2;
    if (oddZero / half > 0.35 && evenZero / half < 0.05) {
      const text = decodeWith(bytes, "utf-16le");
      if (text !== null) return text.replace(/^\uFEFF/, "");
    }
    if (evenZero / half > 0.35 && oddZero / half < 0.05) {
      const text = decodeWith(bytes, "utf-16be");
      if (text !== null) return text.replace(/^\uFEFF/, "");
    }
  }

  const utf8 = decodeWith(bytes, "utf-8", true);
  if (utf8 !== null) return utf8.replace(/^\uFEFF/, "");

  let best = "";
  let bestScore = -Infinity;
  for (const encoding of ["utf-8", "gb18030", "big5", "shift_jis"]) {
    const text = decodeWith(bytes, encoding);
    if (text === null) continue;
    const score = scoreDecoded(text);
    if (score > bestScore) {
      bestScore = score;
      best = text;
    }
  }
  return best.replace(/^\uFEFF/, "");
}