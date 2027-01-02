import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import ResizeHandle from "./ResizeHandle";
import { useLayoutValue } from "./LayoutPreferences";
import { showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import { nextItemIndex } from "./keyboard";
import { ProviderBadge, type UnifiedRemote } from "./PipelineShared";
import { useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import { useForgejoPreferences } from "./forgejoPreferences";
import { type GitHubRemote } from "./github";
import { type GitLabRemote } from "./gitlab";
import { type ForgejoRemote } from "./forgejo";
import MarkdownContent from "./MarkdownContent";
import {
  collectIssueFacets,
  filterIssuesLocally,
  forgeIssueError,
  issuesCommandNames,
  safeIssueUrl,
  slugifyIssueBranch,
  UNASSIGNED_FILTER,
  type ForgeIssueError,
  type IssueDetail,
  type IssueJumpTarget,
  type IssueLabel,
  type IssueProvider,
  type IssuePage,
  type IssueQuery,
  type IssueStateFilter,
  type IssueSummary,
} from "./issues";
import "./GitLab.css";
import "./IssuesPanel.css";

type IssueRemote = UnifiedRemote & { provider: IssueProvider };

const selectionStorageKey = "gitilla.issuesSelection";
const MAX_CACHED_DETAILS = 30;

function setIfJsonChanged<T>(setter: Dispatch<SetStateAction<T | null>>, next: NoInfer<T>) {
  setter((prev) => (prev !== null && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameLabelArray(a: IssueLabel[], b: IssueLabel[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (v, i) =>
        v.name === b[i].name && v.color === b[i].color && v.description === b[i].description,
    )
  );
}

function readSavedSelection(
  repositoryPath: string,
): { provider: IssueProvider; remote: string } | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(selectionStorageKey) ?? "null");
    const entry = parsed?.[repositoryPath];
    if (
      entry &&
      (entry.provider === "github" ||
        entry.provider === "gitlab" ||
        entry.provider === "forgejo") &&
      typeof entry.remote === "string"
    ) {
      return entry;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function saveSelection(repositoryPath: string, provider: IssueProvider, remote: string) {
  try {
    const parsed = JSON.parse(localStorage.getItem(selectionStorageKey) ?? "{}");
    const next =
      parsed && typeof parsed === "object"
        ? { ...parsed, [repositoryPath]: { provider, remote } }
        : { [repositoryPath]: { provider, remote } };
    localStorage.setItem(selectionStorageKey, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function IssueStateGlyph({ state, size = 14 }: { state: string; size?: number }) {
  const isOpen = state === "open";
  return (
    <span className="issue-state-glyph" data-state={isOpen ? "open" : "closed"} aria-hidden="true">
      {isOpen ? (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" />
        </svg>
      ) : (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      )}
    </span>
  );
}

function setBoundedDetail(map: Map<string, IssueDetail>, key: string, value: IssueDetail) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHED_DETAILS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function formatErrorMessage(
  provider: IssueProvider,
  error: ForgeIssueError,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const prefix =
    provider === "github"
      ? "github.error."
      : provider === "forgejo"
        ? "forgejo.error."
        : "gitlab.error.";
  const key = `${prefix}${error.code}`;
  const translated = t(key);
  return translated !== key ? translated : t("issues.error.loadFailed");
}

function initialOf(username: string): string {
  const clean = username.trim().replace(/^@/, "");
  return clean ? clean[0].toUpperCase() : "?";
}

function formatAssociation(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized === "none") return null;
  return normalized.replace(/_/g, " ");
}

export default function IssuesPanel({
  repositoryPath,
  bare,
  gitActionsDisabled = false,
  worktreeDisabled = false,
  visible,
  refreshRevision,
  jumpTarget = null,
  onJumpHandled,
  onCreateBranch,
  onCreateWorktree,
  onInsertCommitRef,
  onSettings,
  onClose,
}: {
  repositoryPath: string;
  bare: boolean;
  gitActionsDisabled?: boolean;
  worktreeDisabled?: boolean;
  visible: boolean;
  refreshRevision: number;
  jumpTarget?: IssueJumpTarget | null;
  onJumpHandled?: () => void;
  onCreateBranch: (suggestedName: string) => void;
  onCreateWorktree: (suggestedBranch: string) => void;
  onInsertCommitRef: (issueNumber: number) => void;
  onSettings: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const glPreferences = useGitLabPreferences();
  const ghPreferences = useGitHubPreferences();
  const fjPreferences = useForgejoPreferences();
  const [listSize, setListSize] = useLayoutValue("issuesListSize");
  const [pickedRemote, setPickedRemote] = useState<{
    provider: IssueProvider;
    remote: string;
  } | null>(() => readSavedSelection(repositoryPath));
  const [glRemotes, setGlRemotes] = useState<GitLabRemote[] | null>(null);
  const [ghRemotes, setGhRemotes] = useState<GitHubRemote[] | null>(null);
  const [fjRemotes, setFjRemotes] = useState<ForgejoRemote[] | null>(null);
  const [discoveryError, setDiscoveryError] = useState<ForgeIssueError | null>(null);

  const [stateFilter, setStateFilter] = useState<IssueStateFilter>("open");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [labelFilter, setLabelFilter] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [pageHistory, setPageHistory] = useState<number[]>([1]);
  const pageNumber = pageHistory[pageHistory.length - 1] ?? 1;
  const resetPaging = useCallback(
    () => setPageHistory((prev) => (prev.length === 1 && prev[0] === 1 ? prev : [1])),
    [],
  );
  const [refreshTick, setRefreshTick] = useState(0);

  const [pageState, setPageState] = useState<{ key: string; value: IssuePage } | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<ForgeIssueError | null>(null);
  const [knownLabels, setKnownLabels] = useState<IssueLabel[]>([]);
  const [knownAssignees, setKnownAssignees] = useState<string[]>([]);

  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [detailState, setDetailState] = useState<{ key: string; value: IssueDetail } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ForgeIssueError | null>(null);

  const detailCache = useRef(new Map<string, IssueDetail>());
  const discoveredKeyRef = useRef("");
  const lastFetchedListSig = useRef("");
  const prevScopeRef = useRef<{ repo: string; remoteKey: string } | null>(null);
  const listRequestId = useRef(0);
  const detailRequestId = useRef(0);
  const rowsRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastHandledJumpId = useRef<number | null>(null);

  const savedGl = glPreferences.repositories[repositoryPath];
  const savedGh = ghPreferences.repositories[repositoryPath];
  const savedFj = fjPreferences.repositories[repositoryPath];

  // Debounce search text before issuing remote forge queries; reset pagination in the same transition.
  useEffect(() => {
    const next = searchInput.trim();
    if (next === debouncedSearch) return;
    const timer = window.setTimeout(() => {
      resetPaging();
      setDebouncedSearch(next);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedSearch, resetPaging]);

  // Esc (bubble phase, matching Pipelines/Workflows) clears non-empty search first, otherwise closes Issues.
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      if (document.activeElement === searchInputRef.current && searchInput) {
        setSearchInput("");
        setDebouncedSearch("");
        resetPaging();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, onClose, searchInput, resetPaging]);

  const glInstancesKey = JSON.stringify(glPreferences.connections.map((c) => c.instance));
  const ghInstancesKey = JSON.stringify(ghPreferences.connections.map((c) => c.instance));
  const fjInstancesKey = JSON.stringify(fjPreferences.connections.map((c) => c.instance));
  const discoveryKey = `${repositoryPath}|${glInstancesKey}|${ghInstancesKey}|${fjInstancesKey}|${refreshRevision}`;

  useEffect(() => {
    if (!visible || discoveredKeyRef.current === discoveryKey) return;
    let active = true;
    Promise.allSettled([
      invoke<GitLabRemote[]>("gitlab_remotes", {
        path: repositoryPath,
        instances: JSON.parse(glInstancesKey),
      }),
      invoke<GitHubRemote[]>("github_remotes", {
        path: repositoryPath,
        instances: JSON.parse(ghInstancesKey),
      }),
      invoke<ForgejoRemote[]>("forgejo_remotes", {
        path: repositoryPath,
        instances: JSON.parse(fjInstancesKey),
      }),
    ]).then(([glRes, ghRes, fjRes]) => {
      if (!active) return;
      if (glRes.status === "fulfilled") setIfJsonChanged(setGlRemotes, glRes.value);
      if (ghRes.status === "fulfilled") setIfJsonChanged(setGhRemotes, ghRes.value);
      if (fjRes.status === "fulfilled") setIfJsonChanged(setFjRemotes, fjRes.value);
      if (
        glRes.status === "rejected" &&
        ghRes.status === "rejected" &&
        fjRes.status === "rejected"
      ) {
        setDiscoveryError(forgeIssueError("github", ghRes.reason));
      } else {
        discoveredKeyRef.current = discoveryKey;
        setDiscoveryError((prev) => (prev ? null : prev));
        if (glRes.status === "rejected") setIfJsonChanged(setGlRemotes, []);
        if (ghRes.status === "rejected") setIfJsonChanged(setGhRemotes, []);
        if (fjRes.status === "rejected") setIfJsonChanged(setFjRemotes, []);
      }
    });
    return () => {
      active = false;
    };
  }, [repositoryPath, visible, glInstancesKey, ghInstancesKey, fjInstancesKey, discoveryKey]);

  const remotesLoaded = glRemotes !== null && ghRemotes !== null && fjRemotes !== null;

  const unifiedRemotes = useMemo<IssueRemote[]>(() => {
    const list: IssueRemote[] = [];
    for (const r of ghRemotes ?? []) {
      const inst = savedGh?.bindings[r.name] ?? r.instance;
      if (inst)
        list.push({
          provider: "github",
          name: r.name,
          host: r.host,
          project: r.project,
          instance: inst,
        });
    }
    for (const r of glRemotes ?? []) {
      const inst = savedGl?.bindings[r.name] ?? r.instance;
      if (inst && !list.some((u) => u.name === r.name && u.provider === "gitlab")) {
        list.push({
          provider: "gitlab",
          name: r.name,
          host: r.host,
          project: r.project,
          instance: inst,
        });
      }
    }
    for (const r of fjRemotes ?? []) {
      const inst = savedFj?.bindings[r.name] ?? r.instance;
      if (inst && !list.some((u) => u.name === r.name && u.provider === "forgejo")) {
        list.push({
          provider: "forgejo",
          name: r.name,
          host: r.host,
          project: r.project,
          instance: inst,
        });
      }
    }
    return list;
  }, [ghRemotes, glRemotes, fjRemotes, savedGh, savedGl, savedFj]);

  const activeRemote = useMemo<IssueRemote | undefined>(() => {
    if (jumpTarget?.remote) {
      const exact = unifiedRemotes.find(
        (u) =>
          u.name === jumpTarget.remote &&
          (!jumpTarget.provider || u.provider === jumpTarget.provider),
      );
      if (exact) return exact;
    }
    if (pickedRemote) {
      const exact = unifiedRemotes.find(
        (u) => u.provider === pickedRemote.provider && u.name === pickedRemote.remote,
      );
      if (exact) return exact;
    }
    if (savedGh?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "github" && u.name === savedGh.remote,
      );
      if (match) return match;
    }
    if (savedGl?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "gitlab" && u.name === savedGl.remote,
      );
      if (match) return match;
    }
    if (savedFj?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "forgejo" && u.name === savedFj.remote,
      );
      if (match) return match;
    }
    return unifiedRemotes.find((u) => u.name === "origin") ?? unifiedRemotes[0];
  }, [unifiedRemotes, pickedRemote, savedGh, savedGl, savedFj, jumpTarget]);

  const activeProvider = activeRemote?.provider ?? null;
  const activeRemoteName = activeRemote?.name ?? "";
  const activeInstance = activeRemote?.instance ?? "";
  const remoteKey = activeProvider ? `${activeProvider}:${activeRemoteName}:${activeInstance}` : "";

  // Reset per-remote caches and invalidate in-flight requests when switching remote or repository.
  useEffect(() => {
    const prev = prevScopeRef.current;
    prevScopeRef.current = { repo: repositoryPath, remoteKey };
    if (!prev || (prev.repo === repositoryPath && !prev.remoteKey)) return;
    ++listRequestId.current;
    ++detailRequestId.current;
    lastFetchedListSig.current = "";
    setPageState(null);
    setListError(null);
    setDetailState(null);
    setDetailError(null);
    setDetailLoading(false);
    setSelectedNumber(null);
    setKnownLabels((rows) => (rows.length ? [] : rows));
    setKnownAssignees((rows) => (rows.length ? [] : rows));
    resetPaging();
    detailCache.current.clear();
  }, [remoteKey, repositoryPath, resetPaging]);

  // Handle jump target (v2 readiness: clicking #N in commit graph).
  useEffect(() => {
    if (!jumpTarget || jumpTarget.id === lastHandledJumpId.current) return;
    lastHandledJumpId.current = jumpTarget.id;
    setSelectedNumber(jumpTarget.number);
    onJumpHandled?.();
  }, [jumpTarget, onJumpHandled]);

  const listQueryKey = remoteKey
    ? JSON.stringify([
        repositoryPath,
        remoteKey,
        stateFilter,
        debouncedSearch,
        labelFilter,
        assigneeFilter,
        pageNumber,
      ])
    : "";
  const listFetchSig = listQueryKey
    ? `${listQueryKey}|${glInstancesKey}|${ghInstancesKey}|${fjInstancesKey}|${refreshTick}|${refreshRevision}`
    : "";
  const page = pageState && pageState.key === listQueryKey ? pageState.value : null;
  const listPending = Boolean(remoteKey) && !page && !listError;

  // Fetch issues list from the active forge.
  useEffect(() => {
    if (!visible || !activeProvider || !listQueryKey) return;
    if (lastFetchedListSig.current === listFetchSig) return;
    const reqId = ++listRequestId.current;
    const { list } = issuesCommandNames(activeProvider);
    const query: IssueQuery = {
      state: stateFilter,
      search: debouncedSearch,
      label: labelFilter,
      assignee: assigneeFilter,
      page: pageNumber,
    };
    setListLoading(true);
    setListError(null);
    invoke<IssuePage>(list, {
      target: { path: repositoryPath, remote: activeRemoteName, instance: activeInstance },
      query,
    })
      .then((result) => {
        if (listRequestId.current !== reqId) return;
        lastFetchedListSig.current = listFetchSig;
        setPageState({ key: listQueryKey, value: result });
        const nextVisible = filterIssuesLocally(result.items, {
          search: "",
          label: labelFilter,
          assignee: assigneeFilter,
        });
        if (nextVisible.length > 0) {
          setSelectedNumber((prev) =>
            prev !== null && nextVisible.some((item) => item.number === prev)
              ? prev
              : nextVisible[0].number,
          );
        }
        const facets = collectIssueFacets(result.items);
        setKnownLabels((prev) => {
          const map = new Map<string, IssueLabel>();
          for (const entry of prev) map.set(entry.name.toLowerCase(), entry);
          for (const entry of facets.labels) map.set(entry.name.toLowerCase(), entry);
          const next = [...map.values()].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
          );
          return sameLabelArray(prev, next) ? prev : next;
        });
        setKnownAssignees((prev) => {
          const set = new Set([...prev, ...facets.assignees]);
          const next = [...set].sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: "base" }),
          );
          return sameStringArray(prev, next) ? prev : next;
        });
      })
      .catch((cause) => {
        if (listRequestId.current !== reqId) return;
        setListError(forgeIssueError(activeProvider, cause));
      })
      .finally(() => {
        if (listRequestId.current === reqId) setListLoading(false);
      });
  }, [
    visible,
    activeProvider,
    activeRemoteName,
    activeInstance,
    remoteKey,
    repositoryPath,
    stateFilter,
    debouncedSearch,
    labelFilter,
    assigneeFilter,
    pageNumber,
    listQueryKey,
    listFetchSig,
  ]);

  const isTypingSearch = searchInput.trim() !== debouncedSearch;

  // Apply local text filtering only while typing (before the server search returns),
  // so body matches and forge search qualifiers from the server are never discarded.
  const visibleItems = useMemo(
    () =>
      filterIssuesLocally(page?.items ?? [], {
        search: isTypingSearch ? searchInput : "",
        label: labelFilter,
        assignee: assigneeFilter,
      }),
    [page, isTypingSearch, searchInput, labelFilter, assigneeFilter],
  );

  // Auto-select the first visible issue when none is chosen or the current selection disappeared.
  useEffect(() => {
    if (!visibleItems.length || isTypingSearch) return;
    if (selectedNumber === null || !visibleItems.some((item) => item.number === selectedNumber)) {
      setSelectedNumber(visibleItems[0].number);
    }
  }, [visibleItems, selectedNumber, isTypingSearch]);

  const detail = detailState && detailState.key === remoteKey ? detailState.value : null;

  // Fetch full issue body & comments for the selected issue.
  useEffect(() => {
    if (!visible || !activeProvider || !selectedNumber) {
      ++detailRequestId.current;
      if (!selectedNumber) setDetailState((prev) => (prev ? null : prev));
      setDetailError((prev) => (prev ? null : prev));
      setDetailLoading(false);
      return;
    }
    const cacheKey = `${remoteKey}#${selectedNumber}`;
    const cached = detailCache.current.get(cacheKey);
    if (cached) {
      ++detailRequestId.current;
      setDetailState((prev) =>
        prev && prev.key === remoteKey && prev.value === cached
          ? prev
          : { key: remoteKey, value: cached },
      );
      setDetailError((prev) => (prev ? null : prev));
      setDetailLoading(false);
      return;
    }
    const reqId = ++detailRequestId.current;
    const { detail: detailCmd } = issuesCommandNames(activeProvider);
    setDetailLoading(true);
    setDetailError(null);
    invoke<IssueDetail>(detailCmd, {
      target: { path: repositoryPath, remote: activeRemoteName, instance: activeInstance },
      number: selectedNumber,
    })
      .then((result) => {
        if (detailRequestId.current !== reqId) return;
        setBoundedDetail(detailCache.current, cacheKey, result);
        setDetailState({ key: remoteKey, value: result });
      })
      .catch((cause) => {
        if (detailRequestId.current !== reqId) return;
        setDetailError(forgeIssueError(activeProvider, cause));
      })
      .finally(() => {
        if (detailRequestId.current === reqId) setDetailLoading(false);
      });
  }, [
    visible,
    activeProvider,
    activeRemoteName,
    activeInstance,
    remoteKey,
    repositoryPath,
    selectedNumber,
    refreshTick,
  ]);

  const handleRefresh = useCallback(() => {
    detailCache.current.clear();
    lastFetchedListSig.current = "";
    setRefreshTick((n) => n + 1);
  }, []);

  const hasFilters = Boolean(searchInput.trim() || labelFilter || assigneeFilter);
  const clearFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setLabelFilter("");
    setAssigneeFilter("");
    resetPaging();
  };

  const selectedSummary: IssueSummary | null = useMemo(() => {
    if (detail && detail.issue.number === selectedNumber) return detail.issue;
    return visibleItems.find((item) => item.number === selectedNumber) ?? null;
  }, [detail, visibleItems, selectedNumber]);

  const openInBrowser = (url: string) => {
    if (!activeRemote) return;
    const safe = safeIssueUrl(activeRemote.provider, url, activeRemote.instance);
    if (!safe) {
      showToast({ error: true, text: t("issues.error.openFailed") });
      return;
    }
    void openUrl(safe).catch(() => showToast({ error: true, text: t("issues.error.openFailed") }));
  };

  const copyRef = (number: number) => {
    const ref = `#${number}`;
    void navigator.clipboard.writeText(ref).then(
      () => showToast({ text: t("issues.refCopied", { ref }) }),
      () => showToast({ error: true, text: t("issues.error.copyFailed") }),
    );
  };

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!visibleItems.length || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)
      return;
    event.preventDefault();
    const index = visibleItems.findIndex((item) => item.number === selectedNumber);
    const next = nextItemIndex(index, visibleItems.length, event.key === "ArrowUp");
    const target = visibleItems[next];
    if (target) {
      setSelectedNumber(target.number);
      rowsRef.current
        ?.querySelector<HTMLButtonElement>(`[data-issue-number="${target.number}"]`)
        ?.focus({ preventScroll: true });
    }
  };

  const suggestedBranch = selectedSummary ? slugifyIssueBranch(selectedSummary) : "";
  const branchActionDisabled = bare || gitActionsDisabled;
  const worktreeActionDisabled = bare || worktreeDisabled;
  const gitActionsTitle = bare
    ? t("issues.actions.bareDisabled")
    : gitActionsDisabled
      ? t("issues.actions.busyDisabled")
      : undefined;
  const worktreeActionTitle = bare
    ? t("issues.actions.bareDisabled")
    : worktreeDisabled
      ? t("issues.actions.busyDisabled")
      : undefined;

  return (
    <section className="issues-view" aria-label={t("issues.title")} hidden={!visible}>
      <header className="issues-bar">
        <div className="issues-bar-left">
          <button type="button" className="issues-back" onClick={onClose}>
            <Icon name="arrow-left" size={14} />
            <span>{t("issues.back")}</span>
            <kbd>Esc</kbd>
          </button>
          <span className="issues-divider" aria-hidden="true" />
          <div className="issues-breadcrumb">
            <h2>{t("issues.title")}</h2>
            {activeRemote && (
              <>
                <span className="issues-slash" aria-hidden="true">
                  /
                </span>
                <span
                  className="issues-project"
                  title={`${activeRemote.host}/${activeRemote.project}`}
                >
                  {activeRemote.project}
                </span>
                <ProviderBadge provider={activeRemote.provider} />
              </>
            )}
          </div>
        </div>
        <div className="issues-bar-actions">
          {activeRemote && (
            <span className="issues-sync-pill" role="status">
              <span
                className={`issues-sync-dot${listLoading || listPending || detailLoading ? " is-busy" : ""}`}
                aria-hidden="true"
              />
              {listLoading || listPending
                ? t("common.loading")
                : t("issues.countSummary", { count: visibleItems.length })}
            </span>
          )}
          <button
            type="button"
            className="issues-bar-icon"
            disabled={!activeRemote || listLoading}
            aria-label={t("issues.refresh")}
            title={t("issues.refresh")}
            onClick={handleRefresh}
          >
            <Icon name="refresh-cw" size={14} />
          </button>
          <button
            type="button"
            className="issues-bar-icon"
            aria-label={t("issues.settings")}
            title={t("issues.settings")}
            onClick={onSettings}
          >
            <Icon name="settings-2" size={14} />
          </button>
        </div>
      </header>

      {!remotesLoaded ? (
        <div className="pipelines-empty-stage">
          <Skeleton rows={4} label={t("common.loading")} />
        </div>
      ) : !activeRemote ? (
        <div className="pipelines-empty-stage">
          <div className="pipelines-connect-card">
            <div className="pipelines-connect-head">
              <span className="dialog-glyph">
                <Icon name="circle-dot" size={16} />
              </span>
              <div>
                <h3>{t("issues.connect.title")}</h3>
                <p>{t("issues.connect.description")}</p>
              </div>
            </div>
            {discoveryError && (
              <div className="issues-error" role="alert">
                {t("issues.error.discoveryFailed")}
              </div>
            )}
            <p className="pipelines-connect-hint">{t("issues.connect.hint")}</p>
            <div className="pipelines-connect-actions">
              <button type="button" className="primary" onClick={onSettings}>
                <Icon name="settings-2" size={13} />
                <span>{t("issues.connect.openSettings")}</span>
              </button>
              <button type="button" onClick={onClose}>
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          className="issues-body"
          style={{ "--issues-list-size": `${listSize}%` } as CSSProperties}
        >
          <aside className="issues-list" aria-label={t("issues.listLabel")}>
            <div className="issues-sidebar-controls">
              <div
                className="issues-state-filter"
                role="group"
                aria-label={t("issues.filter.stateLabel")}
              >
                {(["open", "closed", "all"] as const).map((state) => (
                  <button
                    key={state}
                    type="button"
                    aria-pressed={stateFilter === state}
                    onClick={() => {
                      resetPaging();
                      setStateFilter(state);
                    }}
                  >
                    {t(`issues.filter.${state}`)}
                  </button>
                ))}
              </div>

              <label className="issues-search">
                <Icon name="search" size={13} />
                <span className="sr-only">{t("issues.filter.searchLabel")}</span>
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchInput}
                  placeholder={t("issues.filter.searchPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setSearchInput(event.target.value)}
                />
                {searchInput && (
                  <button
                    type="button"
                    className="issues-search-clear"
                    aria-label={t("issues.filter.clearSearch")}
                    onClick={() => {
                      setSearchInput("");
                      setDebouncedSearch("");
                      resetPaging();
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                )}
              </label>

              <div className="issues-facet-row">
                <select
                  className={`issues-facet-select${labelFilter ? " is-filtered" : ""}`}
                  aria-label={t("issues.filter.label")}
                  value={labelFilter}
                  onChange={(event) => {
                    resetPaging();
                    setLabelFilter(event.target.value);
                  }}
                >
                  <option value="">{t("issues.filter.allLabels")}</option>
                  {labelFilter && !knownLabels.some((l) => l.name === labelFilter) && (
                    <option value={labelFilter}>{labelFilter}</option>
                  )}
                  {knownLabels.map((label) => (
                    <option key={label.name} value={label.name}>
                      {label.name}
                    </option>
                  ))}
                </select>

                <select
                  className={`issues-facet-select${assigneeFilter ? " is-filtered" : ""}`}
                  aria-label={t("issues.filter.assignee")}
                  value={assigneeFilter}
                  onChange={(event) => {
                    resetPaging();
                    setAssigneeFilter(event.target.value);
                  }}
                >
                  <option value="">{t("issues.filter.allAssignees")}</option>
                  <option value={UNASSIGNED_FILTER}>{t("issues.filter.unassigned")}</option>
                  {assigneeFilter &&
                    assigneeFilter !== UNASSIGNED_FILTER &&
                    !knownAssignees.includes(assigneeFilter) && (
                      <option value={assigneeFilter}>@{assigneeFilter}</option>
                    )}
                  {knownAssignees.map((username) => (
                    <option key={username} value={username}>
                      @{username}
                    </option>
                  ))}
                </select>
              </div>

              {hasFilters && (
                <div className="issues-active-filters">
                  <span>{t("issues.filter.activeCount", { count: visibleItems.length })}</span>
                  <button type="button" className="issues-clear-filters" onClick={clearFilters}>
                    {t("issues.filter.reset")}
                  </button>
                </div>
              )}
            </div>

            {listError && (
              <div className="issues-error" role="alert">
                {formatErrorMessage(activeRemote.provider, listError, t)}
                {listError.reason && <pre>{listError.reason}</pre>}
              </div>
            )}

            <div className="issues-rows" ref={rowsRef} onKeyDown={handleListKeyDown}>
              {(listLoading || listPending) && !page ? (
                <Skeleton rows={6} label={t("common.loading")} />
              ) : visibleItems.length === 0 ? (
                <div className="pipelines-empty">
                  <Icon name="circle-dot" size={22} />
                  <h3>{t("issues.empty.title")}</h3>
                  <p>
                    {hasFilters
                      ? t("issues.empty.filteredDescription")
                      : t("issues.empty.description")}
                  </p>
                  {hasFilters && (
                    <button type="button" onClick={clearFilters}>
                      {t("issues.filter.reset")}
                    </button>
                  )}
                </div>
              ) : (
                visibleItems.map((issue) => {
                  const updatedMs = Date.parse(issue.updatedAt ?? issue.createdAt);
                  const relative = Number.isFinite(updatedMs)
                    ? formatRelativeTime(updatedMs, locale)
                    : "";
                  return (
                    <button
                      key={issue.number}
                      type="button"
                      className="issue-row"
                      data-issue-number={issue.number}
                      aria-pressed={selectedNumber === issue.number}
                      onClick={() => setSelectedNumber(issue.number)}
                    >
                      <IssueStateGlyph state={issue.state} size={14} />
                      <span className="issue-row-body">
                        <span className="issue-row-title">{issue.title}</span>
                        {issue.labels.length > 0 && (
                          <span className="issue-labels">
                            {issue.labels.slice(0, 4).map((label) => (
                              <span
                                key={label.name}
                                className="issue-label-pill"
                                style={
                                  label.color
                                    ? ({ "--label-color": label.color } as CSSProperties)
                                    : undefined
                                }
                                title={label.description ?? label.name}
                              >
                                {label.name}
                              </span>
                            ))}
                          </span>
                        )}
                        <span className="issue-row-meta">
                          <span className="issue-row-num">#{issue.number}</span>
                          {issue.author && (
                            <span className="issue-row-author">@{issue.author.username}</span>
                          )}
                          {relative && <span className="issue-row-time">· {relative}</span>}
                          {issue.commentsCount > 0 && (
                            <span
                              className="issue-row-comments"
                              title={t("issues.commentsCount", { count: issue.commentsCount })}
                            >
                              <Icon name="message-square" size={11} />
                              {issue.commentsCount}
                            </span>
                          )}
                          {issue.assignees[0] && (
                            <span
                              className="issue-avatar-dot"
                              title={t("issues.assignedTo", {
                                users: issue.assignees.map((u) => `@${u.username}`).join(", "),
                              })}
                            >
                              {initialOf(issue.assignees[0].username)}
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <footer className="issues-footer">
              {(pageHistory.length > 1 || page?.nextPage) && (
                <div className="issues-pagination">
                  <button
                    type="button"
                    disabled={pageHistory.length <= 1 || listLoading}
                    onClick={() =>
                      setPageHistory((stack) => (stack.length > 1 ? stack.slice(0, -1) : stack))
                    }
                  >
                    ← {t("issues.pagination.prev")}
                  </button>
                  <span>{t("issues.pagination.page", { page: pageHistory.length })}</span>
                  <button
                    type="button"
                    disabled={!page?.nextPage || listLoading}
                    onClick={() => {
                      const next = page?.nextPage;
                      if (next && next > pageNumber) setPageHistory((stack) => [...stack, next]);
                    }}
                  >
                    {t("issues.pagination.next")} →
                  </button>
                </div>
              )}
              <div className="pipelines-remote-pill">
                <Icon name="cloud" size={12} />
                {unifiedRemotes.length > 1 ? (
                  <select
                    aria-label={t("issues.selectRemote")}
                    value={`${activeRemote.provider}:${activeRemote.name}`}
                    onChange={(event) => {
                      const [provider, ...rest] = event.target.value.split(":");
                      const name = rest.join(":");
                      if (
                        provider === "github" ||
                        provider === "gitlab" ||
                        provider === "forgejo"
                      ) {
                        setPickedRemote({ provider, remote: name });
                        saveSelection(repositoryPath, provider, name);
                      }
                    }}
                  >
                    {unifiedRemotes.map((entry) => (
                      <option
                        key={`${entry.provider}:${entry.name}`}
                        value={`${entry.provider}:${entry.name}`}
                      >
                        {entry.name} · {entry.host}/{entry.project}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span
                    className="pipelines-remote-label"
                    title={`${activeRemote.name} · ${activeRemote.host}/${activeRemote.project}`}
                  >
                    {activeRemote.name} · {activeRemote.host}/{activeRemote.project}
                  </span>
                )}
              </div>
            </footer>
          </aside>

          <ResizeHandle
            className="issues-resizer"
            label={t("issues.resizeList")}
            orientation="vertical"
            value={listSize}
            min={22}
            max={50}
            onChange={setListSize}
          />

          <div className="issue-detail">
            {!selectedSummary ? (
              (listLoading || listPending) && !page ? (
                <div className="issue-detail-scroll">
                  <div className="issue-body-card">
                    <Skeleton rows={5} label={t("common.loading")} />
                  </div>
                </div>
              ) : (
                <div className="issues-empty-detail">
                  <Icon name="circle-dot" size={28} />
                  <h4>{t("issues.detail.noneTitle")}</h4>
                  <p>{t("issues.detail.noneDescription")}</p>
                </div>
              )
            ) : (
              <>
                <header className="issue-detail-header">
                  <div className="issue-detail-kicker">
                    <span
                      className="issue-status-badge"
                      data-state={selectedSummary.state === "open" ? "open" : "closed"}
                    >
                      <IssueStateGlyph state={selectedSummary.state} size={12} />
                      {t(
                        selectedSummary.state === "open"
                          ? "issues.state.open"
                          : selectedSummary.stateReason === "not_planned"
                            ? "issues.state.closedNotPlanned"
                            : "issues.state.closed",
                      )}
                    </span>
                    <span className="issue-detail-num">#{selectedSummary.number}</span>
                    <span className="issue-detail-byline">
                      {selectedSummary.author && (
                        <>
                          {t("issues.openedBy")} <strong>@{selectedSummary.author.username}</strong>
                        </>
                      )}
                      {(() => {
                        const ms = Date.parse(
                          selectedSummary.updatedAt ?? selectedSummary.createdAt,
                        );
                        return Number.isFinite(ms)
                          ? ` · ${t("issues.updatedRelative", { time: formatRelativeTime(ms, locale) })}`
                          : "";
                      })()}
                    </span>
                    <button
                      type="button"
                      className="issue-open-browser"
                      disabled={
                        !safeIssueUrl(
                          activeRemote.provider,
                          selectedSummary.webUrl,
                          activeRemote.instance,
                        )
                      }
                      onClick={() => openInBrowser(selectedSummary.webUrl)}
                    >
                      <span>{t("issues.actions.openInBrowser")}</span>
                      <Icon name="square-arrow-out-up-right" size={12} />
                    </button>
                  </div>

                  <h3 className="issue-detail-title">{selectedSummary.title}</h3>

                  {(selectedSummary.labels.length > 0 ||
                    selectedSummary.assignees.length > 0 ||
                    selectedSummary.milestone) && (
                    <div className="issue-detail-meta">
                      {selectedSummary.labels.map((label) => (
                        <span
                          key={label.name}
                          className="issue-label-pill"
                          style={
                            label.color
                              ? ({ "--label-color": label.color } as CSSProperties)
                              : undefined
                          }
                          title={label.description ?? label.name}
                        >
                          {label.name}
                        </span>
                      ))}
                      {selectedSummary.assignees.map((assignee) => (
                        <span key={assignee.username} className="issue-meta-chip">
                          <span className="issue-avatar-dot">{initialOf(assignee.username)}</span>
                          <span>@{assignee.username}</span>
                        </span>
                      ))}
                      {selectedSummary.milestone && (
                        <span className="issue-meta-chip">
                          <Icon name="tag" size={11} />
                          <span>{selectedSummary.milestone}</span>
                        </span>
                      )}
                    </div>
                  )}

                  <div
                    className="issue-actions-bar"
                    role="toolbar"
                    aria-label={t("issues.actions.toolbarLabel")}
                  >
                    <button
                      type="button"
                      className="issue-action-btn is-primary"
                      disabled={branchActionDisabled}
                      title={
                        gitActionsTitle ??
                        t("issues.actions.createBranchHint", { name: suggestedBranch })
                      }
                      onClick={() => onCreateBranch(suggestedBranch)}
                    >
                      <Icon name="git-branch" size={13} />
                      <span>{t("issues.actions.createBranch")}</span>
                    </button>
                    <button
                      type="button"
                      className="issue-action-btn"
                      data-tour="issue-worktree"
                      disabled={worktreeActionDisabled}
                      title={
                        worktreeActionTitle ??
                        t("issues.actions.createWorktreeHint", { name: suggestedBranch })
                      }
                      onClick={() => onCreateWorktree(suggestedBranch)}
                    >
                      <Icon name="folder-git-2" size={13} />
                      <span>{t("issues.actions.createWorktree")}</span>
                    </button>
                    <button
                      type="button"
                      className="issue-action-btn"
                      disabled={bare}
                      title={
                        bare
                          ? t("issues.actions.bareDisabled")
                          : t("issues.actions.insertRefHint", { ref: `#${selectedSummary.number}` })
                      }
                      onClick={() => onInsertCommitRef(selectedSummary.number)}
                    >
                      <Icon name="git-commit-horizontal" size={13} />
                      <span>
                        {t("issues.actions.insertRef")} <code>#{selectedSummary.number}</code>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="issue-action-btn"
                      title={t("issues.actions.copyRefHint", { ref: `#${selectedSummary.number}` })}
                      onClick={() => copyRef(selectedSummary.number)}
                    >
                      <Icon name="copy" size={12} />
                      <code>#{selectedSummary.number}</code>
                    </button>
                  </div>
                </header>

                <div className="issue-detail-scroll">
                  {detailError && (
                    <div className="issues-error" role="alert">
                      {formatErrorMessage(activeRemote.provider, detailError, t)}
                      {detailError.reason && <pre>{detailError.reason}</pre>}
                    </div>
                  )}

                  {(detailLoading ||
                    (!detailError &&
                      (!detail || detail.issue.number !== selectedSummary.number))) &&
                  (!detail || detail.issue.number !== selectedSummary.number) ? (
                    <div className="issue-body-card">
                      <Skeleton rows={5} label={t("common.loading")} />
                    </div>
                  ) : detail && detail.issue.number === selectedSummary.number ? (
                    <>
                      <article
                        className="issue-body-card"
                        aria-label={t("issues.detail.bodyLabel")}
                      >
                        {detail.body.trim() ? (
                          <MarkdownContent
                            source={detail.body}
                            imageContext={{
                              baseUrl: detail.issue.webUrl,
                              provider: activeRemote.provider,
                              instance: activeRemote.instance,
                            }}
                          />
                        ) : (
                          <p className="issue-body-empty">{t("issues.detail.noDescription")}</p>
                        )}
                      </article>

                      <div className="issue-comments-header">
                        <span>
                          {t("issues.detail.commentsTitle", { count: detail.comments.length })}
                        </span>
                      </div>

                      {detail.comments.length === 0 ? (
                        <p className="issue-body-empty">{t("issues.detail.noComments")}</p>
                      ) : (
                        <>
                          {detail.comments.map((comment) => {
                            const ms = Date.parse(comment.createdAt);
                            const role = formatAssociation(comment.authorAssociation);
                            return (
                              <article key={comment.id} className="issue-comment-card">
                                <header className="issue-comment-head">
                                  <span className="issue-avatar-dot">
                                    {initialOf(comment.author?.username ?? "?")}
                                  </span>
                                  <strong>
                                    @{comment.author?.username ?? t("issues.unknownAuthor")}
                                  </strong>
                                  {role && <span className="issue-comment-role">{role}</span>}
                                  {Number.isFinite(ms) && (
                                    <time
                                      dateTime={comment.createdAt}
                                      title={new Date(ms).toLocaleString(locale)}
                                    >
                                      {formatRelativeTime(ms, locale)}
                                    </time>
                                  )}
                                </header>
                                <div className="issue-comment-body">
                                  <MarkdownContent
                                    source={comment.body}
                                    imageContext={{
                                      baseUrl: comment.webUrl ?? detail.issue.webUrl,
                                      provider: activeRemote.provider,
                                      instance: activeRemote.instance,
                                    }}
                                  />
                                </div>
                              </article>
                            );
                          })}
                          {detail.issue.commentsCount > detail.comments.length && (
                            <div className="issue-comments-truncated">
                              <span>
                                {t("issues.detail.commentsTruncated", {
                                  shown: detail.comments.length,
                                  total: detail.issue.commentsCount,
                                })}
                              </span>
                              <button
                                type="button"
                                className="issue-action-btn"
                                disabled={
                                  !safeIssueUrl(
                                    activeRemote.provider,
                                    selectedSummary.webUrl,
                                    activeRemote.instance,
                                  )
                                }
                                onClick={() => openInBrowser(selectedSummary.webUrl)}
                              >
                                <span>{t("issues.actions.openInBrowser")}</span>
                                <Icon name="square-arrow-out-up-right" size={11} />
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
