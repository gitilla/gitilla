// A small Markdown reader for AI replies: headings, bullet and numbered lists, bold,
// italic and inline code. Everything is escaped first, so a reply can never inject HTML.
export type MarkdownBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; text: string };

const heading = /^(#{1,6})\s+(.*)$/;
const bullet = /^\s*[-*+]\s+(.*)$/;
const numbered = /^\s*\d+[.)]\s+(.*)$/;
const fence = /^\s*```/;

export function parseMarkdown(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join(" ").trim() });
    paragraph = [];
  };
  const flushList = () => {
    if (list) blocks.push({ kind: "list", ordered: list.ordered, items: list.items });
    list = null;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (fence.test(line)) {
      flushParagraph(); flushList();
      const code: string[] = [];
      for (index++; index < lines.length && !fence.test(lines[index]); index++) code.push(lines[index]);
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    const title = heading.exec(line);
    if (title) {
      flushParagraph(); flushList();
      blocks.push({ kind: "heading", level: title[1].length, text: title[2].trim() });
      continue;
    }
    const item = bullet.exec(line) ?? numbered.exec(line);
    if (item) {
      flushParagraph();
      const ordered = !bullet.test(line);
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push(item[1].trim());
      continue;
    }
    // A plain line after a list item continues that item, as Markdown does.
    if (list) { list.items[list.items.length - 1] += ` ${line.trim()}`; continue; }
    paragraph.push(line.trim());
  }
  flushParagraph(); flushList();
  return blocks;
}

export type InlineToken = { text: string; bold?: boolean; italic?: boolean; code?: boolean };

// Splits one line into plain, bold, italic and code runs. Code wins over emphasis, so
// `**` inside backticks stays literal.
export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*]+\*)|(_[^_]+_)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) tokens.push({ text: text.slice(last, start) });
    const value = match[0];
    if (value.startsWith("`")) tokens.push({ text: value.slice(1, -1), code: true });
    else if (value.startsWith("**") || value.startsWith("__")) tokens.push({ text: value.slice(2, -2), bold: true });
    else tokens.push({ text: value.slice(1, -1), italic: true });
    last = start + value.length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last) });
  return tokens;
}
