import { worktreeFamily } from "./worktrees.ts";

export type Repository = {
  name: string;
  path: string;
  gitDir: string;
  branch: string | null;
  head: string | null;
  bare: boolean;
};
export type RepositoryTab = {
  repository: Repository;
  revision: number;
  rootPath?: string;
  rootName?: string;
};
export type RepositoryTabsState = { tabs: RepositoryTab[]; activePath: string | null };
export type SavedRepositorySession = { paths: string[]; activePath: string | null };
export type RecentRepository = {
  name: string;
  path: string;
  branch?: string | null;
  openedAt?: number;
};
const validPath = (value: unknown): value is string => typeof value === "string" && !!value.trim();

export function readRepositorySession(
  raw: string | null,
  legacyPath: string | null,
): SavedRepositorySession {
  if (raw === null)
    return {
      paths: validPath(legacyPath) ? [legacyPath] : [],
      activePath: validPath(legacyPath) ? legacyPath : null,
    };
  try {
    const saved = JSON.parse(raw);
    const paths: string[] = [
      ...new Set<string>(Array.isArray(saved?.paths) ? saved.paths.filter(validPath) : []),
    ];
    return {
      paths,
      activePath: paths.includes(saved?.activePath)
        ? saved.activePath
        : (paths[paths.length - 1] ?? null),
    };
  } catch {
    return { paths: [], activePath: null };
  }
}

export function readRecentRepositories(
  raw: string | null,
  legacyPath: string | null,
): RecentRepository[] {
  let saved: unknown;
  try {
    saved = JSON.parse(raw ?? "null");
  } catch {
    /* Keep opening available with invalid saved history. */
  }
  const entries: RecentRepository[] = Array.isArray(saved)
    ? saved
        .filter((entry) => validPath(entry?.path))
        .map((entry) => ({
          path: entry.path,
          name:
            typeof entry.name === "string" && entry.name.trim()
              ? entry.name
              : (entry.path.split(/[\\/]/).filter(Boolean).pop() ?? entry.path),
          ...(typeof entry.branch === "string" ? { branch: entry.branch } : {}),
          ...(typeof entry.openedAt === "number" ? { openedAt: entry.openedAt } : {}),
        }))
    : [];
  if (
    !Array.isArray(saved) &&
    validPath(legacyPath) &&
    !entries.some((entry) => entry.path === legacyPath)
  )
    entries.push({
      path: legacyPath,
      name: legacyPath.split(/[\\/]/).filter(Boolean).pop() ?? legacyPath,
    });
  return entries
    .filter((entry, index) => entries.findIndex((other) => other.path === entry.path) === index)
    .slice(0, 20);
}

export function loadRepositoryPreferences() {
  let session: string | null = null,
    recent: string | null = null,
    lastPath: string | null = null;
  try {
    lastPath = localStorage.getItem("gitilla.lastRepositoryPath");
    session = localStorage.getItem("gitilla.repositorySession");
    recent = localStorage.getItem("gitilla.recentRepositories");
  } catch {
    /* The app can open repositories without persistent storage. */
  }
  return {
    session: readRepositorySession(session, lastPath),
    recent: readRecentRepositories(recent, lastPath),
    lastPath: lastPath ?? "",
  };
}

export function rememberRepository(
  recent: RecentRepository[],
  repository: RecentRepository,
): RecentRepository[] {
  const previous = recent.find((entry) => entry.path === repository.path);
  const branch = repository.branch === undefined ? previous?.branch : repository.branch;
  return [
    {
      path: repository.path,
      name: repository.name,
      ...(branch ? { branch } : {}),
      openedAt: Date.now(),
    },
    ...recent.filter((entry) => entry.path !== repository.path),
  ].slice(0, 20);
}

export function activateRepositoryTab(
  state: RepositoryTabsState,
  path: string,
): RepositoryTabsState {
  if (!state.tabs.some((tab) => tab.repository.path === path)) return state;
  return {
    activePath: path,
    tabs: state.tabs.map((tab) =>
      tab.repository.path === path ? { ...tab, revision: tab.revision + 1 } : tab,
    ),
  };
}

