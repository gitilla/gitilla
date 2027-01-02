import { useI18n } from "./i18n";
import { useGitPreferences } from "./gitPreferences";
import { formatRelativeTime } from "./relativeTime";
import type { TabStatus } from "./RepositoryTabs";
import Skeleton from "./Skeleton";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { toWindowPoint } from "./zoom";
import HistoryGraph, { type Commit, type History, type GitRef } from "./HistoryGraph";
import WorktreePanel from "./WorktreePanel";
import FileEditor, { FileDialog, type FileDraft, type FileRequest } from "./FileEditor";
import FilePickerDialog from "./FilePickerDialog";
import type { EditorPreferences } from "./editorPreferences";
import type { GitAccount, RepositoryGitAccount } from "./gitAccounts";
import GitAccountSelector from "./GitAccountSelector";
import type { SettingsSection } from "./ThemeSettings";
import { RepositoryLayoutProvider, LayoutDetails, useLayoutValue } from "./LayoutPreferences";
import ResizeHandle from "./ResizeHandle";
import { moveRailItem, railItems, setRailOrder, useRailOrder, type RailItem } from "./railOrder";
import { useAppUpdate } from "./appUpdater";
import UpdateStatusControl, { type PostUpdateNotice } from "./UpdateStatusControl";
import {
  readGraphVisibility,
  isHiddenGraphSelection,
  branchVisibilityKeys,
  branchColorIndex,
  remoteBranchName,
  canFastForward,
} from "./graph";
import type { FileSelection, WorktreeChanges } from "./worktree";
import { ignoresShortcuts, nextItemIndex } from "./keyboard";
import { GraphVisibilityButton, Icon, WipButton } from "./WorkspaceControls";
import ErrorBoundary from "./ErrorBoundary";
import KeyboardHelp from "./KeyboardHelp";
import CommandPalette, { modifierKey, paletteEvent, type Command } from "./CommandPalette";
import PushButton from "./PushButton";
import PullButton from "./PullButton";
import CommitDetailsPanel from "./CommitDetailsPanel";
import BranchDialog, { type BranchRequest, type ResetMode } from "./BranchDialog";
import BranchWorktreeDialog, { type BranchWorktree } from "./BranchWorktreeDialog";
import useWorktrees from "./WorktreeControls";
import { folderName } from "./worktrees";
import CheckoutStashDialog, {
  blockedByLocalChanges,
  type BlockedCheckout,
} from "./CheckoutStashDialog";
import DeleteBranchesDialog, { type BranchKey } from "./DeleteBranchesDialog";
import RemoteDialog, { type RemoteInfo } from "./RemoteDialog";
import { ForkDialog, MergeRequestsDialog } from "./GitLabRemoteDialogs";
import UpstreamDialog from "./UpstreamDialog";
import ConfirmDialog from "./ConfirmDialog";
import RewordDialog from "./RewordDialog";
import SquashDialog from "./SquashDialog";
import CommitExplanationDialog from "./CommitExplanationDialog";
import CopyButton from "./CopyButton";
import { buildRefTree, refTreeRefs, type RefTree } from "./refTree";
import useStashes, { type Stash } from "./StashControls";
import useTags from "./TagControls";
import useCommitOperation from "./CommitOperationControls";
import useUndo, { requestUndo } from "./UndoControls";
import { showToast } from "./Toasts";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openInExternalEditor, openInExternalTerminal, openWithDefaultApp } from "./externalTools";
import { remoteWebUrl, type RemoteLocation } from "./remoteWeb";
import { branchDragHandlers } from "./branchDrag";
import { sortTagNames } from "./tagOrder";
import type { WorkflowDefinition, WorkflowRunSnapshot } from "./workflows";
import type { PipelineJumpTarget } from "./GitLabPipelines";
import {
  setPipelinesViewVisible,
  useExternalPushDiscovery,
  usePipelineWatches,
} from "./gitlabNotifications";
import "./Workflows.css";
import "./RepositoryWorkspace.css";

const loadDiffPanel = () => import("./DiffPanel");
const loadGitLabPipelines = () => import("./GitLabPipelines");
const loadIssuesPanel = () => import("./IssuesPanel");
const loadPullRequestsPanel = () => import("./PullRequestsPanel");
const loadWorkflowsPanel = () => import("./WorkflowsPanel");
const loadTerminalPanel = () => import("./TerminalPanel");

const DiffPanel = lazy(loadDiffPanel);
const GitLabPipelines = lazy(loadGitLabPipelines);
const IssuesPanel = lazy(loadIssuesPanel);
const PullRequestsPanel = lazy(loadPullRequestsPanel);
const WorkflowsPanel = lazy(loadWorkflowsPanel);
const TerminalPanel = lazy(loadTerminalPanel);

// Matches the breakpoint in RepositoryWorkspace.css where the repository panel stops taking a column.
const narrowLayoutQuery = "(max-width: 1150px)";
// One background fetch at a time across every open repository, so tabs never fetch in parallel.
let backgroundFetchRunning = false;
// Counters older than this read as possibly stale.
const staleFetchSeconds = 15 * 60;

type RepositoryWorkspaceProps = {
  onTerminalStateChange?: (path: string, count: number) => void;
  active?: boolean;
  groupView?: ReactNode;
  groupViewOpen?: boolean;
  onGroupViewChange?: (open: boolean) => void;
  headerToolbar?: boolean;
  paletteCommands?: Command[];
  commitPanelInMenu?: boolean;
  compactGraph?: boolean;
  onOperationChange?: (path: string, busy: boolean) => void;
  onStatusChange?: (path: string, status: TabStatus) => void;
  onSettings?: (section?: SettingsSection) => void;
  postUpdateNotice?: PostUpdateNotice | null;
  updateCalloutDismissed?: boolean;
  onOpenReleaseNotes?: (focus: "update" | "current") => void;
  onDownloadUpdate?: () => void;
  onRestartUpdate?: () => void;
  onDismissUpdateCallout?: () => void;
  onDismissPostUpdate?: () => void;
  editorPreferences: EditorPreferences;
  onWordWrapChange?: (wordWrap: boolean) => void;
  onSplitConnectorsChange?: (enabled: boolean) => void;
  gitAccounts?: GitAccount[];
  onAccountStateChange?: (path: string, account: RepositoryGitAccount) => void;
  repositoryPath: string;
  repositoryName: string;
  initialBranch: string | null;
  gitDir: string;
  bare: boolean;
  refreshRevision: number;
  onRefresh: () => void;
  onOpen: () => void;
  onOpenRepository?: (path: string) => void;
  onOpenRepositoryInPlace?: (path: string) => void;
  onSwitchWorktree?: (targetPath: string) => void;
  onWorktreeRemoved?: (removedPath: string, switchToPath: string | null) => void;
  onBranchChange?: (path: string, branch: string | null) => void;
  familyKey?: string;
  pipelineJump?: PipelineJumpTarget | null;
  onPipelineJumpHandled?: () => void;
  initialGraphFilter?: { query: string; advanced: boolean } | null;
  preloadOverlays?: boolean;
};

export default function RepositoryWorkspace(props: RepositoryWorkspaceProps) {
  const layoutKey = props.familyKey ?? props.repositoryPath;
  return (
    <RepositoryLayoutProvider key={layoutKey} repositoryPath={layoutKey}>
      <RepositoryWorkspaceContent {...props} />
    </RepositoryLayoutProvider>
  );
}

const noopCommands = () => {};

