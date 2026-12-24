// A lightweight, safe Markdown parser for AI replies and forge issues/comments.
// Output is structured blocks/tokens rendered via React elements — never raw HTML.
export type MarkdownBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string; lines?: string[] }
  | { kind: "list"; ordered: boolean; items: string[]; checks?: (boolean | null)[] }
  | { kind: "blockquote"; text: string }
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

function stripCommentsOutsideFences(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inFence = false;
  let buffer: string[] = [];

  const flushProse = () => {
    if (!buffer.length) return;
    // Strip HTML comments and convert <br> outside inline backtick spans so `<br>` stays literal.
    const cleaned = buffer
      .join("\n")
      .split(/(`[^`\n]+`)/g)
      .map((part, i) => (i % 2 === 1 ? part : part.replace(htmlComment, "").replace(brTag, "\n")))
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

export function parseMarkdown(source: string, options: ParseMarkdownOptions = {}): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = stripCommentsOutsideFences(source).split("\n");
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
      for (index++; index < lines.length && !fence.test(lines[index]); index++) code.push(lines[index]);
      blocks.push(language ? { kind: "code", text: code.join("\n"), language } : { kind: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flushAll();
      continue;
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

export type InlineToken = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  href?: string;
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

// Splits one line into plain, inline code, images/links, bold, strikethrough and italic runs.
// Uses linear-time patterns (no nested quantifiers) and avoids matching underscores inside identifiers.
export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`]+`)|(!?\[([^\]\n]*)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)\))|(https?:\/\/[^\s<>()]+)|(\*\*[^*\n]+\*\*)|((?<![A-Za-z0-9_])__[^_\n]+__(?![A-Za-z0-9_]))|(~~[^~\n]+~~)|(\*[^*\n]+\*)|((?<![A-Za-z0-9_])_[^_\n]+_(?![A-Za-z0-9_]))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) tokens.push({ text: text.slice(last, start) });
    const value = match[0];
    if (match[1]) {
      tokens.push({ text: value.slice(1, -1), code: true });
    } else if (match[2]) {
      const isImage = value.startsWith("!");
      const label = match[3].trim() || (isImage ? "image" : match[4]);
      const href = safeMarkdownHref(match[4]);
      if (href) tokens.push({ text: isImage ? `[${label}]` : label, href });
      else tokens.push({ text: label });
    } else if (match[5]) {
      // Strip trailing punctuation commonly attached to bare URLs in prose.
      const trimmed = value.replace(/[.,;:!?]+$/, "");
      const trailing = value.slice(trimmed.length);
      const href = safeMarkdownHref(trimmed);
      if (href) tokens.push({ text: trimmed, href });
      else tokens.push({ text: trimmed });
      if (trailing) tokens.push({ text: trailing });
    } else if (match[6] || match[7]) {
      tokens.push({ text: value.slice(2, -2), bold: true });
    } else if (match[8]) {
      tokens.push({ text: value.slice(2, -2), strike: true });
    } else {
      tokens.push({ text: value.slice(1, -1), italic: true });
    }
    last = start + value.length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last) });
  return tokens;
}
