export type ConflictVersion = { id: string; mode: string; text: string };
export type ConflictFile = { path: string; head: string | null; entries: string; ours: ConflictVersion | null; theirs: ConflictVersion | null; worktree: string | null; fileMode: string; markerSize: number };
export type ConflictPart = { kind: "context"; text: string } | { kind: "conflict"; raw: string; ours: string[]; theirs: string[] };
export type LineChoices = Record<number, { ours: number[]; theirs: number[] }>;
export const textLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
function marker(line: string, char: string, size: number, label = true) {
  const value = line.replace(/\r?\n$/, ""), prefix = char.repeat(size);
  return value === prefix || (label && value.startsWith(prefix + " "));
}

function splitSharedLines(raw: string, ours: string[], theirs: string[], open: string, separator: string, close: string): ConflictPart[] {
  const locations = (lines: string[]) => {
    const result = new Map<string, number>();
    lines.forEach((line, i) => result.set(line, result.has(line) ? -1 : i));
    return result;
  };
  const left = locations(ours), right = locations(theirs);
  const anchors = ours.flatMap((line, a) => left.get(line) === a && right.has(line) && right.get(line)! >= 0 ? [{ a, b: right.get(line)!, line }] : []);
  if (!anchors.length || anchors.some((anchor, i) => i > 0 && anchors[i - 1].b >= anchor.b)) return [{ kind: "conflict", raw, ours, theirs }];
  const parts: ConflictPart[] = [];
  let a = 0, b = 0;
  const append = (endA: number, endB: number) => {
    const current = ours.slice(a, endA), incoming = theirs.slice(b, endB);
    if (current.length || incoming.length) parts.push({ kind: "conflict", raw: open + current.join("") + separator + incoming.join("") + close, ours: current, theirs: incoming });
  };
  for (const anchor of anchors) { append(anchor.a, anchor.b); parts.push({ kind: "context", text: anchor.line }); a = anchor.a + 1; b = anchor.b + 1; }
  append(ours.length, theirs.length);
  return parts;
}

// Keep every context byte; ambiguous or edited marker structures stay in the manual editor.
export function conflictParts(text: string, size = 7): ConflictPart[] | null {
  const lines = textLines(text), parts: ConflictPart[] = [];
  let context = "";
  for (let i = 0; i < lines.length; i++) {
    if (!marker(lines[i], "<", size)) { context += lines[i]; continue; }
    if (context) { parts.push({ kind: "context", text: context }); context = ""; }
    const start = i, ours: string[] = [], theirs: string[] = [];
    let base = false;
    for (i++; i < lines.length && !marker(lines[i], "=", size, false); i++) {
      if (marker(lines[i], "<", size) || marker(lines[i], ">", size)) return null;
      if (marker(lines[i], "|", size)) { base = true; continue; }
      if (!base) ours.push(lines[i]);
    }
    if (i === lines.length) return null;
    const separator = lines[i];
    for (i++; i < lines.length && !marker(lines[i], ">", size); i++) {
      if (marker(lines[i], "<", size) || marker(lines[i], "=", size, false)) return null;
      theirs.push(lines[i]);
    }
    if (i === lines.length) return null;
    parts.push(...splitSharedLines(lines.slice(start, i + 1).join(""), ours, theirs, lines[start], separator, lines[i]));
  }
  if (context) parts.push({ kind: "context", text: context });
  return parts;
}

export function composeConflict(parts: ConflictPart[], choices: LineChoices): string {
  return parts.map((part, index) => part.kind === "context" ? part.text : !choices[index] ? part.raw : [...part.ours.filter((_, i) => choices[index].ours.includes(i)), ...part.theirs.filter((_, i) => choices[index].theirs.includes(i))].join("")).join("");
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
  return original.includes("\r\n") && !original.replace(/\r\n/g, "").includes("\n") ? value.replace(/\r?\n/g, "\r\n") : value;
}
