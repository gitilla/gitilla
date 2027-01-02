// A lightweight, safe Markdown parser for AI replies and forge issues/PRs/comments.
// Output is structured blocks/tokens rendered via React elements — never raw HTML.
export type MarkdownBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string; lines?: string[] }
  | { kind: "list"; ordered: boolean; items: string[]; checks?: (boolean | null)[] }
  | { kind: "blockquote"; text: string; blocks?: MarkdownBlock[] }
  | { kind: "details"; summary: string; open?: boolean; blocks: MarkdownBlock[] }
  | { kind: "table"; headers: string[]; rows: string[][] }
  | { kind: "hr" }
  | { kind: "code"; text: string; language?: string };

export type ParseMarkdownOptions = {
  breaks?: boolean;
};

const heading = /^(#{1,6})\s+(.*)$/;
const bullet = /^\s*[-*+]\s+(.*)$/;
const taskPrefix = /^\[([ xX])\]\s+(.*)$/;
const numbered = /^\s*\d+[.)]\s+(.*)$/;
const fence = /^\s*```(\S*)?/;
const quote = /^\s*>\s?(.*)$/;
const rule = /^\s*(?:[-*_]\s*){3,}$/;
const htmlComment = /<!--[\s\S]*?-->/g;
const brTag = /<br\s*\/?>/gi;
const pictureWrapperTag = /<\/?picture\b[^>]*>|<source\b[^>]*>/gi;

const htmlHeadingLine = /^\s*<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>\s*$/i;
const htmlParagraphLine = /^\s*<p\b[^>]*>([\s\S]*?)<\/p>\s*$/i;
const htmlHrLine = /^\s*<hr\b[^>]*\/?>\s*$/i;
const htmlDetailsOpen = /^\s*<details\b([^>]*)>(.*)$/i;
const htmlDetailsClose = /<\/details>\s*$/i;
const htmlSummaryTag = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i;
const htmlBlockquoteOpen = /^\s*<blockquote\b[^>]*>(.*)$/i;
const htmlBlockquoteClose = /<\/blockquote>\s*$/i;
const htmlListOpen = /^\s*<(ul|ol)\b[^>]*>(.*)$/i;
const htmlPreOpen = /^\s*<pre\b[^>]*>(.*)$/i;
const htmlTableOpen = /^\s*<table\b[^>]*>(.*)$/i;

const tableRowInterrupts = [
  fence,
  heading,
  quote,
  bullet,
  numbered,
  htmlDetailsOpen,
  htmlBlockquoteOpen,
  htmlListOpen,
  htmlPreOpen,
  htmlTableOpen,
  htmlHeadingLine,
  htmlParagraphLine,
  htmlHrLine,
];

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

function stripCommentsOutsideFences(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inFence = false;
  let buffer: string[] = [];

  const flushProse = () => {
    if (!buffer.length) return;
    // Strip HTML comments, <picture>/<source> wrappers, and convert <br> outside inline backtick spans.
    const cleaned = buffer
      .join("\n")
      .split(/(`[^`\n]+`)/g)
      .map((part, i) =>
        i % 2 === 1
          ? part
          : part.replace(htmlComment, "").replace(pictureWrapperTag, "").replace(brTag, "\n"),
      )
      .join("");
    out.push(cleaned);
    buffer = [];
  };

  for (const line of lines) {
    if (fence.test(line)) {
      if (!inFence) {
        flushProse();
        inFence = true;
        out.push(line);
      } else {
        inFence = false;
        out.push(line);
      }
      continue;
    }
    if (inFence) out.push(line);
    else buffer.push(line);
  }
  flushProse();
  return out.join("\n");
}

