export type FileDiff = { path: string; originalPath: string | null; status: string; group: string; binary: boolean; image: boolean; truncated: boolean; patch: string; conflict: boolean; message?: string | null };
export type DiffLine = { kind: "context" | "added" | "removed" | "note"; text: string; oldLine: number | null; newLine: number | null; noNewline?: boolean };
export type DiffHunk = { header: string; lines: DiffLine[] };
export type SplitRow = { left: DiffLine | null; right: DiffLine | null };

export function parsePatch(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let hunk: DiffHunk | null = null;
  let oldLine = 0, newLine = 0;
  const lines = patch.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  for (const raw of lines) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (match) {
      oldLine = Number(match[1]); newLine = Number(match[2]);
      hunk = { header: raw, lines: [] }; hunks.push(hunk);
    } else if (hunk) {
      const text = raw.slice(1);
      if (raw.startsWith("+")) hunk.lines.push({ kind: "added", text, oldLine: null, newLine: newLine++ });
      else if (raw.startsWith("-")) hunk.lines.push({ kind: "removed", text, oldLine: oldLine++, newLine: null });
      else if (raw.startsWith(" ")) hunk.lines.push({ kind: "context", text, oldLine: oldLine++, newLine: newLine++ });
      else if (raw.startsWith("\\")) hunk.lines.push({ kind: "note", text: raw, oldLine: null, newLine: null });
    }
  }
  return hunks;
}

/** Widest line in monospace columns, so split mode can give both halves the same width without measuring the DOM. */
export function lineColumns(text: string, tabWidth: number): number {
  let columns = 0;
  for (const char of text) {
    if (char === "\t") columns += tabWidth - (columns % tabWidth);
    else columns += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|[\u{1F300}-\u{1FAFF}]/u.test(char) ? 2 : 1;
  }
  return columns;
}

export function splitColumns(lines: DiffLine[], tabWidth: number): number {
  // The end-of-file note is short localized text; reserving room for it is cheaper than measuring it.
  return lines.reduce((widest, line) => Math.max(widest, lineColumns(line.text, tabWidth) + (line.noNewline ? 32 : 0)), 0);
}

export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let removed: DiffLine[] = [], added: DiffLine[] = [];
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, added.length); index++) rows.push({ left: removed[index] ?? null, right: added[index] ?? null });
    removed = []; added = [];
  };
  for (const line of lines) {
    if (line.kind === "removed") { if (added.length) flush(); removed.push(line); }
    else if (line.kind === "added") added.push(line);
    else if (line.kind === "note") {
      // The marker belongs to the previous line and takes no line number.
      if (added.length) added[added.length - 1] = { ...added[added.length - 1], noNewline: true };
      else if (removed.length) removed[removed.length - 1] = { ...removed[removed.length - 1], noNewline: true };
      else rows.push({ left: line, right: line });
    } else { flush(); rows.push({ left: line, right: line }); }
  }
  flush();
  return rows;
}

export type ExpandedHunk = DiffHunk & { before: DiffLine[]; after: DiffLine[] };
// Fills the unchanged lines around the hunks from the new side of the file, so the unified view shows the whole file.
// Returns null when the content does not match the patch (the file changed between the two reads).
export function expandHunks(hunks: DiffHunk[], content: string): ExpandedHunk[] | null {
  const fileLines = content.split("\n");
  if (fileLines[fileLines.length - 1] === "") fileLines.pop();
  const unchanged = (from: number, to: number, offset: number): DiffLine[] => fileLines.slice(from - 1, to - 1).map((text, index) => ({ kind: "context", text, oldLine: from + index + offset, newLine: from + index }));
  let nextLine = 1, offset = 0;
  const expanded: ExpandedHunk[] = [];
  for (const hunk of hunks) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header);
    if (!match) return null;
    const oldCount = match[2] === undefined ? 1 : Number(match[2]), newCount = match[4] === undefined ? 1 : Number(match[4]);
    // An empty side names the line before the hunk instead of its first line.
    const oldStart = Number(match[1]) + (oldCount ? 0 : 1), newStart = Number(match[3]) + (newCount ? 0 : 1);
    if (newStart < nextLine || newStart - 1 > fileLines.length) return null;
    if (hunk.lines.some((line) => line.kind === "added" && fileLines[line.newLine! - 1] !== line.text)) return null;
    expanded.push({ ...hunk, before: unchanged(nextLine, newStart, oldStart - newStart), after: [] });
    nextLine = newStart + newCount;
    offset = oldStart + oldCount - nextLine;
  }
  if (!expanded.length || nextLine - 1 > fileLines.length) return null;
  expanded[expanded.length - 1].after = unchanged(nextLine, fileLines.length + 1, offset);
  return expanded;
}

export type DiffMode = "hunk" | "inline" | "split";
export function nextHunkIndex(current: number, count: number, direction: -1 | 1): number {
  return count ? Math.max(0, Math.min(count - 1, current + direction)) : 0;
}
export function hunkAtScroll(positions: number[], scrollTop: number, atBottom: boolean): number {
  if (!positions.length) return 0;
  if (atBottom && scrollTop > 0) return positions.length - 1;
  const next = positions.findIndex((top) => top > scrollTop + 2);
  return next < 0 ? positions.length - 1 : Math.max(0, next - 1);
}

export function diffScrollPosition(previous: { identity: string; mode: DiffMode; top: number; left: number }, identity: string, mode: DiffMode, hunkTop: number) {
  if (previous.identity !== identity) return { top: 0, left: 0 };
  if (previous.mode !== mode) return { top: Math.max(0, hunkTop), left: 0 };
  return { top: previous.top, left: previous.left };
}
