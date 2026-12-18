import { call } from "./tauri";
import { bytesToUint8 } from "./reader";
import { decodeBytes } from "./textDecode";

/** 走前端文档阶段（统一安全 HTML 排版）的格式。 */
export const DOCUMENT_FORMATS = ["markdown", "html", "rtf", "docx", "odt"] as const;

export function isDocumentFormat(format: string): boolean {
  return (DOCUMENT_FORMATS as readonly string[]).includes(format.toLowerCase());
}

interface OfficeDocumentResponse {
  html: string;
  title?: string | null;
  author?: string | null;
}

const MAX_HTML_CHARS = 3_000_000;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  const doc = new DOMParser().parseFromString(`<body>${text}</body>`, "text/html");
  return doc.body.textContent ?? "";
}

const ALLOWED_TAGS = new Set([
  "p",
  "div",
  "span",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "sub",
  "sup",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "figure",
  "figcaption",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "dl",
  "dt",
  "dd",
]);

const DROP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "canvas",
  "audio",
  "video",
  "source",
  "track",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "option",
  "optgroup",
  "label",
  "fieldset",
  "legend",
  "nav",
  "template",
  "portal",
]);

/**
 * 把任意 HTML / XHTML 清成只含白名单结构标签的正文：
 * 去掉脚本、样式、表单、媒体、外链与所有属性，图片换成占位文字，避免联网或执行脚本。
 */
export function sanitizeHtml(raw: string): string {
  const doc = new DOMParser().parseFromString(raw, "text/html");
  const clean = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        continue;
      }
      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      if (tag === "img") {
        const alt = (el.getAttribute("alt") || "").trim();
        const placeholder = doc.createElement("span");
        placeholder.className = "doc-image-placeholder";
        placeholder.textContent = alt ? `[图片：${alt}]` : "[图片]";
        el.replaceWith(placeholder);
        continue;
      }
      if (DROP_TAGS.has(tag)) {
        el.remove();
        continue;
      }
      clean(el);
      if (!ALLOWED_TAGS.has(tag)) {
        const parent = el.parentNode;
        if (parent) {
          while (el.firstChild) parent.insertBefore(el.firstChild, el);
          el.remove();
        }
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const keepSpan =
          (tag === "td" || tag === "th") &&
          (name === "colspan" || name === "rowspan") &&
          /^\d{1,2}$/.test(attr.value);
        if (!keepSpan) el.removeAttribute(attr.name);
      }
      if (tag === "a") {
        el.replaceWith(...Array.from(el.childNodes));
      }
    }
  };
  clean(doc.body);
  let html = doc.body.innerHTML.trim();
  if (html.length > MAX_HTML_CHARS) {
    html = `${html.slice(0, MAX_HTML_CHARS)}<p class="doc-truncated">文档内容较长，已截断显示。</p>`;
  }
  return html;
}

/* ---------------- Markdown ---------------- */

function stripFrontMatter(text: string): string {
  const body = text.replace(/^\uFEFF/, "");
  if (!/^---\r?\n/.test(body)) return body;
  const lines = body.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---" || lines[i].trim() === "...") {
      return lines.slice(i + 1).join("\n");
    }
  }
  return body;
}

function mdInline(raw: string): string {
  const codes: string[] = [];
  let text = escapeHtml(raw);
  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) =>
    `<span class="doc-image-placeholder">[图片${alt ? `：${alt}` : ""}]</span>`,
  );
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return text.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => codes[Number(index)] ?? "");
}

