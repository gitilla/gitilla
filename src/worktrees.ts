/** A linked worktree as `repository_worktrees` lists it (`git worktree list` plus state). */
export type Worktree = {
  path: string; head: string; branch: string | null; main: boolean; current: boolean; bare: boolean;
  locked: string | null; prunable: boolean; changes: number | null;
};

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
  return worktrees.filter((worktree) => !worktree.current && !worktree.prunable && !worktree.bare && !!worktree.changes && !!worktree.head);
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

export const isLinkedWorktree = (gitDir: string) => worktreeFamily(gitDir) !== gitDir.replace(/\\/g, "/").replace(/\/+$/, "");

/** Gathers the tabs of one repository where its first tab is, the main worktree leading and linked worktrees after it;
 * repositories keep their order. `attached` marks the tabs drawn as part of the group before them. */
export function groupWorktreeTabs<T>(tabs: readonly T[], gitDir: (tab: T) => string): { tab: T; attached: boolean }[] {
  const families = tabs.map((tab) => worktreeFamily(gitDir(tab)));
  const seen = new Set<string>();
  const result: { tab: T; attached: boolean }[] = [];
  families.forEach((family) => {
    if (seen.has(family)) return;
    seen.add(family);
    const members = tabs.filter((_, index) => families[index] === family);
    const ordered = [...members.filter((tab) => !isLinkedWorktree(gitDir(tab))), ...members.filter((tab) => isLinkedWorktree(gitDir(tab)))];
    ordered.forEach((tab, index) => result.push({ tab, attached: index > 0 }));
  });
  return result;
}
