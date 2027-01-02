export type ConflictVersion = { id: string; mode: string; text: string };
export type ConflictFile = {
  path: string;
  head: string | null;
  branch?: string | null;
  entries: string;
  ours: ConflictVersion | null;
  theirs: ConflictVersion | null;
  worktree: string | null;
  fileMode: string;
  markerSize: number;
  large: boolean;
};
export type ConflictPart =
  | { kind: "context"; text: string }
  | { kind: "conflict"; raw: string; ours: string[]; theirs: string[] };
export type LineChoice = { ours: number[]; theirs: number[]; theirsFirst?: boolean };
export type LineChoices = Record<number, LineChoice>;
// Generated lockfiles are resolved by taking one side whole and letting the package manager rebuild them.
const lockfiles: Record<string, string> = {
  "pnpm-lock.yaml": "pnpm install",
  "package-lock.json": "npm install",
  "npm-shrinkwrap.json": "npm install",
  "yarn.lock": "yarn install",
  "bun.lock": "bun install",
  "bun.lockb": "bun install",
  "Cargo.lock": "cargo check",
  "Gemfile.lock": "bundle install",
  "composer.lock": "composer update --lock",
  "poetry.lock": "poetry lock",
  "uv.lock": "uv lock",
  "Pipfile.lock": "pipenv lock",
  "go.sum": "go mod tidy",
  "flake.lock": "nix flake lock",
};
export const lockfileCommand = (path: string): string | null =>
  lockfiles[path.split("/").pop() ?? ""] ?? null;
export const textLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
function marker(line: string, char: string, size: number, label = true) {
  const value = line.replace(/\r?\n$/, ""),
    prefix = char.repeat(size);
  return value === prefix || (label && value.startsWith(prefix + " "));
}

function splitSharedLines(
  raw: string,
  ours: string[],
  theirs: string[],
  open: string,
  separator: string,
  close: string,
): ConflictPart[] {
  const locations = (lines: string[]) => {
    const result = new Map<string, number>();
    lines.forEach((line, i) => result.set(line, result.has(line) ? -1 : i));
    return result;
  };
  const left = locations(ours),
    right = locations(theirs);
  const anchors = ours.flatMap((line, a) =>
    left.get(line) === a && right.has(line) && right.get(line)! >= 0
      ? [{ a, b: right.get(line)!, line }]
      : [],
  );
  if (!anchors.length || anchors.some((anchor, i) => i > 0 && anchors[i - 1].b >= anchor.b))
    return [{ kind: "conflict", raw, ours, theirs }];
  const parts: ConflictPart[] = [];
  let a = 0,
    b = 0;
  const append = (endA: number, endB: number) => {
    const current = ours.slice(a, endA),
      incoming = theirs.slice(b, endB);
    if (current.length || incoming.length)
      parts.push({
        kind: "conflict",
        raw: open + current.join("") + separator + incoming.join("") + close,
        ours: current,
        theirs: incoming,
      });
  };
  for (const anchor of anchors) {
    append(anchor.a, anchor.b);
    parts.push({ kind: "context", text: anchor.line });
    a = anchor.a + 1;
    b = anchor.b + 1;
  }
  append(ours.length, theirs.length);
  return parts;
}

// Keep every context byte; ambiguous or edited marker structures stay in the manual editor.
export function conflictParts(text: string, size = 7): ConflictPart[] | null {
  const lines = textLines(text),
    parts: ConflictPart[] = [];
  let context = "";
  for (let i = 0; i < lines.length; i++) {
    if (!marker(lines[i], "<", size)) {
      context += lines[i];
      continue;
    }
    if (context) {
      parts.push({ kind: "context", text: context });
      context = "";
    }
    const start = i,
      ours: string[] = [],
      theirs: string[] = [];
    let base = false;
    for (i++; i < lines.length && !marker(lines[i], "=", size, false); i++) {
      if (marker(lines[i], "<", size) || marker(lines[i], ">", size)) return null;
      if (marker(lines[i], "|", size)) {
        base = true;
        continue;
      }
      if (!base) ours.push(lines[i]);
    }
    if (i === lines.length) return null;
    const separator = lines[i];
    for (i++; i < lines.length && !marker(lines[i], ">", size); i++) {
      if (marker(lines[i], "<", size) || marker(lines[i], "=", size, false)) return null;
      theirs.push(lines[i]);
    }
    if (i === lines.length) return null;
    parts.push(
      ...splitSharedLines(
        lines.slice(start, i + 1).join(""),
        ours,
        theirs,
        lines[start],
        separator,
        lines[i],
      ),
    );
  }
  if (context) parts.push({ kind: "context", text: context });
  return parts;
}

