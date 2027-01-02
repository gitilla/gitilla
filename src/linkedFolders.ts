import { fuzzyMatch } from "./fuzzy.ts";
import type { RecentRepository } from "./repositorySession.ts";

export type FolderSortMode = "name" | "changes" | "lastCommit" | "lastPush";

export type LinkedFolder = {
  path: string;
  name: string;
  collapsed?: boolean;
  sort?: FolderSortMode;
};

export type ProjectFolderRepository = {
  name: string;
  path: string;
  relativePath: string;
};

export type ProjectFolderScan = {
  name: string;
  path: string;
  isRepository: boolean;
  repositories: ProjectFolderRepository[];
};

export type LinkedFolderState = {
  folder: LinkedFolder;
  loading: boolean;
  repositories: ProjectFolderRepository[];
  error: string | null;
};

export const linkedFoldersStorageKey = "gitilla.linkedFolders";

const validPath = (value: unknown): value is string => typeof value === "string" && !!value.trim();

export function normalizeFolderPath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "/" || /^[a-z]:[\\/]?$/i.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, "");
}

export function folderBaseName(path: string): string {
  const clean = normalizeFolderPath(path);
  return clean.split(/[\\/]/).filter(Boolean).pop() ?? clean;
}

export function shortenHomePath(path: string): string {
  return normalizeFolderPath(path).replace(
    /^(\/Users\/[^/]+|\/home\/[^/]+|[a-z]:\\Users\\[^\\]+)(?=$|[\\/])/i,
    "~",
  );
}

const validSort = (value: unknown): value is FolderSortMode =>
  value === "name" || value === "changes" || value === "lastCommit" || value === "lastPush";

export function readLinkedFolders(raw: string | null): LinkedFolder[] {
  if (!raw) return [];
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(saved)) return [];
  const seen = new Set<string>();
  const result: LinkedFolder[] = [];
  for (const entry of saved) {
    if (!entry || typeof entry !== "object") continue;
    const rawPath = (entry as { path?: unknown }).path;
    if (!validPath(rawPath)) continue;
    const path = normalizeFolderPath(rawPath);
    if (seen.has(path)) continue;
    seen.add(path);
    const rawName = (entry as { name?: unknown }).name;
    const name =
      typeof rawName === "string" && rawName.trim() ? rawName.trim() : folderBaseName(path);
    const collapsed = (entry as { collapsed?: unknown }).collapsed === true;
    const rawSort = (entry as { sort?: unknown }).sort;
    const sort = validSort(rawSort) && rawSort !== "name" ? rawSort : undefined;
    result.push({
      path,
      name,
      ...(collapsed ? { collapsed: true } : {}),
      ...(sort ? { sort } : {}),
    });
  }
  return result;
}

export function loadLinkedFolders(): LinkedFolder[] {
  try {
    return readLinkedFolders(localStorage.getItem(linkedFoldersStorageKey));
  } catch {
    return [];
  }
}

export function saveLinkedFolders(folders: LinkedFolder[]): void {
  try {
    localStorage.setItem(linkedFoldersStorageKey, JSON.stringify(folders));
  } catch {
    /* The start page still works when storage is unavailable. */
  }
}

export function addLinkedFolder(
  folders: LinkedFolder[],
  rawPath: string,
  customName?: string,
): LinkedFolder[] {
  const path = normalizeFolderPath(rawPath);
  if (!path) return folders;
  const existing = folders.find((entry) => entry.path === path);
  if (existing) {
    const nextName = customName?.trim() || existing.name;
    return folders.map((entry) =>
      entry.path === path
        ? { path: entry.path, name: nextName, ...(entry.sort ? { sort: entry.sort } : {}) }
        : entry,
    );
  }
  const name = customName?.trim() || folderBaseName(path);
  return [...folders, { path, name }];
}

export function removeLinkedFolder(folders: LinkedFolder[], rawPath: string): LinkedFolder[] {
  const path = normalizeFolderPath(rawPath);
  return folders.filter((entry) => entry.path !== path);
}

export function toggleLinkedFolderCollapsed(
  folders: LinkedFolder[],
  rawPath: string,
): LinkedFolder[] {
  const path = normalizeFolderPath(rawPath);
  return folders.map((entry) =>
    entry.path === path
      ? entry.collapsed
        ? { path: entry.path, name: entry.name, ...(entry.sort ? { sort: entry.sort } : {}) }
        : { ...entry, collapsed: true }
      : entry,
  );
}

export function setLinkedFolderSort(
  folders: LinkedFolder[],
  rawPath: string,
  sort: FolderSortMode,
): LinkedFolder[] {
  const path = normalizeFolderPath(rawPath);
  return folders.map((entry) => {
    if (entry.path !== path) return entry;
    const next: LinkedFolder = {
      path: entry.path,
      name: entry.name,
      ...(entry.collapsed ? { collapsed: true } : {}),
    };
    if (sort !== "name") next.sort = sort;
    return next;
  });
}

export type RepoSortMetrics = {
  changes: number;
  ahead: number;
  behind: number;
  lastCommitAt?: number | null;
  lastPushAt?: number | null;
};