function collectBalancedHtmlBlock(
  lines: string[],
  startIndex: number,
  tagName: string,
  firstRest: string,
): { inner: string; endIndex: number } {
  const openRe = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  const closeRe = new RegExp(`</${tagName}>`, "gi");
  const countMatches = (text: string, re: RegExp) => {
    re.lastIndex = 0;
    let count = 0;
    while (re.exec(text)) count++;
    return count;
  };
  let depth = 1 + countMatches(firstRest, openRe) - countMatches(firstRest, closeRe);
  const collected: string[] = [];
  if (depth <= 0) {
    const trimmed = firstRest.replace(new RegExp(`</${tagName}>\\s*$`, "i"), "");
    return { inner: trimmed, endIndex: startIndex };
  }
  if (firstRest.trim()) collected.push(firstRest);
  let index = startIndex;
  while (index + 1 < lines.length && depth > 0) {
    index++;
    const line = lines[index];
    depth += countMatches(line, openRe) - countMatches(line, closeRe);
    if (depth <= 0) {
      const beforeClose = line.replace(new RegExp(`</${tagName}>\\s*$`, "i"), "");
      if (beforeClose.trim()) collected.push(beforeClose);
      break;
    }
    collected.push(line);
  }
  return { inner: collected.join("\n"), endIndex: index };
}

