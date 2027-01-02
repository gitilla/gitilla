import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TabStatus } from "./RepositoryTabs";
import type { GroupStatus } from "./RepoGroupViews";
import "./StartPage.css";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import { branchColorIndex } from "./graph";
import { formatRelativeTime } from "./relativeTime";
import type { RecentRepository, RepositoryTab } from "./repositorySession";
import {
  searchStartRepositories,
  shortenHomePath,
  sortProjectRepositories,
  type FolderSortMode,
  type LinkedFolderState,
  type ProjectFolderRepository,
  type StartSearchEntry,
} from "./linkedFolders";

/** Without a query the recent list stays compact so linked project folders start above the fold. */
const recentLimit = 6;
/** Preview tiles shown per linked folder on the Start Page before expanding into the full folder view. */
const folderPreviewLimit = 6;
/** Status batch size for background `repository_group_status` reads to avoid spawning too many git processes at once. */
const statusBatchSize = 6;

/** A clone URL: a scheme with "://" or the scp-like "user@host:path". */
export function looksLikeCloneUrl(text: string) {
  return /^(https?|ssh|git):\/\/\S+$/i.test(text) || /^[\w.-]+@[\w.-]+:\S+$/.test(text);
}
/** An absolute local path on macOS, Linux or Windows (drive letter or UNC share). */
export function looksLikePath(text: string) {
  return /^(\/|[a-z]:[\\/]|\\\\)/i.test(text);
}
/** The folder that holds a repository, with the home folder shortened to "~". */
export function parentFolder(path: string) {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parent = trimmed.slice(0, Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")));
  return (parent || trimmed.slice(0, 1)).replace(
    /^(\/Users\/[^/]+|\/home\/[^/]+|[a-z]:\\Users\\[^\\]+)(?=$|[\\/])/i,
    "~",
  );
}

/** Returns the nested subfolder prefix (e.g. `snc/`) only when the repo is nested below the linked root. */
function subfolderPrefix(repo: ProjectFolderRepository): string {
  const slash = repo.relativePath.lastIndexOf("/");
  return slash > 0 ? `${repo.relativePath.slice(0, slash + 1)}` : "";
}

function RepositoryInitial({ name }: { name: string }) {
  return (
    <span
      className="start-initial"
      aria-hidden="true"
      style={
        {
          "--lane": `var(--lane-${branchColorIndex(name)})`,
          "--on-lane": `var(--on-lane-${branchColorIndex(name)})`,
        } as CSSProperties
      }
    >
      {name.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "#"}
    </span>
  );
}

type RepoLiveStatus = {
  branch?: string | null;
  ahead: number;
  behind: number;
  changes: number;
  lastCommitAt?: number | null;
  lastPushAt?: number | null;
};

const folderSortModes: FolderSortMode[] = ["name", "changes", "lastCommit", "lastPush"];

function StatusBadges({ info }: { info: RepoLiveStatus | undefined }) {
  const { t } = useI18n();
  if (!info || (!info.ahead && !info.behind && !info.changes)) return null;
  return (
    <span className="start-status-group">
      {info.ahead > 0 && (
        <span
          className="start-status-ahead"
          title={t("startFolders.aheadTooltip", { count: info.ahead })}
        >
          ↑{info.ahead}
        </span>
      )}
      {info.behind > 0 && (
        <span
          className="start-status-behind"
          title={t("startFolders.behindTooltip", { count: info.behind })}
        >
          ↓{info.behind}
        </span>
      )}
      {info.changes > 0 && (
        <span
          className="start-status-dirty"
          title={t("startFolders.changesTooltip", { count: info.changes })}
        >
          {t("startFolders.changesBadge", { count: info.changes })}
        </span>
      )}
    </span>
  );
}

/** Reads lightweight local Git status for visible Start Page repositories in small batches, without running fetch. */
function useStartRepoStatuses(paths: string[], enabled: boolean, revision: number) {
  const [statuses, setStatuses] = useState<Map<string, GroupStatus>>(() => new Map());
  const key = paths.join("\n");
  useEffect(() => {
    if (!enabled || !key) return;
    let cancelled = false;
    const targets = key.split("\n").filter(Boolean);
    (async () => {
      for (let start = 0; start < targets.length; start += statusBatchSize) {
        if (cancelled) return;
        const chunk = targets.slice(start, start + statusBatchSize);
        try {
          const result = await invoke<GroupStatus[]>("repository_group_status", { paths: chunk });
          if (cancelled) return;
          setStatuses((current) => {
            const next = new Map(current);
            for (const entry of result) next.set(entry.path, entry);
            return next;
          });
        } catch {
          /* Keep last known statuses; each repository still opens normally. */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, enabled, revision]);
  return statuses;
}

type SearchItem =
  | { kind: "path"; text: string }
  | { kind: "clone"; text: string }
  | { kind: "repository"; entry: StartSearchEntry };

/** The start screen: unified search, closed recent repositories, and collapsible reorderable linked project folders. */
export default function StartPage({
  recent,
  tabs,
  status = {},
  linkedFolders = [],
  expandedFolderPath = null,
  statusRevision = 0,
  busy,
  desktop,
  onOpen,
  onActivate,
  onClone,
  onRemove,
  onLinkFolder,
  onOpenFolder,
  onToggleFolderCollapse,
  onMoveFolder,
  onReorderFolder,
  onRefreshFolder,
  onUnlinkFolder,
  onSetFolderSort,
}: {
  recent: RecentRepository[];
  tabs: RepositoryTab[];
  status?: Record<string, TabStatus>;
  linkedFolders?: LinkedFolderState[];
  expandedFolderPath?: string | null;
  statusRevision?: number;
  busy: boolean;
  desktop: boolean;
  onOpen: (path: string, detectFolder?: boolean) => void;
  onActivate: (path: string) => void;
  onClone: (url: string) => void;
  onRemove: (path: string) => void;
  onLinkFolder?: () => void;
  onOpenFolder?: (path: string) => void;
  onToggleFolderCollapse?: (path: string) => void;
  onMoveFolder?: (path: string, delta: -1 | 1) => void;
  onReorderFolder?: (fromPath: string, toPath: string, position: "before" | "after") => void;
  onRefreshFolder?: (path: string) => void;
  onUnlinkFolder?: (path: string) => void;
  onSetFolderSort?: (path: string, sort: FolderSortMode) => void;
}) {
  const { t, locale, message } = useI18n();
  const listId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const folderMenuRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // Keep -1 at rest so row 0 is not highlighted blue until the user searches or navigates with arrows.
  const [selected, setSelected] = useState(-1);
  const [onlyPending, setOnlyPending] = useState(false);
  const [openMenuFolder, setOpenMenuFolder] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{
    fromPath: string;
    targetPath: string | null;
    position: "before" | "after";
  } | null>(null);

  const expandedState = expandedFolderPath
    ? (linkedFolders.find((item) => item.folder.path === expandedFolderPath) ?? null)
    : null;

  useEffect(() => {
    setQuery("");
    setSelected(-1);
    setOnlyPending(false);
    setOpenMenuFolder(null);
  }, [expandedFolderPath]);

  // Dismiss folder overflow menu on outside click or Escape.
  useEffect(() => {
    if (!openMenuFolder) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !folderMenuRef.current?.contains(event.target))
        setOpenMenuFolder(null);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpenMenuFolder(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openMenuFolder]);

  // Inside a linked folder view, Cmd/Ctrl+F focuses the scoped search input.
  useEffect(() => {
    if (!expandedState) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "f"
      )
        return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      searchInput.current?.focus();
      searchInput.current?.select();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [expandedState]);

  const openTabsByPath = useMemo(
    () => new Map(tabs.map((tab) => [tab.repository.path, tab])),
    [tabs],
  );
  const openPaths = useMemo(() => new Set(tabs.map((tab) => tab.repository.path)), [tabs]);
  const closedRecent = useMemo(
    () => recent.filter((entry) => !openPaths.has(entry.path)),
    [recent, openPaths],
  );
  const visibleClosedRecent = useMemo(() => closedRecent.slice(0, recentLimit), [closedRecent]);
  const hiddenRecentCount = Math.max(0, closedRecent.length - visibleClosedRecent.length);

  // Collect visible repository paths so status reads stay fast and prioritized.
  const statusTargetPaths = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const add = (path: string) => {
      if (!seen.has(path)) {
        seen.add(path);
        ordered.push(path);
      }
    };
    if (expandedState) {
      for (const repo of expandedState.repositories) add(repo.path);
    } else {
      for (const entry of visibleClosedRecent) add(entry.path);
      for (const folderState of linkedFolders) {
        if (folderState.folder.collapsed || folderState.error) continue;
        // Load statuses for all repos in expanded folders (in small batches) so custom sorts like Last push / Last commit stay accurate.
        for (const repo of folderState.repositories) add(repo.path);
      }
    }
    return ordered;
  }, [expandedState, visibleClosedRecent, linkedFolders]);

  const groupStatuses = useStartRepoStatuses(statusTargetPaths, desktop, statusRevision);

  function liveStatusFor(path: string, fallbackBranch?: string | null): RepoLiveStatus | undefined {
    const openTab = openTabsByPath.get(path);
    const tabInfo = status[path];
    const fetched = groupStatuses.get(path);
    const validFetched = fetched && !fetched.error ? fetched : undefined;
    if (openTab || tabInfo || validFetched) {
      return {
        branch: openTab?.repository.branch ?? validFetched?.branch ?? fallbackBranch,
        ahead: validFetched?.ahead ?? 0,
        behind: validFetched?.behind ?? 0,
        changes: tabInfo?.changes ?? validFetched?.changes ?? 0,
        lastCommitAt: validFetched?.lastCommitAt ?? null,
        lastPushAt: validFetched?.lastPushAt ?? null,
      };
    }
    return fallbackBranch ? { branch: fallbackBranch, ahead: 0, behind: 0, changes: 0 } : undefined;
  }

  function hasPendingWork(path: string) {
    const info = liveStatusFor(path);
    return Boolean(info && (info.changes > 0 || info.ahead > 0 || info.behind > 0));
  }

  const text = query.trim();

  const searchItems: SearchItem[] = useMemo(() => {
    if (expandedState || !text) return [];
    const direct: SearchItem[] = looksLikeCloneUrl(text)
      ? [{ kind: "clone", text }]
      : looksLikePath(text)
        ? [{ kind: "path", text }]
        : [];
    const matches = searchStartRepositories(
      text,
      recent,
      tabs.map((tab) => ({
        path: tab.repository.path,
        name: tab.repository.name,
        branch: tab.repository.branch,
      })),
      linkedFolders,
    ).map((entry): SearchItem => ({ kind: "repository", entry }));
    return [...direct, ...matches];
  }, [expandedState, text, recent, tabs, linkedFolders]);

  const expandedRepos: ProjectFolderRepository[] = useMemo(() => {
    if (!expandedState) return [];
    const lower = text.toLowerCase();
    const filtered = expandedState.repositories.filter((repo) => {
      if (onlyPending && !hasPendingWork(repo.path)) return false;
      if (!lower) return true;
      const info = liveStatusFor(repo.path);
      return (
        repo.name.toLowerCase().includes(lower) ||
        repo.relativePath.toLowerCase().includes(lower) ||
        (info?.branch?.toLowerCase().includes(lower) ?? false)
      );
    });
    return sortProjectRepositories(filtered, expandedState.folder.sort ?? "name", (path) =>
      liveStatusFor(path),
    );
  }, [expandedState, text, onlyPending, groupStatuses, status]);

  const expandedPendingCount = useMemo(() => {
    if (!expandedState) return 0;
    return expandedState.repositories.filter((repo) => hasPendingWork(repo.path)).length;
  }, [expandedState, groupStatuses, status]);

  const navCount = expandedState
    ? expandedRepos.length
    : text
      ? searchItems.length
      : visibleClosedRecent.length;
  const activeIndex = selected >= 0 && navCount > 0 ? Math.min(selected, navCount - 1) : -1;

  useEffect(() => {
    if (activeIndex < 0) return;
    document.getElementById(`${listId}-opt-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [listId, activeIndex]);

  function openOrActivate(path: string) {
    if (busy || !desktop) return;
    if (openPaths.has(path)) onActivate(path);
    else onOpen(path);
  }

  function runSearchItem(item: SearchItem | undefined) {
    if (!item || busy) return;
    if (item.kind === "clone") onClone(item.text);
    else if (!desktop) return;
    else if (item.kind === "path") onOpen(item.text, true);
    else openOrActivate(item.entry.path);
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (navCount > 0) {
        const next =
          activeIndex < 0
            ? event.key === "ArrowDown"
              ? 0
              : navCount - 1
            : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + navCount) % navCount;
        setSelected(next);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const targetIndex = activeIndex >= 0 ? activeIndex : 0;
      if (expandedState) {
        const target = expandedRepos[targetIndex];
        if (target) openOrActivate(target.path);
      } else if (text) {
        runSearchItem(searchItems[targetIndex]);
      } else {
        const target = visibleClosedRecent[targetIndex];
        if (target) openOrActivate(target.path);
      }
    } else if (event.key === "Escape" && (query || activeIndex >= 0)) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setSelected(-1);
    }
  }

  function beginFolderDrag(event: ReactPointerEvent<HTMLSpanElement>, fromPath: string) {
    if (event.button !== 0 || !onReorderFolder || linkedFolders.length < 2) return;
    const startY = event.clientY;
    let started = false;
    let latest: { targetPath: string | null; position: "before" | "after" } = {
      targetPath: null,
      position: "before",
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (!started && Math.abs(moveEvent.clientY - startY) < 6) return;
      started = true;
      const panels = [...document.querySelectorAll<HTMLElement>("[data-folder-panel]")];
      let targetPath: string | null = null;
      let position: "before" | "after" = "before";
      for (const panel of panels) {
        const rect = panel.getBoundingClientRect();
        if (moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom) {
          const candidate = panel.dataset.folderPanel ?? null;
          if (candidate && candidate !== fromPath) {
            targetPath = candidate;
            position = moveEvent.clientY < rect.top + rect.height / 2 ? "before" : "after";
          }
          break;
        }
      }
      latest = { targetPath, position };
      setDragState({ fromPath, targetPath, position });
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      if (started && latest.targetPath && latest.targetPath !== fromPath) {
        onReorderFolder(fromPath, latest.targetPath, latest.position);
      }
      setDragState(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  const searchPlaceholder = expandedState
    ? t("startFolders.searchInFolder", { name: expandedState.folder.name })
    : linkedFolders.length > 0
      ? t("startFolders.searchAllPlaceholder")
      : t("start.searchPlaceholder");

  return (
    <>
      <div className="start-search">
        <Icon name="search" size={15} />
        <input
          ref={searchInput}
          id="start-search"
          type="text"
          role="combobox"
          aria-expanded={navCount > 0}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined}
          value={query}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          aria-label={
            expandedState
              ? t("startFolders.searchInFolder", { name: expandedState.folder.name })
              : t("start.searchLabel")
          }
          aria-controls={`${listId}-results`}
          placeholder={searchPlaceholder}
          onKeyDown={onSearchKeyDown}
          onChange={(event) => {
            const value = event.target.value;
            setQuery(value);
            setSelected(value.trim() ? 0 : -1);
          }}
        />
        {expandedState && (
          <span className="start-search-scope" aria-hidden="true">
            <span>{expandedState.folder.name}</span>
          </span>
        )}
      </div>

      {/* Dedicated full-page linked folder view */}
      {expandedState ? (
        <section
          className="start-panel start-folder-detail"
          aria-labelledby="start-folder-detail-title"
        >
          <div className="start-panel-head">
            <h2 id="start-folder-detail-title" className="start-panel-title">
              <Icon name="folders" size={14} />
              <span>{expandedState.folder.name}</span>
              <span className="start-panel-count">
                {expandedState.loading
                  ? t("common.loading")
                  : t("startFolders.shownCount", {
                      shown: expandedRepos.length,
                      total: expandedState.repositories.length,
                    })}
              </span>
            </h2>
            {!expandedState.error &&
              !expandedState.loading &&
              expandedState.repositories.length > 0 && (
                <div className="start-panel-tools">
                  <button
                    type="button"
                    className={`start-filter-chip${onlyPending ? " is-active" : ""}`}
                    aria-pressed={onlyPending}
                    onClick={() => {
                      setOnlyPending((value) => !value);
                      setSelected(-1);
                    }}
                  >
                    {t("startFolders.withChanges", { count: expandedPendingCount })}
                  </button>
                  {onSetFolderSort && (
                    <select
                      className="start-sort-select"
                      aria-label={t("startFolders.sortLabel")}
                      value={expandedState.folder.sort ?? "name"}
                      onChange={(event) =>
                        onSetFolderSort(
                          expandedState.folder.path,
                          event.target.value as FolderSortMode,
                        )
                      }
                    >
                      {folderSortModes.map((mode) => (
                        <option key={mode} value={mode}>
                          {t(`startFolders.sort.${mode}`)}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
          </div>

          {expandedState.loading ? (
            <div className="start-folder-skeleton" aria-busy="true">
              <Skeleton rows={6} label={t("common.loading")} />
            </div>
          ) : expandedState.error ? (
            <div className="start-folder-message" role="alert">
              <Icon name="triangle-alert" size={16} />
              <strong>{t("startFolders.unavailableTitle")}</strong>
              <p>{message(expandedState.error)}</p>
              <div className="start-folder-message-actions">
                {onRefreshFolder && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => onRefreshFolder(expandedState.folder.path)}
                  >
                    {t("common.retry")}
                  </button>
                )}
                {onUnlinkFolder && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onUnlinkFolder(expandedState.folder.path)}
                  >
                    {t("startFolders.unlink")}
                  </button>
                )}
              </div>
            </div>
          ) : expandedState.repositories.length === 0 ? (
            <div className="start-folder-message">
              <strong>{t("startFolders.emptyTitle")}</strong>
              <p>{t("startFolders.emptyDetail")}</p>
            </div>
          ) : expandedRepos.length === 0 ? (
            <p className="start-empty" role="status">
              {t("start.noMatches")}
            </p>
          ) : (
            <ul
              id={`${listId}-results`}
              role="listbox"
              className="start-list start-folder-compact-list"
            >
              {expandedRepos.map((repo, index) => {
                const isOpen = openPaths.has(repo.path);
                const info = liveStatusFor(repo.path);
                const sub = subfolderPrefix(repo);
                return (
                  <li
                    key={repo.path}
                    id={`${listId}-opt-${index}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    data-selected={index === activeIndex || undefined}
                  >
                    <button
                      type="button"
                      className="recent-repository start-compact-row"
                      disabled={busy || !desktop}
                      title={repo.path}
                      onClick={() => openOrActivate(repo.path)}
                    >
                      <RepositoryInitial name={repo.name} />
                      <strong>{repo.name}</strong>
                      <span className="recent-repository-meta">
                        {info?.branch && (
                          <span className="start-branch-inline">
                            <Icon name="git-branch" size={11} />
                            <span>{info.branch}</span>
                          </span>
                        )}
                        {sub && <small>{sub}</small>}
                      </span>
                      <StatusBadges info={info} />
                      {isOpen && (
                        <span className="start-open-tag">{t("startFolders.goToTabTag")}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : text ? (
        /* Unified deduplicated search results */
        <section
          className="start-panel recent-repositories"
          aria-labelledby="recent-repositories-title"
        >
          <div className="start-panel-head">
            <h2 id="recent-repositories-title" className="start-panel-title">
              <span>{t("start.results")}</span>
              <span className="start-panel-count">{searchItems.length}</span>
            </h2>
          </div>
          {searchItems.length ? (
            <ul id={`${listId}-results`} role="listbox" className="start-list">
              {searchItems.map((item, index) => {
                const isSelected = index === activeIndex;
                if (item.kind !== "repository") {
                  return (
                    <li
                      key={item.kind}
                      id={`${listId}-opt-${index}`}
                      role="option"
                      aria-selected={isSelected}
                      data-selected={isSelected || undefined}
                      onMouseMove={() => {
                        if (index !== activeIndex) setSelected(index);
                      }}
                    >
                      <button
                        type="button"
                        className="recent-repository start-direct"
                        disabled={busy || (item.kind === "path" && !desktop)}
                        onClick={() => runSearchItem(item)}
                      >
                        <Icon
                          name={item.kind === "clone" ? "arrow-down-to-line" : "folder-open"}
                          size={15}
                        />
                        <strong>
                          {item.kind === "clone" ? t("start.clone") : t("common.open")}
                        </strong>
                        <span className="recent-repository-meta">
                          <small>{item.text}</small>
                        </span>
                        <time />
                      </button>
                    </li>
                  );
                }
                const info = liveStatusFor(item.entry.path, item.entry.branch);
                const branch = info?.branch ?? item.entry.branch;
                return (
                  <li
                    key={item.entry.path}
                    id={`${listId}-opt-${index}`}
                    role="option"
                    aria-selected={isSelected}
                    data-selected={isSelected || undefined}
                    onMouseMove={() => {
                      if (index !== activeIndex) setSelected(index);
                    }}
                  >
                    <button
                      type="button"
                      className="recent-repository"
                      disabled={busy || !desktop}
                      title={item.entry.path}
                      onClick={() => runSearchItem(item)}
                    >
                      <RepositoryInitial name={item.entry.name} />
                      <strong>{item.entry.name}</strong>
                      <span className="recent-repository-meta">
                        {branch && (
                          <span className="start-branch-inline">
                            <Icon name="git-branch" size={11} />
                            <span>{branch}</span>
                          </span>
                        )}
                        <small>{parentFolder(item.entry.path)}</small>
                      </span>
                      <StatusBadges info={info} />
                      {item.entry.open && (
                        <span className="start-open-tag">{t("startFolders.goToTabTag")}</span>
                      )}
                      {!item.entry.open && item.entry.sourceLabel && (
                        <span className="start-source-tag">{item.entry.sourceLabel}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="start-empty" role="status">
              {t("start.noMatches")}
            </p>
          )}
        </section>
      ) : (
        /* Home overview: Block 1 = closed Recent repositories, Block 2+ = collapsible reorderable Linked project folders */
        <div className="start-sections">
          {closedRecent.length > 0 && (
            <section
              className="start-panel recent-repositories"
              aria-labelledby="recent-repositories-title"
            >
              <div className="start-panel-head">
                <h2 id="recent-repositories-title" className="start-panel-title">
                  <Icon name="clock" size={14} />
                  <span>{t("repository.recent")}</span>
                  <span className="start-panel-count">{closedRecent.length}</span>
                </h2>
              </div>
              <ul id={`${listId}-results`} role="listbox" className="start-list">
                {visibleClosedRecent.map((entry, index) => {
                  const info = liveStatusFor(entry.path, entry.branch);
                  const branch = info?.branch ?? entry.branch;
                  return (
                    <li
                      key={entry.path}
                      id={`${listId}-opt-${index}`}
                      role="option"
                      aria-selected={index === activeIndex}
                      data-selected={index === activeIndex || undefined}
                    >
                      <button
                        type="button"
                        className="recent-repository"
                        disabled={busy || !desktop}
                        title={entry.path}
                        onClick={() => openOrActivate(entry.path)}
                      >
                        <RepositoryInitial name={entry.name} />
                        <strong>{entry.name}</strong>
                        <span className="recent-repository-meta">
                          {branch && (
                            <span className="start-branch-inline">
                              <Icon name="git-branch" size={11} />
                              <span>{branch}</span>
                            </span>
                          )}
                          <small>{parentFolder(entry.path)}</small>
                        </span>
                        <StatusBadges info={info} />
                        {entry.openedAt ? (
                          <time>{formatRelativeTime(entry.openedAt, locale)}</time>
                        ) : (
                          <time />
                        )}
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        disabled={busy}
                        aria-label={t("repository.removeFromRecent", { name: entry.name })}
                        title={t("repository.removeFromRecent", { name: entry.name })}
                        onClick={() => onRemove(entry.path)}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {hiddenRecentCount > 0 && (
                <p className="start-more">{t("start.moreRecent", { count: hiddenRecentCount })}</p>
              )}
            </section>
          )}

          {linkedFolders.map((folderState, folderIndex) => {
            const { folder, loading, repositories, error } = folderState;
            const collapsed = Boolean(folder.collapsed);
            const sortMode = folder.sort ?? "name";
            const sortedRepos = sortProjectRepositories(repositories, sortMode, (path) =>
              liveStatusFor(path),
            );
            const preview = sortedRepos.slice(0, folderPreviewLimit);
            const remaining = Math.max(0, sortedRepos.length - preview.length);
            const dirtyCount = repositories.filter((repo) => hasPendingWork(repo.path)).length;
            const isDragging = dragState?.fromPath === folder.path;
            const menuOpen = openMenuFolder === folder.path;
            const dropClass =
              dragState?.targetPath === folder.path
                ? dragState.position === "before"
                  ? " is-drop-before"
                  : " is-drop-after"
                : "";

            return (
              <section
                key={folder.path}
                data-folder-panel={folder.path}
                className={`start-panel start-folder-panel${isDragging ? " is-dragging" : ""}${dropClass}`}
                aria-labelledby={`start-folder-${folderIndex}`}
              >
                <div className={`start-panel-head${collapsed ? " is-collapsed" : ""}`}>
                  <div className="start-folder-head-left">
                    {linkedFolders.length > 1 && onReorderFolder && (
                      <span
                        className="start-folder-grip"
                        title={t("startFolders.dragToReorder")}
                        onPointerDown={(event) => beginFolderDrag(event, folder.path)}
                      >
                        <Icon name="grip-vertical" size={13} />
                      </span>
                    )}
                    <button
                      type="button"
                      id={`start-folder-${folderIndex}`}
                      className="start-folder-toggle"
                      aria-expanded={!collapsed}
                      onClick={() => onToggleFolderCollapse?.(folder.path)}
                    >
                      <Icon name={collapsed ? "chevron-right" : "chevron-down"} size={13} />
                      <Icon name="folders" size={14} />
                      <span className="start-folder-name">{folder.name}</span>
                      <span className="start-folder-path">{shortenHomePath(folder.path)}</span>
                      <span className="start-panel-count">
                        {loading
                          ? t("common.loading")
                          : error
                            ? t("startFolders.unavailableShort")
                            : dirtyCount > 0
                              ? `${repositories.length} · ${t("startFolders.changedRepos", { count: dirtyCount })}`
                              : repositories.length}
                      </span>
                    </button>
                  </div>

                  <div className="start-panel-tools">
                    {linkedFolders.length > 1 && onMoveFolder && (
                      <span className="start-reorder-actions">
                        <button
                          type="button"
                          className="icon-button"
                          disabled={folderIndex === 0}
                          aria-label={t("startFolders.moveUp", { name: folder.name })}
                          title={t("startFolders.moveUp", { name: folder.name })}
                          onClick={() => onMoveFolder(folder.path, -1)}
                        >
                          <Icon name="arrow-up" size={12} />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          disabled={folderIndex === linkedFolders.length - 1}
                          aria-label={t("startFolders.moveDown", { name: folder.name })}
                          title={t("startFolders.moveDown", { name: folder.name })}
                          onClick={() => onMoveFolder(folder.path, 1)}
                        >
                          <Icon name="arrow-down" size={12} />
                        </button>
                      </span>
                    )}
                    <div
                      className="start-folder-menu-wrap"
                      ref={menuOpen ? folderMenuRef : undefined}
                    >
                      <button
                        type="button"
                        className="icon-button"
                        disabled={busy}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-label={t("startFolders.folderActions", { name: folder.name })}
                        title={t("startFolders.folderActions", { name: folder.name })}
                        onClick={() =>
                          setOpenMenuFolder((current) =>
                            current === folder.path ? null : folder.path,
                          )
                        }
                      >
                        <Icon name="ellipsis" size={14} />
                      </button>
                      {menuOpen && (
                        <div className="start-more-menu" role="menu">
                          {onSetFolderSort && (
                            <>
                              <div className="start-menu-label">{t("startFolders.sortLabel")}</div>
                              {folderSortModes.map((mode) => (
                                <button
                                  key={mode}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={sortMode === mode}
                                  onClick={() => {
                                    setOpenMenuFolder(null);
                                    onSetFolderSort(folder.path, mode);
                                  }}
                                >
                                  <span className="start-menu-check">
                                    {sortMode === mode && <Icon name="check" size={12} />}
                                  </span>
                                  <span>{t(`startFolders.sort.${mode}`)}</span>
                                </button>
                              ))}
                              <div className="start-menu-divider" role="separator" />
                            </>
                          )}
                          {onOpenFolder && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuFolder(null);
                                onOpenFolder(folder.path);
                              }}
                            >
                              <Icon name="list" size={13} />
                              <span>{t("startFolders.openList")}</span>
                            </button>
                          )}
                          {onRefreshFolder && (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={!desktop}
                              onClick={() => {
                                setOpenMenuFolder(null);
                                onRefreshFolder(folder.path);
                              }}
                            >
                              <Icon name="refresh-cw" size={13} />
                              <span>{t("startFolders.refreshList")}</span>
                            </button>
                          )}
                          {onUnlinkFolder && (
                            <button
                              type="button"
                              role="menuitem"
                              className="is-danger"
                              onClick={() => {
                                setOpenMenuFolder(null);
                                onUnlinkFolder(folder.path);
                              }}
                            >
                              <Icon name="x" size={13} />
                              <span>{t("startFolders.unlink")}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {!collapsed &&
                  (loading ? (
                    <div className="start-folder-skeleton" aria-busy="true">
                      <Skeleton rows={3} label={t("common.loading")} />
                    </div>
                  ) : error ? (
                    <div className="start-folder-message" role="alert">
                      <Icon name="triangle-alert" size={15} />
                      <strong>{t("startFolders.unavailableTitle")}</strong>
                      <p>{message(error)}</p>
                      <div className="start-folder-message-actions">
                        {onRefreshFolder && (
                          <button
                            type="button"
                            className="primary"
                            disabled={busy}
                            onClick={() => onRefreshFolder(folder.path)}
                          >
                            {t("common.retry")}
                          </button>
                        )}
                        {onUnlinkFolder && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onUnlinkFolder(folder.path)}
                          >
                            {t("startFolders.unlink")}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : repositories.length === 0 ? (
                    <div className="start-folder-message">
                      <strong>{t("startFolders.emptyTitle")}</strong>
                      <p>{t("startFolders.emptyDetail")}</p>
                    </div>
                  ) : (
                    <>
                      <div className="start-folder-grid">
                        {preview.map((repo) => {
                          const isOpen = openPaths.has(repo.path);
                          const info = liveStatusFor(repo.path);
                          const sub = subfolderPrefix(repo);
                          return (
                            <button
                              key={repo.path}
                              type="button"
                              className={`start-folder-cell${isOpen ? " is-open" : ""}`}
                              disabled={busy || !desktop}
                              title={repo.path}
                              onClick={() => openOrActivate(repo.path)}
                            >
                              <span className="start-folder-cell-top">
                                <RepositoryInitial name={repo.name} />
                                <span className="start-folder-cell-name">{repo.name}</span>
                                {sub && <span className="start-folder-cell-sub">{sub}</span>}
                                {isOpen && (
                                  <span className="start-open-tag">{t("start.openTag")}</span>
                                )}
                              </span>
                              <span className="start-folder-cell-mid">
                                <span className="start-folder-cell-branch">
                                  {info?.branch && (
                                    <>
                                      <Icon name="git-branch" size={11} />
                                      <span>{info.branch}</span>
                                    </>
                                  )}
                                </span>
                                <StatusBadges info={info} />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {remaining > 0 && onOpenFolder && (
                        <div className="start-panel-foot">
                          <span>
                            {t("startFolders.showingOrder", {
                              shown: preview.length,
                              total: repositories.length,
                              sort: t(`startFolders.sort.${sortMode}`),
                            })}
                          </span>
                          <button
                            type="button"
                            className="start-foot-link"
                            disabled={busy}
                            onClick={() => onOpenFolder(folder.path)}
                          >
                            <span>{t("startFolders.showAll", { count: repositories.length })}</span>
                            <Icon name="chevron-right" size={12} />
                          </button>
                        </div>
                      )}
                    </>
                  ))}
              </section>
            );
          })}
        </div>
      )}

      {desktop &&
        !expandedState &&
        (linkedFolders.length > 0 && onLinkFolder ? (
          <div className="start-bottom-bar">
            <button
              type="button"
              className="start-link-more"
              disabled={busy}
              onClick={onLinkFolder}
            >
              <Icon name="folder-plus" size={13} />
              <span>{t("startFolders.linkAnother")}</span>
            </button>
            <p className="hint start-drop-inline">{t("start.dropHint")}</p>
          </div>
        ) : (
          <p className="hint start-drop">{t("start.dropHint")}</p>
        ))}
    </>
  );
}
