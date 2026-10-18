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
      // Il marcatore appartiene alla riga precedente e non occupa un numero di riga.
      if (added.length) added[added.length - 1] = { ...added[added.length - 1], noNewline: true };
      else if (removed.length) removed[removed.length - 1] = { ...removed[removed.length - 1], noNewline: true };
      else rows.push({ left: line, right: line });
    } else { flush(); rows.push({ left: line, right: line }); }
  }
  flush();
  return rows;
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
