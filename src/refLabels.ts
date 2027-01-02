// Branch / Tag column: how many labels fit in a row and where a long name is cut.
// Labels use JetBrains Mono at 11px, so every glyph is 0.6em wide and widths can be computed without measuring the DOM.
export const refCharWidth = 6.6;
const badgeChrome = 26; // 5px padding on each side, 11px icon, 5px gap.
const badgeGap = 4;
const minBadge = badgeChrome + 10 * refCharWidth; // Room for a couple of letters, the ellipsis and the kept end.
const tailLength = 10;

// Where a local branch stands against its copy on a remote: same commit, commits apart, or never pushed.
export type RefSync =
  | { state: "synced"; remote: string }
  | { state: "diverged"; remote: string; ahead: number; behind: number }
  | { state: "unpublished" };

export function syncText(sync: Extract<RefSync, { state: "diverged" }>) {
  return [sync.ahead ? `↑${sync.ahead}` : "", sync.behind ? `↓${sync.behind}` : ""]
    .filter(Boolean)
    .join(" ");
}

export function refBadgeWidth(name: string, sync?: RefSync) {
  const state = !sync
    ? 0
    : sync.state === "synced"
      ? 5 + 12
      : sync.state === "unpublished"
        ? 5 + 11
        : 5 + syncText(sync).length * refCharWidth;
  return badgeChrome + name.length * refCharWidth + state;
}

type Node = { id: string; parents: string[] };
const parentMaps = new WeakMap<readonly Node[], Map<string, string[]>>();
const syncCounts = new WeakMap<readonly Node[], Map<string, [number, number] | null>>();

function reachable(parents: Map<string, string[]>, start: string) {
  const seen = new Set<string>();
  for (const stack = [start]; stack.length; ) {
    const id = stack.pop()!;
    if (seen.has(id) || !parents.has(id)) continue;
    seen.add(id);
    stack.push(...parents.get(id)!);
  }
  return seen;
}

// Commits only the local tip reaches and commits only the remote tip reaches, within the loaded history; null when a tip is not loaded.
export function aheadBehind(
  commits: readonly Node[],
  local: string,
  remote: string,
): [number, number] | null {
  let parents = parentMaps.get(commits);
  if (!parents)
    parentMaps.set(
      commits,
      (parents = new Map(commits.map((commit) => [commit.id, commit.parents]))),
    );
  let cache = syncCounts.get(commits);
  if (!cache) syncCounts.set(commits, (cache = new Map()));
  const key = `${local}:${remote}`;
  if (!cache.has(key)) {
    if (!parents.has(local) || !parents.has(remote)) cache.set(key, null);
    else {
      const ours = reachable(parents, local),
        theirs = reachable(parents, remote);
      let ahead = 0,
        behind = 0;
      for (const id of ours) if (!theirs.has(id)) ahead++;
      for (const id of theirs) if (!ours.has(id)) behind++;
      cache.set(key, [ahead, behind]);
    }
  }
  return cache.get(key)!;
}

export function moreChipWidth(hidden: number) {
  return 10 + (String(hidden).length + 1) * refCharWidth;
}

// Cut long names in the middle and keep the last words: they tell feat/stash-menu-style from feat/stash-menu-icons.
export function splitRefName(name: string): [string, string] {
  if (name.length <= 14) return [name, ""];
  for (let start = name.length - tailLength; start < name.length - 2; start++)
    if ("/-_.".includes(name[start - 1])) return [name.slice(0, start), name.slice(start)];
  return [name.slice(0, -6), name.slice(-6)];
}

// Let long labels share space so checkout order cannot bury a short branch name.
export function fittingRefs(widths: number[], available: number) {
  let used = 0;
  let visible = Math.min(1, widths.length);
  for (let i = 0; i < widths.length; i++) {
    used += (i ? badgeGap : 0) + Math.min(widths[i], minBadge);
    if (used > available) break;
    const hidden = widths.length - i - 1;
    if (used + (hidden ? badgeGap + moreChipWidth(hidden) : 0) <= available) visible = i + 1;
  }
  return visible;
}

// Width that shows every label of the busiest row in full (double-click on the column border).
export function refsFitWidth(rows: number[][], cellPadding = 6) {
  return Math.ceil(
    Math.max(
      0,
      ...rows.map(
        (widths) =>
          widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * badgeGap,
      ),
    ) +
      cellPadding +
      2,
  );
}
