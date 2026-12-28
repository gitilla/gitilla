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
const pictureWrapperTag = /<\/?picture\b[^>]*>|<source\b[^>]*>/gi;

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
          : part
              .replace(htmlComment, "")
              .replace(pictureWrapperTag, "")
              .replace(brTag, "\n"),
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
  imageSrc?: string;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
};

export type ParseInlineOptions = {
  imageBaseUrl?: string;
  forgeProvider?: "github" | "gitlab" | "forgejo";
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
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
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
      const projectPath = marker >= 0 ? parsedBase.pathname.slice(0, marker) : parsedBase.pathname.replace(/\/+$/, "");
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

// Splits one line into plain, inline code, images, links, bold, strikethrough and italic runs.
// Uses linear-time patterns (no nested quantifiers) and avoids matching underscores inside identifiers.
export function parseInline(text: string, options?: ParseInlineOptions): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern =
    /(`[^`]+`)|(\[!\[([^\]\n]*)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\))|(<a\b[^>]*>\s*<img\b[^>]*>\s*<\/a>)|(<img\b[^>]*>)|(!?\[([^\]\n]*)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\))|(https?:\/\/[^\s<>()"']+)|(\*\*[^*\n]+\*\*)|((?<![A-Za-z0-9_])__[^_\n]+__(?![A-Za-z0-9_]))|(~~[^~\n]+~~)|(\*[^*\n]+\*)|((?<![A-Za-z0-9_])_[^_\n]+_(?![A-Za-z0-9_]))/gi;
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
      const isImage = value.startsWith("!");
      const altOrLabel = match[9].trim();
      if (isImage) {
        const imageSrc = resolveMarkdownImageUrl(match[10], options);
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
        const label = altOrLabel || match[10];
        const href = safeMarkdownHref(match[10]);
        if (href) tokens.push({ text: label, href });
        else tokens.push({ text: label });
      }
    } else if (match[11]) {
      // Strip trailing punctuation commonly attached to bare URLs in prose.
      const trimmed = value.replace(/[.,;:!?]+$/, "");
      const trailing = value.slice(trimmed.length);
      const href = safeMarkdownHref(trimmed);
      if (href) tokens.push({ text: trimmed, href });
      else tokens.push({ text: trimmed });
      if (trailing) tokens.push({ text: trailing });
    } else if (match[12] || match[13]) {
      tokens.push({ text: value.slice(2, -2), bold: true });
    } else if (match[14]) {
      tokens.push({ text: value.slice(2, -2), strike: true });
    } else {
      tokens.push({ text: value.slice(1, -1), italic: true });
    }
    last = start + value.length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last) });
  return tokens;
}