function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function renderMarkdownBlocks(lines: string[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fence = trimmed.match(/^(`{3,}|~{3,})/);
    if (fence) {
      const marker = fence[1][0];
      const minLen = fence[1].length;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur.startsWith(marker.repeat(minLen))) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${mdInline(heading[2].replace(/\s+#+\s*$/, ""))}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^([-*_])(\s*\1){2,}\s*$/.test(trimmed)) {
      out.push("<hr/>");
      i += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${renderMarkdownBlocks(quoteLines)}</blockquote>`);
      continue;
    }

    // 表格：表头行 + 分隔行 + 数据行
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const head = headers.map((cell) => `<th>${mdInline(cell)}</th>`).join("");
      const body = rows
        .map(
          (row) =>
            `<tr>${row.map((cell) => `<td>${mdInline(cell)}</td>`).join("")}</tr>`,
        )
        .join("");
      out.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
      continue;
    }

    const listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2]);
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m || /\d/.test(m[2]) !== ordered) break;
        let content = m[3];
        i += 1;
        while (i < lines.length && lines[i].trim() && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          content += ` ${lines[i].trim()}`;
          i += 1;
        }
        content = content.replace(/^\[([ xX])\]\s+/, (_m, mark: string) =>
          mark.toLowerCase() === "x" ? "☑ " : "☐ ",
        );
        items.push(`<li>${mdInline(content)}</li>`);
      }
      out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }

    const para: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const t = cur.trim();
      if (!t) break;
      if (
        /^(#{1,6}\s|`{3,}|~{3,}|>\s?)/.test(t) ||
        /^([-*_])(\s*\1){2,}\s*$/.test(t) ||
        /^(\s*)([-*+]|\d+[.)])\s+/.test(cur) ||
        (t.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      para.push(t);
      i += 1;
    }
    if (para.length) {
      out.push(`<p>${para.map(mdInline).join("<br/>")}</p>`);
    }
  }
  return out.join("");
}

export function markdownToHtml(text: string): string {
  return renderMarkdownBlocks(stripFrontMatter(text).replace(/\r\n?/g, "\n").split("\n"));
}

/* ---------------- RTF ---------------- */

interface RtfStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  ignore: boolean;
}

const RTF_SKIP_DESTS = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "pict",
  "object",
  "header",
  "headerl",
  "headerr",
  "headerf",
  "footer",
  "footerl",
  "footerr",
  "footerf",
  "footnote",
  "annotation",
  "listtable",
  "listoverridetable",
  "rsidtbl",
  "generator",
  "themedata",
  "colorschememapping",
  "latentstyles",
  "datastore",
  "xmlnstbl",
  "filetbl",
  "revtbl",
  "panose",
  "fldinst",
  "tcn",
  "mmathPr",
  "objdata",
]);

