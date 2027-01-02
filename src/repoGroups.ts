import type { RepositoryTab } from "./repositorySession";

/** A group only remembers which repositories open together: a name and their paths, nothing inside the repositories. */
export type RepoGroup = { id: string; name: string; paths: string[]; lastPath?: string };
/** `activeId` null shows the tabs that belong to no group. */
export type RepoGroups = { groups: RepoGroup[]; activeId: string | null };
export const emptyRepoGroups: RepoGroups = { groups: [], activeId: null };
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();

export function readRepoGroups(raw: string | null): RepoGroups {
  let saved: { groups?: unknown; activeId?: unknown } | null = null;
  try {
    saved = JSON.parse(raw ?? "null");
  } catch {
    /* Invalid saved groups start empty. */
  }
  const groups: RepoGroup[] = [];
  for (const entry of Array.isArray(saved?.groups) ? saved.groups : []) {
    if (!text(entry?.id) || !text(entry?.name) || groups.some((group) => group.id === entry.id))
      continue;
    const paths = [...new Set<string>(Array.isArray(entry.paths) ? entry.paths.filter(text) : [])];
    if (paths.length)
      groups.push({
        id: entry.id,
        name: entry.name.trim(),
        paths,
        ...(text(entry.lastPath) && paths.includes(entry.lastPath)
          ? { lastPath: entry.lastPath }
          : {}),
      });
  }
  return {
    groups,
    activeId: groups.some((group) => group.id === saved?.activeId)
      ? (saved!.activeId as string)
      : null,
  };
}

export const activeGroup = (state: RepoGroups) =>
  state.groups.find((group) => group.id === state.activeId) ?? null;
export const groupOfPath = (state: RepoGroups, path: string) =>
  activeGroup(state)?.paths.includes(path)
    ? activeGroup(state)
    : (state.groups.find((group) => group.paths.includes(path)) ?? null);
export const isGrouped = (state: RepoGroups, path: string) =>
  state.groups.some((group) => group.paths.includes(path));

const tabIdentity = (tab: RepositoryTab) => tab.rootPath ?? tab.repository.path;

/** Tabs shown in the bar: the active group's in its order, or the ungrouped ones in opening order. */
export function visibleTabs(tabs: RepositoryTab[], state: RepoGroups): RepositoryTab[] {
  const group = activeGroup(state);
  if (!group) return tabs.filter((tab) => !isGrouped(state, tabIdentity(tab)));
  return group.paths.flatMap((path) => tabs.filter((tab) => tabIdentity(tab) === path));
}

/** Keeps the bar on the active tab: switching to a repository of another group (or none) switches the group too. */
export function followActivePath(state: RepoGroups, path: string | null): RepoGroups {
  if (!path) return state;
  const group = groupOfPath(state, path);
  const activeId = group?.id ?? null;
  if (activeId === state.activeId && (!group || group.lastPath === path)) return state;
  return {
    activeId,
    groups: state.groups.map((entry) =>
      entry.id === activeId ? { ...entry, lastPath: path } : entry,
    ),
  };
}

export function saveRepoGroup(
  state: RepoGroups,
  value: { id?: string; name: string; paths: string[] },
  newId = () => `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
): RepoGroups {
  const paths = [...new Set(value.paths.filter(text))];
  const name = value.name.trim();
  if (!name || !paths.length) return state;
  const existing = state.groups.find((group) => group.id === value.id);
  if (existing)
    return {
      ...state,
      groups: state.groups.map((group) =>
        group === existing
          ? {
              ...group,
              name,
              paths,
              ...(group.lastPath && !paths.includes(group.lastPath) ? { lastPath: undefined } : {}),
            }
          : group,
      ),
    };
  const id = newId();
  return { activeId: id, groups: [...state.groups, { id, name, paths }] };
}

export function deleteRepoGroup(state: RepoGroups, id: string): RepoGroups {
  return {
    groups: state.groups.filter((group) => group.id !== id),
    activeId: state.activeId === id ? null : state.activeId,
  };
}

/** The tab to show after switching to a group: the last one used there, else its first open repository. */
export function groupTargetPath(
  group: RepoGroup | null,
  state: RepoGroups,
  tabs: RepositoryTab[],
): string | null {
  const byIdentity = new Map(tabs.map((tab) => [tabIdentity(tab), tab.repository.path]));
  if (!group)
    return (
      [...tabs].reverse().find((tab) => !isGrouped(state, tabIdentity(tab)))?.repository.path ??
      null
    );
  if (group.lastPath && byIdentity.has(group.lastPath)) return byIdentity.get(group.lastPath)!;
  const matched = group.paths.find((path) => byIdentity.has(path));
  return matched ? byIdentity.get(matched)! : null;
}

/** ⌃1…⌃9 picks a group in the switcher's order; the slot after the last group is the ungrouped one. */
export function groupShortcut(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code">,
): number | null {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  const match = /^Digit([1-9])$/.exec(event.code);
  return match ? Number(match[1]) - 1 : null;
}