function parseHtmlListItems(inner: string): string[] {
  const items: string[] = [];
  const liPattern = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  for (const match of inner.matchAll(liPattern)) {
    const item = match[1]
      .replace(/<\/?p\b[^>]*>/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (item) items.push(item);
  }
  return items;
}

function parseHtmlTable(inner: string): { headers: string[]; rows: string[][] } | null {
  const headers: string[] = [];
  const rows: string[][] = [];
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellPattern = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const rowMatch of inner.matchAll(rowPattern)) {
    const rowHtml = rowMatch[1];
    const cells: { tag: string; text: string }[] = [];
    for (const cellMatch of rowHtml.matchAll(cellPattern)) {
      const text = cellMatch[2]
        .replace(/<\/?p\b[^>]*>/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      cells.push({ tag: cellMatch[1].toLowerCase(), text });
    }
    if (!cells.length) continue;
    if (!headers.length && cells.every((c) => c.tag === "th")) {
      headers.push(...cells.map((c) => c.text));
    } else {
      rows.push(cells.map((c) => c.text));
    }
  }
  if (!headers.length && !rows.length) return null;
  return { headers, rows };
}

/** Cells of a `| a | b |` row. As on the forges, only `\|` keeps a pipe inside a cell, even in code. */
function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/** The header cells when `line` and the `|---|---|` row under it start a table. Column alignment is not kept. */
function tableHeaders(line: string, next: string | undefined): string[] | null {
  if (!line.includes("|") || !next?.includes("|")) return null;
  const headers = splitTableRow(line);
  const dashes = splitTableRow(next);
  return dashes.length === headers.length && dashes.every((cell) => /^:?-+:?$/.test(cell))
    ? headers
    : null;
}

function parseMarkdownInternal(
  source: string,
  options: ParseMarkdownOptions,
  depth: number,
): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = (depth === 0 ? stripCommentsOutsideFences(source) : source).split("\n");
  let paragraph: string[] = [];
  let blockquote: string[] = [];
  let list: { ordered: boolean; items: string[]; checks: (boolean | null)[] } | null = null;

  const flushParagraph = () => {
    if (paragraph.length) {
      if (options.breaks && paragraph.length > 1) {
        blocks.push({ kind: "paragraph", text: paragraph.join(" ").trim(), lines: [...paragraph] });
      } else {
        blocks.push({ kind: "paragraph", text: paragraph.join(" ").trim() });
      }
    }
    paragraph = [];
  };
  const flushQuote = () => {
    if (blockquote.length) blocks.push({ kind: "blockquote", text: blockquote.join(" ").trim() });
    blockquote = [];
  };
  const flushList = () => {
    if (list) {
      const hasChecks = list.checks.some((value) => value !== null);
      blocks.push(
        hasChecks
          ? { kind: "list", ordered: list.ordered, items: list.items, checks: list.checks }
          : { kind: "list", ordered: list.ordered, items: list.items },
      );
    }
    list = null;
  };
  const flushAll = () => {
    flushParagraph();
    flushQuote();
    flushList();
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fenceMatch = fence.exec(line);
    if (fenceMatch) {
      flushAll();
      const language = fenceMatch[1]?.trim() || undefined;
      const code: string[] = [];
      for (index++; index < lines.length && !fence.test(lines[index]); index++)
        code.push(lines[index]);
      blocks.push(
        language
          ? { kind: "code", text: code.join("\n"), language }
          : { kind: "code", text: code.join("\n") },
      );
      continue;
    }
    if (!line.trim()) {
      flushAll();
      continue;
    }

    // Safe block-level HTML elements commonly emitted by Dependabot, Renovate, GitHub, and GitLab.
    if (depth < 6) {
      const detailsMatch = htmlDetailsOpen.exec(line);
      if (detailsMatch) {
        flushAll();
        const isOpen = /\bopen\b/i.test(detailsMatch[1] ?? "");
        const collected = collectBalancedHtmlBlock(lines, index, "details", detailsMatch[2] ?? "");
        index = collected.endIndex;
        let inner = collected.inner.replace(htmlDetailsClose, "");
        let summary = "Details";
        const sumMatch = htmlSummaryTag.exec(inner);
        if (sumMatch) {
          summary = sumMatch[1].replace(/\s+/g, " ").trim() || "Details";
          inner = inner.slice(0, sumMatch.index) + inner.slice(sumMatch.index + sumMatch[0].length);
        }
        const childBlocks = parseMarkdownInternal(inner, options, depth + 1);
        blocks.push({
          kind: "details",
          summary,
          ...(isOpen ? { open: true } : {}),
          blocks: childBlocks,
        });
        continue;
      }

      const bqHtmlMatch = htmlBlockquoteOpen.exec(line);
      if (bqHtmlMatch) {
        flushAll();
        const collected = collectBalancedHtmlBlock(
          lines,
          index,
          "blockquote",
          bqHtmlMatch[1] ?? "",
        );
        index = collected.endIndex;
        const inner = collected.inner.replace(htmlBlockquoteClose, "");
        const childBlocks = parseMarkdownInternal(inner, options, depth + 1);
        const flatText = childBlocks
          .map((b) => ("text" in b ? b.text : ""))
          .filter(Boolean)
          .join(" ")
          .trim();
        blocks.push({ kind: "blockquote", text: flatText, blocks: childBlocks });
        continue;
      }

      const listHtmlMatch = htmlListOpen.exec(line);
      if (listHtmlMatch) {
        flushAll();
        const tagName = listHtmlMatch[1].toLowerCase();
        const collected = collectBalancedHtmlBlock(lines, index, tagName, listHtmlMatch[2] ?? "");
        index = collected.endIndex;
        const items = parseHtmlListItems(collected.inner);
        if (items.length) {
          blocks.push({ kind: "list", ordered: tagName === "ol", items });
        }
        continue;
      }

      const preHtmlMatch = htmlPreOpen.exec(line);
      if (preHtmlMatch) {
        flushAll();
        const collected = collectBalancedHtmlBlock(lines, index, "pre", preHtmlMatch[1] ?? "");
        index = collected.endIndex;
        let codeText = collected.inner;
        const codeWrap = /^\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*$/i.exec(codeText);
        if (codeWrap) codeText = codeWrap[1];
        blocks.push({ kind: "code", text: decodeHtmlEntities(codeText).replace(/^\n+|\n+$/g, "") });
        continue;
      }

      const tableHtmlMatch = htmlTableOpen.exec(line);
      if (tableHtmlMatch) {
        flushAll();
        const collected = collectBalancedHtmlBlock(lines, index, "table", tableHtmlMatch[1] ?? "");
        index = collected.endIndex;
        const parsedTable = parseHtmlTable(collected.inner);
        if (parsedTable) {
          blocks.push({ kind: "table", headers: parsedTable.headers, rows: parsedTable.rows });
        }
        continue;
      }

      const headingHtmlMatch = htmlHeadingLine.exec(line);
      if (headingHtmlMatch) {
        flushAll();
        blocks.push({
          kind: "heading",
          level: Number(headingHtmlMatch[1]),
          text: headingHtmlMatch[2].trim(),
        });
        continue;
      }

      const paragraphHtmlMatch = htmlParagraphLine.exec(line);
      if (paragraphHtmlMatch) {
        flushAll();
        const inner = paragraphHtmlMatch[1].trim();
        if (inner) blocks.push({ kind: "paragraph", text: inner });
        continue;
      }

      if (htmlHrLine.test(line)) {
        flushAll();
        blocks.push({ kind: "hr" });
        continue;
      }
    }

    if (rule.test(line)) {
      flushAll();
      blocks.push({ kind: "hr" });
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      flushAll();
      blocks.push({ kind: "heading", level: title[1].length, text: title[2].trim() });
      continue;
    }
    const quoted = quote.exec(line);
    if (quoted) {
      flushParagraph();
      flushList();
      if (quoted[1].trim()) blockquote.push(quoted[1].trim());
      continue;
    }
    const bulletItem = bullet.exec(line);
    const numberedItem = bulletItem ? null : numbered.exec(line);
    const item = bulletItem ?? numberedItem;
    if (item) {
      flushParagraph();
      flushQuote();
      const ordered = !bulletItem;
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [], checks: [] };
      const rawItem = item[1].trim();
      const task = !ordered ? taskPrefix.exec(rawItem) : null;
      if (task) {
        list.items.push(task[2].trim());
        list.checks.push(task[1].toLowerCase() === "x");
      } else {
        list.items.push(rawItem);
        list.checks.push(null);
      }
      continue;
    }
    const headers = tableHeaders(line, lines[index + 1]);
    if (headers) {
      flushAll();
      const rows: string[][] = [];
      index++;
      while (lines[index + 1]?.includes("|")) {
        const next = lines[index + 1];
        if (tableRowInterrupts.some((start) => start.test(next))) break;
        index++;
        const cells = splitTableRow(next);
        rows.push(headers.map((_, column) => cells[column] ?? ""));
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }
    // A plain line after a list item continues that item, as Markdown does.
    if (list) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    flushQuote();
    paragraph.push(line.trim());
  }
  flushAll();
  return blocks;
}

