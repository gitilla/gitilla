import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type SetStateAction,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import ResizeHandle from "./ResizeHandle";
import ConfirmDialog from "./ConfirmDialog";
import { useLayoutValue } from "./LayoutPreferences";
import { showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import { nextItemIndex } from "./keyboard";
import { ProviderBadge, type PipelineProvider, type UnifiedRemote } from "./PipelineShared";
import { setPreferredPipelineSettingsProvider } from "./PipelineSettings";
import { useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import { useForgejoPreferences } from "./forgejoPreferences";
import { useBitbucketAccount } from "./bitbucketPreferences";
import { gitLabError, type GitLabRemote } from "./gitlab";
import { type GitHubRemote } from "./github";
import { type ForgejoRemote } from "./forgejo";
import { bitbucketInstance, usableRemotes, type BitbucketRemote } from "./bitbucket";
import { gitPreferences } from "./gitPreferences";
import type { RemoteInfo } from "./RemoteDialog";
import MarkdownContent from "./MarkdownContent";
import MarkdownComposer, {
  type ComposerMention,
  type ComposerReference,
  type ComposerSavedReply,
} from "./MarkdownComposer";
import {
  appendCommentToDetail,
  canManageComment,
  clearPrDraft,
  collectPullRequestFacets,
  countDiscussionComments,
  filterPullRequestsLocally,
  forgePullRequestError,
  NO_REVIEWER_FILTER,
  prCommands,
  prDraftKey,
  prRefPrefix,
  readPrDraft,
  removeCommentFromDetail,
  safePullRequestUrl,
  updateCommentInDetail,
  writePrDraft,
  type ForgePullRequestError,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestDiscussion,
  type PullRequestPage,
  type PullRequestQuery,
  type PullRequestStateFilter,
  type PullRequestSummary,
} from "./pullRequests";
import "./GitLab.css";
import "./PullRequestsPanel.css";

const selectionStorageKey = "gitilla.pullRequestsSelection";
const MAX_CACHED_DETAILS = 30;

function setIfJsonChanged<T>(setter: Dispatch<SetStateAction<T | null>>, next: NoInfer<T>) {
  setter((prev) => (prev !== null && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

type ProjectRemote = {
  id: number;
  path_with_namespace: string;
  http_url_to_repo: string;
  ssh_url_to_repo: string;
  web_url: string;
  namespace: { path: string };
};

const urlLike = (project: ProjectRemote, example: string | undefined) =>
  example && !/^https?:\/\//.test(example) ? project.ssh_url_to_repo : project.http_url_to_repo;
const sameRepository = (a: string, b: string) =>
  a.replace(/\.git$/, "").replace(/\/$/, "") === b.replace(/\.git$/, "").replace(/\/$/, "");
function freeName(base: string, taken: string[]) {
  const clean = base.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[-.]+/, "") || "remote";
  if (!taken.includes(clean)) return clean;
  for (let index = 2; ; index++)
    if (!taken.includes(`${clean}-${index}`)) return `${clean}-${index}`;
}

function isProvider(value: unknown): value is PipelineProvider {
  return value === "github" || value === "gitlab" || value === "forgejo" || value === "bitbucket";
}

function readSavedSelection(
  repositoryPath: string,
): { provider: PipelineProvider; remote: string } | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(selectionStorageKey) ?? "null");
    const entry = parsed?.[repositoryPath];
    if (entry && isProvider(entry.provider) && typeof entry.remote === "string") {
      return entry;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function saveSelection(repositoryPath: string, provider: PipelineProvider, remote: string) {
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

function setBoundedDetail(
  map: Map<string, PullRequestDetail>,
  key: string,
  value: PullRequestDetail,
) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHED_DETAILS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function formatErrorMessage(
  provider: PipelineProvider,
  error: ForgePullRequestError,
  t: (key: string, params?: Record<string, string | number>) => string,
  fallbackKey: string,
): string {
  const prefix =
    provider === "github"
      ? "github.error."
      : provider === "forgejo"
        ? "forgejo.error."
        : provider === "bitbucket"
          ? "bitbucket.error."
          : "gitlab.error.";
  const key = `${prefix}${error.code}`;
  const translated = t(key);
  return translated !== key ? translated : t(fallbackKey);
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

function prVisualState(
  item: Pick<PullRequestSummary, "state" | "draft">,
): "open" | "draft" | "merged" | "closed" {
  if (item.state === "merged") return "merged";
  if (item.state === "closed") return "closed";
  return item.draft ? "draft" : "open";
}

function PrStateGlyph({
  state,
  draft,
  size = 14,
}: {
  state: string;
  draft: boolean;
  size?: number;
}) {
  const visual = prVisualState({ state, draft });
  return (
    <span className="pr-state-glyph" data-state={visual} aria-hidden="true">
      <Icon name={visual === "merged" ? "git-merge" : "git-pull-request"} size={size} />
    </span>
  );
}

export default function PullRequestsPanel({
  repositoryPath,
  remotes,
  bare,
  busy,
  operation,
  visible,
  refreshRevision,
  onBusyChange,
  onRefresh,
  onSettings,
  onClose,
}: {
  repositoryPath: string;
  remotes: RemoteInfo[];
  bare: boolean;
  busy: boolean;
  operation: { current: boolean };
  visible: boolean;
  refreshRevision: number;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  onSettings: () => void;
  onClose: () => void;
}) {
  const { t, locale, message } = useI18n();
  const glPreferences = useGitLabPreferences();
  const ghPreferences = useGitHubPreferences();
  const fjPreferences = useForgejoPreferences();
  // A new object on every connect, so the effects below also retry after a token is replaced for the same user.
  const bbAccount = useBitbucketAccount();
  const bbUsername = bbAccount?.username ?? "";
  const [listSize, setListSize] = useLayoutValue("pullRequestsListSize");
  const [pickedRemote, setPickedRemote] = useState<{
    provider: PipelineProvider;
    remote: string;
  } | null>(() => readSavedSelection(repositoryPath));
  const [glRemotes, setGlRemotes] = useState<GitLabRemote[] | null>(null);
  const [ghRemotes, setGhRemotes] = useState<GitHubRemote[] | null>(null);
  const [fjRemotes, setFjRemotes] = useState<ForgejoRemote[] | null>(null);
  const [bbRemotes, setBbRemotes] = useState<BitbucketRemote[] | null>(null);
  const [discoveryError, setDiscoveryError] = useState<ForgePullRequestError | null>(null);

  const [stateFilter, setStateFilter] = useState<PullRequestStateFilter>("open");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [authorFilter, setAuthorFilter] = useState("");
  const [reviewerFilter, setReviewerFilter] = useState("");
  const [branchFilter, setBranchFilter] = useState("");
  const [pageHistory, setPageHistory] = useState<number[]>([1]);
  const pageNumber = pageHistory[pageHistory.length - 1] ?? 1;
  const resetPaging = useCallback(
    () => setPageHistory((prev) => (prev.length === 1 && prev[0] === 1 ? prev : [1])),
    [],
  );
  const [refreshTick, setRefreshTick] = useState(0);

  const [pageState, setPageState] = useState<{ key: string; value: PullRequestPage } | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<ForgePullRequestError | null>(null);
  const [knownAuthors, setKnownAuthors] = useState<string[]>([]);
  const [knownReviewers, setKnownReviewers] = useState<string[]>([]);
  const [knownSourceBranches, setKnownSourceBranches] = useState<string[]>([]);
  const [knownTargetBranches, setKnownTargetBranches] = useState<string[]>([]);

  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [detailState, setDetailState] = useState<{ key: string; value: PullRequestDetail } | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ForgePullRequestError | null>(null);

  // Main new-comment composer state (with persistent draft + retry on error)
  const [composerText, setComposerText] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const [composerError, setComposerError] = useState<ForgePullRequestError | null>(null);

  // Inline edit state (one comment edited at a time, draft preserved on error)
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<ForgePullRequestError | null>(null);

  // GitLab discussion reply state (one open reply composer at a time, draft preserved on error)
  const [replyDiscussionId, setReplyDiscussionId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState<ForgePullRequestError | null>(null);

  // Delete comment confirmation via ConfirmDialog
  const [deleteTarget, setDeleteTarget] = useState<PullRequestComment | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [checkoutBusy, setCheckoutBusy] = useState(false);

  const detailCache = useRef(new Map<string, PullRequestDetail>());
  const discoveredKeyRef = useRef("");
  const lastFetchedListSig = useRef("");
  const lastFetchedDetailSig = useRef("");
  const prevScopeRef = useRef<{ repo: string; remoteKey: string } | null>(null);
  const listRequestId = useRef(0);
  const detailRequestId = useRef(0);
  const rowsRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const activeTargetRef = useRef<{ remoteKey: string; selectedNumber: number | null }>({
    remoteKey: "",
    selectedNumber: null,
  });

  const savedGl = glPreferences.repositories[repositoryPath];
  const savedGh = ghPreferences.repositories[repositoryPath];
  const savedFj = fjPreferences.repositories[repositoryPath];

  useEffect(() => {
    const next = searchInput.trim();
    if (next === debouncedSearch) return;
    const timer = window.setTimeout(() => {
      resetPaging();
      setDebouncedSearch(next);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedSearch, resetPaging]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]")
      )
        return;
      if (document.activeElement === searchInputRef.current && searchInput) {
        event.preventDefault();
        setSearchInput("");
        setDebouncedSearch("");
        resetPaging();
        return;
      }
      if (editingCommentId !== null) {
        event.preventDefault();
        if (!editBusy) {
          setEditingCommentId(null);
          setEditError(null);
        }
        return;
      }
      if (replyDiscussionId !== null) {
        event.preventDefault();
        if (!replyBusy) {
          setReplyDiscussionId(null);
          setReplyError(null);
        }
        return;
      }
      if (document.activeElement instanceof HTMLTextAreaElement) {
        event.preventDefault();
        document.activeElement.blur();
        return;
      }
      if (composerBusy || deleteBusy || checkoutBusy) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    visible,
    onClose,
    searchInput,
    resetPaging,
    editingCommentId,
    editBusy,
    replyDiscussionId,
    replyBusy,
    composerBusy,
    deleteBusy,
    checkoutBusy,
  ]);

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
      invoke<BitbucketRemote[]>("bitbucket_remotes", { path: repositoryPath }),
    ]).then(([glRes, ghRes, fjRes, bbRes]) => {
      if (!active) return;
      if (glRes.status === "fulfilled") setIfJsonChanged(setGlRemotes, glRes.value);
      if (ghRes.status === "fulfilled") setIfJsonChanged(setGhRemotes, ghRes.value);
      if (fjRes.status === "fulfilled") setIfJsonChanged(setFjRemotes, fjRes.value);
      if (bbRes.status === "fulfilled") setIfJsonChanged(setBbRemotes, bbRes.value);
      if (
        glRes.status === "rejected" &&
        ghRes.status === "rejected" &&
        fjRes.status === "rejected" &&
        bbRes.status === "rejected"
      ) {
        setDiscoveryError(forgePullRequestError(ghRes.reason));
      } else {
        discoveredKeyRef.current = discoveryKey;
        setDiscoveryError((prev) => (prev ? null : prev));
        if (glRes.status === "rejected") setIfJsonChanged(setGlRemotes, []);
        if (ghRes.status === "rejected") setIfJsonChanged(setGhRemotes, []);
        if (fjRes.status === "rejected") setIfJsonChanged(setFjRemotes, []);
        if (bbRes.status === "rejected") setIfJsonChanged(setBbRemotes, []);
      }
    });
    return () => {
      active = false;
    };
  }, [repositoryPath, visible, glInstancesKey, ghInstancesKey, fjInstancesKey, discoveryKey]);

  const remotesLoaded =
    glRemotes !== null && ghRemotes !== null && fjRemotes !== null && bbRemotes !== null;

  const unifiedRemotes = useMemo<UnifiedRemote[]>(() => {
    const list: UnifiedRemote[] = [];
    for (const r of glRemotes ?? []) {
      const inst = savedGl?.bindings[r.name] ?? r.instance;
      if (inst)
        list.push({
          provider: "gitlab",
          name: r.name,
          host: r.host,
          project: r.project,
          instance: inst,
        });
    }
    for (const r of ghRemotes ?? []) {
      const inst = savedGh?.bindings[r.name] ?? r.instance;
      if (inst && !list.some((u) => u.name === r.name && u.provider === "github")) {
        list.push({
          provider: "github",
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
    if (bbUsername) {
      for (const r of bbRemotes ?? []) {
        list.push({
          provider: "bitbucket",
          name: r.name,
          host: "bitbucket.org",
          project: r.project,
          instance: bitbucketInstance,
        });
      }
    }
    return list;
  }, [glRemotes, ghRemotes, fjRemotes, bbRemotes, bbUsername, savedGl, savedGh, savedFj]);

  const activeRemote = useMemo<UnifiedRemote | undefined>(() => {
    if (pickedRemote) {
      const exact = unifiedRemotes.find(
        (u) => u.provider === pickedRemote.provider && u.name === pickedRemote.remote,
      );
      if (exact) return exact;
    }
    if (savedGl?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "gitlab" && u.name === savedGl.remote,
      );
      if (match) return match;
    }
    if (savedGh?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "github" && u.name === savedGh.remote,
      );
      if (match) return match;
    }
    if (savedFj?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "forgejo" && u.name === savedFj.remote,
      );
      if (match) return match;
    }
    const candidates = usableRemotes(unifiedRemotes, !!bbUsername);
    return candidates.find((u) => u.name === "origin") ?? candidates[0];
  }, [unifiedRemotes, pickedRemote, savedGl, savedGh, savedFj, bbUsername]);

  const connectedUsername = useMemo(() => {
    // Without a name to match, every comment control stays hidden: Bitbucket is read-only here.
    if (!activeRemote || activeRemote.provider === "bitbucket") return null;
    if (activeRemote.provider === "gitlab") {
      return (
        glPreferences.connections.find((c) => c.instance === activeRemote.instance)?.username ??
        null
      );
    }
    if (activeRemote.provider === "github") {
      return (
        ghPreferences.connections.find((c) => c.instance === activeRemote.instance)?.username ??
        null
      );
    }
    return (
      fjPreferences.connections.find((c) => c.instance === activeRemote.instance)?.username ?? null
    );
  }, [
    activeRemote,
    glPreferences.connections,
    ghPreferences.connections,
    fjPreferences.connections,
  ]);

  const activeProvider = activeRemote?.provider ?? null;
  const activeRemoteName = activeRemote?.name ?? "";
  const activeInstance = activeRemote?.instance ?? "";
  // The Bitbucket user is part of the key, so another account never sees what the previous one loaded.
  const remoteKey = activeProvider
    ? `${activeProvider}:${activeRemoteName}:${activeInstance}${activeProvider === "bitbucket" ? `:${bbUsername}` : ""}`
    : "";
  activeTargetRef.current = { remoteKey, selectedNumber };

  useEffect(() => {
    const prev = prevScopeRef.current;
    prevScopeRef.current = { repo: repositoryPath, remoteKey };
    if (!prev || (prev.repo === repositoryPath && !prev.remoteKey)) return;
    ++listRequestId.current;
    ++detailRequestId.current;
    lastFetchedListSig.current = "";
    lastFetchedDetailSig.current = "";
    setPageState(null);
    setListError(null);
    setDetailState(null);
    setDetailError(null);
    setDetailLoading(false);
    setSelectedNumber(null);
    setKnownAuthors((rows) => (rows.length ? [] : rows));
    setKnownReviewers((rows) => (rows.length ? [] : rows));
    setKnownSourceBranches((rows) => (rows.length ? [] : rows));
    setKnownTargetBranches((rows) => (rows.length ? [] : rows));
    setEditingCommentId(null);
    setReplyDiscussionId(null);
    setDeleteTarget(null);
    setComposerError(null);
    setEditError(null);
    setReplyError(null);
    resetPaging();
    detailCache.current.clear();
  }, [remoteKey, repositoryPath, resetPaging]);

  useEffect(() => {
    detailCache.current.clear();
    lastFetchedDetailSig.current = "";
  }, [refreshRevision]);

  // Load saved main composer draft whenever the active PR/MR changes.
  const activeDraftKey =
    activeProvider && selectedNumber
      ? prDraftKey(activeProvider, activeInstance, activeRemoteName, selectedNumber, "new")
      : "";

  useEffect(() => {
    setComposerText(activeDraftKey ? readPrDraft(activeDraftKey) : "");
    setComposerError(null);
    setEditingCommentId(null);
    setEditError(null);
    setReplyDiscussionId(null);
    setReplyError(null);
  }, [activeDraftKey]);

  const updateComposerText = (value: string) => {
    setComposerText(value);
    if (activeDraftKey) writePrDraft(activeDraftKey, value);
    if (composerError) setComposerError(null);
  };

  const listQueryKey = remoteKey
    ? JSON.stringify([
        repositoryPath,
        remoteKey,
        stateFilter,
        debouncedSearch,
        authorFilter,
        reviewerFilter,
        branchFilter,
        pageNumber,
      ])
    : "";
  const listFetchSig = listQueryKey
    ? `${listQueryKey}|${glInstancesKey}|${ghInstancesKey}|${fjInstancesKey}|${bbUsername}|${refreshTick}|${refreshRevision}`
    : "";
  const page = pageState && pageState.key === listQueryKey ? pageState.value : null;
  const listPending = Boolean(remoteKey) && !page && !listError;
  // GitHub's /search/issues API filters author/reviewer/branch server-side and omits head/base/reviewers in list rows.
  const githubSearchFiltered =
    activeProvider === "github" && Boolean(debouncedSearch || authorFilter || reviewerFilter);

  // Fetch PR/MR list
  useEffect(() => {
    if (!visible || !activeProvider || !listQueryKey) return;
    if (lastFetchedListSig.current === listFetchSig) return;
    const reqId = ++listRequestId.current;
    const { list } = prCommands(activeProvider);
    const query: PullRequestQuery = {
      state: stateFilter,
      search: debouncedSearch,
      author: authorFilter,
      reviewer: reviewerFilter,
      branch: branchFilter,
      page: pageNumber,
    };
    setListLoading(true);
    setListError(null);
    invoke<PullRequestPage>(list, {
      target: { path: repositoryPath, remote: activeRemoteName, instance: activeInstance },
      query,
    })
      .then((result) => {
        if (listRequestId.current !== reqId) return;
        lastFetchedListSig.current = listFetchSig;
        setPageState({ key: listQueryKey, value: result });
        const nextVisible = filterPullRequestsLocally(result.items, {
          search: "",
          author: authorFilter,
          reviewer: githubSearchFiltered ? "" : reviewerFilter,
          branch: githubSearchFiltered ? "" : branchFilter,
        });
        if (nextVisible.length > 0) {
          setSelectedNumber((prev) =>
            prev !== null && nextVisible.some((item) => item.number === prev)
              ? prev
              : nextVisible[0].number,
          );
        }
        const facets = collectPullRequestFacets(result.items);
        const mergeSorted = (prev: string[], next: string[]) => {
          const merged = [...new Set([...prev, ...next])].sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: "base" }),
          );
          return sameStringArray(prev, merged) ? prev : merged;
        };
        setKnownAuthors((prev) => mergeSorted(prev, facets.authors));
        setKnownReviewers((prev) => mergeSorted(prev, facets.reviewers));
        setKnownSourceBranches((prev) => mergeSorted(prev, facets.sourceBranches));
        setKnownTargetBranches((prev) => mergeSorted(prev, facets.targetBranches));
      })
      .catch((cause) => {
        if (listRequestId.current !== reqId) return;
        setListError(forgePullRequestError(cause));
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
    authorFilter,
    reviewerFilter,
    branchFilter,
    pageNumber,
    githubSearchFiltered,
    listQueryKey,
    listFetchSig,
    bbAccount,
  ]);

  const isTypingSearch = searchInput.trim() !== debouncedSearch;

  const visibleItems = useMemo(
    () =>
      filterPullRequestsLocally(page?.items ?? [], {
        search: isTypingSearch ? searchInput : "",
        author: authorFilter,
        reviewer: githubSearchFiltered ? "" : reviewerFilter,
        branch: githubSearchFiltered ? "" : branchFilter,
      }),
    [
      page,
      isTypingSearch,
      searchInput,
      authorFilter,
      reviewerFilter,
      branchFilter,
      githubSearchFiltered,
    ],
  );

  useEffect(() => {
    if (!visibleItems.length || isTypingSearch) return;
    if (selectedNumber === null || !visibleItems.some((item) => item.number === selectedNumber)) {
      setSelectedNumber(visibleItems[0].number);
    }
  }, [visibleItems, selectedNumber, isTypingSearch]);

  const detail = detailState && detailState.key === remoteKey ? detailState.value : null;

  // Fetch selected PR/MR detail + discussions (stale-while-revalidate when cached).
  useEffect(() => {
    if (!visible || !activeProvider || !selectedNumber) {
      ++detailRequestId.current;
      if (!selectedNumber) setDetailState((prev) => (prev ? null : prev));
      setDetailError((prev) => (prev ? null : prev));
      setDetailLoading(false);
      return;
    }
    const cacheKey = `${remoteKey}#${selectedNumber}`;
    const detailFetchSig = `${cacheKey}|${glInstancesKey}|${ghInstancesKey}|${fjInstancesKey}|${bbUsername}|${refreshTick}|${refreshRevision}`;
    const cached = detailCache.current.get(cacheKey);
    if (cached) {
      setDetailState((prev) =>
        prev && prev.key === remoteKey && prev.value === cached
          ? prev
          : { key: remoteKey, value: cached },
      );
      setDetailError((prev) => (prev ? null : prev));
      if (lastFetchedDetailSig.current === detailFetchSig) {
        ++detailRequestId.current;
        setDetailLoading(false);
        return;
      }
    }
    const reqId = ++detailRequestId.current;
    const { detail: detailCmd } = prCommands(activeProvider);
    setDetailLoading(!cached);
    if (!cached) setDetailError(null);
    invoke<PullRequestDetail>(detailCmd, {
      target: { path: repositoryPath, remote: activeRemoteName, instance: activeInstance },
      number: selectedNumber,
    })
      .then((result) => {
        if (detailRequestId.current !== reqId) return;
        lastFetchedDetailSig.current = detailFetchSig;
        setBoundedDetail(detailCache.current, cacheKey, result);
        setDetailState({ key: remoteKey, value: result });
        setDetailError((prev) => (prev ? null : prev));
        // Backfill branch/reviewer/sha/comment metadata on list rows (especially GitHub Search results).
        setPageState((currentState) => {
          if (!currentState) return currentState;
          let changed = false;
          const nextItems = currentState.value.items.map((item) => {
            if (item.number !== result.pullRequest.number) return item;
            const nextSource = result.pullRequest.sourceBranch || item.sourceBranch;
            const nextTarget = result.pullRequest.targetBranch || item.targetBranch;
            const nextSha = result.pullRequest.sha ?? item.sha;
            const nextReviewers = result.pullRequest.reviewers.length
              ? result.pullRequest.reviewers
              : item.reviewers;
            const nextComments = result.pullRequest.commentsCount;
            if (
              nextSource === item.sourceBranch &&
              nextTarget === item.targetBranch &&
              nextSha === item.sha &&
              nextComments === item.commentsCount &&
              JSON.stringify(nextReviewers) === JSON.stringify(item.reviewers)
            ) {
              return item;
            }
            changed = true;
            return {
              ...item,
              sourceBranch: nextSource,
              targetBranch: nextTarget,
              sha: nextSha,
              reviewers: nextReviewers,
              commentsCount: nextComments,
            };
          });
          return changed
            ? { ...currentState, value: { ...currentState.value, items: nextItems } }
            : currentState;
        });
      })
      .catch((cause) => {
        if (detailRequestId.current !== reqId) return;
        if (!cached) setDetailError(forgePullRequestError(cause));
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
    glInstancesKey,
    ghInstancesKey,
    fjInstancesKey,
    bbUsername,
    bbAccount,
    refreshTick,
    refreshRevision,
  ]);

  const mutateDetailFor = useCallback(
    (
      targetRemoteKey: string,
      targetNumber: number,
      updater: (current: PullRequestDetail) => PullRequestDetail,
    ) => {
      const cacheKey = `${targetRemoteKey}#${targetNumber}`;
      const cached = detailCache.current.get(cacheKey);
      const updatedFromCache = cached ? updater(cached) : null;
      if (updatedFromCache) {
        setBoundedDetail(detailCache.current, cacheKey, updatedFromCache);
      }
      if (
        activeTargetRef.current.remoteKey === targetRemoteKey &&
        activeTargetRef.current.selectedNumber === targetNumber
      ) {
        setDetailState((prev) => {
          if (
            !prev ||
            prev.key !== targetRemoteKey ||
            prev.value.pullRequest.number !== targetNumber
          )
            return prev;
          const next = updatedFromCache ?? updater(prev.value);
          return { key: targetRemoteKey, value: next };
        });
      }
      if (updatedFromCache && activeTargetRef.current.remoteKey === targetRemoteKey) {
        setPageState((currentState) =>
          currentState
            ? {
                ...currentState,
                value: {
                  ...currentState.value,
                  items: currentState.value.items.map((item) =>
                    item.number === updatedFromCache.pullRequest.number
                      ? { ...item, commentsCount: updatedFromCache.pullRequest.commentsCount }
                      : item,
                  ),
                },
              }
            : currentState,
        );
      }
    },
    [],
  );

  const handleRefresh = useCallback(() => {
    detailCache.current.clear();
    lastFetchedListSig.current = "";
    lastFetchedDetailSig.current = "";
    setRefreshTick((n) => n + 1);
  }, []);

  const hasFilters = Boolean(searchInput.trim() || authorFilter || reviewerFilter || branchFilter);
  const clearFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setAuthorFilter("");
    setReviewerFilter("");
    setBranchFilter("");
    resetPaging();
  };

  const selectedSummary: PullRequestSummary | null = useMemo(() => {
    if (detail && detail.pullRequest.number === selectedNumber) return detail.pullRequest;
    return visibleItems.find((item) => item.number === selectedNumber) ?? null;
  }, [detail, visibleItems, selectedNumber]);

  const openInBrowser = (url: string) => {
    if (!activeRemote) return;
    const safe = safePullRequestUrl(activeRemote.provider, url, activeRemote.instance);
    if (!safe) {
      showToast({ error: true, text: t("pullRequests.error.openFailed") });
      return;
    }
    void openUrl(safe).catch(() =>
      showToast({ error: true, text: t("pullRequests.error.openFailed") }),
    );
  };

  const copyRef = (number: number) => {
    if (!activeRemote) return;
    const ref = `${prRefPrefix(activeRemote.provider)}${number}`;
    void navigator.clipboard.writeText(ref).then(
      () => showToast({ text: t("pullRequests.refCopied", { ref }) }),
      () => showToast({ error: true, text: t("pullRequests.error.copyFailed") }),
    );
  };

  // shortcut: a fork's branch is not on this remote; add the fork as a remote, as for GitLab, to check it out.
  const isBitbucketFork = (request: PullRequestSummary | null) =>
    activeRemote?.provider === "bitbucket" &&
    request !== null &&
    request.sourceProjectId !== request.targetProjectId;
  const forkUnavailable = isBitbucketFork(selectedSummary);

  async function checkoutPullRequest(request: PullRequestSummary) {
    if (
      !activeRemote ||
      isBitbucketFork(request) ||
      bare ||
      busy ||
      checkoutBusy ||
      operation.current
    )
      return;
    const target = {
      path: repositoryPath,
      remote: activeRemote.name,
      instance: activeRemote.instance,
    };
    operation.current = true;
    onBusyChange(true);
    setCheckoutBusy(true);
    try {
      let remote = activeRemote.name;
      if (activeRemote.provider === "github" || activeRemote.provider === "forgejo") {
        let sha = request.sha;
        if (!sha) {
          const { detail: detailCmd } = prCommands(activeRemote.provider);
          const fresh = await invoke<PullRequestDetail>(detailCmd, {
            target,
            number: request.number,
          });
          sha = fresh.pullRequest.sha;
        }
        if (!sha) {
          showToast({ error: true, text: t("pullRequests.error.checkoutFailed") });
          return;
        }
        const command =
          activeRemote.provider === "forgejo" ? "forgejo_checkout_pull" : "github_checkout_pull";
        const branch = await invoke<string>(command, {
          path: repositoryPath,
          remote,
          number: request.number,
          sha,
        });
        showToast({ text: t("github.pullCheckedOut", { iid: request.number, branch }) });
        onClose();
        return;
      }
      if (
        activeRemote.provider === "gitlab" &&
        request.sourceProjectId !== null &&
        request.targetProjectId !== null &&
        request.sourceProjectId !== request.targetProjectId
      ) {
        const source = await invoke<ProjectRemote>("gitlab_project_remote", {
          target,
          projectId: request.sourceProjectId,
        });
        const existing = remotes.find((item) =>
          [source.http_url_to_repo, source.ssh_url_to_repo].some((url) =>
            sameRepository(item.fetchUrl, url),
          ),
        );
        if (existing) remote = existing.name;
        else {
          remote = freeName(
            source.namespace.path,
            remotes.map((item) => item.name),
          );
          const example = remotes.find((item) => item.name === activeRemote.name)?.fetchUrl;
          await invoke("repository_add_remote", {
            path: repositoryPath,
            name: remote,
            fetchUrl: urlLike(source, example),
            pushUrl: null,
          });
        }
      }
      await invoke("repository_fetch", {
        path: repositoryPath,
        remote,
        prune: gitPreferences().autoPrune,
      });
      const result = await invoke<{ branch: string | null }>("repository_branch", {
        path: repositoryPath,
        action: "checkout",
        kind: "remote",
        name: `${remote}/${request.sourceBranch}`,
        newName: "",
      });
      showToast({
        text: t(
          activeRemote.provider === "bitbucket"
            ? "github.pullCheckedOut"
            : "gitlabRemotes.checkedOut",
          { iid: request.number, branch: result.branch ?? request.sourceBranch },
        ),
      });
      onClose();
    } catch (cause) {
      const glErr = gitLabError(cause);
      const text =
        glErr.code !== "internal"
          ? formatErrorMessage(activeRemote.provider, glErr, t, "pullRequests.error.checkoutFailed")
          : message(String(cause));
      showToast({ error: true, text });
    } finally {
      operation.current = false;
      onBusyChange(false);
      setCheckoutBusy(false);
      onRefresh();
    }
  }

  async function submitNewComment() {
    if (!activeRemote || !selectedNumber || composerBusy || !composerText.trim()) return;
    const reqRemote = activeRemote;
    const reqRemoteKey = remoteKey;
    const reqNumber = selectedNumber;
    const reqDraftKey = activeDraftKey;
    const reqBody = composerText;
    const { createComment } = prCommands(reqRemote.provider);
    setComposerBusy(true);
    setComposerError(null);
    try {
      const created = await invoke<PullRequestComment>(createComment, {
        target: { path: repositoryPath, remote: reqRemote.name, instance: reqRemote.instance },
        number: reqNumber,
        body: reqBody,
        discussionId: null,
      });
      mutateDetailFor(reqRemoteKey, reqNumber, (current) =>
        appendCommentToDetail(current, created, reqRemote.provider, created.discussionId),
      );
      if (reqDraftKey) clearPrDraft(reqDraftKey);
      if (
        activeTargetRef.current.remoteKey === reqRemoteKey &&
        activeTargetRef.current.selectedNumber === reqNumber
      ) {
        setComposerText("");
      }
      showToast({ text: t("pullRequests.comments.posted") });
    } catch (cause) {
      // Preserve draft so the user can retry without losing their text.
      if (
        activeTargetRef.current.remoteKey === reqRemoteKey &&
        activeTargetRef.current.selectedNumber === reqNumber
      ) {
        setComposerError(forgePullRequestError(cause));
      } else {
        showToast({
          error: true,
          text: formatErrorMessage(
            reqRemote.provider,
            forgePullRequestError(cause),
            t,
            "pullRequests.error.postFailed",
          ),
        });
      }
    } finally {
      setComposerBusy(false);
    }
  }

  function startEditComment(comment: PullRequestComment) {
    if (!activeRemote || !selectedNumber) return;
    const key = prDraftKey(
      activeRemote.provider,
      activeRemote.instance,
      activeRemote.name,
      selectedNumber,
      `edit:${comment.id}`,
    );
    const savedDraft = readPrDraft(key);
    setEditingCommentId(comment.id);
    setEditText(savedDraft || comment.body);
    setEditError(null);
  }

  function updateEditText(commentId: number, value: string) {
    setEditText(value);
    if (activeRemote && selectedNumber) {
      const key = prDraftKey(
        activeRemote.provider,
        activeRemote.instance,
        activeRemote.name,
        selectedNumber,
        `edit:${commentId}`,
      );
      writePrDraft(key, value);
    }
    if (editError) setEditError(null);
  }

  function cancelEditComment(commentId: number) {
    if (activeRemote && selectedNumber) {
      const key = prDraftKey(
        activeRemote.provider,
        activeRemote.instance,
        activeRemote.name,
        selectedNumber,
        `edit:${commentId}`,
      );
      clearPrDraft(key);
    }
    setEditingCommentId(null);
    setEditText("");
    setEditError(null);
  }

  async function submitEditComment(commentId: number) {
    if (!activeRemote || !selectedNumber || editBusy || !editText.trim()) return;
    const reqRemote = activeRemote;
    const reqRemoteKey = remoteKey;
    const reqNumber = selectedNumber;
    const reqBody = editText;
    const reqDraftKey = prDraftKey(
      reqRemote.provider,
      reqRemote.instance,
      reqRemote.name,
      reqNumber,
      `edit:${commentId}`,
    );
    const { updateComment } = prCommands(reqRemote.provider);
    setEditBusy(true);
    setEditError(null);
    try {
      const updated = await invoke<PullRequestComment>(updateComment, {
        target: { path: repositoryPath, remote: reqRemote.name, instance: reqRemote.instance },
        number: reqNumber,
        commentId,
        body: reqBody,
      });
      mutateDetailFor(reqRemoteKey, reqNumber, (current) =>
        updateCommentInDetail(current, updated),
      );
      clearPrDraft(reqDraftKey);
      if (
        activeTargetRef.current.remoteKey === reqRemoteKey &&
        activeTargetRef.current.selectedNumber === reqNumber
      ) {
        setEditingCommentId(null);
        setEditText("");
      }
      showToast({ text: t("pullRequests.comments.updated") });
    } catch (cause) {
      if (
        activeTargetRef.current.remoteKey === reqRemoteKey &&
        activeTargetRef.current.selectedNumber === reqNumber
      ) {
        setEditError(forgePullRequestError(cause));
      } else {
        showToast({
          error: true,
          text: formatErrorMessage(
            reqRemote.provider,
            forgePullRequestError(cause),
            t,
            "pullRequests.error.updateFailed",
          ),
        });
      }
    } finally {
      setEditBusy(false);
    }
  }

  function startReplyDiscussion(discussion: PullRequestDiscussion) {
    if (!activeRemote || !selectedNumber) return;
    const key = prDraftKey(
      activeRemote.provider,
      activeRemote.instance,
      activeRemote.name,
      selectedNumber,
      `reply:${discussion.id}`,
    );
    setReplyDiscussionId(discussion.id);
    setReplyText(readPrDraft(key));
    setReplyError(null);
  }

  function updateReplyText(discussionId: string, value: string) {
    setReplyText(value);
    if (activeRemote && selectedNumber) {
      const key = prDraftKey(
        activeRemote.provider,
        activeRemote.instance,
        activeRemote.name,
        selectedNumber,
        `reply:${discussionId}`,
      );
      writePrDraft(key, value);
    }
    if (replyError) setReplyError(null);
  }

  function cancelReplyDiscussion(discussionId: string) {
    if (activeRemote && selectedNumber) {
      const key = prDraftKey(
        activeRemote.provider,
        activeRemote.instance,
        activeRemote.name,
        selectedNumber,
        `reply:${discussionId}`,
      );
      clearPrDraft(key);
    }
    setReplyDiscussionId(null);
    setReplyText("");
    setReplyError(null);
  }

  async function submitReplyDiscussion(discussionId: string) {
    if (!activeRemote || !selectedNumber || replyBusy || !replyText.trim()) return;
    const reqRemote = activeRemote;
    const reqRemoteKey = remoteKey;
    const reqNumber = selectedNumber;
    const reqBody = replyText;
    const reqDraftKey = prDraftKey(
      reqRemote.provider,
      reqRemote.instance,
      reqRemote.name,
      reqNumber,
      `reply:${discussionId}`,
    );
    const { createComment } = prCommands(reqRemote.provider);
    setReplyBusy(true);
    setReplyError(null);
    try {
      const created = await invoke<PullRequestComment>(createComment, {
        target: { path: repositoryPath, remote: reqRemote.name, instance: reqRemote.instance },
        number: reqNumber,
        body: reqBody,
        discussionId,
      });
      mutateDetailFor(reqRemoteKey, reqNumber, (current) =>
        appendCommentToDetail(current, created, reqRemote.provider, discussionId),
      );
      clearPrDraft(reqDraftKey);
      if (
        activeTargetRef.current.remoteKey === reqRemoteKey &&
        activeTargetRef.current.selectedNumber === reqNumber
      ) {
        setReplyDiscussionId(null);
        setReplyText("");
      }
      showToast({ text: t("pullRequests.comments.replied") });
    } catch (cause) {
      if (
        activeTargetRef.current.remoteKey === reqRemoteKey &&
        activeTargetRef.current.selectedNumber === reqNumber
      ) {
        setReplyError(forgePullRequestError(cause));
      } else {
        showToast({
          error: true,
          text: formatErrorMessage(
            reqRemote.provider,
            forgePullRequestError(cause),
            t,
            "pullRequests.error.postFailed",
          ),
        });
      }
    } finally {
      setReplyBusy(false);
    }
  }

  async function confirmDeleteComment() {
    if (!activeRemote || !selectedNumber || !deleteTarget || deleteBusy) return;
    const reqRemote = activeRemote;
    const reqRemoteKey = remoteKey;
    const reqNumber = selectedNumber;
    const { deleteComment } = prCommands(reqRemote.provider);
    const commentId = deleteTarget.id;
    setDeleteBusy(true);
    try {
      await invoke(deleteComment, {
        target: { path: repositoryPath, remote: reqRemote.name, instance: reqRemote.instance },
        number: reqNumber,
        commentId,
      });
      mutateDetailFor(reqRemoteKey, reqNumber, (current) =>
        removeCommentFromDetail(current, commentId),
      );
      if (
        activeTargetRef.current.remoteKey === reqRemoteKey &&
        activeTargetRef.current.selectedNumber === reqNumber &&
        editingCommentId === commentId
      ) {
        cancelEditComment(commentId);
      }
      setDeleteTarget(null);
      showToast({ text: t("pullRequests.comments.deleted") });
    } catch (cause) {
      const err = forgePullRequestError(cause);
      showToast({
        error: true,
        text: formatErrorMessage(reqRemote.provider, err, t, "pullRequests.error.deleteFailed"),
      });
      setDeleteTarget(null);
    } finally {
      setDeleteBusy(false);
    }
  }

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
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
        ?.querySelector<HTMLButtonElement>(`[data-pr-number="${target.number}"]`)
        ?.focus({ preventScroll: true });
    }
  };

  const refPrefix = activeRemote ? prRefPrefix(activeRemote.provider) : "#";
  const panelTitle =
    activeRemote?.provider === "gitlab" ? t("pullRequests.titleGitLab") : t("pullRequests.title");
  const canWrite = Boolean(connectedUsername);
  const totalComments = detail ? countDiscussionComments(detail.discussions) : 0;
  const checkoutDisabled = bare || busy || checkoutBusy || forkUnavailable || !selectedSummary;
  const checkoutTitle = bare
    ? t("issues.actions.bareDisabled")
    : busy || checkoutBusy
      ? t("issues.actions.busyDisabled")
      : forkUnavailable
        ? t("bitbucket.forkCheckoutUnavailable")
        : t("pullRequests.actions.checkoutHint");

  const composerMentions = useMemo<ComposerMention[]>(() => {
    const map = new Map<string, ComposerMention>();
    const add = (user: { username: string; name?: string | null } | null | undefined) => {
      if (!user?.username) return;
      const key = user.username.toLowerCase();
      if (!map.has(key)) map.set(key, { username: user.username, name: user.name ?? null });
    };
    add(detail?.pullRequest.author);
    for (const r of detail?.pullRequest.reviewers ?? []) add(r);
    for (const d of detail?.discussions ?? []) {
      for (const note of d.notes) add(note.author);
    }
    return [...map.values()].sort((a, b) =>
      a.username.localeCompare(b.username, undefined, { sensitivity: "base" }),
    );
  }, [detail]);

  const composerReferences = useMemo<ComposerReference[]>(() => {
    return (page?.items ?? []).map((item) => ({
      ref: `${refPrefix}${item.number}`,
      title: item.title,
    }));
  }, [page, refPrefix]);

  const composerSavedReplies = useMemo<ComposerSavedReply[]>(
    () => [
      {
        label: t("pullRequests.composer.saved.lgtmLabel"),
        body: t("pullRequests.composer.saved.lgtmBody"),
      },
      {
        label: t("pullRequests.composer.saved.thanksLabel"),
        body: t("pullRequests.composer.saved.thanksBody"),
      },
      {
        label: t("pullRequests.composer.saved.testsLabel"),
        body: t("pullRequests.composer.saved.testsBody"),
      },
    ],
    [t],
  );

  const canUploadFiles = activeRemote?.provider === "gitlab" && canWrite;
  const uploadDisabledReason = !activeRemote
    ? undefined
    : !canWrite
      ? t("pullRequests.composer.connectToComment")
      : activeRemote.provider !== "gitlab"
        ? t("pullRequests.composer.attachUnsupportedProvider", {
            provider: activeRemote.provider === "github" ? "GitHub" : "Forgejo",
          })
        : undefined;

  const openForgeSettings = useCallback(() => {
    if (activeRemote) setPreferredPipelineSettingsProvider(activeRemote.provider);
    else if (bbRemotes && bbRemotes.length > 0) setPreferredPipelineSettingsProvider("bitbucket");
    onSettings();
  }, [activeRemote, bbRemotes, onSettings]);

  const uploadFiles = useCallback(
    async (files: File[]): Promise<string[]> => {
      if (!activeRemote || activeRemote.provider !== "gitlab") return [];
      const reqRemoteKey = remoteKey;
      const reqNumber = selectedNumber;
      const target = {
        path: repositoryPath,
        remote: activeRemote.name,
        instance: activeRemote.instance,
      };
      const markdowns: string[] = [];
      for (const file of files) {
        if (
          activeTargetRef.current.remoteKey !== reqRemoteKey ||
          activeTargetRef.current.selectedNumber !== reqNumber
        ) {
          return [];
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          showToast({
            error: true,
            text: t("pullRequests.error.uploadTooLarge", { name: file.name }),
          });
          continue;
        }
        try {
          const buffer = await file.arrayBuffer();
          const uploaded = await invoke<{ markdown: string }>("gitlab_pr_upload_file", {
            target,
            filename: file.name || "attachment.png",
            bytes: Array.from(new Uint8Array(buffer)),
          });
          if (
            activeTargetRef.current.remoteKey !== reqRemoteKey ||
            activeTargetRef.current.selectedNumber !== reqNumber
          ) {
            return [];
          }
          if (uploaded?.markdown) markdowns.push(uploaded.markdown);
        } catch (cause) {
          const err = forgePullRequestError(cause);
          showToast({
            error: true,
            text: formatErrorMessage(
              activeRemote.provider,
              err,
              t,
              "pullRequests.error.uploadFailed",
            ),
          });
        }
      }
      return markdowns;
    },
    [activeRemote, remoteKey, selectedNumber, repositoryPath, t],
  );

  return (
    <section className="pr-view" aria-label={panelTitle} hidden={!visible}>
      <header className="pr-bar">
        <div className="pr-bar-left">
          <button type="button" className="pr-back" onClick={onClose}>
            <Icon name="arrow-left" size={14} />
            <span>{t("pullRequests.back")}</span>
            <kbd>Esc</kbd>
          </button>
          <span className="pr-divider" aria-hidden="true" />
          <div className="pr-breadcrumb">
            <h2>{panelTitle}</h2>
            {activeRemote && (
              <>
                <span className="pr-slash" aria-hidden="true">
                  /
                </span>
                <span className="pr-project" title={`${activeRemote.host}/${activeRemote.project}`}>
                  {activeRemote.project}
                </span>
                <ProviderBadge provider={activeRemote.provider} />
              </>
            )}
          </div>
        </div>
        <div className="pr-bar-actions">
          {activeRemote && (
            <span className="pr-sync-pill" role="status">
              <span
                className={`pr-sync-dot${listLoading || listPending || detailLoading ? " is-busy" : ""}`}
                aria-hidden="true"
              />
              {listLoading || listPending
                ? t("common.loading")
                : t("pullRequests.countSummary", { count: visibleItems.length })}
            </span>
          )}
          <button
            type="button"
            className="pr-bar-icon"
            disabled={!activeRemote || listLoading}
            aria-label={t("pullRequests.refresh")}
            title={listLoading ? t("common.loading") : t("pullRequests.refresh")}
            onClick={handleRefresh}
          >
            <Icon name="refresh-cw" size={14} />
          </button>
          <button
            type="button"
            className="pr-bar-icon"
            aria-label={t("pullRequests.settings")}
            title={t("pullRequests.settings")}
            onClick={openForgeSettings}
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
                <Icon name="git-pull-request" size={16} />
              </span>
              <div>
                <h3>{t("pullRequests.connect.title")}</h3>
                <p>{t("pullRequests.connect.description")}</p>
              </div>
            </div>
            {discoveryError && (
              <div className="pr-error" role="alert">
                {t("pullRequests.error.discoveryFailed")}
              </div>
            )}
            <p className="pipelines-connect-hint">{t("pullRequests.connect.hint")}</p>
            <div className="pipelines-connect-actions">
              <button type="button" className="primary" onClick={openForgeSettings}>
                <Icon name="settings-2" size={13} />
                <span>{t("pullRequests.connect.openSettings")}</span>
              </button>
              <button type="button" onClick={onClose}>
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="pr-body" style={{ "--pr-list-size": `${listSize}%` } as CSSProperties}>
          <aside className="pr-list" aria-label={t("pullRequests.listLabel")}>
            <div className="pr-sidebar-controls">
              <div
                className="pr-state-filter"
                role="group"
                aria-label={t("pullRequests.filter.stateLabel")}
              >
                {(["open", "merged", "closed", "all"] as const).map((state) => (
                  <button
                    key={state}
                    type="button"
                    aria-pressed={stateFilter === state}
                    onClick={() => {
                      resetPaging();
                      setStateFilter(state);
                    }}
                  >
                    {t(`pullRequests.filter.${state}`)}
                  </button>
                ))}
              </div>

              <label className="pr-search">
                <Icon name="search" size={13} />
                <span className="sr-only">{t("pullRequests.filter.searchLabel")}</span>
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchInput}
                  placeholder={t("pullRequests.filter.searchPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setSearchInput(event.target.value)}
                />
                {searchInput && (
                  <button
                    type="button"
                    className="pr-search-clear"
                    aria-label={t("pullRequests.filter.clearSearch")}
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

              <div className="pr-facet-row">
                <select
                  aria-label={t("pullRequests.filter.authorLabel")}
                  className={`pr-facet-select${authorFilter ? " is-filtered" : ""}`}
                  value={authorFilter}
                  onChange={(event) => {
                    resetPaging();
                    setAuthorFilter(event.target.value);
                  }}
                >
                  <option value="">{t("pullRequests.filter.allAuthors")}</option>
                  {knownAuthors.map((author) => (
                    <option key={author} value={author}>
                      @{author}
                    </option>
                  ))}
                </select>

                <select
                  aria-label={t("pullRequests.filter.reviewerLabel")}
                  className={`pr-facet-select${reviewerFilter ? " is-filtered" : ""}`}
                  value={reviewerFilter}
                  onChange={(event) => {
                    resetPaging();
                    setReviewerFilter(event.target.value);
                  }}
                >
                  <option value="">{t("pullRequests.filter.allReviewers")}</option>
                  <option value={NO_REVIEWER_FILTER}>{t("pullRequests.filter.noReviewer")}</option>
                  {knownReviewers.map((reviewer) => (
                    <option key={reviewer} value={reviewer}>
                      @{reviewer}
                    </option>
                  ))}
                </select>
              </div>

              <select
                aria-label={t("pullRequests.filter.branchLabel")}
                className={`pr-facet-select${branchFilter ? " is-filtered" : ""}`}
                value={branchFilter}
                onChange={(event) => {
                  resetPaging();
                  setBranchFilter(event.target.value);
                }}
              >
                <option value="">{t("pullRequests.filter.allBranches")}</option>
                {knownSourceBranches.length > 0 && (
                  <optgroup label={t("pullRequests.filter.sourceBranches")}>
                    {knownSourceBranches.map((branch) => (
                      <option key={`src:${branch}`} value={`source:${branch}`}>
                        {branch}
                      </option>
                    ))}
                  </optgroup>
                )}
                {knownTargetBranches.length > 0 && (
                  <optgroup label={t("pullRequests.filter.targetBranches")}>
                    {knownTargetBranches.map((branch) => (
                      <option key={`dst:${branch}`} value={`target:${branch}`}>
                        → {branch}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              {hasFilters && (
                <div className="pr-active-filters">
                  <span>
                    {t("pullRequests.filter.activeCount", { count: visibleItems.length })}
                  </span>
                  <button type="button" className="pr-clear-filters" onClick={clearFilters}>
                    {t("pullRequests.filter.clearAll")}
                  </button>
                </div>
              )}
            </div>

            {listError && (
              <div className="pr-error" role="alert">
                <div>
                  {formatErrorMessage(
                    activeRemote.provider,
                    listError,
                    t,
                    "pullRequests.error.loadFailed",
                  )}
                </div>
                {listError.reason && <pre>{listError.reason}</pre>}
                {(listError.code === "not_connected" || listError.code === "unauthorized") && (
                  <button type="button" className="pr-action-btn" onClick={openForgeSettings}>
                    <Icon name="settings-2" size={12} />
                    <span>{t("pullRequests.connect.openSettings")}</span>
                  </button>
                )}
              </div>
            )}

            <div className="pr-rows" ref={rowsRef} onKeyDown={handleListKeyDown}>
              {(listLoading || listPending) && !page ? (
                <Skeleton rows={6} label={t("common.loading")} />
              ) : visibleItems.length === 0 && !listError ? (
                <div className="pr-empty-detail">
                  <Icon name="git-pull-request" size={22} />
                  <h4>
                    {t(
                      hasFilters ? "pullRequests.empty.filteredTitle" : "pullRequests.empty.title",
                    )}
                  </h4>
                  <p>
                    {t(
                      hasFilters
                        ? "pullRequests.empty.filteredDescription"
                        : "pullRequests.empty.description",
                    )}
                  </p>
                </div>
              ) : (
                visibleItems.map((item) => {
                  const updatedMs = Date.parse(item.updatedAt ?? item.createdAt);
                  const selected = item.number === selectedNumber;
                  return (
                    <button
                      key={item.number}
                      type="button"
                      className="pr-row"
                      data-pr-number={item.number}
                      aria-pressed={selected}
                      onClick={() => setSelectedNumber(item.number)}
                    >
                      <PrStateGlyph state={item.state} draft={item.draft} size={14} />
                      <div className="pr-row-body">
                        <span className="pr-row-title">
                          {item.draft && (
                            <span className="pr-draft-tag">{t("gitlabRemotes.draft")}</span>
                          )}
                          {item.title}
                        </span>
                        {(item.sourceBranch || item.targetBranch) && (
                          <span
                            className="pr-row-branches"
                            title={`${item.sourceBranch} → ${item.targetBranch}`}
                          >
                            {item.sourceBranch} → {item.targetBranch}
                          </span>
                        )}
                        <div className="pr-row-meta">
                          <span className="pr-row-num">
                            {refPrefix}
                            {item.number}
                          </span>
                          {item.author && (
                            <span className="pr-row-author">@{item.author.username}</span>
                          )}
                          {Number.isFinite(updatedMs) && (
                            <span className="pr-row-time">
                              · {formatRelativeTime(updatedMs, locale)}
                            </span>
                          )}
                          {item.commentsCount > 0 && (
                            <span
                              className="pr-row-comments"
                              title={t("pullRequests.commentsCount", { count: item.commentsCount })}
                            >
                              <Icon name="message-square" size={11} />
                              <span>{item.commentsCount}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <footer className="pr-footer">
              {(pageHistory.length > 1 || page?.nextPage) && (
                <div className="pr-pagination">
                  <button
                    type="button"
                    disabled={pageHistory.length <= 1 || listLoading}
                    onClick={() => setPageHistory((h) => (h.length > 1 ? h.slice(0, -1) : h))}
                  >
                    ← {t("issues.pagination.prev")}
                  </button>
                  <span>{t("issues.pagination.page", { page: pageNumber })}</span>
                  <button
                    type="button"
                    disabled={!page?.nextPage || listLoading}
                    onClick={() => {
                      if (page?.nextPage) setPageHistory((h) => [...h, page.nextPage!]);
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
                    aria-label={t("pullRequests.selectRemote")}
                    value={`${activeRemote.provider}:${activeRemote.name}`}
                    onChange={(event) => {
                      const [provider, ...rest] = event.target.value.split(":");
                      const name = rest.join(":");
                      if (isProvider(provider)) {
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
            className="pr-resizer"
            label={t("pullRequests.resizeList")}
            orientation="vertical"
            value={listSize}
            min={22}
            max={50}
            onChange={setListSize}
          />

          <div className="pr-detail">
            {!selectedSummary ? (
              (listLoading || listPending) && !page ? (
                <div className="pr-detail-scroll">
                  <div className="pr-body-card">
                    <Skeleton rows={5} label={t("common.loading")} />
                  </div>
                </div>
              ) : (
                <div className="pr-empty-detail">
                  <Icon name="git-pull-request" size={28} />
                  <h4>{t("pullRequests.detail.noneTitle")}</h4>
                  <p>{t("pullRequests.detail.noneDescription")}</p>
                </div>
              )
            ) : (
              <>
                <header className="pr-detail-header">
                  <div className="pr-detail-kicker">
                    <span className="pr-status-badge" data-state={prVisualState(selectedSummary)}>
                      <PrStateGlyph
                        state={selectedSummary.state}
                        draft={selectedSummary.draft}
                        size={12}
                      />
                      {t(`pullRequests.state.${prVisualState(selectedSummary)}`)}
                    </span>
                    <span className="pr-detail-num">
                      {refPrefix}
                      {selectedSummary.number}
                    </span>
                    <span className="pr-detail-byline">
                      {selectedSummary.author && (
                        <>
                          {t("pullRequests.openedBy")}{" "}
                          <strong>@{selectedSummary.author.username}</strong>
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
                      className="pr-open-browser"
                      disabled={
                        !safePullRequestUrl(
                          activeRemote.provider,
                          selectedSummary.webUrl,
                          activeRemote.instance,
                        )
                      }
                      title={
                        safePullRequestUrl(
                          activeRemote.provider,
                          selectedSummary.webUrl,
                          activeRemote.instance,
                        )
                          ? t("pullRequests.actions.openInBrowser")
                          : t("pipelines.linkUnavailable")
                      }
                      onClick={() => openInBrowser(selectedSummary.webUrl)}
                    >
                      <span>{t("pullRequests.actions.openInBrowser")}</span>
                      <Icon name="square-arrow-out-up-right" size={12} />
                    </button>
                  </div>

                  <h3 className="pr-detail-title">{selectedSummary.title}</h3>

                  {(selectedSummary.sourceBranch || selectedSummary.targetBranch) && (
                    <div className="pr-branch-row">
                      <span className="pr-branch-pill" title={selectedSummary.sourceBranch}>
                        <Icon name="git-branch" size={11} />
                        <span>{selectedSummary.sourceBranch}</span>
                      </span>
                      <span aria-hidden="true">→</span>
                      <span className="pr-branch-pill" title={selectedSummary.targetBranch}>
                        <span>{selectedSummary.targetBranch}</span>
                      </span>
                      {selectedSummary.sourceProjectId !== null &&
                        selectedSummary.targetProjectId !== null &&
                        selectedSummary.sourceProjectId !== selectedSummary.targetProjectId && (
                          <span className="pr-fork-badge">
                            <Icon name="git-fork" size={11} />
                            <span>{t("gitlabRemotes.fromFork")}</span>
                          </span>
                        )}
                    </div>
                  )}

                  {(selectedSummary.reviewers.length > 0 || selectedSummary.labels.length > 0) && (
                    <div className="pr-detail-meta">
                      {selectedSummary.reviewers.map((reviewer) => (
                        <span
                          key={reviewer.username}
                          className="pr-meta-chip"
                          title={t("pullRequests.reviewerLabel")}
                        >
                          <span className="pr-avatar-dot">{initialOf(reviewer.username)}</span>
                          <span className="pr-meta-label">{t("pullRequests.reviewerShort")}</span>
                          <span>@{reviewer.username}</span>
                        </span>
                      ))}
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
                    </div>
                  )}

                  <div
                    className="pr-actions-bar"
                    role="toolbar"
                    aria-label={t("pullRequests.actions.toolbarLabel")}
                  >
                    <button
                      type="button"
                      className="pr-action-btn is-primary"
                      disabled={checkoutDisabled}
                      title={checkoutTitle}
                      onClick={() => void checkoutPullRequest(selectedSummary)}
                    >
                      <Icon name="git-branch" size={13} />
                      <span>
                        {checkoutBusy ? t("common.pleaseWait") : t("pullRequests.actions.checkout")}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="pr-action-btn"
                      title={t("pullRequests.actions.copyRefHint", {
                        ref: `${refPrefix}${selectedSummary.number}`,
                      })}
                      onClick={() => copyRef(selectedSummary.number)}
                    >
                      <Icon name="copy" size={12} />
                      <code>
                        {refPrefix}
                        {selectedSummary.number}
                      </code>
                    </button>
                  </div>
                </header>

                <div className="pr-detail-scroll">
                  {detailError && (
                    <div className="pr-error" role="alert">
                      {formatErrorMessage(
                        activeRemote.provider,
                        detailError,
                        t,
                        "pullRequests.error.loadFailed",
                      )}
                      {detailError.reason && <pre>{detailError.reason}</pre>}
                    </div>
                  )}

                  {(detailLoading ||
                    (!detailError &&
                      (!detail || detail.pullRequest.number !== selectedSummary.number))) &&
                  (!detail || detail.pullRequest.number !== selectedSummary.number) ? (
                    <div className="pr-body-card">
                      <Skeleton rows={5} label={t("common.loading")} />
                    </div>
                  ) : detail && detail.pullRequest.number === selectedSummary.number ? (
                    <>
                      <article
                        className="pr-body-card"
                        aria-label={t("pullRequests.detail.bodyLabel")}
                      >
                        {detail.body.trim() ? (
                          <MarkdownContent
                            source={detail.body}
                            imageContext={{
                              baseUrl: detail.pullRequest.webUrl,
                              provider: activeRemote.provider,
                              instance: activeRemote.instance,
                            }}
                          />
                        ) : (
                          <p className="pr-body-empty">{t("pullRequests.detail.noDescription")}</p>
                        )}
                      </article>

                      <div className="pr-comments-header">
                        <span>
                          {t("pullRequests.detail.commentsTitle", { count: totalComments })}
                        </span>
                      </div>

                      {detail.discussions.length === 0 ? (
                        <p className="pr-body-empty">{t("pullRequests.detail.noComments")}</p>
                      ) : (
                        detail.discussions.map((discussion) => {
                          const replyingHere = replyDiscussionId === discussion.id;
                          const visibleNotes = discussion.notes.filter((note) => !note.system);
                          if (!visibleNotes.length) return null;
                          const firstNote = visibleNotes[0];
                          const diffLocation = firstNote.filePath
                            ? `${firstNote.filePath}${firstNote.line ? `:${firstNote.line}` : firstNote.oldLine ? `:${firstNote.oldLine}` : ""}`
                            : null;
                          return (
                            <article key={discussion.id} className="pr-discussion-card">
                              {diffLocation && (
                                <div className="pr-diff-context-bar" title={diffLocation}>
                                  <Icon name="file" size={11} />
                                  <code>{diffLocation}</code>
                                </div>
                              )}
                              {visibleNotes.map((comment) => {
                                const ms = Date.parse(comment.createdAt);
                                const role = formatAssociation(comment.authorAssociation);
                                const own = canManageComment(comment, connectedUsername);
                                const isEditing = editingCommentId === comment.id;
                                const edited = Boolean(
                                  comment.updatedAt && comment.updatedAt !== comment.createdAt,
                                );
                                return (
                                  <div key={comment.id} className="pr-comment-entry">
                                    <header className="pr-comment-head">
                                      <span className="pr-avatar-dot">
                                        {initialOf(comment.author?.username ?? "?")}
                                      </span>
                                      <strong>
                                        @{comment.author?.username ?? t("issues.unknownAuthor")}
                                      </strong>
                                      {role && <span className="pr-comment-role">{role}</span>}
                                      {Number.isFinite(ms) && (
                                        <time
                                          dateTime={comment.createdAt}
                                          title={new Date(ms).toLocaleString(locale)}
                                        >
                                          {formatRelativeTime(ms, locale)}
                                        </time>
                                      )}
                                      {edited && (
                                        <span className="pr-comment-edited">
                                          {t("pullRequests.comments.edited")}
                                        </span>
                                      )}
                                      {own && !isEditing && (
                                        <span className="pr-comment-actions">
                                          <button
                                            type="button"
                                            className="pr-comment-action"
                                            disabled={editBusy || deleteBusy}
                                            title={
                                              editBusy || deleteBusy
                                                ? t("common.pleaseWait")
                                                : t("pullRequests.comments.edit")
                                            }
                                            onClick={() => startEditComment(comment)}
                                          >
                                            <Icon name="square-pen" size={11} />
                                            <span>{t("pullRequests.comments.edit")}</span>
                                          </button>
                                          <button
                                            type="button"
                                            className="pr-comment-action is-danger"
                                            disabled={editBusy || deleteBusy}
                                            title={
                                              editBusy || deleteBusy
                                                ? t("common.pleaseWait")
                                                : t("pullRequests.comments.delete")
                                            }
                                            onClick={() => setDeleteTarget(comment)}
                                          >
                                            <Icon name="trash-2" size={11} />
                                            <span>{t("pullRequests.comments.delete")}</span>
                                          </button>
                                        </span>
                                      )}
                                    </header>
                                    <div className="pr-comment-body">
                                      {isEditing ? (
                                        <MarkdownComposer
                                          scopeKey={`${remoteKey}#${selectedSummary.number}:edit:${comment.id}`}
                                          compact
                                          autoFocus
                                          value={editText}
                                          onChange={(next) => updateEditText(comment.id, next)}
                                          onSubmit={() => void submitEditComment(comment.id)}
                                          onCancel={() => cancelEditComment(comment.id)}
                                          submitLabel={t("pullRequests.comments.save")}
                                          submittingLabel={t("pullRequests.composer.saving")}
                                          retryLabel={t("pullRequests.composer.retry")}
                                          placeholder={t("pullRequests.comments.editLabel")}
                                          ariaLabel={t("pullRequests.comments.editLabel")}
                                          busy={editBusy}
                                          draftSaved={Boolean(editText.trim())}
                                          errorText={
                                            editError
                                              ? formatErrorMessage(
                                                  activeRemote.provider,
                                                  editError,
                                                  t,
                                                  "pullRequests.error.updateFailed",
                                                )
                                              : null
                                          }
                                          errorReason={editError?.reason ?? null}
                                          imageContext={{
                                            baseUrl: detail.pullRequest.webUrl,
                                            provider: activeRemote.provider,
                                            instance: activeRemote.instance,
                                          }}
                                          mentions={composerMentions}
                                          references={composerReferences}
                                          savedReplies={composerSavedReplies}
                                          canUploadFiles={canUploadFiles}
                                          uploadDisabledReason={uploadDisabledReason}
                                          onUploadFiles={uploadFiles}
                                        />
                                      ) : (
                                        <MarkdownContent
                                          source={comment.body}
                                          imageContext={{
                                            baseUrl: comment.webUrl ?? detail.pullRequest.webUrl,
                                            provider: activeRemote.provider,
                                            instance: activeRemote.instance,
                                          }}
                                        />
                                      )}
                                    </div>
                                  </div>
                                );
                              })}

                              {discussion.canReply && canWrite && (
                                <div className="pr-thread-reply-bar">
                                  {replyingHere ? (
                                    <MarkdownComposer
                                      scopeKey={`${remoteKey}#${selectedSummary.number}:reply:${discussion.id}`}
                                      compact
                                      autoFocus
                                      value={replyText}
                                      onChange={(next) => updateReplyText(discussion.id, next)}
                                      onSubmit={() => void submitReplyDiscussion(discussion.id)}
                                      onCancel={() => cancelReplyDiscussion(discussion.id)}
                                      submitLabel={t("pullRequests.comments.replySubmit")}
                                      submittingLabel={t("pullRequests.composer.posting")}
                                      retryLabel={t("pullRequests.composer.retry")}
                                      placeholder={t("pullRequests.comments.replyPlaceholder")}
                                      ariaLabel={t("pullRequests.comments.replyPlaceholder")}
                                      busy={replyBusy}
                                      draftSaved={Boolean(replyText.trim())}
                                      errorText={
                                        replyError
                                          ? formatErrorMessage(
                                              activeRemote.provider,
                                              replyError,
                                              t,
                                              "pullRequests.error.postFailed",
                                            )
                                          : null
                                      }
                                      errorReason={replyError?.reason ?? null}
                                      imageContext={{
                                        baseUrl: detail.pullRequest.webUrl,
                                        provider: activeRemote.provider,
                                        instance: activeRemote.instance,
                                      }}
                                      mentions={composerMentions}
                                      references={composerReferences}
                                      savedReplies={composerSavedReplies}
                                      canUploadFiles={canUploadFiles}
                                      uploadDisabledReason={uploadDisabledReason}
                                      onUploadFiles={uploadFiles}
                                    />
                                  ) : (
                                    <button
                                      type="button"
                                      className="pr-reply-trigger"
                                      disabled={replyBusy}
                                      title={
                                        replyBusy
                                          ? t("common.pleaseWait")
                                          : t("pullRequests.comments.reply")
                                      }
                                      onClick={() => startReplyDiscussion(discussion)}
                                    >
                                      <Icon name="message-square" size={11} />
                                      <span>{t("pullRequests.comments.reply")}</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </article>
                          );
                        })
                      )}

                      {detail.pullRequest.commentsCount > totalComments && totalComments > 0 && (
                        <div className="pr-comments-truncated">
                          <span>
                            {t("issues.detail.commentsTruncated", {
                              shown: totalComments,
                              total: detail.pullRequest.commentsCount,
                            })}
                          </span>
                          <button
                            type="button"
                            className="pr-action-btn"
                            disabled={
                              !safePullRequestUrl(
                                activeRemote.provider,
                                selectedSummary.webUrl,
                                activeRemote.instance,
                              )
                            }
                            onClick={() => openInBrowser(selectedSummary.webUrl)}
                          >
                            <span>{t("pullRequests.actions.openInBrowser")}</span>
                            <Icon name="square-arrow-out-up-right" size={11} />
                          </button>
                        </div>
                      )}

                      {canWrite ? (
                        <div className="pr-composer-section">
                          <h4 className="pr-composer-heading">
                            {t("pullRequests.composer.heading")}
                          </h4>
                          <MarkdownComposer
                            scopeKey={activeDraftKey}
                            value={composerText}
                            onChange={updateComposerText}
                            onSubmit={() => void submitNewComment()}
                            submitLabel={t("pullRequests.composer.submit")}
                            submittingLabel={t("pullRequests.composer.posting")}
                            retryLabel={t("pullRequests.composer.retry")}
                            placeholder={t("pullRequests.composer.placeholder")}
                            ariaLabel={t("pullRequests.composer.placeholder")}
                            busy={composerBusy}
                            draftSaved={Boolean(composerText.trim())}
                            errorText={
                              composerError
                                ? formatErrorMessage(
                                    activeRemote.provider,
                                    composerError,
                                    t,
                                    "pullRequests.error.postFailed",
                                  )
                                : null
                            }
                            errorReason={composerError?.reason ?? null}
                            imageContext={{
                              baseUrl: detail.pullRequest.webUrl,
                              provider: activeRemote.provider,
                              instance: activeRemote.instance,
                            }}
                            mentions={composerMentions}
                            references={composerReferences}
                            savedReplies={composerSavedReplies}
                            canUploadFiles={canUploadFiles}
                            uploadDisabledReason={uploadDisabledReason}
                            onUploadFiles={uploadFiles}
                          />
                        </div>
                      ) : (
                        activeRemote.provider !== "bitbucket" && (
                          <div className="pr-readonly-note">
                            <span>{t("pullRequests.composer.connectToComment")}</span>
                            <button
                              type="button"
                              className="pr-action-btn"
                              onClick={openForgeSettings}
                            >
                              <Icon name="settings-2" size={12} />
                              <span>{t("pullRequests.connect.openSettings")}</span>
                            </button>
                          </div>
                        )
                      )}
                    </>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={t("pullRequests.comments.deleteTitle")}
          description={t("pullRequests.comments.deleteDescription")}
          confirm={deleteBusy ? t("common.pleaseWait") : t("pullRequests.comments.deleteConfirm")}
          busy={deleteBusy}
          onConfirm={() => void confirmDeleteComment()}
          onClose={() => {
            if (!deleteBusy) setDeleteTarget(null);
          }}
        />
      )}
    </section>
  );
}