function RepositoryWorkspaceContent({
  repositoryPath,
  repositoryName,
  initialBranch,
  gitDir,
  bare,
  refreshRevision,
  onRefresh,
  onOpen,
  onOpenRepository,
  onOpenRepositoryInPlace,
  onSwitchWorktree,
  onWorktreeRemoved,
  onBranchChange,
  familyKey,
  onSettings,
  postUpdateNotice = null,
  updateCalloutDismissed = false,
  onOpenReleaseNotes,
  onDownloadUpdate,
  onRestartUpdate,
  onDismissUpdateCallout,
  onDismissPostUpdate,
  editorPreferences,
  onWordWrapChange,
  onSplitConnectorsChange,
  commitPanelInMenu = false,
  compactGraph = false,
  headerToolbar = true,
  gitAccounts = [],
  paletteCommands = [],
  active = true,
  groupView = null,
  groupViewOpen = false,
  onGroupViewChange,
  onOperationChange,
  onStatusChange,
  onAccountStateChange,
  onTerminalStateChange,
  pipelineJump = null,
  onPipelineJumpHandled,
  initialGraphFilter = null,
  preloadOverlays = false,
}: RepositoryWorkspaceProps) {
  const { t, message, locale } = useI18n();
  const [gitAccount, setGitAccount] = useState<RepositoryGitAccount | null>(null);
  const [accountFeedback, setAccountFeedback] = useState<{ error: boolean; text: string } | null>(
    null,
  );
  const accountRequest = useRef(0);
  useEffect(() => {
    if (!accountFeedback) return;
    showToast(
      accountFeedback.error
        ? { error: true, title: t("accounts.notAppliedTitle"), text: accountFeedback.text }
        : { text: accountFeedback.text },
    );
    setAccountFeedback(null);
  }, [accountFeedback, t]);
  const [pipelinesOpen, setPipelinesOpen] = useState(false);
  const [pipelinesMounted, setPipelinesMounted] = useState(false);
  useExternalPushDiscovery(repositoryPath);
  const pipelineWatches = usePipelineWatches();
  const repoUnreadPipelineAlerts = pipelineWatches.unreadByRepo[repositoryPath] ?? [];
  const hasFailedPipelineAlert = repoUnreadPipelineAlerts.some(
    (alert) => alert.outcome === "failed",
  );
  const hasPassedPipelineAlert = repoUnreadPipelineAlerts.some(
    (alert) => alert.outcome === "success",
  );
  const hasWatchedPipeline = pipelineWatches.watched.some(
    (entry) => entry.repositoryPath === repositoryPath,
  );
  useEffect(() => {
    setPipelinesViewVisible(repositoryPath, pipelinesOpen && active);
    return () => setPipelinesViewVisible(repositoryPath, false);
  }, [repositoryPath, pipelinesOpen, active]);
  useEffect(() => {
    if (!pipelineJump) return;
    setGitlabDialog(null);
    setWorkflowsOpen(false);
    setIssuesOpen(false);
    setPullRequestsOpen(false);
    setPipelinesMounted(true);
    setPipelinesOpen(true);
  }, [pipelineJump]);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [issuesMounted, setIssuesMounted] = useState(false);
  const [pullRequestsOpen, setPullRequestsOpen] = useState(false);
  const [pullRequestsMounted, setPullRequestsMounted] = useState(false);
  const [pendingCommitIssueRef, setPendingCommitIssueRef] = useState<{
    id: number;
    number: number;
  } | null>(null);
  useEffect(() => {
    setPendingCommitIssueRef(null);
  }, [repositoryPath]);
  const [workflowsOpen, setWorkflowsOpen] = useState(false);
  const [workflowsMounted, setWorkflowsMounted] = useState(false);
  // In the interactive demo tour, silently pre-mount overlay panels after initial paint
  // so switching to Issues, Pull Requests, Workflows, or Pipelines never flashes a Suspense fallback.
  useEffect(() => {
    if (!preloadOverlays) return;
    const timer = window.setTimeout(() => {
      setIssuesMounted(true);
      setPullRequestsMounted(true);
      setWorkflowsMounted(true);
      setPipelinesMounted(true);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [preloadOverlays]);
  const [workflowList, setWorkflowList] = useState<WorkflowDefinition[]>([]);
  const [launchWorkflowId, setLaunchWorkflowId] = useState<string | null>(null);
  const [activeWorkflowRun, setActiveWorkflowRun] = useState<WorkflowRunSnapshot | null>(null);
  const quickRunMenu = useRef<HTMLDetailsElement>(null);
  const overlayOpen = pipelinesOpen || workflowsOpen || issuesOpen || pullRequestsOpen;
  useEffect(() => {
    if (bare) return;
    let cancelled = false;
    void Promise.all([
      invoke<WorkflowDefinition[]>("workflows_list", { path: repositoryPath }).catch(() => []),
      invoke<WorkflowRunSnapshot | null>("workflows_active_run", { path: repositoryPath }).catch(
        () => null,
      ),
    ]).then(([list, activeRun]) => {
      if (cancelled) return;
      setWorkflowList(list);
      setActiveWorkflowRun(activeRun);
    });
    return () => {
      cancelled = true;
    };
  }, [repositoryPath, bare, refreshRevision]);
  function showPipelines() {
    setWorkflowsOpen(false);
    setIssuesOpen(false);
    setPullRequestsOpen(false);
    setPipelinesMounted(true);
    setPipelinesOpen((value) => !value);
  }
  function showIssues() {
    setPipelinesOpen(false);
    setWorkflowsOpen(false);
    setPullRequestsOpen(false);
    setIssuesMounted(true);
    setIssuesOpen((value) => !value);
  }
  function showPullRequests() {
    setPipelinesOpen(false);
    setWorkflowsOpen(false);
    setIssuesOpen(false);
    setPullRequestsMounted(true);
    setPullRequestsOpen((value) => !value);
  }
  function showWorkflows() {
    setPipelinesOpen(false);
    setIssuesOpen(false);
    setPullRequestsOpen(false);
    setWorkflowsMounted(true);
    setWorkflowsOpen((value) => !value);
  }
  function openWorkflowRun(id: string) {
    setPipelinesOpen(false);
    setIssuesOpen(false);
    setPullRequestsOpen(false);
    setWorkflowsMounted(true);
    setWorkflowsOpen(true);
    setLaunchWorkflowId(id);
  }
  // Another activity bar view goes back to the graph; a view that is already open stays open.
  function leavePipelines(event: MouseEvent<HTMLElement>) {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-view]");
    if ((!pipelinesOpen && !workflowsOpen && !issuesOpen && !pullRequestsOpen) || !button) {
      return;
    }
    setPipelinesOpen(false);
    setWorkflowsOpen(false);
    setIssuesOpen(false);
    setPullRequestsOpen(false);
    if (button.dataset.open === "true") event.stopPropagation();
  }
  const closePipelines = useCallback(() => {
    setPipelinesOpen(false);
    requestAnimationFrame(() =>
      workspace.current
        ?.querySelector<HTMLElement>(".graph-scroll")
        ?.focus({ preventScroll: true }),
    );
  }, []);
  const closeIssues = useCallback(() => {
    setIssuesOpen(false);
    requestAnimationFrame(() =>
      workspace.current
        ?.querySelector<HTMLElement>(".graph-scroll")
        ?.focus({ preventScroll: true }),
    );
  }, []);
  const closePullRequests = useCallback(() => {
    setPullRequestsOpen(false);
    requestAnimationFrame(() =>
      workspace.current
        ?.querySelector<HTMLElement>(".graph-scroll")
        ?.focus({ preventScroll: true }),
    );
  }, []);
  const closeWorkflows = useCallback(() => {
    setWorkflowsOpen(false);
    requestAnimationFrame(() =>
      workspace.current
        ?.querySelector<HTMLElement>(".graph-scroll")
        ?.focus({ preventScroll: true }),
    );
  }, []);
  const [toolView, setToolView] = useState<"terminal" | "activity">("terminal");
  const [toolCommands, setToolCommands] = useState<Command[]>([]);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalPaths, setTerminalPaths] = useState<string[]>([]);
  const worktreeTerminalCounts = useRef(new Map<string, number>());
  const terminalOwnerKey = familyKey ?? repositoryPath;
  const ensureTerminalPath = useCallback(
    (path: string) =>
      setTerminalPaths((paths) => (paths.includes(path) ? paths : [...paths, path])),
    [],
  );
  const showToolView = useCallback(
    (view: "terminal" | "activity") => {
      setToolView(view);
      ensureTerminalPath(repositoryPath);
      setTerminalOpen(true);
    },
    [ensureTerminalPath, repositoryPath],
  );
  const reportWorktreeTerminals = useCallback(
    (wtPath: string, count: number) => {
      if (count) {
        worktreeTerminalCounts.current.set(wtPath, count);
      } else {
        worktreeTerminalCounts.current.delete(wtPath);
      }
      let total = 0;
      for (const value of worktreeTerminalCounts.current.values()) total += value;
      onTerminalStateChange?.(terminalOwnerKey, total);
    },
    [terminalOwnerKey, onTerminalStateChange],
  );
  useEffect(() => {
    if (terminalOpen) ensureTerminalPath(repositoryPath);
  }, [terminalOpen, repositoryPath, ensureTerminalPath]);
  useEffect(
    () => () => {
      worktreeTerminalCounts.current.clear();
      onTerminalStateChange?.(terminalOwnerKey, 0);
    },
    [terminalOwnerKey, onTerminalStateChange],
  );
  const terminalTrigger = useRef<HTMLButtonElement>(null);
  function toggleTerminal() {
    if (toolView !== "terminal") {
      showToolView("terminal");
      return;
    }
    ensureTerminalPath(repositoryPath);
    setTerminalOpen((value) => !value);
    if (terminalOpen) {
      onRefresh();
      terminalTrigger.current?.focus();
    }
  }
  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      if (
        !active ||
        event.defaultPrevented ||
        event.repeat ||
        !event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        !(event.code === "Backquote" || event.key === "`") ||
        document.querySelector("dialog[open]")
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleTerminal();
    };
    window.addEventListener("keydown", toggle, true);
    return () => window.removeEventListener("keydown", toggle, true);
  }, [active, terminalOpen, onRefresh]);
  const sidebarId = useId();
  const [visibility, setVisibility] = useState(() => {
    try {
      return readGraphVisibility(localStorage.getItem(`gitilla.graphVisibility:${repositoryPath}`));
    } catch {
      return readGraphVisibility(null);
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`gitilla.graphVisibility:${repositoryPath}`, JSON.stringify(visibility));
    } catch {
      /* Visibility controls also work without storage. */
    }
  }, [repositoryPath, visibility]);
  const [diffMaximized, setDiffMaximized] = useState(false);
  const [repositorySize, setRepositorySize] = useLayoutValue("repositorySize");
  const [detailsSize, setDetailsSize] = useLayoutValue("detailsSize");
  const [commitPanelOpen, setCommitPanelOpen] = useLayoutValue("commitPanelOpen");
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const [fileRequest, setFileRequest] = useState<FileRequest | null>(null);
  const [fileDraft, setFileDraft] = useState<FileDraft | null>(null);
  const [worktreeSelected, setWorktreeSelected] = useState(false);
  const [historyRequest, setHistoryRequest] = useState<
    { path: string; view: "history" | "blame" } | undefined
  >();
  const [filePicker, setFilePicker] = useState<"history" | "blame" | null>(null);
  // A file chosen from the palette has no local changes to diff, so it is read at a revision
  // instead of from a worktree group: the worktree refresh would otherwise drop the selection.
  const [revisionFile, setRevisionFile] = useState<{ path: string; revision: string } | null>(null);
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [commitFile, setCommitFile] = useState<string | null>(null);
  // A stable object: ErrorBoundary compares resetKey by identity, so a new one each render would
  // clear a caught error on every render and retry forever.
  const diffSelection: FileSelection | null = useMemo(
    () =>
      selectedCommit
        ? commitFile
          ? { group: "staged", path: commitFile }
          : null
        : revisionFile
          ? { group: "staged", path: revisionFile.path }
          : selection,
    [selectedCommit, commitFile, revisionFile, selection],
  );
  const closeDiff = () => {
    setDiffMaximized(false);
    setRevisionFile(null);
    if (selectedCommit) {
      setCommitFile(null);
    } else {
      setSelection(null);
    }
  };
  // Picking a file in the worktree or a commit in the graph leaves the revision view behind.
  useEffect(() => {
    if (selection || selectedCommit) setRevisionFile(null);
  }, [selection, selectedCommit]);
  // After a resolution the next conflicted file opens, in the order the changes panel lists them.
  const openNextConflict = (path: string) => {
    const shown = [
      ...(workspace.current?.querySelectorAll<HTMLElement>(
        '.changed-file[data-file-group="conflicts"]',
      ) ?? []),
    ].map((row) => row.dataset.filePath ?? "");
    const order = [...new Set([...shown, ...(changes?.conflicts.map((file) => file.path) ?? [])])],
      index = order.indexOf(path);
    const next = [...order.slice(index + 1), ...order.slice(0, Math.max(0, index))].find(
      (file) => file && file !== path,
    );
    if (next) {
      setSelection({ group: "conflicts", path: next, anchor: next, paths: [next] });
    } else {
      closeDiff();
    }
  };
  const showWorktree = () => {
    setPipelinesOpen(false);
    setWorkflowsOpen(false);
    setIssuesOpen(false);
    setPullRequestsOpen(false);
    setWorktreeSelected(true);
    setDiffMaximized(false);
    setSelectedCommit(null);
    setCommitFile(null);
    setRevisionFile(null);
    setSelection(null);
  };
  // Graph rows open the changes panel; in the activity-bar layout it shares its slot with the repository sidebar.
  const revealChanges = () => {
    if (commitPanelInMenu) setCommitPanelOpen(true);
  };
  const diffOpen = diffSelection !== null || fileDraft !== null;
  useEffect(() => {
    if (!diffOpen) setDiffMaximized(false);
  }, [diffOpen]);
  const [mode, setMode] = useLayoutValue("diffMode");
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(() => {
    try {
      return localStorage.getItem("gitilla.ignoreWhitespace") === "true";
    } catch {
      return false;
    }
  });
  function changeIgnoreWhitespace(value: boolean) {
    setIgnoreWhitespace(value);
    try {
      localStorage.setItem("gitilla.ignoreWhitespace", String(value));
    } catch {
      /* The preference stays valid for this session. */
    }
  }
  const [history, setHistory] = useState<History | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  // Last fetch from FETCH_HEAD (seconds), and a clock so "N min ago" keeps moving.
  const { autoFetchMinutes, autoPrune } = useGitPreferences();
  // The last background fetch that failed, shown on the fetch time in the status bar until a fetch succeeds.
  const [backgroundFetchError, setBackgroundFetchError] = useState<string | null>(null);
  const [lastFetch, setLastFetch] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const lastAttempt = useRef(0);
  useEffect(() => {
    if (bare) return;
    let current = true;
    invoke<number | null>("repository_last_fetch", { path: repositoryPath })
      .then((value) => {
        if (current) setLastFetch(value);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [repositoryPath, refreshRevision, bare]);
  useEffect(() => {
    if (!active) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);
  const receiveHistory = useCallback((value: History) => {
    setHistory(value);
    setUpdatedAt(new Date());
  }, []);
  // Remotes from the config, so one without fetched branches is listed too.
  const [remoteList, setRemoteList] = useState<RemoteInfo[]>([]);
  useEffect(() => {
    if (bare) return;
    let current = true;
    invoke<RemoteInfo[]>("repository_remotes", { path: repositoryPath })
      .then((value) => {
        if (current) setRemoteList(value);
      })
      .catch(() => {
        if (current) setRemoteList([]);
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, refreshRevision, bare]);
  const remoteOf = (name: string) =>
    remoteList
      .map((remote) => remote.name)
      .filter((remote) => name.startsWith(`${remote}/`))
      .sort((a, b) => b.length - a.length)[0] ?? name.split("/")[0];
  const [sync, setSync] = useState<{ ahead: number; behind: number; published: number } | null>(
    null,
  );
  useEffect(() => {
    let current = true;
    invoke<{ ahead: number; behind: number; published: number } | null>("repository_sync_status", {
      path: repositoryPath,
    })
      .then((value) => {
        if (current) setSync(value);
      })
      .catch(() => {
        if (current) setSync(null);
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, refreshRevision]);
  const [changes, setChanges] = useState<WorktreeChanges | null>(null);
  const [sidebarPreference, setSidebarOpen] = useLayoutValue("sidebarOpen");
  const [refTree, setRefTree] = useLayoutValue("refTree");
  const [tagsDescending, setTagsDescending] = useLayoutValue("tagsDescending");
  // Numeric collation keeps version tags in release order: v1.9 before v1.10.
  // In menu mode the commit panel and the repository sidebar share the slot next to the rail, one view at a time like VS Code.
  // The group view takes the same slot, like another activity-bar entry.
  const showGroup = groupViewOpen && !(commitPanelInMenu && commitPanelOpen);
  // Up to 1150px the repository panel floats over the graph: it starts closed whatever the saved layout says and closes
  // on its own (click outside, a commit, Esc), like a popover. Wider windows keep the saved preference.
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(narrowLayoutQuery).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(narrowLayoutQuery);
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const sidebarFloats = narrow && !commitPanelInMenu;
  const setSidebarRequested = (open: boolean) =>
    sidebarFloats ? setFloatingOpen(open) : setSidebarOpen(open);
  const sidebarOpen =
    ((sidebarFloats ? floatingOpen : sidebarPreference) || showGroup) &&
    !(commitPanelInMenu && commitPanelOpen);
  const [pullSetupOpen, setPullSetupOpen] = useState(false);
  const operation = useRef(false);
  const [mutating, setMutating] = useState(false);
  function setOperationBusy(value: boolean) {
    setMutating(value);
    onOperationChange?.(repositoryPath, value);
  }
  useEffect(() => {
    if (operation.current) return;
    const request = ++accountRequest.current;
    invoke<RepositoryGitAccount>("repository_git_account", { path: repositoryPath })
      .then((account) => {
        if (accountRequest.current === request) {
          setGitAccount(account);
          onAccountStateChange?.(repositoryPath, account);
        }
      })
      .catch((error) => {
        if (accountRequest.current === request) {
          setAccountFeedback({ error: true, text: String(error) });
        }
      });
    return () => {
      ++accountRequest.current;
    };
  }, [repositoryPath, refreshRevision, onAccountStateChange]);
  async function selectGitAccount(id: string) {
    if (operation.current) return;
    const account = gitAccounts.find((entry) => entry.id === id);
    if (id && !account) return;
    ++accountRequest.current;
    operation.current = true;
    setOperationBusy(true);
    setAccountFeedback(null);
    try {
      await invoke("repository_apply_git_account", {
        path: repositoryPath,
        account: account ?? null,
      });
      const current = await invoke<RepositoryGitAccount>("repository_git_account", {
        path: repositoryPath,
      });
      setGitAccount(current);
      onAccountStateChange?.(repositoryPath, current);
      showToast({ text: t("accounts.applied") });
    } catch (error) {
      setAccountFeedback({ error: true, text: String(error) });
    } finally {
      operation.current = false;
      setOperationBusy(false);
      onRefresh();
    }
  }
  const [branchRequest, setBranchRequest] = useState<BranchRequest | null>(null);
  const [remoteDialog, setRemoteDialog] = useState<{ remote: RemoteInfo | null } | null>(null);
  const [gitlabDialog, setGitlabDialog] = useState<"fork" | "merge-requests" | null>(null);
  const [removeRemote, setRemoveRemote] = useState<string | null>(null);
  const [upstreamBranch, setUpstreamBranch] = useState<string | null>(null);
  const [rewordCommit, setRewordCommit] = useState<string | null>(null);
  const [squashCommits, setSquashCommits] = useState<string[] | null>(null);
  const [explainCommits, setExplainCommits] = useState<string[] | null>(null);
  const [pickedBranches, setPickedBranches] = useState<BranchKey[]>([]);
  const [deleteBranches, setDeleteBranches] = useState<BranchKey[] | null>(null);
  useEffect(() => {
    setPickedBranches((picked) =>
      picked.filter((key) => history?.refs.some((ref) => `${ref.kind}:${ref.name}` === key)),
    );
  }, [history]);
  const total = changes
    ? new Set(
        [...changes.staged, ...changes.unstaged, ...changes.conflicts].map((file) => file.path),
      ).size
    : null;
  const [terminalDraft, setTerminalDraft] = useState<string | null>(null);
  const commitOperation = useCommitOperation({
    history,
    localChanges: total,
    openWorktree: onOpenRepository,
    reveal: (id) => openCommit.current(id),
    runTest: (draft) => {
      setTerminalDraft(draft);
      showToolView("terminal");
    },
    repositoryPath,
    refreshRevision,
    bare,
    operation,
    busy: mutating,
    changesShown: selectedCommit === null && (!commitPanelInMenu || commitPanelOpen),
    onBusyChange: setOperationBusy,
    onRefresh,
    onWorktree: showWorktree,
  });
  const undo = useUndo({
    repositoryPath,
    refreshRevision,
    active: active && !overlayOpen,
    bare,
    operation,
    busy: mutating || commitOperation.active,
    onBusyChange: setOperationBusy,
    onRefresh,
  });
  // Like a tag: show the stash's row in the graph. A hidden stash still opens its details, with a note on why the graph can't show it.
  function revealStash(item: { id: string; message: string }) {
    openCommit.current(item.id);
    if (!history?.commits.some((commit) => commit.id === item.id)) {
      showToast({
        text: visibility.stashes
          ? t("stash.revealNotShown", { name: item.message })
          : t("stash.revealHidden"),
      });
    }
  }
  const commitMessage = useRef("");
  const setCommitMessage = useCallback((summary: string) => {
    commitMessage.current = summary;
  }, []);
  const toolsBusy = mutating || commitOperation.toolsLocked;
  const checkoutTag =
    bare || mutating || commitOperation.disabled
      ? undefined
      : (name: string) => setBranchRequest({ action: "checkout", kind: "tag", name });
  const stash = useStashes({
    commitMessage,
    repositoryPath,
    refreshRevision,
    changes,
    bare,
    showStashes: visibility.stashes,
    onToggleStashes: () => setVisibility((value) => ({ ...value, stashes: !value.stashes })),
    selected: selectedCommit,
    onReveal: revealStash,
    operation,
    busy: toolsBusy,
    onBusyChange: setOperationBusy,
    onRefresh,
    onWorktree: showWorktree,
  });
  const switchWorktree = useCallback(
    (targetPath: string) => {
      if (onSwitchWorktree) {
        onSwitchWorktree(targetPath);
      } else if (onOpenRepositoryInPlace) {
        onOpenRepositoryInPlace(targetPath);
      } else {
        onOpenRepository?.(targetPath);
      }
    },
    [onSwitchWorktree, onOpenRepositoryInPlace, onOpenRepository],
  );
  const closeWorktreeTerminals = useCallback(
    async (wtPath: string) => {
      const hadLive = (worktreeTerminalCounts.current.get(wtPath) ?? 0) > 0;
      setTerminalPaths((paths) => paths.filter((entry) => entry !== wtPath));
      reportWorktreeTerminals(wtPath, 0);
      if (hadLive) await new Promise((resolve) => window.setTimeout(resolve, 100));
    },
    [reportWorktreeTerminals],
  );
  const worktrees = useWorktrees({
    repositoryPath,
    refreshRevision,
    refs: history?.refs ?? [],
    bare,
    operation,
    busy: toolsBusy,
    onBusyChange: setOperationBusy,
    onRefresh,
    onOpen: (path, newTab) => (newTab ? onOpenRepository?.(path) : switchWorktree(path)),
    onBeforeRemove: closeWorktreeTerminals,
    onRemoved: (removedPath, switchToPath) => onWorktreeRemoved?.(removedPath, switchToPath),
    hasWorktreeTerminals: (path) => (worktreeTerminalCounts.current.get(path) ?? 0) > 0,
  });
  const tags = useTags({
    repositoryPath,
    history,
    disabled: mutating,
    operation,
    busy: toolsBusy,
    onBusyChange: setOperationBusy,
    onRefresh,
    onReveal: (id) => openCommit.current(id),
    onCheckout: checkoutTag,
  });
  const [heldBranch, setHeldBranch] = useState<{ name: string; worktree: BranchWorktree } | null>(
    null,
  );
  // Git refuses a branch that another worktree has checked out; finding which one turns its error into a choice.
  const findBranchWorktree = (name: string) =>
    invoke<BranchWorktree | null>("repository_branch_worktree", {
      path: repositoryPath,
      name,
    }).catch(() => null);
  async function checkoutReference(reference: GitRef) {
    if (operation.current || mutating || bare || commitOperation.disabled || reference.current) {
      return;
    }
    operation.current = true;
    setOperationBusy(true);
    try {
      // A remote branch checks out as the local branch the backend picked, which may carry the remote's name.
      const result = await invoke<{ branch: string | null }>("repository_branch", {
        path: repositoryPath,
        action: "checkout",
        kind: reference.kind,
        name: reference.name,
        newName: "",
      });
      showWorktree();
      showToast({
        text: t("repository.checkoutNamed", { name: result.branch ?? reference.name }),
        action: { label: "undo.undo", run: () => requestUndo(repositoryPath, "checkout") },
      });
    } catch (error) {
      if (blockedByLocalChanges(error)) {
        setBlockedCheckout({
          label: reference.name,
          request: { action: "checkout", kind: reference.kind, name: reference.name, newName: "" },
        });
        return;
      }
      const worktree = reference.kind === "local" ? await findBranchWorktree(reference.name) : null;
      if (worktree) {
        setHeldBranch({ name: reference.name, worktree });
      } else {
        showToast({ text: message(String(error)), error: true });
      }
    } finally {
      operation.current = false;
      setOperationBusy(false);
      onRefresh();
    }
  }
  const [blockedCheckout, setBlockedCheckout] = useState<BlockedCheckout | null>(null);
  // Stashes everything, checks out, and pops the stash back on the target when asked; a failed checkout gets the changes back.
  async function stashAndCheckout(reapply: boolean) {
    if (!blockedCheckout || operation.current) return;
    const { label, request } = blockedCheckout;
    operation.current = true;
    setOperationBusy(true);
    try {
      const listStashes = () => invoke<Stash[]>("repository_stashes", { path: repositoryPath });
      const before = new Set((await listStashes()).map((entry) => entry.id));
      await invoke("repository_stash_create", {
        path: repositoryPath,
        message: t("branch.stash.message", { name: label }),
        paths: null,
      });
      const id = (await listStashes()).find((entry) => !before.has(entry.id))?.id;
      try {
        await invoke("repository_branch", { path: repositoryPath, ...request });
      } catch (error) {
        if (id) {
          await invoke("repository_stash_action", {
            path: repositoryPath,
            id,
            action: "pop",
          }).catch(() => undefined);
        }
        throw error;
      }
      setBlockedCheckout(null);
      showWorktree();
      if (reapply && id) {
        const { conflicts } = await invoke<{ conflicts: boolean }>("repository_stash_action", {
          path: repositoryPath,
          id,
          action: "pop",
        });
        showToast({
          text: t(conflicts ? "branch.stash.conflicts" : "branch.stash.reapplied", { name: label }),
          error: conflicts,
        });
      } else {
        showToast({ text: t("branch.stash.kept", { name: label }) });
      }
    } catch (error) {
      setBlockedCheckout(null);
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      setOperationBusy(false);
      onRefresh();
    }
  }
  async function resolveHeldBranch(choice: "detach" | "prune") {
    if (!heldBranch || operation.current) return;
    const { name, worktree } = heldBranch;
    operation.current = true;
    setOperationBusy(true);
    try {
      if (choice === "prune") {
        await invoke("repository_prune_worktrees", { path: repositoryPath });
      }
      await invoke(
        "repository_branch",
        choice === "prune"
          ? { path: repositoryPath, action: "checkout", kind: "local", name, newName: "" }
          : {
              path: repositoryPath,
              action: "checkout",
              kind: "commit",
              name: worktree.head,
              newName: "",
            },
      );
      setHeldBranch(null);
      showWorktree();
      showToast({
        text: t("repository.checkoutNamed", {
          name: choice === "prune" ? name : worktree.head.slice(0, 7),
        }),
      });
    } catch (error) {
      setHeldBranch(null);
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      setOperationBusy(false);
      onRefresh();
    }
  }
  // Soft and mixed keep every change and can be undone, so the menu runs them without a dialog.
  async function resetTo(id: string, mode: ResetMode) {
    if (operation.current || mutating || bare || commitOperation.disabled) return;
    operation.current = true;
    setOperationBusy(true);
    try {
      await invoke("repository_branch", {
        path: repositoryPath,
        action: "reset",
        kind: "commit",
        name: id,
        newName: mode,
      });
      showWorktree();
      showToast({
        text: t("reset.done", {
          branch: history?.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? "HEAD",
          mode: mode[0].toUpperCase() + mode.slice(1),
          commit: id.slice(0, 7),
        }),
        action: { label: "undo.undo", run: () => requestUndo(repositoryPath, "reset") },
      });
    } catch (error) {
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      setOperationBusy(false);
      onRefresh();
    }
  }
  async function fetchRemotes(remote: string | null) {
    if (operation.current || mutating) return;
    operation.current = true;
    setOperationBusy(true);
    try {
      const result = await invoke<{ message: string }>("repository_fetch", {
        path: repositoryPath,
        remote,
        prune: autoPrune,
      });
      if (!remote) setBackgroundFetchError(null);
      showToast({ text: message(result.message) });
    } catch (error) {
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      setOperationBusy(false);
      onRefresh();
    }
  } // Only the active tab fetches in the background, silently, at most once per interval (also after a failure),
  // and never while another operation runs; switching back to a tab or the window catches up at once.
  const autoFetch = useRef(() => {});
  autoFetch.current = () => {
    if (
      !active ||
      bare ||
      !autoFetchMinutes ||
      backgroundFetchRunning ||
      operation.current ||
      mutating
    ) {
      return;
    }
    if (!history?.refs.some((reference) => reference.kind === "remote")) return;
    const interval = autoFetchMinutes * 60_000;
    if (
      (lastFetch !== null && Date.now() - lastFetch * 1000 < interval) ||
      Date.now() - lastAttempt.current < interval
    ) {
      return;
    }
    backgroundFetchRunning = true;
    lastAttempt.current = Date.now();
    // A remote that fails does not stop the others; the failure stays visible in the status bar.
    invoke("repository_fetch", { path: repositoryPath, remote: null, prune: autoPrune })
      .then(
        () => setBackgroundFetchError(null),
        (error) => setBackgroundFetchError(String(error)),
      )
      .finally(() => {
        backgroundFetchRunning = false;
        onRefresh();
      });
  };
  useEffect(() => {
    autoFetch.current();
  }, [active, clock, lastFetch, autoFetchMinutes, history]);
  useEffect(() => {
    const focus = () => autoFetch.current();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);
  const fetchAge = lastFetch === null ? null : clock / 1000 - lastFetch;
  const fetchStale = fetchAge === null || fetchAge > staleFetchSeconds;

  const branch =
    history?.refs.find((reference) => reference.current && reference.kind === "local")?.name ??
    (history?.refs.some((reference) => reference.kind === "head")
      ? t("repository.detachedHead")
      : (initialBranch ?? t("repository.noBranch")));
  useEffect(() => {
    onStatusChange?.(repositoryPath, {
      changes: total ?? 0,
      operation: commitOperation.kind,
      conflicts: commitOperation.conflicts,
    });
  }, [onStatusChange, repositoryPath, total, commitOperation.kind, commitOperation.conflicts]);
  useEffect(() => {
    // Search can select commits outside the loaded page; only a visibility change closes hidden references.
    if (isHiddenGraphSelection(selectedCommit, history?.refs ?? [], visibility)) {
      setSelectedCommit(null);
      setCommitFile(null);
    }
  }, [visibility.tags, visibility.stashes]);
  const workspace = useRef<HTMLDivElement>(null);
  const repositoryMenu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (repositoryMenu.current && !repositoryMenu.current.contains(event.target as Node)) {
        repositoryMenu.current.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const closeFloatingSidebar = () => {
    setFloatingOpen(false);
    if (showGroup) onGroupViewChange?.(false);
  };
  useEffect(() => {
    if (!sidebarFloats || !sidebarOpen) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Element;
      // Dialogs and menus opened from the panel belong to it.
      if (
        target.closest?.(
          '.repository-sidebar, .sidebar-toggle, .group-view-toggle, .repository-resizer, dialog, [role="menu"]',
        )
      ) {
        return;
      }
      closeFloatingSidebar();
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [sidebarFloats, sidebarOpen, showGroup]);
  const toggleSidebar = () => {
    if (showGroup) {
      onGroupViewChange?.(false);
      setSidebarRequested(true);
      return;
    }
    setSidebarRequested(!sidebarOpen);
    if (commitPanelInMenu && !sidebarOpen) setCommitPanelOpen(false);
    requestAnimationFrame(() =>
      workspace.current?.querySelector<HTMLButtonElement>(".sidebar-toggle")?.focus(),
    );
  };
  const focusGraph = () => {
    if (overlayOpen) {
      setPipelinesOpen(false);
      setWorkflowsOpen(false);
      setIssuesOpen(false);
      setPullRequestsOpen(false);
      return;
    }
    closeDiff();
    requestAnimationFrame(() =>
      (
        workspace.current?.querySelector<HTMLButtonElement>(
          '.commit-select[aria-pressed="true"]',
        ) ?? workspace.current?.querySelector<HTMLElement>(".graph-scroll")
      )?.focus({ preventScroll: true }),
    );
  };
  const openCommit = useRef((_id: string) => {});
  openCommit.current = (id) => {
    setWorktreeSelected(false);
    setSelectedCommit(id);
    setCommitFile(null);
    focusGraph();
  };
  // The palette is the only search: it looks through the whole history and can hand the query to the graph filter.
  const [graphFilter, setGraphFilter] = useState<{
    query: string;
    advanced: boolean;
    id: number;
  } | null>(() => (initialGraphFilter ? { ...initialGraphFilter, id: 1 } : null));
  const prevInitialGraphFilter = useRef(initialGraphFilter);
  useEffect(() => {
    if (prevInitialGraphFilter.current === initialGraphFilter) return;
    prevInitialGraphFilter.current = initialGraphFilter;
    if (!initialGraphFilter) return;
    setPipelinesOpen(false);
    setWorkflowsOpen(false);
    setIssuesOpen(false);
    setPullRequestsOpen(false);
    setDiffMaximized(false);
    setRevisionFile(null);
    setSelection(null);
    setCommitFile(null);
    setGraphFilter((prev) => ({ ...initialGraphFilter, id: (prev?.id ?? 0) + 1 }));
  }, [initialGraphFilter]);
  const searchCommits = useCallback(
    async (query: string) =>
      (
        await invoke<Commit[]>("repository_search_commits", {
          path: repositoryPath,
          query,
          filters: null,
        })
      ).map(
        (commit): Command => ({
          id: `commit:${commit.id}`,
          kind: "commit",
          label: commit.subject || t("commit.noMessage"),
          detail: commit.id.slice(0, 7),
          search: commit.id,
          run: () => openCommit.current(commit.id),
        }),
      ),
    [repositoryPath, t],
  );
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const root = workspace.current;
      if (
        !active ||
        overlayOpen ||
        fileDraft ||
        !root?.getClientRects().length ||
        event.defaultPrevented ||
        ignoresShortcuts(event.target)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      const focusGraph = () => {
        closeDiff();
        requestAnimationFrame(() =>
          (
            root.querySelector<HTMLButtonElement>('.commit-select[aria-pressed="true"]') ??
            root.querySelector<HTMLElement>(".graph-scroll")
          )?.focus({ preventScroll: true }),
        );
      };
      // Full screen is a layer above the file view: Esc leaves it first and keeps the file open.
      if (key === "escape" && diffMaximized && diffSelection) {
        event.preventDefault();
        setDiffMaximized(false);
        return;
      }
      if (key === "escape" && diffSelection) {
        const row = Array.from(root.querySelectorAll<HTMLButtonElement>(".changed-file")).find(
          (row) =>
            row.dataset.filePath === diffSelection.path &&
            row.dataset.fileGroup === (selectedCommit ? "commit" : diffSelection.group),
        );
        event.preventDefault();
        closeDiff();
        // A file opened from the palette has no row in the changes list: fall back to the graph.
        requestAnimationFrame(() =>
          (row ?? root.querySelector<HTMLElement>(".graph-scroll"))?.focus({ preventScroll: true }),
        );
        return;
      }
      if (key === "escape" && selectedCommit) {
        event.preventDefault();
        setSelectedCommit(null);
        setCommitFile(null);
        setSelection(null);
        requestAnimationFrame(() =>
          root.querySelector<HTMLElement>(".graph-scroll")?.focus({ preventScroll: true }),
        );
        return;
      }
      const files = () =>
        Array.from(root.querySelectorAll<HTMLButtonElement>(".changed-file")).filter(
          (row) => row.offsetParent !== null,
        );
      const openFile = (row: HTMLButtonElement | undefined) => {
        if (!row) return;
        row.click();
        requestAnimationFrame(() => {
          row.focus({ preventScroll: true });
          row.scrollIntoView({ block: "nearest" });
        });
      };
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        (key === "1" || key === "2")
      ) {
        event.preventDefault();
        if (key === "1") {
          focusGraph();
        } else {
          openFile(
            files().find(
              (row) =>
                row.dataset.filePath === diffSelection?.path &&
                row.dataset.fileGroup === (selectedCommit ? "commit" : diffSelection?.group),
            ) ?? files()[0],
          );
        }
        return;
      }
      if (event.metaKey || event.ctrlKey) return;
      if (event.altKey || event.shiftKey) return;
      const inFiles = event.target instanceof Element && !!event.target.closest(".changes-panel");
      const inFolder = event.target instanceof Element && !!event.target.closest("summary");
      if ((key === "escape" || key === "arrowleft" || key === "h") && diffSelection && !inFolder) {
        event.preventDefault();
        focusGraph();
      } else if ((key === "arrowright" || key === "l") && !inFolder && !diffSelection) {
        event.preventDefault();
        openFile(files()[0]);
      } else if (diffSelection && !inFiles && ["arrowup", "arrowdown", "j", "k"].includes(key)) {
        if ((diffSelection.paths?.length ?? 1) > 1) return;
        event.preventDefault();
        const rows = files();
        const index = rows.findIndex(
          (row) =>
            row.dataset.filePath === diffSelection.path &&
            row.dataset.fileGroup === (selectedCommit ? "commit" : diffSelection.group),
        );
        openFile(rows[nextItemIndex(index, rows.length, key === "arrowup" || key === "k")]);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [active, overlayOpen, selection, selectedCommit, commitFile, diffMaximized, fileDraft]);
  const click = (selector: string) => () =>
    workspace.current?.querySelector<HTMLButtonElement>(selector)?.click();
  const go = t("menu.goTo"),
    changesGroup = t("changes.title"),
    branchGroup = t("graph.ref.branch"),
    stashGroup = t("stash.title"),
    viewGroup = t("menu.view"),
    appGroup = t("common.repository");
  const laneOf = (name: string) => `var(--lane-${branchColorIndex(name)})`;
  const currentBranch =
    history?.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? null;
  const mergeSources = (history?.refs ?? [])
    .filter(
      (ref) =>
        (ref.kind === "local" && !ref.current) ||
        (ref.kind === "remote" && !ref.name.endsWith("/HEAD")),
    )
    .map((ref) => ({
      ref: `refs/${ref.kind === "local" ? "heads" : "remotes"}/${ref.name}`,
      name: ref.name,
      remote: ref.kind === "remote",
    }));
  const mergeDisabled = commitOperation.disabled || !currentBranch || !mergeSources.length;
  const filesDisabled = commitOperation.disabled || !changes || !!changes.conflicts.length;
  const filesDisabledReason = t(
    bare
      ? "files.disabled.bareRepository"
      : fileDraft
        ? "files.disabled.editorOpen"
        : !changes
          ? "files.disabled.waitForRefresh"
          : "files.disabled.operationsOrConflicts",
  );
  function openFileAction(action: FileRequest["action"], path = selection?.path ?? "") {
    if (operation.current || filesDisabled) return;
    setFileRequest({
      action,
      path: action === "create" ? path.slice(0, path.lastIndexOf("/") + 1) : path,
    });
  }
  const openMerge = (source: string | null) =>
    commitOperation.openMerge(
      mergeSources,
      source,
      history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
      currentBranch,
      (total ?? 0) > 0,
    );
  // Cmd/Ctrl-click selects multiple branches; the menu and Delete act on the selection when the row is part of it.
  const branchTargets = (key: BranchKey) => (pickedBranches.includes(key) ? pickedBranches : [key]);
  const canDelete = (keys: BranchKey[]) =>
    !mutating &&
    !bare &&
    keys.every((key) => key !== `local:${currentBranch}` && !key.endsWith("/HEAD"));
  // When HEAD can fast-forward, the menu offers moving the pointer or an explicit merge commit.
  const mergeItems = (kind: string, name: string) => {
    const ref = `refs/${kind === "local" ? "heads" : "remotes"}/${name}`,
      head = history?.refs.find((r) => r.kind === "head")?.target ?? null;
    const target = history?.refs.find((r) => r.kind === kind && r.name === name)?.target;
    const enabled = !mergeDisabled && mergeSources.some((item) => item.ref === ref);
    return [
      ...(target && canFastForward(history?.commits ?? [], head, target)
        ? [
            {
              id: `fast-forward:${ref}`,
              text: t("merge.fastForwardTo", { branch, source: name }),
              enabled,
              action: () => commitOperation.merge(ref, "fast-forward", head, currentBranch),
            },
          ]
        : []),
      {
        id: `merge:${ref}`,
        text: t("merge.sourceIntoBranch", { source: name, branch }),
        enabled,
        action: () => commitOperation.merge(ref, "no-ff", head, currentBranch),
      },
    ];
  };
  const showMergeMenu = (kind: string, name: string, x: number, y: number) =>
    void Menu.new({ items: mergeItems(kind, name) })
      .then((menu) => menu.popup(new LogicalPosition(...toWindowPoint(x, y))))
      .catch((cause) => showToast({ text: String(cause), error: true }));
  const branchDrag = (kind: "local" | "remote", name: string) => {
    const source = mergeSources.find(
      (item) => item.ref === `refs/${kind === "local" ? "heads" : "remotes"}/${name}`,
    );
    return source && !mergeDisabled
      ? branchDragHandlers(t("merge.sourceIntoBranch", { source: name, branch }), (x, y) =>
          showMergeMenu(kind, name, x, y),
        )
      : {};
  };
  async function openRemoteInBrowser(remote: string, branch: string | null) {
    try {
      const remotes = await invoke<(RemoteLocation & { name: string })[]>("gitlab_remotes", {
        path: repositoryPath,
        instances: [],
      });
      const location = remotes.find((item) => item.name === remote);
      const url = location && remoteWebUrl(location, branch);
      if (!url) {
        return showToast({ text: t("remote.error.noWebPage", { remote }), error: true });
      }
      await openUrl(url);
    } catch (cause) {
      showToast({ text: String(cause), error: true });
    }
  }
  const remoteItems = (remote: string) => {
    const info = remoteList.find((item) => item.name === remote);
    return [
      {
        id: "edit-remote",
        text: t("remote.edit", { remote }),
        enabled: !mutating && !!info,
        action: () => {
          if (info) setRemoteDialog({ remote: info });
        },
      },
      {
        id: "remove-remote",
        text: t("remote.remove", { remote }),
        enabled: !mutating && !!info,
        action: () => setRemoveRemote(remote),
      },
    ];
  };
  async function deleteRemote(remote: string) {
    if (operation.current) return;
    operation.current = true;
    setOperationBusy(true);
    try {
      await invoke("repository_remove_remote", { path: repositoryPath, name: remote });
      setRemoveRemote(null);
      showToast({ text: t("remote.removed", { remote }) });
    } catch (error) {
      setRemoveRemote(null);
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      setOperationBusy(false);
      onRefresh();
    }
  }
  const showReferenceViewMenu = (event: MouseEvent, remote?: string, remotesSection = !!remote) => {
    event.preventDefault();
    void Menu.new({
      items: [
        ...(remote
          ? [
              {
                id: "fetch-remote",
                text: t("fetch.remote", { remote }),
                enabled: !mutating,
                action: () => void fetchRemotes(remote),
              },
              {
                id: "open-remote",
                text: t("remote.openInBrowser", { remote }),
                action: () => void openRemoteInBrowser(remote, null),
              },
              ...remoteItems(remote),
              { item: "Separator" as const },
            ]
          : []),
        ...(remotesSection
          ? [
              {
                id: "add-remote",
                text: t("remote.addEllipsis"),
                enabled: !mutating && !bare,
                action: () => setRemoteDialog({ remote: null }),
              },
              {
                id: "gitlab-fork",
                text: t("gitlabRemotes.forkEllipsis"),
                enabled: !mutating && !bare && remoteList.length > 0,
                action: () => setGitlabDialog("fork"),
              },
            ]
          : []),
        {
          id: "ref-tree",
          text: t("sidebar.groupByFolder"),
          checked: refTree,
          action: () => setRefTree((value) => !value),
        },
      ],
    })
      .then((menu) =>
        menu.popup(new LogicalPosition(...toWindowPoint(event.clientX, event.clientY))),
      )
      .catch((cause) => showToast({ text: String(cause), error: true }));
  };
  // One branch menu for the sidebar and the labels in the graph: the label is the branch.
  const branchMenuItems = (kind: "local" | "remote", name: string): MenuOptions["items"] => {
    const targets = branchTargets(`${kind}:${name}`);
    const remote = kind === "remote" ? remoteOf(name) : null;
    const reference = history?.refs.find((item) => item.kind === kind && item.name === name);
    const current = kind === "local" && name === currentBranch;
    const head = history?.refs.find((item) => item.kind === "head")?.target ?? null;
    const symbolic = name.endsWith("/HEAD");
    return [
      ...(reference && !current && !symbolic
        ? [
            {
              id: "checkout-branch",
              text: t("repository.checkoutNamed", { name }),
              enabled: !mutating && !bare && !commitOperation.disabled,
              action: () => void checkoutReference(reference),
            },
          ]
        : []),
      ...(current ? [] : mergeItems(kind, name)),
      ...(reference && !current && !symbolic && currentBranch
        ? [
            {
              id: "rebase-onto-branch",
              text: t("graph.menu.rebaseBranchOnto", { branch: currentBranch, onto: name }),
              enabled: !commitOperation.disabled,
              action: () =>
                void commitOperation.openRebase(reference.target, false, head, currentBranch),
            },
          ]
        : []),
      { item: "Separator" as const },
      ...(remote
        ? [
            {
              id: "fetch-remote",
              text: t("fetch.remote", { remote }),
              enabled: !mutating,
              action: () => void fetchRemotes(remote),
            },
            {
              id: "open-remote",
              text: t("remote.openInBrowser", { remote }),
              action: () => void openRemoteInBrowser(remote, null),
            },
            ...remoteItems(remote),
            ...(symbolic
              ? []
              : [
                  {
                    id: "open-remote-branch",
                    text: t("remote.openBranchInBrowser"),
                    action: () => void openRemoteInBrowser(remote, name.slice(remote.length + 1)),
                  },
                ]),
          ]
        : []),
      ...(symbolic
        ? []
        : [
            {
              id: "create-worktree",
              text: t("worktrees.createFrom", { name }),
              enabled: !worktrees.disabled,
              action: () => worktrees.create({ kind, name }),
            },
          ]),
      ...(kind === "local" && reference
        ? [
            {
              id: "set-upstream",
              text: reference.upstream
                ? t("upstream.changeNamed", { upstream: reference.upstream })
                : t("upstream.setEllipsis"),
              enabled: !mutating && !bare,
              action: () => setUpstreamBranch(name),
            },
          ]
        : []),
      ...(kind === "local"
        ? [
            {
              id: "rename-branch",
              text: t("branch.renameEllipsis"),
              enabled: !mutating && !bare && !commitOperation.disabled,
              action: () => setBranchRequest({ action: "rename", kind: "local", name }),
            },
          ]
        : []),
      { item: "Separator" as const },
      {
        id: "delete-branch",
        text: targets.includes(`local:${currentBranch}`)
          ? t("sidebar.cannotDeleteCurrentBranch")
          : targets.length > 1
            ? t("sidebar.deleteBranchesCount", { count: targets.length })
            : t("sidebar.deleteBranch"),
        enabled: canDelete(targets),
        action: () => setDeleteBranches(targets),
      },
    ];
  };
  const showBranchMenu = (event: MouseEvent, kind: "local" | "remote", name: string) => {
    event.preventDefault();
    void Menu.new({ items: branchMenuItems(kind, name) })
      .then((menu) =>
        menu.popup(new LogicalPosition(...toWindowPoint(event.clientX, event.clientY))),
      )
      .catch((cause) => showToast({ text: String(cause), error: true }));
  };
  const previousRepoPath = useRef(repositoryPath);
  useEffect(() => {
    if (previousRepoPath.current === repositoryPath) return;
    previousRepoPath.current = repositoryPath;
    setSelection(null);
    setChanges(null);
    setFileDraft(null);
    setCommitFile(null);
    setRevisionFile(null);
    setHistoryRequest(undefined);
    setDiffMaximized(false);
    setPickedBranches([]);
    setWorktreeSelected(false);
    setHeldBranch(null);
    setBlockedCheckout(null);
  }, [repositoryPath]);
  useEffect(() => {
    if (!history) return;
    const activeBranch =
      history.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? null;
    onBranchChange?.(repositoryPath, activeBranch);
  }, [history, repositoryPath, onBranchChange]);
  useEffect(() => {
    const cycle = (event: KeyboardEvent) => {
      const mac = modifierKey === "⌘";
      if (
        !active ||
        overlayOpen ||
        event.defaultPrevented ||
        event.repeat ||
        !event.shiftKey ||
        event.altKey ||
        (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "w" ||
        document.querySelector("dialog[open]")
      ) {
        return;
      }
      if (worktrees.usableWorktrees.length < 2) return;
      event.preventDefault();
      event.stopPropagation();
      worktrees.cycleWorktree(1);
    };
    window.addEventListener("keydown", cycle, true);
    return () => window.removeEventListener("keydown", cycle, true);
  }, [active, overlayOpen, worktrees]);
  const openExternally = (open: () => Promise<unknown>) =>
    void open().catch((cause) => showToast({ text: String(cause), error: true }));
  const buildCommands = (): Command[] => [
    { id: "issues", label: t("issues.title"), group: go, icon: "circle-dot", run: showIssues },
    {
      id: "pull-requests",
      label: t("repository.pullRequests"),
      group: go,
      icon: "git-pull-request",
      run: showPullRequests,
    },
    {
      id: "pipelines",
      label: t("pipelines.title"),
      group: go,
      icon: "workflow",
      run: showPipelines,
    },
    {
      id: "workflows",
      label: t("workflows.title"),
      group: go,
      icon: "zap",
      disabled: bare,
      run: showWorkflows,
    },
    ...workflowList.map(
      (wf): Command => ({
        id: `workflow:${wf.id}`,
        label: t("workflows.runNamed", { name: wf.name }),
        group: t("workflows.title"),
        icon: "zap",
        disabled: bare,
        run: () => openWorkflowRun(wf.id),
      }),
    ),
    {
      id: "graph",
      label: t("graph.commitGraph"),
      group: go,
      icon: "git-fork",
      shortcut: [modifierKey, "1"],
      run: focusGraph,
    },
    {
      id: "worktree",
      label: t("common.workingDirectory"),
      group: go,
      icon: "square-pen",
      shortcut: [modifierKey, "2"],
      run: showWorktree,
    },
    ...undo.commands.map((command) => ({ ...command, group: branchGroup })),
    {
      id: "fetch",
      label: t("pull.mode.fetchAll"),
      disabled: mutating,
      group: branchGroup,
      icon: "refresh-cw",
      run: () => void fetchRemotes(null),
    },
    {
      id: "pull",
      label: t("pull.title"),
      disabled: mutating || bare,
      group: branchGroup,
      icon: "arrow-down-to-line",
      detail: sync?.behind ? t("repository.behindCount", { count: sync.behind }) : undefined,
      run: click(".pull-trigger"),
    },
    {
      id: "push",
      label: t("push.title"),
      disabled: mutating || bare,
      group: branchGroup,
      icon: "arrow-up-from-line",
      detail: sync?.ahead ? t("repository.aheadCount", { count: sync.ahead }) : undefined,
      run: click(".push-trigger"),
    },
    {
      id: "branch",
      label: t("branch.create"),
      group: branchGroup,
      icon: "git-branch",
      disabled: mutating || bare,
      run: () =>
        setBranchRequest({
          action: "create",
          kind: selectedCommit ? "commit" : "head",
          name: selectedCommit ?? "HEAD",
        }),
    },
    {
      id: "create-worktree",
      label: t("worktrees.create.titleEllipsis"),
      group: branchGroup,
      icon: "folder-git-2",
      disabled: worktrees.disabled,
      run: () =>
        worktrees.create(
          selectedCommit && history?.commits.some((commit) => commit.id === selectedCommit)
            ? { kind: "commit", name: selectedCommit }
            : null,
        ),
    },
    ...(worktrees.usableWorktrees.length > 1
      ? [
          {
            id: "switch-worktree",
            label: t("worktrees.palette.switch"),
            group: go,
            icon: "folder-git-2",
            shortcut: [modifierKey, "Shift", "W"],
            placeholder: t("worktrees.palette.searchPlaceholder"),
            empty: t("worktrees.palette.noneOther"),
            run: () => {},
            items: () =>
              worktrees.usableWorktrees
                .filter((wt) => !wt.current)
                .map(
                  (wt): Command => ({
                    id: `worktree:${wt.path}`,
                    label: wt.branch ?? `HEAD ${wt.head.slice(0, 7)}`,
                    detail: [
                      wt.main ? t("worktrees.main") : folderName(wt.path),
                      wt.changes ? t("worktrees.state.changes", { count: wt.changes }) : "",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                    search: wt.path,
                    color: wt.branch ? laneOf(wt.branch) : undefined,
                    icon: "folder-git-2",
                    run: () => switchWorktree(wt.path),
                  }),
                ),
          },
          ...worktrees.usableWorktrees
            .filter((wt) => !wt.current)
            .map(
              (wt): Command => ({
                id: `worktree-jump:${wt.path}`,
                label: t("worktrees.palette.switchTo", { name: wt.branch ?? folderName(wt.path) }),
                detail: [
                  wt.main ? t("worktrees.main") : folderName(wt.path),
                  wt.changes ? t("worktrees.state.changes", { count: wt.changes }) : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
                search: wt.path,
                group: go,
                color: wt.branch ? laneOf(wt.branch) : undefined,
                icon: "folder-git-2",
                run: () => switchWorktree(wt.path),
              }),
            ),
        ]
      : []),
    ...(worktrees.currentWorktree &&
    !worktrees.currentWorktree.main &&
    worktrees.currentWorktree.locked === null
      ? [
          {
            id: "remove-current-worktree",
            label: t("worktrees.removeCurrentMenu"),
            group: branchGroup,
            icon: "trash-2",
            danger: true,
            disabled: worktrees.disabled,
            run: worktrees.removeCurrent,
          },
        ]
      : []),
    {
      id: "delete-branches",
      label: t("sidebar.deleteSelectedBranches"),
      group: branchGroup,
      icon: "trash-2",
      danger: true,
      detail: pickedBranches.length ? String(pickedBranches.length) : undefined,
      disabled: !pickedBranches.length || !canDelete(pickedBranches),
      run: () => setDeleteBranches(pickedBranches),
    },
    {
      id: "merge",
      label: t("merge.branchIntoMenu", { branch }),
      group: branchGroup,
      icon: "git-merge",
      disabled: mergeDisabled,
      run: () => openMerge(null),
    },
    {
      id: "discard-all",
      label: t("changes.discardAll"),
      group: changesGroup,
      icon: "trash-2",
      danger: true,
      disabled: commitOperation.disabled || !!changes?.conflicts.length || !total,
      run: () => {
        showWorktree();
        if (commitPanelInMenu) setCommitPanelOpen(true);
        requestAnimationFrame(click(".discard-all-trigger"));
      },
    },
    {
      id: "stash",
      disabled: !stash.canCreate,
      label: t("stash.saveAll"),
      group: stashGroup,
      icon: "archive",
      run: () => stash.create(null),
    },
    {
      id: "pop",
      disabled: !stash.canPop,
      label: t("stash.popLatest"),
      group: stashGroup,
      icon: "archive-restore",
      run: stash.popLatest,
    },
    {
      id: "apply-stash",
      disabled: !stash.canPop,
      label: t("stash.applyLatest"),
      group: stashGroup,
      icon: "archive-restore",
      run: stash.applyLatest,
    },
    ...(
      [
        ["stage", "Stage", "stage-action"],
        ["unstage", "Unstage", "unstage-action"],
      ] as const
    ).map(
      ([id, label, selector]): Command => ({
        id,
        label: t(label),
        group: changesGroup,
        icon: id === "stage" ? "arrow-down-to-line" : "arrow-up-from-line",
        disabled:
          commitOperation.disabled ||
          !!selectedCommit ||
          !!changes?.conflicts.length ||
          !(id === "stage" ? changes?.unstaged.length : changes?.staged.length),
        run: click(`.group-stage-action.${selector}`),
      }),
    ),
    ...(
      [
        ["cherry-pick", "cherryPick.title"],
        ["revert", "revert.commit"],
      ] as const
    ).map(
      ([kind, label]): Command => ({
        id: kind,
        label: t(label),
        group: branchGroup,
        icon: kind === "revert" ? "undo-2" : "git-commit-horizontal",
        disabled:
          commitOperation.disabled ||
          !currentBranch ||
          !history?.commits.some((commit) => commit.id === selectedCommit),
        run: () => {
          const commit = history?.commits.find((item) => item.id === selectedCommit);
          if (commit) {
            commitOperation.open(
              kind,
              [commit],
              history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
              currentBranch,
            );
          }
        },
      }),
    ),
    {
      id: "explain-commit",
      label: t("graph.menu.explainCommit"),
      group: branchGroup,
      icon: "sparkles",
      disabled: !selectedCommit,
      run: () => {
        if (selectedCommit) setExplainCommits([selectedCommit]);
      },
    },
    {
      id: "reword",
      label: t("reword.title"),
      group: branchGroup,
      icon: "square-pen",
      disabled:
        commitOperation.disabled ||
        !currentBranch ||
        !history?.commits.some((commit) => commit.id === selectedCommit),
      run: () => {
        if (selectedCommit) setRewordCommit(selectedCommit);
      },
    },
    {
      id: "squash",
      label: t("graph.menu.squashIntoParent"),
      group: branchGroup,
      icon: "git-merge",
      disabled:
        commitOperation.disabled ||
        !currentBranch ||
        !history?.commits.some(
          (commit) => commit.id === selectedCommit && commit.parents.length === 1,
        ),
      run: () => {
        if (selectedCommit) setSquashCommits([selectedCommit]);
      },
    },
    {
      id: "drop",
      label: t("graph.menu.dropCommit"),
      group: branchGroup,
      icon: "trash-2",
      danger: true,
      disabled:
        commitOperation.disabled ||
        !currentBranch ||
        !history?.commits.some(
          (commit) => commit.id === selectedCommit && commit.parents.length === 1,
        ),
      run: () => {
        const commit = history?.commits.find((item) => item.id === selectedCommit);
        if (commit) {
          void commitOperation.openRebase(
            commit.parents[0],
            true,
            history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
            currentBranch,
            [commit.id],
          );
        }
      },
    },
    {
      id: "bisect",
      label: t("bisect.menu"),
      group: branchGroup,
      icon: "git-branch",
      disabled: bare || toolsBusy,
      run: () => commitOperation.openBisect(),
    },
    {
      id: "rebase",
      label: t("rebase.start"),
      group: branchGroup,
      icon: "git-branch",
      disabled: commitOperation.disabled || !currentBranch || !selectedCommit,
      run: () => {
        if (selectedCommit) {
          void commitOperation.openRebase(
            selectedCommit,
            false,
            history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
            currentBranch,
          );
        }
      },
    },
    {
      id: "refresh",
      label: t("graph.refresh"),
      group: viewGroup,
      icon: "refresh-cw",
      disabled: mutating,
      run: onRefresh,
    },
    {
      id: "rename-branch",
      label: t("branch.rename"),
      group: branchGroup,
      icon: "square-pen",
      disabled: commitOperation.disabled || !currentBranch,
      run: () => {
        if (currentBranch) {
          setBranchRequest({ action: "rename", kind: "local", name: currentBranch });
        }
      },
    },
    ...(
      [
        ["checkout-commit", "repository.checkoutCommit", "checkout", "git-branch"],
        ["reset-commit", "reset.toCommit", "reset", "undo-2"],
      ] as const
    ).map(
      ([id, label, action, icon]): Command => ({
        id,
        label: t(label),
        group: branchGroup,
        icon,
        disabled: commitOperation.disabled || !selectedCommit,
        run: () => {
          if (selectedCommit) {
            setBranchRequest({ action, kind: "commit", name: selectedCommit });
          }
        },
      }),
    ),
    {
      id: "tag-commit",
      label: t("tag.create"),
      group: branchGroup,
      icon: "tag",
      disabled: mutating || !selectedCommit,
      run: () => {
        if (selectedCommit) tags.create(selectedCommit);
      },
    },
    ...tags.commands.map((command) => ({ ...command, group: branchGroup })),
    ...(
      [
        ["history", "fileHistory.titleAlt"],
        ["blame", "diff.fileBlame"],
      ] as const
    ).map(
      ([view, label]): Command => ({
        id: `file:${view}`,
        label: t(label),
        group: changesGroup,
        icon: "file",
        run: () => {
          if (diffSelection) setHistoryRequest({ path: diffSelection.path, view });
          else setFilePicker(view);
        },
      }),
    ),
    {
      id: "close-diff",
      label: t("diff.close"),
      group: viewGroup,
      icon: "x",
      disabled: !diffOpen,
      run: closeDiff,
    },
    {
      id: "maximize-diff",
      label: t(diffMaximized ? "diff.restore" : "diff.maximize"),
      group: viewGroup,
      icon: diffMaximized ? "minimize-2" : "maximize-2",
      disabled: !diffOpen,
      run: () => setDiffMaximized((value) => !value),
    },
    {
      id: "activity",
      label: t(terminalOpen && toolView === "activity" ? "activity.hide" : "activity.show"),
      group: viewGroup,
      icon: "list-filter",
      run: () => {
        if (terminalOpen && toolView === "activity") {
          setTerminalOpen(false);
        } else {
          showToolView("activity");
        }
      },
    },
    ...toolCommands.map((command) => ({
      group: t("repository.tools"),
      ...command,
      run: () => {
        setTerminalOpen(true);
        command.run();
      },
    })),
    {
      id: "terminal",
      label: t(terminalOpen && toolView === "terminal" ? "terminal.hide" : "terminal.show"),
      group: viewGroup,
      icon: "terminal",
      shortcut: ["Ctrl", "`"],
      run: toggleTerminal,
    },
    {
      id: "sidebar",
      label: sidebarOpen ? t("layout.hideRepositoryPanel") : t("layout.showRepositoryPanel"),
      group: viewGroup,
      icon: "folders",
      run: toggleSidebar,
    },
    {
      id: "tags",
      label: visibility.tags ? t("sidebar.hideAllTags") : t("graph.showAllTags"),
      group: viewGroup,
      icon: visibility.tags ? "eye-off" : "eye",
      run: () => setVisibility((value) => ({ ...value, tags: !value.tags })),
    },
    {
      id: "stashes",
      label: visibility.stashes ? t("sidebar.hideAllStashes") : t("graph.showAllStashes"),
      group: viewGroup,
      icon: visibility.stashes ? "eye-off" : "eye",
      run: () => setVisibility((value) => ({ ...value, stashes: !value.stashes })),
    },
    {
      id: "open",
      label: t("repository.openTitle"),
      group: appGroup,
      icon: "folder-open",
      disabled: mutating,
      run: onOpen,
    },
    {
      id: "open-in-terminal",
      label: t("repository.openInTerminal"),
      group: appGroup,
      icon: "terminal",
      search: t("repository.openInTerminalKeywords"),
      run: () => openExternally(() => openInExternalTerminal(repositoryPath)),
    },
    {
      id: "open-in-editor",
      label: t("repository.openInEditor"),
      group: appGroup,
      icon: "square-arrow-out-up-right",
      search: t("repository.openInEditorKeywords"),
      run: () => openExternally(() => openInExternalEditor(repositoryPath)),
    },
    ...(
      [
        ["create", "fileEditor.createFile", "plus"],
        ["edit", "fileEditor.editFile", "square-pen"],
        ["delete", "file.delete", "trash-2"],
      ] as const
    ).map(
      ([action, label, icon]): Command => ({
        id: `file-${action}`,
        label: t(label),
        group: changesGroup,
        icon,
        danger: action === "delete",
        disabled: filesDisabled,
        disabledReason: filesDisabled ? filesDisabledReason : undefined,
        run: () => openFileAction(action),
      }),
    ),
    ...(
      [
        ["editor", "file.openInExternalEditor"],
        ["default", "file.openWithDefaultApp"],
      ] as const
    ).map(
      ([target, label]): Command => ({
        id: `file-open-${target}`,
        label: t(label),
        group: changesGroup,
        icon: "square-arrow-out-up-right",
        disabled: !diffSelection,
        disabledReason: diffSelection ? undefined : t("file.openNeedsSelection"),
        run: () => {
          if (diffSelection) {
            openExternally(() =>
              target === "editor"
                ? openInExternalEditor(repositoryPath, [diffSelection.path])
                : openWithDefaultApp(repositoryPath, [diffSelection.path]),
            );
          }
        },
      }),
    ),
    ...paletteCommands.map((command) => ({ group: appGroup, ...command })),
    {
      id: "settings",
      label: t("settings.title"),
      group: appGroup,
      icon: "settings-2",
      run: () => onSettings?.(),
    },
    {
      id: "help",
      label: t("shortcuts.title"),
      group: appGroup,
      icon: "keyboard",
      shortcut: ["?"],
      run: click(".keyboard-help-trigger"),
    },
    ...(history?.refs ?? [])
      .filter(
        (ref) =>
          ["local", "remote", "tag"].includes(ref.kind) &&
          !ref.current &&
          !ref.name.endsWith("/HEAD"),
      )
      .map((ref): Command => {
        const heldBy =
          ref.kind === "local"
            ? worktrees.usableWorktrees.find((wt) => !wt.current && wt.branch === ref.name)
            : undefined;
        return {
          id: `checkout:${ref.kind}:${ref.name}`,
          kind: "branch",
          label: ref.name,
          detail: heldBy
            ? t("worktrees.palette.openWorktreeLower")
            : ref.kind === "tag"
              ? t("tag.lower")
              : ref.kind === "remote"
                ? t("common.remoteLower")
                : t("branch.checkoutLower"),
          icon: heldBy ? "folder-git-2" : ref.kind === "tag" ? "tag" : undefined,
          color:
            ref.kind === "tag"
              ? undefined
              : laneOf(ref.kind === "remote" ? remoteBranchName(ref.name) : ref.name),
          disabled: mutating || bare,
          run: () =>
            heldBy
              ? switchWorktree(heldBy.path)
              : setBranchRequest({ action: "checkout", kind: ref.kind, name: ref.name }),
        };
      }),
    ...mergeSources.map(
      (source): Command => ({
        id: `merge:${source.ref}`,
        kind: "branch",
        label: t("merge.sourceIntoBranch", { source: source.name, branch }),
        detail: "merge",
        icon: "git-merge",
        color: laneOf(source.remote ? remoteBranchName(source.name) : source.name),
        disabled: mergeDisabled,
        run: () => openMerge(source.ref),
      }),
    ),
    ...(history?.commits ?? []).map(
      (commit): Command => ({
        id: `commit:${commit.id}`,
        kind: "commit",
        label: commit.subject || t("commit.noMessage"),
        detail: commit.id.slice(0, 7),
        search: commit.id,
        run: () => openCommit.current(commit.id),
      }),
    ),
  ];
  const [slots, setSlots] = useState<{ branch: HTMLElement | null; toolbar: HTMLElement | null }>({
    branch: null,
    toolbar: null,
  });
  // The active workspace moves its branch switch into its tab and its actions into the window header.
  useEffect(() => {
    if (active) {
      setSlots({
        branch: document.getElementById("workspace-branch-slot"),
        toolbar: headerToolbar ? document.getElementById("workspace-toolbar-slot") : null,
      });
    }
  }, [active, headerToolbar]);
  const branchSwitch = (
    <button
      className="branch-switch"
      hidden={!!slots.branch && !active}
      style={{ "--lane": laneOf(branch) } as CSSProperties}
      aria-label={t("repository.currentBranch", { name: branch })}
      title={t("repository.currentBranch", { name: branch })}
      disabled={mutating || bare || !history?.refs.length}
      onClick={() => {
        const ref =
          history?.refs.find((r) => r.kind === "local" && r.current) ??
          history?.refs.find((r) => ["local", "tag", "remote"].includes(r.kind));
        if (ref) setBranchRequest({ action: "checkout", kind: ref.kind, name: ref.name });
      }}
    >
      <Icon name="git-branch" size={14} />
      <span>{branch}</span>
      <Icon name="chevron-down" size={12} />
    </button>
  );
  const syncState = !sync
    ? " sync-none"
    : sync.ahead && sync.behind
      ? " sync-diverged"
      : sync.ahead
        ? " sync-ahead"
        : sync.behind
          ? " sync-behind"
          : " sync-even";
  const toolbar = (
    <div
      hidden={!!slots.toolbar && !active}
      className={`git-actions-toolbar${pullSetupOpen ? " pull-configuring" : ""}`}
      aria-label={t("repository.actions")}
      data-tauri-drag-region
    >
      {!slots.branch && branchSwitch}
      <button
        type="button"
        className="palette-trigger"
        onClick={() => window.dispatchEvent(new CustomEvent(paletteEvent))}
        title={t("repository.searchPlaceholder")}
      >
        <Icon name="search" size={14} />
        <span>{t("repository.searchPlaceholder")}</span>
        <kbd>{modifierKey === "⌘" ? "⌘P" : "Ctrl P"}</kbd>
      </button>
      <div className="git-actions">
        {undo.toolbar}
        <div
          className={`sync-group${syncState}`}
          title={sync ? t("repository.aheadBehind", sync) : t("repository.noUpstream")}
        >
          <PullButton
            count={sync?.behind}
            repositoryPath={repositoryPath}
            refreshRevision={refreshRevision}
            operation={operation}
            busy={mutating}
            onBusyChange={setOperationBusy}
            onRefresh={onRefresh}
            onConflicts={showWorktree}
            onFetch={() => fetchRemotes(null)}
            setupOpen={pullSetupOpen}
            onSetupChange={setPullSetupOpen}
          />
          <PushButton
            count={sync?.ahead}
            published={sync?.published}
            repositoryPath={repositoryPath}
            refreshRevision={refreshRevision}
            onRefresh={onRefresh}
            onConflicts={showWorktree}
            operation={operation}
            busy={mutating}
            onBusyChange={setOperationBusy}
          />
        </div>
        {stash.toolbar}
        {!bare &&
          (workflowList.some((wf) => wf.favorite) ||
            activeWorkflowRun?.status === "pausedConflict") && (
            <details
              ref={quickRunMenu}
              className={`workflows-quick-menu${activeWorkflowRun?.status === "pausedConflict" ? " has-paused" : ""}`}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") {
                  event.preventDefault();
                  quickRunMenu.current!.open = false;
                  quickRunMenu.current?.querySelector<HTMLElement>("summary")?.focus();
                }
              }}
            >
              <summary aria-label={t("workflows.quickRun")} title={t("workflows.quickRun")}>
                <Icon name="zap" size={14} />
                <Icon name="chevron-down" size={11} />
              </summary>
              <div className="workflows-quick-popover">
                {activeWorkflowRun?.status === "pausedConflict" && (
                  <>
                    <button
                      type="button"
                      className="workflows-quick-item"
                      onClick={() => {
                        quickRunMenu.current!.open = false;
                        showWorkflows();
                      }}
                    >
                      <span>⚠ {activeWorkflowRun.workflowName}</span>
                      <small>{t("workflows.resume")}</small>
                    </button>
                    <div className="workflows-quick-sep" />
                  </>
                )}
                {workflowList
                  .filter((wf) => wf.favorite)
                  .map((wf) => (
                    <button
                      key={wf.id}
                      type="button"
                      className="workflows-quick-item"
                      onClick={() => {
                        quickRunMenu.current!.open = false;
                        openWorkflowRun(wf.id);
                      }}
                    >
                      <span>{wf.name}</span>
                      <Icon name="play" size={11} />
                    </button>
                  ))}
                <div className="workflows-quick-sep" />
                <button
                  type="button"
                  className="workflows-quick-item"
                  onClick={() => {
                    quickRunMenu.current!.open = false;
                    showWorkflows();
                  }}
                >
                  <span>{t("workflows.manageAll")}</span>
                  <Icon name="zap" size={12} />
                </button>
              </div>
            </details>
          )}
        <GitAccountSelector
          accounts={gitAccounts}
          current={gitAccount}
          disabled={mutating || commitOperation.active}
          onSelect={(id) => void selectGitAccount(id)}
          onSettings={() => onSettings?.("accounts")}
        />
        <details
          ref={repositoryMenu}
          className="repo-metadata"
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") {
              event.preventDefault();
              repositoryMenu.current!.open = false;
              repositoryMenu.current?.querySelector<HTMLElement>("summary")?.focus();
            }
          }}
        >
          <summary aria-label={t("repository.moreActions")} title={t("repository.moreActions")}>
            <Icon name="ellipsis" />
          </summary>
          <div>
            <button
              className="action-trigger"
              disabled={mutating || bare}
              onClick={() => {
                repositoryMenu.current!.open = false;
                repositoryMenu.current?.querySelector<HTMLElement>("summary")?.focus();
                setBranchRequest({
                  action: "create",
                  kind: selectedCommit ? "commit" : "head",
                  name: selectedCommit ?? "HEAD",
                });
              }}
            >
              <Icon name="git-branch" />
              <span className="control-label">{t("branch.create")}</span>
            </button>
            <button
              className="action-trigger"
              disabled={mutating}
              onClick={() => {
                repositoryMenu.current!.open = false;
                onOpen();
              }}
            >
              <Icon name="folder-git-2" />
              <span>{t("repository.openTitle")}</span>
            </button>
            <WipButton label="Fetch" icon="refresh-cw" />
            <button
              className="action-trigger"
              disabled={mergeDisabled}
              onClick={() => {
                repositoryMenu.current!.open = false;
                openMerge(null);
              }}
            >
              <Icon name="git-merge" />
              <span>Merge</span>
            </button>
            <button
              className="action-trigger"
              onClick={() => {
                repositoryMenu.current!.open = false;
                toggleTerminal();
              }}
            >
              <Icon name="terminal" />
              <span>
                {t(terminalOpen && toolView === "terminal" ? "terminal.hide" : "terminal.show")}
              </span>
            </button>
            <button
              className="action-trigger"
              disabled={bare || toolsBusy}
              onClick={() => {
                repositoryMenu.current!.open = false;
                commitOperation.openBisect();
              }}
            >
              <Icon name="git-branch" />
              <span>{t("bisect.menu")}</span>
            </button>
            <button
              className="action-trigger"
              onClick={() => {
                repositoryMenu.current!.open = false;
                showToolView("activity");
              }}
            >
              <Icon name="list-filter" />
              <span>{t("activity.show")}</span>
            </button>
            <button
              className="action-trigger"
              onClick={() => {
                repositoryMenu.current!.open = false;
                openExternally(() => openInExternalTerminal(repositoryPath));
              }}
            >
              <Icon name="terminal" />
              <span>{t("repository.openInTerminal")}</span>
            </button>
            <button
              className="action-trigger"
              onClick={() => {
                repositoryMenu.current!.open = false;
                openExternally(() => openInExternalEditor(repositoryPath));
              }}
            >
              <Icon name="square-arrow-out-up-right" />
              <span>{t("repository.openInEditor")}</span>
            </button>
            <section className="repository-menu-info" aria-label={t("repository.information")}>
              <strong>{repositoryName}</strong>
              <p>{bare ? t("repository.bare") : t("diff.workingDirectory")}</p>
              <p>{repositoryPath}</p>
              <p>
                {t("repository.gitDirectory")} <code>{gitDir}</code>
              </p>
            </section>
          </div>
        </details>
      </div>
    </div>
  );
  const railOrder = useRailOrder();
  const appUpdate = useAppUpdate();
  const railDrag = useRef<{
    item: RailItem;
    pointer: number;
    y: number;
    active: boolean;
    target: RailItem | null;
    after: boolean;
  } | null>(null);
  const railDragged = useRef(false);
  const [railDrop, setRailDrop] = useState<{
    item: RailItem;
    target: RailItem | null;
    after: boolean;
  } | null>(null);
  // Activity bar entries are reordered by dragging them along the rail, or with Alt+↑ / ↓ from the keyboard.
  function railProps(item: RailItem) {
    return {
      "data-rail-item": item,
      "data-rail-drop":
        railDrop?.item === item
          ? "source"
          : railDrop?.target === item && railDrop.target !== railDrop.item
            ? railDrop.after
              ? "after"
              : "before"
            : undefined,
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
    };
  }
  function railItemAt(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>("[data-rail-item]") : null;
  }
  function startRailDrag(event: ReactPointerEvent<HTMLElement>) {
    const element = railItemAt(event.target);
    if (event.button !== 0 || !element) return;
    railDragged.current = false;
    railDrag.current = {
      item: element.dataset.railItem as RailItem,
      pointer: event.pointerId,
      y: event.clientY,
      active: false,
      target: null,
      after: false,
    };
  }
  function moveRailDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = railDrag.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (!drag.active) {
      if (Math.abs(event.clientY - drag.y) < 6) return;
      drag.active = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const entries = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[data-rail-item]"),
    );
    const target =
      entries.find((entry) => event.clientY < entry.getBoundingClientRect().bottom + 9) ??
      entries[entries.length - 1];
    const bounds = target?.getBoundingClientRect();
    drag.target = (target?.dataset.railItem as RailItem | undefined) ?? null;
    drag.after = !!bounds && event.clientY > bounds.top + bounds.height / 2;
    setRailDrop({ item: drag.item, target: drag.target, after: drag.after });
  }
  function endRailDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = railDrag.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    railDrag.current = null;
    setRailDrop(null);
    if (!drag.active) return;
    railDragged.current = true;
    requestAnimationFrame(() => {
      railDragged.current = false;
    });
    if (drag.target && drag.target !== drag.item) {
      setRailOrder(moveRailItem(railOrder, drag.item, drag.target, drag.after));
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }
  function cancelRailDrag() {
    railDrag.current = null;
    setRailDrop(null);
  }
  function railKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    const element = railItemAt(event.target);
    if (event.key === "Escape" && railDrag.current?.active) {
      event.preventDefault();
      event.stopPropagation();
      const pointer = railDrag.current.pointer;
      cancelRailDrag();
      if (event.currentTarget.hasPointerCapture(pointer)) {
        event.currentTarget.releasePointerCapture(pointer);
      }
      return;
    }
    if (
      !element ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !["ArrowUp", "ArrowDown"].includes(event.key)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const item = element.dataset.railItem as RailItem,
      rail = event.currentTarget;
    const shown = Array.from(rail.querySelectorAll<HTMLElement>("[data-rail-item]")).map(
      (entry) => entry.dataset.railItem as RailItem,
    );
    const next = shown[shown.indexOf(item) + (event.key === "ArrowUp" ? -1 : 1)];
    if (next) {
      setRailOrder(moveRailItem(railOrder, item, next, event.key === "ArrowDown"));
    }
    requestAnimationFrame(() =>
      rail.querySelector<HTMLElement>(`[data-rail-item="${item}"]`)?.focus(),
    );
  }
  return (
    <div
      className={`workspace-root${diffOpen && !overlayOpen ? " diff-open" : ""}${diffOpen && diffMaximized && !overlayOpen ? " diff-fullscreen" : ""}`}
      ref={workspace}
    >
      {slots.branch ? createPortal(branchSwitch, slots.branch) : null}
      {slots.toolbar ? createPortal(toolbar, slots.toolbar) : toolbar}
      {commitOperation.progress}
      {!overlayOpen && !diffMaximized && worktrees.bar}
      <div
        className={`repository-content ${pipelinesOpen ? "pipelines-open " : ""}${issuesOpen ? "issues-open " : ""}${pullRequestsOpen ? "pull-requests-open " : ""}${workflowsOpen ? "workflows-open " : ""}${sidebarOpen ? "sidebar-open" : "sidebar-collapsed"}${commitPanelInMenu ? " commit-in-menu" : ""}${commitPanelInMenu && commitPanelOpen ? " commit-open" : ""}`}
        style={
          {
            "--repository-size": `${repositorySize}%`,
            "--details-size": `${detailsSize}%`,
          } as CSSProperties
        }
      >
        <nav
          className="navigation-rail"
          data-grouped={railOrder.every((item, index) => item === railItems[index]) || undefined}
          aria-label={t("repository.mainNavigation")}
          onClickCapture={(event) => {
            if (railDragged.current) {
              railDragged.current = false;
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            leavePipelines(event);
          }}
          onPointerDown={startRailDrag}
          onPointerMove={moveRailDrag}
          onPointerUp={endRailDrag}
          onPointerCancel={cancelRailDrag}
          onLostPointerCapture={cancelRailDrag}
          onKeyDown={railKeyDown}
        >
          {railOrder.map((item) => {
            switch (item) {
              case "repository":
                return (
                  <button
                    key={item}
                    {...railProps("repository")}
                    data-view
                    className="icon-button sidebar-toggle"
                    onClick={toggleSidebar}
                    title={
                      sidebarOpen
                        ? t("layout.hideRepositoryPanel")
                        : t("layout.showRepositoryPanel")
                    }
                    aria-label={
                      sidebarOpen
                        ? t("layout.hideRepositoryPanel")
                        : t("layout.showRepositoryPanel")
                    }
                    data-open={sidebarOpen && !showGroup}
                    aria-expanded={sidebarOpen && !showGroup && !overlayOpen}
                    aria-controls={sidebarId}
                  >
                    <Icon name="folders" size={20} />
                  </button>
                );
              case "group":
                return (
                  <button
                    key={item}
                    {...railProps("group")}
                    data-view
                    className="icon-button group-view-toggle"
                    onClick={() => {
                      if (showGroup) {
                        onGroupViewChange?.(false);
                        setSidebarRequested(false);
                      } else {
                        onGroupViewChange?.(true);
                        if (commitPanelInMenu) setCommitPanelOpen(false);
                      }
                    }}
                    title={showGroup ? t("groups.hideView") : t("groups.showView")}
                    aria-label={showGroup ? t("groups.hideView") : t("groups.showView")}
                    data-open={showGroup}
                    aria-expanded={showGroup && !overlayOpen}
                    aria-controls={sidebarId}
                  >
                    <Icon name="layers" size={20} />
                  </button>
                );
              case "commit":
                return commitPanelInMenu ? (
                  <button
                    key={item}
                    {...railProps("commit")}
                    data-view
                    className="icon-button commit-panel-toggle"
                    onClick={() => {
                      if (commitPanelOpen) {
                        setSidebarRequested(false);
                      } else {
                        onGroupViewChange?.(false);
                      }
                      setCommitPanelOpen(!commitPanelOpen);
                    }}
                    title={
                      commitPanelOpen ? t("layout.hideCommitPanel") : t("layout.showCommitPanel")
                    }
                    aria-label={
                      commitPanelOpen ? t("layout.hideCommitPanel") : t("layout.showCommitPanel")
                    }
                    data-open={commitPanelOpen}
                    aria-expanded={commitPanelOpen && !overlayOpen}
                  >
                    <Icon name="git-commit-horizontal" size={20} />
                  </button>
                ) : null;
              case "issues":
                return (
                  <button
                    key={item}
                    {...railProps("issues")}
                    type="button"
                    className="icon-button"
                    aria-label={t("issues.title")}
                    title={t("issues.title")}
                    aria-pressed={issuesOpen}
                    onPointerEnter={() => {
                      void loadIssuesPanel();
                    }}
                    onFocus={() => {
                      void loadIssuesPanel();
                    }}
                    onClick={showIssues}
                  >
                    <Icon name="circle-dot" size={20} />
                  </button>
                );
              case "pull-requests":
                return (
                  <button
                    key={item}
                    {...railProps("pull-requests")}
                    type="button"
                    className="icon-button"
                    aria-label={t("repository.pullRequests")}
                    title={t("repository.pullRequests")}
                    aria-pressed={pullRequestsOpen}
                    onPointerEnter={() => {
                      void loadPullRequestsPanel();
                    }}
                    onFocus={() => {
                      void loadPullRequestsPanel();
                    }}
                    onClick={showPullRequests}
                  >
                    <Icon name="git-pull-request" size={20} />
                  </button>
                );
              case "pipelines":
                return (
                  <button
                    key={item}
                    {...railProps("pipelines")}
                    type="button"
                    className="icon-button"
                    aria-label={t("pipelines.title")}
                    title={t("pipelines.title")}
                    aria-pressed={pipelinesOpen}
                    onPointerEnter={() => {
                      void loadGitLabPipelines();
                    }}
                    onFocus={() => {
                      void loadGitLabPipelines();
                    }}
                    onClick={showPipelines}
                  >
                    <Icon name="workflow" size={20} />
                    {!pipelinesOpen &&
                      (hasFailedPipelineAlert || hasPassedPipelineAlert || hasWatchedPipeline) && (
                        <span
                          className={`update-indicator-dot${hasFailedPipelineAlert ? " is-failed" : hasPassedPipelineAlert ? " is-ready" : ""}`}
                          aria-hidden="true"
                        />
                      )}
                  </button>
                );
              case "workflows":
                return (
                  <button
                    key={item}
                    {...railProps("workflows")}
                    type="button"
                    className="icon-button"
                    aria-label={t("workflows.title")}
                    title={t("workflows.title")}
                    disabled={bare}
                    aria-pressed={workflowsOpen}
                    onPointerEnter={() => {
                      void loadWorkflowsPanel();
                    }}
                    onFocus={() => {
                      void loadWorkflowsPanel();
                    }}
                    onClick={showWorkflows}
                  >
                    <Icon name="zap" size={20} />
                    {activeWorkflowRun?.status === "pausedConflict" && (
                      <span className="update-indicator-dot is-ready" aria-hidden="true" />
                    )}
                  </button>
                );
              case "terminal":
                return (
                  <button
                    key={item}
                    {...railProps("terminal")}
                    data-view
                    ref={terminalTrigger}
                    className="icon-button"
                    onClick={toggleTerminal}
                    aria-label={t(
                      terminalOpen && toolView === "terminal" ? "terminal.hide" : "terminal.show",
                    )}
                    title={t(
                      terminalOpen && toolView === "terminal" ? "terminal.hide" : "terminal.show",
                    )}
                    data-open={terminalOpen && toolView === "terminal"}
                    aria-expanded={terminalOpen && toolView === "terminal"}
                  >
                    <Icon name="terminal" size={20} />
                  </button>
                );
            }
          })}
          <div className="rail-spacer" />
          <KeyboardHelp />
          <button
            className="icon-button"
            onClick={() => onSettings?.()}
            aria-label={t("settings.title")}
            title={t("settings.title")}
          >
            <Icon name="settings-2" size={20} />
          </button>
        </nav>
        {(preloadOverlays ? pipelinesMounted : pipelinesOpen) && (
          <Suspense
            fallback={
              pipelinesOpen ? (
                <div className="overlay-loading" role="status">
                  <Skeleton rows={4} label={t("common.loading")} />
                </div>
              ) : null
            }
          >
            <GitLabPipelines
              repositoryPath={repositoryPath}
              branch={history ? currentBranch : initialBranch}
              refs={history?.refs ?? []}
              visible={pipelinesOpen && active}
              refreshRevision={refreshRevision}
              jumpTarget={pipelineJump}
              onJumpHandled={onPipelineJumpHandled}
              onSettings={() => onSettings?.("gitlab")}
              onClose={closePipelines}
            />
          </Suspense>
        )}
        {issuesMounted && (
          <Suspense
            fallback={
              issuesOpen ? (
                <div className="overlay-loading" role="status">
                  <Skeleton rows={4} label={t("common.loading")} />
                </div>
              ) : null
            }
          >
            <IssuesPanel
              repositoryPath={repositoryPath}
              bare={bare}
              gitActionsDisabled={toolsBusy}
              worktreeDisabled={worktrees.disabled}
              visible={issuesOpen && active}
              refreshRevision={refreshRevision}
              onCreateBranch={(suggestedName) => {
                if (!operation.current && !bare) {
                  setBranchRequest({
                    action: "create",
                    kind: "head",
                    name: "HEAD",
                    initialName: suggestedName,
                  });
                }
              }}
              onCreateWorktree={(suggestedBranch) => {
                if (!worktrees.disabled) worktrees.create(null, suggestedBranch);
              }}
              onInsertCommitRef={(issueNumber) => {
                setIssuesOpen(false);
                showWorktree();
                revealChanges();
                setPendingCommitIssueRef({ id: Date.now(), number: issueNumber });
                showToast({ text: t("issues.refInserted", { ref: `#${issueNumber}` }) });
              }}
              onSettings={() => onSettings?.("gitlab")}
              onClose={closeIssues}
            />
          </Suspense>
        )}
        {pullRequestsMounted && (
          <Suspense
            fallback={
              pullRequestsOpen ? (
                <div className="overlay-loading" role="status">
                  <Skeleton rows={4} label={t("common.loading")} />
                </div>
              ) : null
            }
          >
            <PullRequestsPanel
              repositoryPath={repositoryPath}
              remotes={remoteList}
              bare={bare}
              busy={mutating}
              operation={operation}
              visible={pullRequestsOpen && active}
              refreshRevision={refreshRevision}
              onBusyChange={setOperationBusy}
              onRefresh={onRefresh}
              onSettings={() => onSettings?.("gitlab")}
              onClose={closePullRequests}
            />
          </Suspense>
        )}
        {(workflowsOpen ||
          (preloadOverlays && workflowsMounted) ||
          activeWorkflowRun?.status === "running") && (
          <Suspense
            fallback={
              workflowsOpen ? (
                <div className="overlay-loading" role="status">
                  <Skeleton rows={4} label={t("common.loading")} />
                </div>
              ) : null
            }
          >
            <WorkflowsPanel
              repositoryPath={repositoryPath}
              repositoryName={repositoryName}
              branch={history ? currentBranch : initialBranch}
              refs={history?.refs ?? []}
              visible={workflowsOpen && active}
              launchWorkflowId={launchWorkflowId}
              onLaunchHandled={() => setLaunchWorkflowId(null)}
              onRefresh={onRefresh}
              onOpenConflicts={() => {
                setWorkflowsOpen(false);
                showWorktree();
                revealChanges();
                onRefresh();
              }}
              onWorkflowsChange={setWorkflowList}
              onRunStateChange={setActiveWorkflowRun}
              onClose={closeWorkflows}
            />
          </Suspense>
        )}
        <aside
          id={sidebarId}
          className="repository-sidebar"
          inert={overlayOpen || !sidebarOpen}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !sidebarFloats || event.defaultPrevented) return;
            event.preventDefault();
            closeFloatingSidebar();
            workspace.current
              ?.querySelector<HTMLButtonElement>(
                showGroup ? ".group-view-toggle" : ".sidebar-toggle",
              )
              ?.focus();
          }}
          aria-label={showGroup ? t("groups.repositoryGroup") : t("sidebar.references")}
        >
          {showGroup ? (
            groupView
          ) : (
            <div className="sidebar-scroll">
              <div className="sidebar-heading">
                {t("common.repository")}
                <div className="sidebar-heading-actions">
                  <WipButton
                    label={t("repository.options")}
                    icon="ellipsis"
                    className="icon-only"
                  />
                  <button
                    className="icon-button collapse-sidebar"
                    onClick={toggleSidebar}
                    title={t("layout.hideRepositoryPanel")}
                    aria-label={t("layout.hideRepositoryPanel")}
                  >
                    <Icon name="chevron-down" size={14} />
                  </button>
                </div>
              </div>
              <button
                type="button"
                className="sidebar-row"
                onPointerEnter={() => {
                  void loadIssuesPanel();
                }}
                onFocus={() => {
                  void loadIssuesPanel();
                }}
                onClick={showIssues}
              >
                <Icon name="circle-dot" size={14} />
                <span>{t("issues.title")}</span>
              </button>
              <button
                type="button"
                className="sidebar-row"
                onPointerEnter={() => {
                  void loadPullRequestsPanel();
                }}
                onFocus={() => {
                  void loadPullRequestsPanel();
                }}
                onClick={showPullRequests}
              >
                <Icon name="git-pull-request" size={14} />
                <span>{t("repository.pullRequests")}</span>
              </button>
              {(
                [
                  ["local", t("sidebar.localBranchesHeading"), "git-branch"],
                  ["remote", t("sidebar.remotesHeading"), "cloud"],
                ] as const
              ).map(([kind, title, icon]) => {
                const references =
                  history?.refs.filter((reference) => reference.kind === kind) ?? [];
                const visible =
                  !references.length ||
                  references.some(
                    (reference) =>
                      !visibility.hiddenBranches?.includes(`${kind}:${reference.name}`),
                  );
                const renderReference = (
                  reference: (typeof references)[number],
                  label: string,
                  depth: number,
                ) => (
                  <div
                    onContextMenu={(event) => showBranchMenu(event, kind, reference.name)}
                    data-merge-target={kind === "local" && reference.current ? "" : undefined}
                    data-graph-hidden={
                      visibility.hiddenBranches?.includes(`${kind}:${reference.name}`) || undefined
                    }
                    className={`reference-row ${reference.current ? "sidebar-selected" : ""}${pickedBranches.includes(`${kind}:${reference.name}`) ? " branch-picked" : ""}`}
                    style={
                      {
                        "--lane": `var(--lane-${branchColorIndex(kind === "remote" ? remoteBranchName(reference.name) : reference.name)})`,
                        "--ref-depth": depth,
                      } as CSSProperties
                    }
                    key={reference.name}
                  >
                    <button
                      {...branchDrag(kind, reference.name)}
                      className={`sidebar-row${mergeDisabled || reference.current ? "" : " ref-draggable"}`}
                      disabled={
                        mutating || bare || (kind === "remote" && reference.name.endsWith("/HEAD"))
                      }
                      title={
                        t("sidebar.multiSelectHint", { modifier: modifierKey }) +
                        (reference.current ? "" : t("graph.ref.doubleClickSuffix"))
                      }
                      onClick={(event) => {
                        const key: BranchKey = `${kind}:${reference.name}`;
                        if (event.metaKey || event.ctrlKey) {
                          setPickedBranches((picked) =>
                            picked.includes(key)
                              ? picked.filter((entry) => entry !== key)
                              : [...picked, key],
                          );
                        }
                        // A mouse click shows the branch tip so a double-click can check it out without a dialog in the way; the keyboard keeps the dialog.
                        else if (event.detail === 0) {
                          setPickedBranches([]);
                          setBranchRequest({ action: "checkout", kind, name: reference.name });
                        } else if (event.detail === 1) {
                          setPickedBranches([]);
                          setWorktreeSelected(false);
                          setSelectedCommit(reference.target);
                          setCommitFile(null);
                        }
                      }}
                      onDoubleClick={(event) => {
                        if (event.metaKey || event.ctrlKey) return;
                        // The backend reuses a local branch of the same name only when it tracks this remote branch.
                        void checkoutReference(reference);
                      }}
                      onKeyDown={(event) => {
                        const targets = branchTargets(`${kind}:${reference.name}`);
                        if (
                          (event.key === "Delete" || event.key === "Backspace") &&
                          canDelete(targets)
                        ) {
                          event.preventDefault();
                          setDeleteBranches(targets);
                        }
                      }}
                    >
                      <Icon name={icon} />
                      <span title={label === reference.name ? undefined : reference.name}>
                        {label}
                      </span>
                      {reference.current && <Icon name="check" size={12} />}
                    </button>
                    <GraphVisibilityButton
                      visible={!visibility.hiddenBranches?.includes(`${kind}:${reference.name}`)}
                      label={t(
                        visibility.hiddenBranches?.includes(`${kind}:${reference.name}`)
                          ? "sidebar.showBranch"
                          : "sidebar.hideBranch",
                        { name: reference.name },
                      )}
                      onToggle={() =>
                        setVisibility((value) => {
                          const key = `${kind}:${reference.name}`;
                          const keys = branchVisibilityKeys(
                            kind,
                            [reference.name],
                            history?.refs ?? [],
                          );
                          const hidden = value.hiddenBranches ?? [];
                          return {
                            ...value,
                            hiddenBranches: hidden.includes(key)
                              ? hidden.filter((entry) => !keys.includes(entry))
                              : [...new Set([...hidden, ...keys])],
                          };
                        })
                      }
                    />
                    <CopyButton value={reference.name} label={t("sidebar.copyReferenceName")} />
                    {kind === "local" && (
                      <button
                        className="icon-button rename-branch"
                        disabled={mutating || bare}
                        aria-label={t("branch.rename") + ": " + reference.name}
                        title={t("branch.rename") + ": " + reference.name}
                        onClick={() =>
                          setBranchRequest({ action: "rename", kind, name: reference.name })
                        }
                      >
                        <Icon name="square-pen" size={12} />
                      </button>
                    )}
                  </div>
                );
                const renderFolder = (
                  node: RefTree<(typeof references)[number]>,
                  path: string,
                  depth: number,
                ): ReactNode => (
                  <>
                    {node.folders.map(([name, folder]) => {
                      const names = refTreeRefs(folder).map((reference) => reference.name);
                      const folderVisible = names.some(
                        (name) => !visibility.hiddenBranches?.includes(`${kind}:${name}`),
                      );
                      const keys = branchVisibilityKeys(kind, names, history?.refs ?? []);
                      return (
                        <LayoutDetails
                          section={`refs:${kind}:${path}${name}`}
                          className="ref-folder"
                          key={`folder:${name}`}
                        >
                          <summary
                            onContextMenu={(event) =>
                              showReferenceViewMenu(
                                event,
                                kind === "remote" && !path ? name : undefined,
                              )
                            }
                            data-graph-hidden={folderVisible ? undefined : true}
                            style={{ "--ref-depth": depth } as CSSProperties}
                          >
                            <Icon name="chevron-down" size={12} />
                            <Icon name="folder-open" size={14} />
                            <span>{name}</span>
                            <GraphVisibilityButton
                              visible={folderVisible}
                              label={t(
                                folderVisible ? "sidebar.hideBranchesIn" : "sidebar.showBranchesIn",
                                { name: `${path}${name}` },
                              )}
                              onToggle={() =>
                                setVisibility((value) => {
                                  const hidden = value.hiddenBranches ?? [];
                                  return {
                                    ...value,
                                    hiddenBranches: folderVisible
                                      ? [...new Set([...hidden, ...keys])]
                                      : hidden.filter((key) => !keys.includes(key)),
                                  };
                                })
                              }
                            />
                          </summary>
                          {renderFolder(folder, `${path}${name}/`, depth + 1)}
                        </LayoutDetails>
                      );
                    })}
                    {node.leaves.map(({ label, ref }) => renderReference(ref, label, depth))}
                  </>
                );
                return (
                  <LayoutDetails
                    section={`refs:${kind}`}
                    defaultOpen={false}
                    className={`reference-section${visible ? "" : " graph-refs-hidden"}`}
                    key={kind}
                  >
                    <summary
                      onContextMenu={(event) =>
                        showReferenceViewMenu(event, undefined, kind === "remote")
                      }
                    >
                      <Icon name="chevron-down" size={12} />
                      {title}
                      {kind === "remote" && (
                        <button
                          type="button"
                          className="icon-button section-action"
                          disabled={mutating || bare}
                          aria-label={t("remote.addEllipsis")}
                          title={t("remote.addEllipsis")}
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setRemoteDialog({ remote: null });
                          }}
                        >
                          <Icon name="plus" size={12} />
                        </button>
                      )}
                      <GraphVisibilityButton
                        visible={visible}
                        label={t(
                          kind === "local"
                            ? visible
                              ? "sidebar.hideAllLocalBranches"
                              : "sidebar.showAllLocalBranches"
                            : visible
                              ? "sidebar.hideAllRemoteBranches"
                              : "sidebar.showAllRemoteBranches",
                        )}
                        onToggle={() =>
                          setVisibility((value) => {
                            const hidden = value.hiddenBranches ?? [];
                            const allHidden =
                              references.length > 0 &&
                              references.every((reference) =>
                                hidden.includes(`${kind}:${reference.name}`),
                              );
                            const keys = branchVisibilityKeys(
                              kind,
                              references.map((reference) => reference.name),
                              history?.refs ?? [],
                            );
                            return {
                              ...value,
                              hiddenBranches: allHidden
                                ? hidden.filter(
                                    (key) => !key.startsWith(`${kind}:`) && !keys.includes(key),
                                  )
                                : [...new Set([...hidden, ...keys])],
                            };
                          })
                        }
                      />
                    </summary>
                    {refTree
                      ? renderFolder(buildRefTree(references), "", 0)
                      : references.map((reference) =>
                          renderReference(reference, reference.name, 0),
                        )}
                    {/* A remote without fetched branches still has a row, for its menu and a first fetch. */}
                    {kind === "remote" &&
                      remoteList
                        .filter(
                          (remote) =>
                            !references.some((reference) =>
                              reference.name.startsWith(`${remote.name}/`),
                            ),
                        )
                        .map((remote) => (
                          <div
                            className="reference-row remote-empty"
                            key={`remote:${remote.name}`}
                            onContextMenu={(event) => showReferenceViewMenu(event, remote.name)}
                          >
                            <button
                              type="button"
                              className="sidebar-row"
                              disabled={mutating || bare}
                              title={t("remote.fetchFirstHint", { url: remote.fetchUrl })}
                              onDoubleClick={() => void fetchRemotes(remote.name)}
                            >
                              <Icon name="cloud" />
                              <span>{remote.name}</span>
                              <small>{t("remote.noBranches")}</small>
                            </button>
                          </div>
                        ))}
                    {!history && <Skeleton rows={3} label={t("sidebar.readingReferences")} />}
                    {history && !history.refs.some((reference) => reference.kind === kind) && (
                      <p className="sidebar-empty">
                        {kind === "local"
                          ? (initialBranch ?? t("sidebar.noLocalBranches"))
                          : t("sidebar.noRemoteReferences")}
                      </p>
                    )}
                  </LayoutDetails>
                );
              })}
              {stash.sidebar}
              {worktrees.sidebar}
              <LayoutDetails
                section="refs:tags"
                defaultOpen={false}
                className={`reference-section${visibility.tags ? "" : " graph-refs-hidden"}`}
              >
                <summary onContextMenu={tags.showSectionMenu}>
                  <Icon name="chevron-down" size={12} />
                  {t("sidebar.tagsHeading")}
                  <button
                    type="button"
                    className="tag-sort-toggle"
                    data-descending={tagsDescending || undefined}
                    aria-label={t("sidebar.sortTags", {
                      direction: tagsDescending
                        ? t("changes.sort.ascendingLower")
                        : t("changes.sort.descendingLower"),
                    })}
                    title={
                      tagsDescending ? t("changes.sort.descending") : t("changes.sort.ascending")
                    }
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setTagsDescending((value) => !value);
                    }}
                  >
                    <Icon name={tagsDescending ? "arrow-down-z-a" : "arrow-down-a-z"} size={14} />
                  </button>
                  <GraphVisibilityButton
                    visible={visibility.tags}
                    label={visibility.tags ? t("sidebar.hideAllTags") : t("graph.showAllTags")}
                    onToggle={() => setVisibility((value) => ({ ...value, tags: !value.tags }))}
                  />
                </summary>
                {sortTagNames(
                  history?.refs.filter((reference) => reference.kind === "tag") ?? [],
                  (reference) => reference.name,
                  tagsDescending,
                ).map((reference) => (
                  <div
                    className={`reference-row tag-row${selectedCommit === reference.target ? " sidebar-selected" : ""}`}
                    key={reference.name}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      tags.showMenu(reference.name, event.clientX, event.clientY);
                    }}
                  >
                    <button
                      className="sidebar-row"
                      title={t("tag.revealHint")}
                      onClick={() => tags.reveal(reference.name)}
                      onDoubleClick={() => checkoutTag?.(reference.name)}
                      onKeyDown={(event) => {
                        if (event.key === "Delete" || event.key === "Backspace") {
                          event.preventDefault();
                          tags.remove(reference.name);
                        }
                      }}
                    >
                      <Icon name="tag" />
                      <span>{reference.name}</span>
                    </button>
                    <CopyButton value={reference.name} label={t("sidebar.copyReferenceName")} />
                  </div>
                ))}
                {history && !history.refs.some((reference) => reference.kind === "tag") && (
                  <p className="sidebar-empty">{t("sidebar.noTags")}</p>
                )}
              </LayoutDetails>
            </div>
          )}
        </aside>
        <ResizeHandle
          className="repository-resizer"
          label={t("layout.repositoryPanelWidth")}
          orientation="vertical"
          {...(commitPanelInMenu
            ? { value: detailsSize, min: 20, max: 45, onChange: setDetailsSize }
            : { value: repositorySize, min: 12, max: 30, onChange: setRepositorySize })}
        />
        <div className="workspace-center">
          <div className="workspace-history">
            <ErrorBoundary>
              <HistoryGraph
                onBisect={bare || toolsBusy ? undefined : commitOperation.openBisect}
                branchMenuItems={branchMenuItems}
                onStashAction={stash.actOn}
                stashDisabled={stash.stashDisabled}
                onCheckoutRef={(reference) => void checkoutReference(reference)}
                onMerge={(reference, x, y) => showMergeMenu(reference.kind, reference.name, x, y)}
                mergeItems={(reference) => mergeItems(reference.kind, reference.name)}
                mergeDisabled={mergeDisabled}
                active={active && !overlayOpen}
                onOpenSearch={closeDiff}
                onSettings={() => onSettings?.("graph")}
                onCherryPick={(commits) =>
                  commitOperation.open(
                    "cherry-pick",
                    commits,
                    history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
                    history?.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? null,
                  )
                }
                onRevert={(commit) =>
                  commitOperation.open(
                    "revert",
                    [commit],
                    history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
                    history?.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? null,
                  )
                }
                onReword={setRewordCommit}
                onSquash={setSquashCommits}
                onExplain={setExplainCommits}
                onDrop={(ids, onto) =>
                  void commitOperation.openRebase(
                    onto,
                    true,
                    history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
                    history?.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? null,
                    ids,
                  )
                }
                onRebase={(onto, interactive) =>
                  void commitOperation.openRebase(
                    onto,
                    interactive,
                    history?.refs.find((ref) => ref.kind === "head")?.target ?? null,
                    history?.refs.find((ref) => ref.kind === "local" && ref.current)?.name ?? null,
                  )
                }
                commitOperationDisabled={
                  commitOperation.disabled ||
                  !history?.refs.some((ref) => ref.kind === "local" && ref.current)
                }
                onCreateBranch={(id) => {
                  if (!operation.current && !bare) {
                    setBranchRequest({ action: "create", kind: "commit", name: id });
                  }
                }}
                branchDisabled={commitOperation.disabled}
                tagDisabled={commitOperation.toolsLocked}
                visibility={visibility}
                onVisibilityChange={setVisibility}
                repositoryPath={repositoryPath}
                refreshRevision={refreshRevision}
                onRefresh={onRefresh}
                onHistory={receiveHistory}
                compact={compactGraph}
                onCheckoutCommit={(id) =>
                  setBranchRequest({ action: "checkout", kind: "commit", name: id })
                }
                onTag={tags.create}
                onTagMenu={tags.showMenu}
                onReset={(id, mode) => {
                  if (mode === "hard") {
                    setBranchRequest({ action: "reset", kind: "commit", name: id, mode });
                  } else {
                    void resetTo(id, mode);
                  }
                }}
                selected={selectedCommit}
                worktreeSelected={worktreeSelected}
                onSelect={(id) => {
                  setPipelinesOpen(false);
                  setIssuesOpen(false);
                  setPullRequestsOpen(false);
                  setWorktreeSelected(false);
                  setSelectedCommit(id);
                  setCommitFile(null);
                  revealChanges();
                  if (sidebarFloats) closeFloatingSidebar();
                }}
                onWorktree={() => {
                  showWorktree();
                  revealChanges();
                }}
                filterRequest={graphFilter}
                worktrees={worktrees.wips}
                onOpenWorktree={switchWorktree}
                onCreateWorktree={worktrees.disabled ? undefined : worktrees.create}
              />
            </ErrorBoundary>
          </div>
          {fileDraft && (
            <FileEditor
              wordWrap={editorPreferences.wordWrap}
              draft={fileDraft}
              repositoryPath={repositoryPath}
              active={active && !overlayOpen}
              operation={operation}
              onBusyChange={setOperationBusy}
              onClose={() => {
                setFileDraft(null);
                closeDiff();
              }}
              onSaved={() => {
                const path = fileDraft.path;
                setFileDraft(null);
                setSelectedCommit(null);
                setSelection({ path, group: "unstaged" });
                onRefresh();
              }}
            />
          )}
          {!fileDraft && diffSelection && (
            <ErrorBoundary resetKey={diffSelection}>
              <Suspense fallback={<div role="status">{t("common.loading")}</div>}>
                <DiffPanel
                  head={history?.refs.find((ref) => ref.kind === "head")?.target ?? null}
                  ignoreWhitespace={ignoreWhitespace}
                  onIgnoreWhitespaceChange={changeIgnoreWhitespace}
                  onHistoryRequestHandled={() => setHistoryRequest(undefined)}
                  historyRequest={historyRequest}
                  onSelectCommit={(id) => {
                    setDiffMaximized(false);
                    setWorktreeSelected(false);
                    setSelectedCommit(id);
                    setCommitFile(null);
                    requestAnimationFrame(() =>
                      workspace.current?.querySelector<HTMLElement>(".graph-scroll")?.focus(),
                    );
                  }}
                  active={active && !overlayOpen}
                  operation={operation}
                  externalBusy={mutating}
                  onBusyChange={setOperationBusy}
                  onRefresh={onRefresh}
                  maximized={diffMaximized}
                  onToggleMaximize={() => setDiffMaximized((value) => !value)}
                  repositoryPath={repositoryPath}
                  selection={diffSelection}
                  commitId={selectedCommit ?? revisionFile?.revision}
                  refreshRevision={refreshRevision}
                  mode={mode}
                  onModeChange={setMode}
                  onClose={closeDiff}
                  onConflictResolved={openNextConflict}
                  diffEnabled={!revisionFile}
                  editorPreferences={editorPreferences}
                  onWordWrapChange={onWordWrapChange}
                  onSplitConnectorsChange={onSplitConnectorsChange}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
        {(!commitPanelInMenu || commitPanelOpen) && (
          <>
            <ResizeHandle
              className="details-resizer"
              label={t("layout.detailsPanelWidth")}
              orientation="vertical"
              value={detailsSize}
              min={20}
              max={45}
              onChange={setDetailsSize}
              reverse={!commitPanelInMenu}
            />
            <div data-tour="layout" className="workspace-worktree" hidden={selectedCommit !== null}>
              <ErrorBoundary>
                <WorktreePanel
                  onFileAction={openFileAction}
                  filesDisabled={filesDisabled}
                  filesDisabledReason={filesDisabledReason}
                  onFileHistory={(file, view) => {
                    setSelection(file);
                    setHistoryRequest({ path: file.path, view });
                  }}
                  onStash={stash.create}
                  onCommitMessage={setCommitMessage}
                  pendingIssueRef={pendingCommitIssueRef}
                  onIssueRefConsumed={() => setPendingCommitIssueRef(null)}
                  head={history?.refs.find((r) => r.kind === "head")?.target ?? null}
                  repositoryPath={repositoryPath}
                  branch={branch}
                  refreshRevision={refreshRevision}
                  onRefresh={onRefresh}
                  selection={selection}
                  setSelection={setSelection}
                  onChanges={setChanges}
                  operation={operation}
                  externalBusy={mutating}
                  onBusyChange={setOperationBusy}
                />
              </ErrorBoundary>
            </div>
            {selectedCommit && (
              <ErrorBoundary resetKey={selectedCommit}>
                <CommitDetailsPanel
                  stash={
                    !!history?.refs.some(
                      (ref) => ref.kind === "stash" && ref.target === selectedCommit,
                    ) || stash.stashes.some((item) => item.id === selectedCommit)
                  }
                  onStashRewritten={(id) => {
                    setSelectedCommit(id);
                    setCommitFile(null);
                  }}
                  onFileHistory={(path, view) => {
                    setCommitFile(path);
                    setHistoryRequest({ path, view });
                  }}
                  key={selectedCommit}
                  repositoryPath={repositoryPath}
                  commitId={selectedCommit}
                  selectedPath={commitFile}
                  onFile={setCommitFile}
                  onWorktree={showWorktree}
                  githubRepository={history?.githubRepository}
                  onExplain={() => setExplainCommits([selectedCommit])}
                  onCheckout={() =>
                    setBranchRequest({ action: "checkout", kind: "commit", name: selectedCommit })
                  }
                  changes={changes}
                  operation={operation}
                  busy={mutating}
                  onBusyChange={setOperationBusy}
                  onRefresh={onRefresh}
                />
              </ErrorBoundary>
            )}
          </>
        )}
      </div>
      {terminalPaths.map((wtPath) => (
        <Suspense key={wtPath} fallback={<div role="status">{t("common.loading")}</div>}>
          <TerminalPanel
            draft={wtPath === repositoryPath ? terminalDraft : null}
            onDraftUsed={() => setTerminalDraft(null)}
            path={wtPath}
            view={toolView}
            onViewChange={showToolView}
            busy={toolsBusy || !!changes?.conflicts.length}
            onCommandsChange={wtPath === repositoryPath ? setToolCommands : noopCommands}
            onLiveCount={(count) => reportWorktreeTerminals(wtPath, count)}
            refreshRevision={refreshRevision}
            visible={terminalOpen && wtPath === repositoryPath}
            active={active && wtPath === repositoryPath}
            onHide={() => {
              setTerminalOpen(false);
              onRefresh();
              terminalTrigger.current?.focus();
            }}
            onRefresh={onRefresh}
          />
        </Suspense>
      ))}
      {fileRequest && (
        <FileDialog
          request={fileRequest}
          repositoryPath={repositoryPath}
          operation={operation}
          onBusyChange={setOperationBusy}
          onClose={() => setFileRequest(null)}
          onDraft={(draft) => {
            setFileRequest(null);
            setFileDraft(draft);
            setDiffMaximized(false);
          }}
          onDeleted={() => {
            setFileRequest(null);
            setSelection(null);
            onRefresh();
          }}
        />
      )}
      {filePicker && (
        <FilePickerDialog
          repositoryPath={repositoryPath}
          revision={
            selectedCommit ?? history?.refs.find((ref) => ref.kind === "head")?.target ?? null
          }
          title={t(filePicker === "blame" ? "diff.fileBlame" : "fileHistory.titleAlt")}
          onPick={(path) => {
            if (selectedCommit) setCommitFile(path);
            else
              setRevisionFile({
                path,
                revision: history?.refs.find((ref) => ref.kind === "head")?.target ?? "HEAD",
              });
            setHistoryRequest({ path, view: filePicker });
          }}
          onClose={() => setFilePicker(null)}
        />
      )}
      {branchRequest && (
        <BranchDialog
          request={branchRequest}
          references={history?.refs ?? []}
          repositoryPath={repositoryPath}
          busy={mutating}
          operation={operation}
          localChanges={
            changes
              ? new Set([...changes.staged, ...changes.unstaged].map((file) => file.path)).size
              : 0
          }
          onBusyChange={setOperationBusy}
          onClose={() => setBranchRequest(null)}
          onRefresh={onRefresh}
          onCheckout={showWorktree}
          onBranchInWorktree={(name, worktree) => setHeldBranch({ name, worktree })}
          onLocalChanges={setBlockedCheckout}
        />
      )}
      {blockedCheckout && (
        <CheckoutStashDialog
          label={blockedCheckout.label}
          changes={
            changes
              ? new Set([...changes.staged, ...changes.unstaged].map((file) => file.path)).size
              : 0
          }
          busy={mutating}
          onClose={() => setBlockedCheckout(null)}
          onStash={(reapply) => void stashAndCheckout(reapply)}
        />
      )}
      {worktrees.dialogs}
      {heldBranch && (
        <BranchWorktreeDialog
          name={heldBranch.name}
          worktree={heldBranch.worktree}
          busy={mutating}
          onClose={() => setHeldBranch(null)}
          onOpen={() => {
            const { path } = heldBranch.worktree;
            setHeldBranch(null);
            switchWorktree(path);
          }}
          onDetach={() => void resolveHeldBranch("detach")}
          onPrune={() => void resolveHeldBranch("prune")}
        />
      )}
      {rewordCommit && (
        <RewordDialog
          commitId={rewordCommit}
          repositoryPath={repositoryPath}
          busy={mutating}
          operation={operation}
          onBusyChange={setOperationBusy}
          onClose={() => setRewordCommit(null)}
          onRefresh={onRefresh}
          onReworded={(id) => {
            setRewordCommit(null);
            setWorktreeSelected(false);
            setSelectedCommit(id);
            setCommitFile(null);
          }}
        />
      )}
      {squashCommits && (
        <SquashDialog
          commitIds={squashCommits}
          repositoryPath={repositoryPath}
          busy={mutating}
          operation={operation}
          onBusyChange={setOperationBusy}
          onClose={() => setSquashCommits(null)}
          onRefresh={onRefresh}
          onSquashed={(id) => {
            setSquashCommits(null);
            setWorktreeSelected(false);
            setSelectedCommit(id);
            setCommitFile(null);
          }}
        />
      )}
      {explainCommits && (
        <CommitExplanationDialog
          repositoryPath={repositoryPath}
          commitIds={explainCommits}
          onClose={() => setExplainCommits(null)}
        />
      )}
      {upstreamBranch &&
        history?.refs.some((ref) => ref.kind === "local" && ref.name === upstreamBranch) && (
          <UpstreamDialog
            branch={
              history.refs.find((ref) => ref.kind === "local" && ref.name === upstreamBranch)!
            }
            references={history.refs}
            repositoryPath={repositoryPath}
            busy={mutating}
            operation={operation}
            onBusyChange={setOperationBusy}
            onClose={() => setUpstreamBranch(null)}
            onRefresh={onRefresh}
          />
        )}
      {gitlabDialog &&
        (() => {
          const props = {
            repositoryPath,
            remotes: remoteList,
            busy: mutating,
            operation,
            onBusyChange: setOperationBusy,
            onClose: () => setGitlabDialog(null),
            onRefresh,
            onDone: (text: string, error?: boolean) => showToast({ text, error }),
            onSettings: () => onSettings?.("gitlab"),
          };
          return gitlabDialog === "fork" ? (
            <ForkDialog {...props} />
          ) : (
            <MergeRequestsDialog {...props} />
          );
        })()}
      {remoteDialog && (
        <RemoteDialog
          remote={remoteDialog.remote}
          remotes={remoteList.map((remote) => remote.name)}
          repositoryPath={repositoryPath}
          busy={mutating}
          operation={operation}
          onBusyChange={setOperationBusy}
          onClose={() => setRemoteDialog(null)}
          onRefresh={onRefresh}
          onFollowUpError={(error) => showToast({ text: message(error), error: true })}
        />
      )}
      {removeRemote && (
        <ConfirmDialog
          title={t("remote.removeTitle", { remote: removeRemote })}
          description={t("remote.removeDescription", { remote: removeRemote })}
          confirm={t("remote.removeConfirm")}
          busy={mutating}
          onConfirm={() => void deleteRemote(removeRemote)}
          onClose={() => setRemoveRemote(null)}
        />
      )}
      {deleteBranches && (
        <DeleteBranchesDialog
          branches={deleteBranches}
          repositoryPath={repositoryPath}
          busy={mutating}
          operation={operation}
          onBusyChange={setOperationBusy}
          onClose={(deleted) => {
            setDeleteBranches(null);
            if (deleted) setPickedBranches([]);
          }}
          onRefresh={onRefresh}
        />
      )}
      {stash.dialogs}
      {tags.dialog}
      {undo.dialog}
      {commitOperation.dialog}
      <CommandPalette
        active={active}
        commands={buildCommands}
        context={{ repository: repositoryName, branch, color: laneOf(branch) }}
        searchCommits={searchCommits}
        onFilterCommits={(query, advanced) => setGraphFilter({ query, advanced, id: Date.now() })}
      />
      <footer className="workspace-status">
        <span
          className="status-branch"
          style={{ "--lane": `var(--lane-${branchColorIndex(branch)})` } as CSSProperties}
        >
          <Icon name="git-branch" size={12} />
          {branch}
        </span>
        {sync ? (
          <span
            className={`status-sync${fetchStale ? " is-stale" : ""}`}
            title={
              sync.published
                ? `${t("repository.aheadBehind", sync)}\n${t("push.alreadyOnRemote", { count: sync.published })}`
                : t("repository.aheadBehind", sync)
            }
          >
            <Icon name="arrow-up-from-line" size={11} />
            {sync.ahead} <Icon name="arrow-down-to-line" size={11} />
            {sync.behind}
          </span>
        ) : (
          <span className="status-sync">{t("repository.noUpstream")}</span>
        )}
        {sync && (
          <button
            type="button"
            className={`status-fetch${fetchStale ? " is-stale" : ""}${backgroundFetchError ? " is-error" : ""}`}
            disabled={mutating}
            title={
              backgroundFetchError
                ? `${t("repository.backgroundFetchFailed")}\n${message(backgroundFetchError)}`
                : t(fetchStale ? "repository.fetchStaleHint" : "repository.fetchNow")
            }
            onClick={() => void fetchRemotes(null)}
          >
            {backgroundFetchError && <Icon name="triangle-alert" size={11} />}
            {lastFetch === null
              ? t("repository.neverFetched")
              : t("repository.lastFetch", {
                  time: formatRelativeTime(lastFetch * 1000, locale, clock),
                })}
          </button>
        )}
        <button
          type="button"
          title={t("repository.copyPath")}
          className="status-path"
          onClick={() =>
            void navigator.clipboard.writeText(repositoryPath).then(
              () => showToast({ text: t("file.pathCopied") }),
              () => showToast({ text: t("file.error.copyPathFailed"), error: true }),
            )
          }
        >
          {repositoryPath}
        </button>
        <span className="status-spacer" />
        {updatedAt && (
          <span title={updatedAt.toLocaleString(locale)}>
            {t("pipelines.updatedAt", {
              time: updatedAt.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
            })}
          </span>
        )}
        <UpdateStatusControl
          updateState={appUpdate}
          postUpdateNotice={postUpdateNotice}
          updateCalloutDismissed={updateCalloutDismissed}
          active={active}
          onOpenReleaseNotes={(focus) =>
            onOpenReleaseNotes ? onOpenReleaseNotes(focus) : onSettings?.("about")
          }
          onDownloadUpdate={() => onDownloadUpdate?.()}
          onRestartUpdate={() => onRestartUpdate?.()}
          onDismissUpdateCallout={() => onDismissUpdateCallout?.()}
          onDismissPostUpdate={() => onDismissPostUpdate?.()}
        />
        <Icon name="folder-git-2" size={12} />
        <span>{t("repository.local")}</span>
      </footer>
    </div>
  );
}