export function parseMarkdown(source: string, options: ParseMarkdownOptions = {}): MarkdownBlock[] {
  return parseMarkdownInternal(source, options, 0);
}

export type InlineToken = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  href?: string;
  imageSrc?: string;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
};

export type ParseInlineOptions = {
  imageBaseUrl?: string;
  forgeProvider?: "github" | "gitlab" | "forgejo" | "bitbucket";
  forgeInstance?: string;
};

export function safeMarkdownHref(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function decodeHtmlAttr(raw: string): string {
  return decodeHtmlEntities(raw);
}

function parsePositiveDimension(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/px$/i, "");
  if (!/^\d{1,5}$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseHtmlAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /\b([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`\/]+))/g;
  for (const match of tag.matchAll(attrPattern)) {
    const name = match[1].toLowerCase();
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtmlAttr(rawValue);
  }
  return attrs;
}

export function resolveMarkdownImageUrl(raw: string, options?: ParseInlineOptions): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("//")) {
    return safeMarkdownHref(`https:${trimmed}`);
  }
  const direct = safeMarkdownHref(trimmed);
  if (direct) return direct;

  // Reject explicit non-HTTP schemes such as javascript:, data:, file:, etc.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return null;

  const base = options?.imageBaseUrl?.trim();
  const instance = options?.forgeInstance?.trim();

  if (options?.forgeProvider === "gitlab" && trimmed.startsWith("/uploads/") && base) {
    try {
      const parsedBase = new URL(base);
      const marker = parsedBase.pathname.indexOf("/-/");
      const projectPath =
        marker >= 0
          ? parsedBase.pathname.slice(0, marker)
          : parsedBase.pathname.replace(/\/+$/, "");
      return safeMarkdownHref(`${parsedBase.origin}${projectPath}${trimmed}`);
    } catch {
      return null;
    }
  }

  if (options?.forgeProvider === "forgejo" && instance) {
    try {
      const parsedInstance = new URL(instance.endsWith("/") ? instance : `${instance}/`);
      const instancePath = parsedInstance.pathname.replace(/\/+$/, "");
      if (trimmed.startsWith("/")) {
        if (instancePath && (trimmed === instancePath || trimmed.startsWith(`${instancePath}/`))) {
          return safeMarkdownHref(new URL(trimmed, parsedInstance.origin).href);
        }
        return safeMarkdownHref(new URL(trimmed.replace(/^\/+/, ""), parsedInstance).href);
      }
      return safeMarkdownHref(new URL(trimmed, base || parsedInstance).href);
    } catch {
      return null;
    }
  }

  if (base) {
    try {
      return safeMarkdownHref(new URL(trimmed, base).href);
    } catch {
      return null;
    }
  }

  return null;
}

function buildHtmlImageToken(
  imgTag: string,
  options?: ParseInlineOptions,
  linkHref?: string | null,
): InlineToken | null {
  const attrs = parseHtmlAttributes(imgTag);
  const rawSrc = attrs.src;
  if (!rawSrc) return null;
  const alt = (attrs.alt ?? "").trim();
  const imageSrc = resolveMarkdownImageUrl(rawSrc, options);
  const width = parsePositiveDimension(attrs.width);
  const height = parsePositiveDimension(attrs.height);
  if (imageSrc) {
    return {
      text: alt || "image",
      imageSrc,
      imageAlt: alt,
      ...(width ? { imageWidth: width } : {}),
      ...(height ? { imageHeight: height } : {}),
      ...(linkHref ? { href: linkHref } : {}),
    };
  }
  if (linkHref) return { text: alt || "image", href: linkHref };
  return alt ? { text: alt } : null;
}

// Backslash escapes, as in CommonMark: `\(` is a plain parenthesis. Bitbucket's editor writes many of them.
function unescapeMarkdown(raw: string): string {
  return raw.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

function applyTokenDecorator(tokens: InlineToken[], patch: Partial<InlineToken>): InlineToken[] {
  return tokens.map((token) => ({ ...token, ...patch }));
}

function parseInlineInternal(
  text: string,
  options: ParseInlineOptions | undefined,
  depth: number,
): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern =
    /(`[^`]+`)|(\[!\[([^\]\n]*)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\))|(<a\b[^>]*>\s*<img\b[^>]*>\s*<\/a>)|(<img\b[^>]*>)|(<a\b[^>]*>[\s\S]*?<\/a>)|(<code\b[^>]*>[^<\n]*<\/code>)|(<(?:strong|b)\b[^>]*>[\s\S]*?<\/(?:strong|b)>)|(<(?:em|i)\b[^>]*>[\s\S]*?<\/(?:em|i)>)|(<(?:del|s)\b[^>]*>[\s\S]*?<\/(?:del|s)>)|(!?\[([^\]\n]*)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\))|(https?:\/\/[^\s<>()"']+)|(\*\*[^*\n]+\*\*)|((?<![A-Za-z0-9_])__[^_\n]+__(?![A-Za-z0-9_]))|(~~[^~\n]+~~)|(\*[^*\n]+\*)|((?<![A-Za-z0-9_])_[^_\n]+_(?![A-Za-z0-9_]))|(\\[!-/:-@[-`{-~])/gi;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) tokens.push({ text: text.slice(last, start) });
    const value = match[0];
    if (match[1]) {
      tokens.push({ text: value.slice(1, -1), code: true });
    } else if (match[2]) {
      // Linked Markdown image: [![alt](img)](href)
      const alt = match[3].trim();
      const imageSrc = resolveMarkdownImageUrl(match[4], options);
      const href = safeMarkdownHref(match[5]);
      if (imageSrc) {
        tokens.push({
          text: alt || "image",
          imageSrc,
          imageAlt: alt,
          ...(href ? { href } : {}),
        });
      } else if (href) {
        tokens.push({ text: alt || match[5], href });
      } else {
        tokens.push({ text: alt || "image" });
      }
    } else if (match[6]) {
      // Linked HTML image: <a href="..."><img ...></a>
      const openTagEnd = value.indexOf(">");
      const openTag = openTagEnd >= 0 ? value.slice(0, openTagEnd + 1) : "";
      const aAttrs = parseHtmlAttributes(openTag);
      const linkHref = aAttrs.href ? safeMarkdownHref(aAttrs.href) : null;
      const imgMatch = /<img\b[^>]*>/i.exec(value);
      const token = imgMatch ? buildHtmlImageToken(imgMatch[0], options, linkHref) : null;
      if (token) tokens.push(token);
    } else if (match[7]) {
      // Standalone HTML image: <img ... />
      const token = buildHtmlImageToken(value, options, null);
      if (token) tokens.push(token);
    } else if (match[8]) {
      // Safe HTML anchor: <a href="...">inner</a> (supports nested <code>, <strong>, <em>)
      const openEnd = value.indexOf(">");
      const openTag = openEnd >= 0 ? value.slice(0, openEnd + 1) : "";
      const inner = value.slice(openEnd + 1, value.length - 4);
      const aAttrs = parseHtmlAttributes(openTag);
      const href = aAttrs.href ? safeMarkdownHref(aAttrs.href) : null;
      const children =
        depth < 4
          ? parseInlineInternal(inner, options, depth + 1)
          : [{ text: decodeHtmlEntities(inner) }];
      const normalized = children.length ? children : [{ text: aAttrs.href ?? "" }];
      if (href) {
        tokens.push(...applyTokenDecorator(normalized, { href }));
      } else {
        tokens.push(...normalized);
      }
    } else if (match[9]) {
      // Safe HTML inline code: <code>...</code>
      const openEnd = value.indexOf(">");
      const inner = value.slice(openEnd + 1, value.length - 7);
      tokens.push({ text: decodeHtmlEntities(inner), code: true });
    } else if (match[10]) {
      // Safe HTML bold: <strong>...</strong> or <b>...</b>
      const openEnd = value.indexOf(">");
      const closeStart = value.lastIndexOf("</");
      const inner = value.slice(openEnd + 1, closeStart);
      const children =
        depth < 4
          ? parseInlineInternal(inner, options, depth + 1)
          : [{ text: decodeHtmlEntities(inner) }];
      tokens.push(...applyTokenDecorator(children, { bold: true }));
    } else if (match[11]) {
      // Safe HTML italic: <em>...</em> or <i>...</i>
      const openEnd = value.indexOf(">");
      const closeStart = value.lastIndexOf("</");
      const inner = value.slice(openEnd + 1, closeStart);
      const children =
        depth < 4
          ? parseInlineInternal(inner, options, depth + 1)
          : [{ text: decodeHtmlEntities(inner) }];
      tokens.push(...applyTokenDecorator(children, { italic: true }));
    } else if (match[12]) {
      // Safe HTML strikethrough: <del>...</del> or <s>...</s>
      const openEnd = value.indexOf(">");
      const closeStart = value.lastIndexOf("</");
      const inner = value.slice(openEnd + 1, closeStart);
      const children =
        depth < 4
          ? parseInlineInternal(inner, options, depth + 1)
          : [{ text: decodeHtmlEntities(inner) }];
      tokens.push(...applyTokenDecorator(children, { strike: true }));
    } else if (match[13]) {
      const isImage = value.startsWith("!");
      const altOrLabel = unescapeMarkdown(match[14].trim());
      const target = unescapeMarkdown(match[15]);
      if (isImage) {
        const imageSrc = resolveMarkdownImageUrl(target, options);
        if (imageSrc) {
          tokens.push({
            text: altOrLabel || "image",
            imageSrc,
            imageAlt: altOrLabel,
          });
        } else {
          tokens.push({ text: altOrLabel || "image" });
        }
      } else {
        const label = altOrLabel || target;
        const href = safeMarkdownHref(target);
        if (href) tokens.push({ text: label, href });
        else tokens.push({ text: label });
      }
    } else if (match[16]) {
      // Strip trailing punctuation commonly attached to bare URLs in prose.
      const url = unescapeMarkdown(value);
      const trimmed = url.replace(/[.,;:!?]+$/, "");
      const trailing = url.slice(trimmed.length);
      const href = safeMarkdownHref(trimmed);
      if (href) tokens.push({ text: trimmed, href });
      else tokens.push({ text: trimmed });
      if (trailing) tokens.push({ text: trailing });
    } else if (match[17] || match[18]) {
      tokens.push({ text: unescapeMarkdown(value.slice(2, -2)), bold: true });
    } else if (match[19]) {
      tokens.push({ text: unescapeMarkdown(value.slice(2, -2)), strike: true });
    } else if (match[22]) {
      tokens.push({ text: value.slice(1) });
    } else {
      tokens.push({ text: unescapeMarkdown(value.slice(1, -1)), italic: true });
    }
    last = start + value.length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last) });
  return tokens;
}

// Splits one line into plain, inline code, images, links, bold, strikethrough and italic runs.
// Uses linear-time patterns and safe allowlisted inline HTML (<a>, <code>, <strong>, <em>, <del>, <img>).
export function parseInline(text: string, options?: ParseInlineOptions): InlineToken[] {
  return parseInlineInternal(text, options, 0);
}