export type OutputLine = {
  text: string;
  source: "context" | "ours" | "theirs" | "conflict";
  part: number;
};
// Result lines tagged with where they came from, so the output pane can tint them like the side panes.
export function composeConflictLines(parts: ConflictPart[], choices: LineChoices): OutputLine[] {
  return parts.flatMap((part, index): OutputLine[] => {
    if (part.kind === "context")
      return textLines(part.text).map((text) => ({ text, source: "context", part: index }));
    const choice = choices[index];
    if (!choice)
      return textLines(part.raw).map((text) => ({ text, source: "conflict", part: index }));
    const picked = (side: "ours" | "theirs") =>
      part[side]
        .filter((_, i) => choice[side].includes(i))
        .map((text) => ({ text, source: side, part: index }));
    return choice.theirsFirst
      ? [...picked("theirs"), ...picked("ours")]
      : [...picked("ours"), ...picked("theirs")];
  });
}

export function composeConflict(parts: ConflictPart[], choices: LineChoices): string {
  return composeConflictLines(parts, choices)
    .map((line) => line.text)
    .join("");
}

// Names Git wrote after the markers (`<<<<<<< HEAD`, `>>>>>>> feature`), shown in the pane headers.
// Git labels the checked-out side "HEAD"; the branch name says the same thing in the user's words.
export function conflictLabels(
  parts: ConflictPart[],
  size = 7,
  branch?: string | null,
): { ours: string; theirs: string } {
  const part = parts.find((part) => part.kind === "conflict");
  if (!part || part.kind !== "conflict") return { ours: "", theirs: "" };
  const lines = textLines(part.raw),
    label = (line = "") => {
      const name = line
        .replace(/\r?\n$/, "")
        .slice(size + 1)
        .trim();
      return name === "HEAD" && branch ? branch : name;
    };
  return { ours: label(lines[0]), theirs: label(lines[lines.length - 1]) };
}

export function hasConflictMarkers(text: string, size: number): boolean {
  return textLines(text).some((line) => {
    const value = line.replace(/\r?\n$/, "");
    if (!"<>=|".includes(value[0] ?? " ")) return false;
    const count = [...value].findIndex((char) => char !== value[0]);
    const length = count < 0 ? value.length : count;
    return length >= size && (length === value.length || /\s/.test(value[length]));
  });
}

export function editedConflictText(value: string, original: string): string {
  return original.includes("\r\n") && !original.replace(/\r\n/g, "").includes("\n")
    ? value.replace(/\r?\n/g, "\r\n")
    : value;
}

// The edited middle of two similar lines (common prefix and suffix removed), for word-level highlighting.
export function changedSpan(
  a: string,
  b: string,
): { start: number; endA: number; endB: number } | null {
  a = a.replace(/\r?\n$/, "");
  b = b.replace(/\r?\n$/, "");
  if (a === b) return null;
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  // Lines sharing little are different lines, not an edit of one another: marking them would only add noise.
  return start + a.length - endA < Math.min(a.length, b.length) * 0.4
    ? null
    : { start, endA, endB };
}

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => entities[char]);

// Wraps text offsets [start, end) of escaped or highlighted HTML in <mark>, closing it around tags so nesting stays valid.
export function markHtml(html: string, start: number, end: number, className: string): string {
  if (start >= end) return html;
  const tag = `<mark class="${className}">`;
  let out = "",
    position = 0,
    open = false;
  for (let i = 0; i < html.length; ) {
    if (position === end && open) {
      out += "</mark>";
      open = false;
    }
    if (html[i] === "<") {
      const close = html.indexOf(">", i) + 1,
        element = html.slice(i, close);
      out += open ? `</mark>${element}${tag}` : element;
      i = close;
      continue;
    }
    if (position === start && !open) {
      out += tag;
      open = true;
    }
    const char = html[i] === "&" ? html.slice(i, html.indexOf(";", i) + 1) : html[i];
    out += char;
    i += char.length;
    position++;
  }
  return open ? out + "</mark>" : out;
}

/** 1-based conflict number of the next unresolved block after `currentBlock` (wrapping around), or null when all are resolved. */
export function nextUnresolvedBlock(
  blocks: readonly number[],
  choices: LineChoices,
  currentBlock: number,
  direction: 1 | -1 = 1,
): number | null {
  const total = blocks.length;
  if (!total) return null;
  const start = Math.max(0, Math.min(total - 1, currentBlock - 1));
  for (let offset = 1; offset <= total; offset++) {
    const idx = (start + direction * offset + total * 2) % total;
    if (!choices[blocks[idx]]) return idx + 1;
  }
  return null;
}
