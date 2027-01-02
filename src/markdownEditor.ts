export type TextEditResult = {
  value: string;
  selectionStart: number;
  selectionEnd: number;
};

/** Wraps (or unwraps) the selected range with symmetric or asymmetric Markdown markers. */
export function applyWrap(
  value: string,
  start: number,
  end: number,
  before: string,
  after: string = before,
  placeholder = "",
): TextEditResult {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  const selected = value.slice(from, to);

  // Toggle off if the selection is already immediately surrounded by before/after.
  if (
    before &&
    after &&
    from >= before.length &&
    value.slice(from - before.length, from) === before &&
    value.slice(to, to + after.length) === after
  ) {
    const next = value.slice(0, from - before.length) + selected + value.slice(to + after.length);
    return {
      value: next,
      selectionStart: from - before.length,
      selectionEnd: to - before.length,
    };
  }

  const content = selected || placeholder;
  const next = value.slice(0, from) + before + content + after + value.slice(to);
  return {
    value: next,
    selectionStart: from + before.length,
    selectionEnd: from + before.length + content.length,
  };
}

/** Formats inline code for single-line selections and a fenced block for multi-line selections. */
export function applyCode(value: string, start: number, end: number): TextEditResult {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  const selected = value.slice(from, to);
  if (selected.includes("\n")) {
    const needsLead = from > 0 && value[from - 1] !== "\n" ? "\n" : "";
    const needsTrail = to < value.length && value[to] !== "\n" ? "\n" : "";
    const before = `${needsLead}\`\`\`\n`;
    const after = `\n\`\`\`${needsTrail}`;
    const next = value.slice(0, from) + before + selected + after + value.slice(to);
    return {
      value: next,
      selectionStart: from + before.length,
      selectionEnd: from + before.length + selected.length,
    };
  }
  return applyWrap(value, from, to, "`", "`", "code");
}

/** Inserts a Markdown link, selecting the URL (or label when empty) so the user can type or paste right away. */
export function applyLink(value: string, start: number, end: number): TextEditResult {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  const selected = value.slice(from, to);
  if (/^https?:\/\/\S+$/i.test(selected)) {
    const label = "link text";
    const next = `${value.slice(0, from)}[${label}](${selected})${value.slice(to)}`;
    return {
      value: next,
      selectionStart: from + 1,
      selectionEnd: from + 1 + label.length,
    };
  }
  const label = selected || "text";
  const url = "https://";
  const next = `${value.slice(0, from)}[${label}](${url})${value.slice(to)}`;
  const urlStart = from + 1 + label.length + 2;
  return {
    value: next,
    selectionStart: urlStart,
    selectionEnd: urlStart + url.length,
  };
}

/** Toggles a line prefix (heading, quote, bullet, task, or ordered list) across every line in the selection. */
export function applyLinePrefix(
  value: string,
  start: number,
  end: number,
  kind: "heading" | "quote" | "bullet" | "numbered" | "task",
): TextEditResult {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  const lineStart = value.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const lineEndIdx = value.indexOf("\n", to);
  const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;

  const block = value.slice(lineStart, lineEnd);
  const lines = block.split("\n");

  const prefixMap: Record<typeof kind, { prefix: string; strip: RegExp }> = {
    heading: { prefix: "### ", strip: /^#{1,6}\s+/ },
    quote: { prefix: "> ", strip: /^>\s?/ },
    bullet: { prefix: "- ", strip: /^[-*+]\s+/ },
    numbered: { prefix: "1. ", strip: /^\d+[.)]\s+/ },
    task: { prefix: "- [ ] ", strip: /^[-*+]\s+\[[ xX]\]\s+/ },
  };
  const { prefix, strip } = prefixMap[kind];
  const nonEmpty = lines.filter((line) => line.trim().length > 0);
  const allHave = nonEmpty.length > 0 && nonEmpty.every((line) => strip.test(line));

  let seq = 1;
  const nextLines = lines.map((line) => {
    if (allHave) return line.replace(strip, "");
    if (!line.trim() && lines.length > 1) return line;
    const cleaned = line.replace(strip, "");
    const nextPrefix = kind === "numbered" ? `${seq++}. ` : prefix;
    return `${nextPrefix}${cleaned}`;
  });

  const replacement = nextLines.join("\n");
  const next = value.slice(0, lineStart) + replacement + value.slice(lineEnd);
  if (from === to) {
    const cursor = lineStart + replacement.length;
    return { value: next, selectionStart: cursor, selectionEnd: cursor };
  }
  return {
    value: next,
    selectionStart: lineStart,
    selectionEnd: lineStart + replacement.length,
  };
}

/** Inserts text at the current selection (adding surrounding whitespace/newlines when requested). */
export function insertSnippet(
  value: string,
  start: number,
  end: number,
  snippet: string,
  options: { block?: boolean } = {},
): TextEditResult {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  let lead = "";
  let trail = "";
  if (options.block) {
    if (from > 0 && value[from - 1] !== "\n") lead = "\n";
    if (to < value.length && value[to] !== "\n") trail = "\n";
  }
  const inserted = `${lead}${snippet}${trail}`;
  const next = value.slice(0, from) + inserted + value.slice(to);
  const cursor = from + inserted.length;
  return { value: next, selectionStart: cursor, selectionEnd: cursor };
}