export function addRepositoryTab(
  state: RepositoryTabsState,
  repository: Repository,
): RepositoryTabsState {
  if (state.tabs.some((tab) => tab.repository.path === repository.path))
    return activateRepositoryTab(state, repository.path);
  return { tabs: [...state.tabs, { repository, revision: 0 }], activePath: repository.path };
}

/** Puts a repository in the place of an open tab; one that is already open in another tab is activated instead. */
export function replaceRepositoryTab(
  state: RepositoryTabsState,
  path: string,
  repository: Repository,
): RepositoryTabsState {
  if (
    state.tabs.some((tab) => tab.repository.path === repository.path) ||
    !state.tabs.some((tab) => tab.repository.path === path)
  )
    return addRepositoryTab(state, repository);
  return {
    tabs: state.tabs.map((tab) =>
      tab.repository.path === path ? { repository, revision: 0 } : tab,
    ),
    activePath: repository.path,
  };
}

export function closeRepositoryTab(state: RepositoryTabsState, path: string): RepositoryTabsState {
  const index = state.tabs.findIndex((tab) => tab.repository.path === path);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.repository.path !== path);
  const activePath =
    state.activePath === path
      ? (tabs[Math.min(index, tabs.length - 1)]?.repository.path ?? null)
      : state.activePath;
  return { tabs, activePath };
}

/** Finds an already-open tab sharing the same common `.git` directory (worktree family). */
export function findTabByWorktreeFamily(
  state: RepositoryTabsState,
  gitDir: string,
): RepositoryTab | undefined {
  const family = worktreeFamily(gitDir);
  return state.tabs.find((tab) => worktreeFamily(tab.repository.gitDir) === family);
}

/** Switches an open repository tab in place to another worktree of the same repository, keeping its position and repository identity. */
export function switchTabWorktree(
  state: RepositoryTabsState,
  currentPath: string,
  nextRepository: Repository,
): RepositoryTabsState {
  if (state.tabs.some((tab) => tab.repository.path === nextRepository.path)) {
    return activateRepositoryTab(state, nextRepository.path);
  }
  if (!state.tabs.some((tab) => tab.repository.path === currentPath)) {
    return addRepositoryTab(state, nextRepository);
  }
  return {
    tabs: state.tabs.map((tab) => {
      if (tab.repository.path !== currentPath) return tab;
      const rootPath = tab.rootPath ?? tab.repository.path;
      const rootName = tab.rootName ?? tab.repository.name;
      return {
        repository: nextRepository,
        revision: tab.revision + 1,
        ...(nextRepository.path === rootPath ? {} : { rootPath, rootName }),
      };
    }),
    activePath: state.activePath === currentPath ? nextRepository.path : state.activePath,
  };
}

/** Updates a tab's displayed branch name when the user checks out, creates, or detaches a branch. */
export function updateTabBranch(
  state: RepositoryTabsState,
  path: string,
  branch: string | null,
): RepositoryTabsState {
  const existing = state.tabs.find((tab) => tab.repository.path === path);
  if (!existing || existing.repository.branch === branch) return state;
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.repository.path === path ? { ...tab, repository: { ...tab.repository, branch } } : tab,
    ),
  };
}

export async function restoreRepositoryTabs(
  saved: SavedRepositorySession,
  open: (path: string) => Promise<Repository | null>,
) {
  const results = await Promise.allSettled(
    saved.paths.map((path) => Promise.resolve().then(() => open(path))),
  );
  let state: RepositoryTabsState = { tabs: [], activePath: null };
  let activePath: string | null = null;
  const failures: { path: string; error: string }[] = [];
  results.forEach((result, index) => {
    const repository = result.status === "fulfilled" ? result.value : null;
    if (!repository) {
      failures.push({
        path: saved.paths[index],
        error:
          result.status === "rejected" ? String(result.reason) : "session.repositoryUnavailable",
      });
      return;
    }
    state = addRepositoryTab(state, repository);
    if (saved.paths[index] === saved.activePath) activePath = repository.path;
  });
  return { state: { ...state, activePath: activePath ?? state.activePath }, failures };
}