export function sortProjectRepositories(
  repositories: ProjectFolderRepository[],
  sort: FolderSortMode,
  metricsFor: (path: string) => RepoSortMetrics | undefined,
): ProjectFolderRepository[] {
  const byName = (a: ProjectFolderRepository, b: ProjectFolderRepository) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
    a.relativePath.localeCompare(b.relativePath, undefined, { sensitivity: "base" });
  if (sort === "name") return [...repositories].sort(byName);
  return [...repositories].sort((a, b) => {
    const ma = metricsFor(a.path);
    const mb = metricsFor(b.path);
    if (sort === "changes") {
      const aChanges = ma?.changes ?? 0;
      const bChanges = mb?.changes ?? 0;
      if (aChanges !== bChanges) return bChanges - aChanges;
      const aSync = (ma?.ahead ?? 0) + (ma?.behind ?? 0);
      const bSync = (mb?.ahead ?? 0) + (mb?.behind ?? 0);
      if (aSync !== bSync) return bSync - aSync;
      return byName(a, b);
    }
    if (sort === "lastCommit") {
      const ta = ma?.lastCommitAt ?? -1;
      const tb = mb?.lastCommitAt ?? -1;
      if (ta !== tb) return tb - ta;
      return byName(a, b);
    }
    // lastPush: prefers upstream commit timestamp (`@{upstream}`), falling back to local HEAD commit timestamp.
    const pa = ma?.lastPushAt ?? -1;
    const pb = mb?.lastPushAt ?? -1;
    if (pa !== pb) return pb - pa;
    const ca = ma?.lastCommitAt ?? -1;
    const cb = mb?.lastCommitAt ?? -1;
    if (ca !== cb) return cb - ca;
    return byName(a, b);
  });
}

export function moveLinkedFolder(
  folders: LinkedFolder[],
  rawPath: string,
  delta: -1 | 1,
): LinkedFolder[] {
  const path = normalizeFolderPath(rawPath);
  const index = folders.findIndex((entry) => entry.path === path);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= folders.length) return folders;
  const next = [...folders];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function reorderLinkedFolders(
  folders: LinkedFolder[],
  fromRawPath: string,
  toRawPath: string,
  position: "before" | "after",
): LinkedFolder[] {
  const fromPath = normalizeFolderPath(fromRawPath);
  const toPath = normalizeFolderPath(toRawPath);
  if (!fromPath || !toPath || fromPath === toPath) return folders;
  const moving = folders.find((entry) => entry.path === fromPath);
  if (!moving) return folders;
  const without = folders.filter((entry) => entry.path !== fromPath);
  const targetIndex = without.findIndex((entry) => entry.path === toPath);
  if (targetIndex < 0) return folders;
  const insertAt = position === "after" ? targetIndex + 1 : targetIndex;
  const next = [...without];
  next.splice(insertAt, 0, moving);
  return next;
}

export type StartSearchEntry = {
  path: string;
  name: string;
  branch?: string | null;
  openedAt?: number;
  open: boolean;
  sourceLabel?: string;
  relativePath?: string;
};

/**
 * Deduplicates recent repositories, open tabs, and scanned linked-folder repositories by path
 * and ranks fuzzy/path matches for the unified Start Page search.
 */
export function searchStartRepositories(
  query: string,
  recent: RecentRepository[],
  openTabs: Array<{ path: string; name: string; branch?: string | null }>,
  linkedStates: LinkedFolderState[],
): StartSearchEntry[] {
  const text = query.trim();
  if (!text) return [];
  const openPaths = new Set(openTabs.map((tab) => tab.path));
  const merged = new Map<string, StartSearchEntry>();

  for (const tab of openTabs) {
    merged.set(tab.path, {
      path: tab.path,
      name: tab.name,
      branch: tab.branch,
      open: true,
    });
  }
  for (const entry of recent) {
    const existing = merged.get(entry.path);
    if (existing) {
      if (!existing.branch && entry.branch) existing.branch = entry.branch;
      if (entry.openedAt) existing.openedAt = entry.openedAt;
    } else {
      merged.set(entry.path, {
        path: entry.path,
        name: entry.name,
        branch: entry.branch,
        openedAt: entry.openedAt,
        open: openPaths.has(entry.path),
      });
    }
  }
  for (const state of linkedStates) {
    for (const repo of state.repositories) {
      const existing = merged.get(repo.path);
      if (existing) {
        if (!existing.sourceLabel) existing.sourceLabel = state.folder.name;
        if (!existing.relativePath) existing.relativePath = repo.relativePath;
      } else {
        merged.set(repo.path, {
          path: repo.path,
          name: repo.name,
          open: openPaths.has(repo.path),
          sourceLabel: state.folder.name,
          relativePath: repo.relativePath,
        });
      }
    }
  }

  const lower = text.toLowerCase();
  const scored: Array<{ entry: StartSearchEntry; score: number }> = [];
  for (const entry of merged.values()) {
    const match = fuzzyMatch(entry.name, text);
    if (match) {
      scored.push({ entry, score: match.score + 100 + (entry.open ? 5 : 0) });
      continue;
    }
    if (
      entry.path.toLowerCase().includes(lower) ||
      (entry.branch && entry.branch.toLowerCase().includes(lower))
    ) {
      scored.push({ entry, score: entry.open ? 5 : 0 });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
    .map((item) => item.entry);
}
