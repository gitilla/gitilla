/** A linked worktree as `repository_worktrees` lists it (`git worktree list` plus state). */
export type Worktree = {
  path: string;
  head: string;
  branch: string | null;
  main: boolean;
  current: boolean;
  bare: boolean;
  locked: string | null;
  prunable: boolean;
  changes: number | null;
};

export type WorktreePathPreset = "sibling-dir" | "inside" | "flat";

export type WorktreePreferences = {
  preset: WorktreePathPreset;
  copyIgnored: boolean;
  copyPatterns: string[];
};

export const WORKTREE_PREFS_KEY = "gitilla.worktreePreferences";
export const DEFAULT_WORKTREE_COPY_PATTERNS = [
  ".env",
  ".env.local",
  ".env.development.local",
  ".vscode/settings.json",
];

export const defaultWorktreePreferences: WorktreePreferences = {
  preset: "sibling-dir",
  copyIgnored: true,
  copyPatterns: [...DEFAULT_WORKTREE_COPY_PATTERNS],
};

export function parseCopyPatterns(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result.slice(0, 32);
}

export function readWorktreePreferences(raw: string | null): WorktreePreferences {
  if (!raw)
    return { ...defaultWorktreePreferences, copyPatterns: [...DEFAULT_WORKTREE_COPY_PATTERNS] };
  try {
    const parsed = JSON.parse(raw);
    const preset: WorktreePathPreset =
      parsed?.preset === "inside" || parsed?.preset === "flat" || parsed?.preset === "sibling-dir"
        ? parsed.preset
        : "sibling-dir";
    const copyIgnored = typeof parsed?.copyIgnored === "boolean" ? parsed.copyIgnored : true;
    const copyPatterns = Array.isArray(parsed?.copyPatterns)
      ? [
          ...new Set<string>(
            parsed.copyPatterns
              .filter((item: unknown): item is string => typeof item === "string" && !!item.trim())
              .map((item: string) => item.trim()),
          ),
        ].slice(0, 32)
      : [...DEFAULT_WORKTREE_COPY_PATTERNS];
    return { preset, copyIgnored, copyPatterns };
  } catch {
    return { ...defaultWorktreePreferences, copyPatterns: [...DEFAULT_WORKTREE_COPY_PATTERNS] };
  }
}

export function saveWorktreePreferences(prefs: WorktreePreferences) {
  try {
    localStorage.setItem(WORKTREE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* Preferences remain usable for the session without storage. */
  }
}

/** Last folder of a path, for both separators so Windows paths read the same. */
export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Worktrees whose folder is gone and that a prune would drop; locked ones are kept by Git. */
export function staleWorktrees(worktrees: readonly Worktree[]): Worktree[] {
  return worktrees.filter((worktree) => worktree.prunable && worktree.locked === null);
}

/** Linked worktrees with local changes, drawn as their own WIP rows in the graph above the commit they are on. */
export function worktreeWips(worktrees: readonly Worktree[]): Worktree[] {
  return worktrees.filter(
    (worktree) =>
      !worktree.current &&
      !worktree.prunable &&
      !worktree.bare &&
      !!worktree.changes &&
      !!worktree.head,
  );
}

export const worktreeNodeId = (path: string) => `worktree:${path}`;
export const isWorktreeNode = (id: string) => id.startsWith("worktree:");

/** Git keeps a linked worktree's own directory under `<common dir>/worktrees/<name>`, so tabs of the same
 * repository share the common dir: the main worktree's `.git`, or the bare repository itself. */
export function worktreeFamily(gitDir: string): string {
  const normalized = gitDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const linked = /^(.*)\/worktrees\/[^/]+$/.exec(normalized);
  return linked ? linked[1] : normalized;
}

export const isLinkedWorktree = (gitDir: string) =>
  worktreeFamily(gitDir) !== gitDir.replace(/\\/g, "/").replace(/\/+$/, "");

/** Returns one tab per repository family so bulk fetches never run concurrently against the same `.git`. */
export function deduplicateByWorktreeFamily<T>(
  tabs: readonly T[],
  gitDir: (tab: T) => string,
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const tab of tabs) {
    const family = worktreeFamily(gitDir(tab));
    if (seen.has(family)) continue;
    seen.add(family);
    result.push(tab);
  }
  return result;
}

/** Gathers the tabs of one repository where its first tab is, the main worktree leading and linked worktrees after it;
 * repositories keep their order. `attached` marks the tabs drawn as part of the group before them. */
export function groupWorktreeTabs<T>(
  tabs: readonly T[],
  gitDir: (tab: T) => string,
): { tab: T; attached: boolean }[] {
  const families = tabs.map((tab) => worktreeFamily(gitDir(tab)));
  const seen = new Set<string>();
  const result: { tab: T; attached: boolean }[] = [];
  families.forEach((family) => {
    if (seen.has(family)) return;
    seen.add(family);
    const members = tabs.filter((_, index) => families[index] === family);
    const ordered = [
      ...members.filter((tab) => !isLinkedWorktree(gitDir(tab))),
      ...members.filter((tab) => isLinkedWorktree(gitDir(tab))),
    ];
    ordered.forEach((tab, index) => result.push({ tab, attached: index > 0 }));
  });
  return result;
}
