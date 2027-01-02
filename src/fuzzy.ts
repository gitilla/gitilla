export type FuzzyMatch = { score: number; marks: number[] };

// Query letters must appear in order; consecutive letters and word starts score higher, shorter labels win ties.
export function fuzzyMatch(text: string, query: string): FuzzyMatch | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return { score: 0, marks: [] };
  const haystack = text.toLowerCase();
  const marks: number[] = [];
  let score = 0,
    from = 0,
    previous = -2;
  for (const char of needle) {
    if (char === " ") continue;
    const at = haystack.indexOf(char, from);
    if (at < 0) return null;
    score += at === previous + 1 ? 3 : 1;
    if (at === 0 || " /-_.:".includes(haystack[at - 1])) score += 2;
    marks.push(at);
    previous = at;
    from = at + 1;
  }
  return { score: score - text.length / 100, marks };
}