/** 轻量 RTF 解析：支持常规段落、加粗 / 斜体 / 下划线、Unicode 与十六进制中文转义。 */
export function rtfToHtml(input: string): string {
  const htmlParts: string[] = [];
  let current = "";
  let inParagraph = false;
  const desired: RtfStyle = { bold: false, italic: false, underline: false, ignore: false };
  const emitted = { bold: false, italic: false, underline: false };
  const stack: RtfStyle[] = [];
  let pendingHex: number[] = [];
  let skipChars = 0;

  const syncStyles = () => {
    if (emitted.underline && !desired.underline) {
      current += "</u>";
      emitted.underline = false;
    }
    if (emitted.italic && !desired.italic) {
      current += "</em>";
      emitted.italic = false;
    }
    if (emitted.bold && !desired.bold) {
      current += "</strong>";
      emitted.bold = false;
    }
    if (desired.bold && !emitted.bold) {
      current += "<strong>";
      emitted.bold = true;
    }
    if (desired.italic && !emitted.italic) {
      current += "<em>";
      emitted.italic = true;
    }
    if (desired.underline && !emitted.underline) {
      current += "<u>";
      emitted.underline = true;
    }
  };

  const closeStyles = () => {
    if (emitted.underline) {
      current += "</u>";
      emitted.underline = false;
    }
    if (emitted.italic) {
      current += "</em>";
      emitted.italic = false;
    }
    if (emitted.bold) {
      current += "</strong>";
      emitted.bold = false;
    }
  };

  const flushHex = () => {
    if (!pendingHex.length) return;
    const decoded = decodeBytes(Uint8Array.from(pendingHex));
    pendingHex = [];
    if (!desired.ignore) appendText(decoded);
  };

  const ensureParagraph = () => {
    if (!inParagraph) {
      inParagraph = true;
      current = "";
    }
  };

  const appendText = (text: string) => {
    if (desired.ignore || !text) return;
    ensureParagraph();
    syncStyles();
    current += escapeHtml(text);
  };

  const endParagraph = () => {
    flushHex();
    closeStyles();
    if (inParagraph) {
      const textOnly = decodeHtmlEntities(current.replace(/<[^>]+>/g, ""));
      const hasBreak = current.includes("<br/>");
      if (textOnly.trim() || (hasBreak && textOnly.length > 0)) {
        htmlParts.push(`<p>${current}</p>`);
      } else if (hasBreak) {
        htmlParts.push(`<p><br/></p>`);
      }
      current = "";
      inParagraph = false;
    }
  };

  let i = 0;
  const len = input.length;
  while (i < len) {
    const ch = input[i];
    if (ch === "{") {
      stack.push({ ...desired });
      i += 1;
      continue;
    }
    if (ch === "}") {
      flushHex();
      const prev = stack.pop();
      if (prev) {
        desired.bold = prev.bold;
        desired.italic = prev.italic;
        desired.underline = prev.underline;
        desired.ignore = prev.ignore;
      }
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "\\") {
      i += 1;
      if (i >= len) break;
      const next = input[i];
      if (next === "*") {
        desired.ignore = true;
        i += 1;
        continue;
      }
      if (next === "'") {
        const hex = input.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          pendingHex.push(parseInt(hex, 16));
          i += 3;
          continue;
        }
        i += 1;
        continue;
      }
      if (next === "\\" || next === "{" || next === "}") {
        flushHex();
        if (skipChars > 0) {
          skipChars -= 1;
        } else {
          appendText(next);
        }
        i += 1;
        continue;
      }
      if (next === "~") {
        flushHex();
        appendText("\u00a0");
        i += 1;
        continue;
      }
      if (next === "-" || next === "_") {
        flushHex();
        if (next === "_") appendText("-");
        i += 1;
        continue;
      }
      if (!/[a-zA-Z]/.test(next)) {
        i += 1;
        continue;
      }
      let j = i;
      while (j < len && /[a-zA-Z]/.test(input[j])) j += 1;
      const word = input.slice(i, j);
      let k = j;
      if (input[k] === "-") k += 1;
      const numStart = k;
      while (k < len && /[0-9]/.test(input[k])) k += 1;
      const hasParam = k > numStart;
      const param = hasParam ? parseInt(input.slice(numStart, k), 10) : null;
      if (input[k] === " ") k += 1;
      i = k;

      flushHex();
      if (RTF_SKIP_DESTS.has(word)) {
        desired.ignore = true;
        continue;
      }
      if (desired.ignore) continue;
      switch (word) {
        case "b":
          desired.bold = param === null || param !== 0;
          break;
        case "i":
          desired.italic = param === null || param !== 0;
          break;
        case "ul": {
          const on = !(hasParam && param === 0);
          if (on) desired.underline = true;
          break;
        }
        case "ulnone":
          desired.underline = false;
          break;
        case "plain":
          desired.bold = false;
          desired.italic = false;
          desired.underline = false;
          break;
        case "pard":
          desired.bold = false;
          desired.italic = false;
          desired.underline = false;
          break;
        case "par":
          endParagraph();
          break;
        case "line":
          if (inParagraph) {
            closeStyles();
            current += "<br/>";
          }
          break;
        case "tab":
          appendText(" ");
          break;
        case "u": {
          if (hasParam && param !== null) {
            const code = param < 0 ? param + 65536 : param;
            appendText(String.fromCharCode(code));
            skipChars = 1;
          }
          break;
        }
        default:
          break;
      }
      continue;
    }
    // 普通文本
    if (skipChars > 0) {
      skipChars -= 1;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t") {
      flushHex();
      if (!desired.ignore && inParagraph) appendText(" ");
      i += 1;
      continue;
    }
    flushHex();
    appendText(ch);
    i += 1;
  }
  endParagraph();
  return htmlParts.join("");
}

/** 读取并转换文档类书籍为安全 HTML 片段（只读本地文件）。 */
export async function loadDocumentHtml(filePath: string, format: string): Promise<string> {
  const fmt = format.toLowerCase();
  if (fmt === "docx" || fmt === "odt") {
    const doc = await call<OfficeDocumentResponse>("extract_office_document", { path: filePath });
    return sanitizeHtml(doc.html || "");
  }
  const raw = await call<unknown>("read_file_bytes", { path: filePath });
  const text = decodeBytes(bytesToUint8(raw));
  if (fmt === "markdown") return markdownToHtml(text);
  if (fmt === "rtf") return rtfToHtml(text);
  if (fmt === "html") return sanitizeHtml(text);
  return `<p>${escapeHtml(text)}</p>`;
}