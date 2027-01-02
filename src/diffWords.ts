import { escapeHtml, markHtml } from "./conflicts.ts";
import { splitBlocks, type DiffHunk, type DiffLine } from "./diff.ts";
import type { HighlightedDiff } from "./syntax.ts";

export function reviewBlocks(hunks: DiffHunk[]) {
  let index = 0;
  return hunks.map((hunk) =>
    splitBlocks(hunk.lines).map((block) =>
      block.kind === "change" ? { ...block, index: index++ } : { ...block, index: -1 },
    ),
  );
}
export type ReviewBlock = ReturnType<typeof reviewBlocks>[number][number];

export function ribbonGeometry(width: number, y1a: number, y1b: number, y2a: number, y2b: number) {
  const c1 = width * 0.45;
  const c2 = width * 0.55;
  const top = `M0 ${y1a}C${c1} ${y1a} ${c2} ${y2a} ${width} ${y2a}`;
  const bottom = `M0 ${y1b}C${c1} ${y1b} ${c2} ${y2b} ${width} ${y2b}`;
  const fill = `${top}L${width} ${y2b}C${c2} ${y2b} ${c1} ${y1b} 0 ${y1b}Z`;
  return { fill, edges: `${top}${bottom}` };
}

function tokens(text: string) {
  return Array.from(
    text.matchAll(/\d+(?:\.\d+)?|[\p{L}_$][\p{L}\p{M}\d_$]*|[!=<>]=|\S/gu),
    (m) => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }),
  );
}
type Token = ReturnType<typeof tokens>[number];

// Longest common token subsequence. Keep offsets in the original UTF-16 string
// so markup and escaped entities never become part of the comparison.
function compare(a: Token[], b: Token[]) {
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] =
        a[i].text === b[j].text
          ? 1 + lengths[i + 1][j + 1]
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const removed: Token[] = [],
    added: Token[] = [];
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i].text === b[j].text) {
      i++;
      j++;
    } else if (j === b.length || (i < a.length && lengths[i + 1][j] >= lengths[i][j + 1]))
      removed.push(a[i++]);
    else added.push(b[j++]);
  }
  return { score: (2 * lengths[0][0]) / (a.length + b.length), removed, added };
}

export function highlightEdits(blocks: ReviewBlock[][], syntax: HighlightedDiff) {
  const result = { old: new Map(syntax.old), new: new Map(syntax.new) };
  function mark(line: DiffLine, side: "old" | "new", changes: Token[]) {
    const number = side === "old" ? line.oldLine : line.newLine;
    if (number === null || !changes.length) return;
    let html = result[side].get(number) ?? escapeHtml(line.text);
    for (const { start, end } of changes) html = markHtml(html, start, end, "diff-word");
    result[side].set(number, html);
  }
  // Limit work on generated files and minified code. Fall back to the row tint.
  let budget = 2_000_000;
  const tokenize = (line: DiffLine) => (line.text.length <= 1024 ? tokens(line.text) : []);
  for (const group of blocks)
    for (const block of group) {
      if (block.kind !== "change" || !block.left.length || !block.right.length) continue;
      const right = block.right.map(tokenize);
      let next = 0;
      for (const line of block.left) {
        const a = tokenize(line);
        if (!a.length || a.length > 128) continue;
        let best: ReturnType<typeof compare> | undefined,
          match = next;
        // Look ahead for inserted lines without pairing unrelated rewrites.
        for (let j = next; j < Math.min(next + 6, right.length); j++) {
          const b = right[j];
          if (!b.length || b.length > 128) continue;
          budget -= a.length * b.length;
          if (budget < 0) return result;
          const candidate = compare(a, b);
          if (candidate.score > (best?.score ?? 0.55)) {
            best = candidate;
            match = j;
          }
          if (candidate.score === 1) break;
        }
        if (!best) continue;
        mark(line, "old", best.removed);
        mark(block.right[match], "new", best.added);
        next = match + 1;
      }
    }
  return result;
}
