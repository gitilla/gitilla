// Branch / Tag column: how many labels fit in a row and where a long name is cut.
// Labels use JetBrains Mono at 11px, so every glyph is 0.6em wide and widths can be computed without measuring the DOM.
export const refCharWidth = 6.6;
const badgeChrome = 26; // 5px padding on each side, 11px icon, 5px gap.
const badgeGap = 4;
const minBadge = badgeChrome + 10 * refCharWidth; // Room for a couple of letters, the ellipsis and the kept end.
const tailLength = 10;

export function refBadgeWidth(name: string, synced?: string) {
  return badgeChrome + name.length * refCharWidth + (synced ? 7 + (synced.length + 2) * refCharWidth : 0);
}

export function moreChipWidth(hidden: number) {
  return 10 + (String(hidden).length + 1) * refCharWidth;
}

// Cut long names in the middle and keep the last words: they tell feat/stash-menu-style from feat/stash-menu-icons.
export function splitRefName(name: string): [string, string] {
  if (name.length <= 14) return [name, ""];
  for (let start = name.length - tailLength; start < name.length - 2; start++) if ("/-_.".includes(name[start - 1])) return [name.slice(0, start), name.slice(start)];
  return [name.slice(0, -6), name.slice(-6)];
}

// Labels before the last one keep their full width; the last may shrink to minBadge; the rest goes behind a "+N" chip.
export function fittingRefs(widths: number[], available: number) {
  for (let count = widths.length; count > 1; count--) {
    let used = Math.min(widths[count - 1], minBadge);
    for (let index = 0; index < count - 1; index++) used += widths[index] + badgeGap;
    if (count < widths.length) used += badgeGap + moreChipWidth(widths.length - count);
    if (used <= available) return count;
  }
  return Math.min(1, widths.length);
}

// Width that shows every label of the busiest row in full (double-click on the column border).
export function refsFitWidth(rows: number[][], cellPadding = 6) {
  return Math.ceil(Math.max(0, ...rows.map((widths) => widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * badgeGap)) + cellPadding + 2);
}
