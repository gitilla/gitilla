import { useI18n } from "./i18n";
import { FeatureTour, TourInvite, StartTour, shouldInvite, dismissTour } from "./FeatureTour";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import "./App.css";
import "./themes.css";
import ThemeSettings, { themePaletteCommand, type SettingsSection } from "./ThemeSettings";
import { applyTheme, savedTheme, systemDarkQuery } from "./themes";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import ConfirmDialog from "./ConfirmDialog";
import { gitPreferences } from "./gitPreferences";
import Toasts, { ToastSlot, showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import { FileViewProvider } from "./FileViewPreferences";
import BrandMark from "./BrandMark";
import CloneForm, { cloneName, type CloneDraft, type StartCloneParams } from "./CloneForm";
import { applyCloneProgress, type ActiveCloneJob, type CloneProgressEvent } from "./cloneHelpers";
import StartPage from "./StartPage";
import { Icon } from "./WorkspaceControls";
import CommandPalette, { modifierKey, type Command } from "./CommandPalette";
import { exportDiagnosticsLog, openDiagnosticsLog, revealDiagnosticsLog, saveExtendedLogging, useExtendedLogging } from "./diagnostics";
import { checkForUpdate, downloadAndInstallUpdate, formatVersion, loadCurrentVersion, openReleasesPage, restartToUpdate, startAutoUpdatePolling, useAppUpdate } from "./appUpdater";
import WhatsNewDialog from "./WhatsNewDialog";
import { getBundledChangelog } from "./changelogData";
import { whenStartupAnimationDone } from "./startupAnimation";
import { evaluateUpdateWhatsNew, getShowWhatsNewOnUpdate, hadPriorInstall, readLastSeenVersion, saveLastSeenVersion } from "./whatsNew";
import { defaultZoom, readZoom, setAppliedZoom, stepZoom, zoomLevels, zoomShortcut } from "./zoom";

import RepositoryTabs, { type TabStatus } from "./RepositoryTabs";
import { GroupDialog, GroupPanel, GroupSwitcher } from "./RepoGroupViews";
import { activeGroup, deleteRepoGroup, followActivePath, groupShortcut, groupTargetPath, isGrouped, readRepoGroups, saveRepoGroup, visibleTabs, type RepoGroup, type RepoGroups } from "./repoGroups";
import { codeStyleProperties, defaultEditorPreferences, readEditorPreferences, type EditorPreferences } from "./editorPreferences";
import { defaultPanelPreferences, readPanelPreferences, type PanelPreferences } from "./panelPreferences";
import { readGitAccounts, type GitAccount, type RepositoryGitAccount } from "./gitAccounts";
import { activateRepositoryTab, addRepositoryTab, closeRepositoryTab, findTabByWorktreeFamily, loadRepositoryPreferences, replaceRepositoryTab, rememberRepository, restoreRepositoryTabs, switchTabWorktree, updateTabBranch, type Repository, type RepositoryTabsState } from "./repositorySession";
import { deduplicateByWorktreeFamily, isLinkedWorktree, worktreeFamily } from "./worktrees";
import type { PushedRefs } from "./gitlab";
import { configurePipelineNotifier, watchPushedPipelines } from "./gitlabNotifications";
import { configureForgejoNotifier, watchPushedForgejoRuns } from "./forgejoNotifications";
import { subscribeDesktopNotificationClicks } from "./desktopNotifications";
import type { PipelineJumpTarget } from "./GitLabPipelines";
export type { Repository } from "./repositorySession";

const RepositoryWorkspace = lazy(() => import("./RepositoryWorkspace"));

function App() {
  const { t, message, language, locale } = useI18n();
  const [theme, setTheme] = useState(savedTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const openSettings = useCallback((section: SettingsSection = "general") => { setSettingsSection(section); setSettingsOpen(true); }, []);
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const [whatsNew, setWhatsNew] = useState<{ fromVersion: string | null; afterUpdate: boolean } | null>(null);
  const openWhatsNew = useCallback(() => {
    setSettingsOpen(false);
    setWhatsNew({ fromVersion: null, afterUpdate: false });
  }, []);
  const whatsNewChecked = useRef(false);
  const [gitAccounts, setGitAccounts] = useState<GitAccount[]>(() => {
    try { return readGitAccounts(localStorage.getItem("gitilla.gitAccounts")); } catch { return []; }
  });
  const [repositoryAccounts, setRepositoryAccounts] = useState<Record<string, RepositoryGitAccount>>({});
  const reportAccountState = useCallback((path: string, account: RepositoryGitAccount) => setRepositoryAccounts((current) => ({ ...current, [path]: account })), []);
  useEffect(() => {
    try { localStorage.setItem("gitilla.gitAccounts", JSON.stringify(gitAccounts)); } catch { /* Account profiles remain usable for this session. */ }
  }, [gitAccounts]);
  const [editorPreferences, setEditorPreferences] = useState<EditorPreferences>(() => {
    try { return readEditorPreferences(localStorage.getItem("gitilla.editorPreferences")); }
    catch { return defaultEditorPreferences; }
  });
  useEffect(() => {
    try { localStorage.setItem("gitilla.editorPreferences", JSON.stringify(editorPreferences)); }
    catch { /* Editor settings also work without storage. */ }
  }, [editorPreferences]);
  useEffect(() => {
    for (const [name, value] of Object.entries(codeStyleProperties(editorPreferences))) document.documentElement.style.setProperty(name, value);
  }, [editorPreferences]);
  const [panelPreferences, setPanelPreferences] = useState<PanelPreferences>(() => {
    try { return readPanelPreferences(localStorage.getItem("gitilla.panelPreferences")); }
    catch { return defaultPanelPreferences; }
  });
  useEffect(() => {
    try { localStorage.setItem("gitilla.panelPreferences", JSON.stringify(panelPreferences)); }
    catch { /* Panel preference also works without storage. */ }
  }, [panelPreferences]);
  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem("gitilla.theme", theme); } catch { /* Theme selection works without storage. */ }
    if (theme !== "system" || typeof matchMedia !== "function") return;
    const query = matchMedia(systemDarkQuery);
    const follow = () => applyTheme("system");
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, [theme]);
  const desktop = isTauri();
  const [zoom, setZoom] = useState(() => {
    try { return readZoom(localStorage.getItem("gitilla.zoom")); } catch { return defaultZoom; }
  });
  useEffect(() => {
    try { localStorage.setItem("gitilla.zoom", String(zoom)); } catch { /* Zoom works without storage. */ }
    setAppliedZoom(desktop ? zoom : defaultZoom);
    document.documentElement.style.setProperty("--app-zoom", String(zoom));
    if (desktop) getCurrentWebview().setZoom(zoom).catch((error) => showToast({ text: String(error), error: true }));
    else document.documentElement.style.setProperty("zoom", zoom === defaultZoom ? "" : String(zoom));
  }, [desktop, zoom]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const direction = zoomShortcut(event, modifierKey === "⌘");
      if (direction === null) return;
      event.preventDefault(); event.stopPropagation();
      setZoom((current) => direction === 0 ? defaultZoom : stepZoom(current, direction));
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, []);
  const [preferences] = useState(loadRepositoryPreferences);
  const [tour, setTour] = useState<"invite" | "active" | null>(() =>
    !preferences.recent.length && !preferences.session.paths.length && shouldInvite() ? "invite" : null);
  const tourRef = useRef(tour);
  tourRef.current = tour;
  const tourReturnFocus = useRef<HTMLElement | null>(null);
  const startTour = useCallback(() => {
    tourReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSettingsOpen(false);
    setWhatsNew(null);
    setTour("active");
  }, []);
  const closeTour = useCallback(() => {
    dismissTour();
    setTour(null);
    const target = tourReturnFocus.current;
    tourReturnFocus.current = null;
    if (target) requestAnimationFrame(() => { if (target.isConnected) target.focus({ preventScroll: true }); });
  }, []);
  const [session, setSession] = useState<RepositoryTabsState>({ tabs: [], activePath: null });
  const [recent, setRecent] = useState(preferences.recent);
  const [restoring, setRestoring] = useState(desktop && preferences.session.paths.length > 0);
  const [restoreFailures, setRestoreFailures] = useState<{ path: string; error: string }[]>([]);
  const [showOpen, setShowOpen] = useState(true);
  const [openMode, setOpenMode] = useState<"open" | "clone" | "init">("open");
  const [cloneDraft, setCloneDraft] = useState<CloneDraft>({
    url: "",
    parent: "",
    name: "",
    branch: "",
    shallow: false,
    recurseSubmodules: false,
    initBranch: "main",
  });
  const [activeClone, setActiveClone] = useState<ActiveCloneJob | null>(null);
  const [cloneError, setCloneError] = useState("");
  const activeCloneRef = useRef<ActiveCloneJob | null>(null);
  activeCloneRef.current = activeClone;
  const showOpenRef = useRef(showOpen);
  showOpenRef.current = showOpen;
  const openModeRef = useRef(openMode);
  openModeRef.current = openMode;
  const tabsCountRef = useRef(0);
  tabsCountRef.current = session.tabs.length;
  const [path, setPath] = useState(preferences.lastPath);
  const [openingBusy, setOpeningBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [error, setError] = useState("");
  const [busyPaths, setBusyPaths] = useState<Set<string>>(new Set());
  const [groups, setGroups] = useState<RepoGroups>(() => {
    try { return readRepoGroups(localStorage.getItem("gitilla.repoGroups")); } catch { return readRepoGroups(null); }
  });
  useEffect(() => {
    try { localStorage.setItem("gitilla.repoGroups", JSON.stringify(groups)); } catch { /* Groups work for this session without storage. */ }
  }, [groups]);
  const [groupDialog, setGroupDialog] = useState<{ group: RepoGroup | null } | null>(null);
  const [groupViewOpen, setGroupViewOpen] = useState(false);
  const terminalCounts = useRef(new Map<string, number>());
  const reportTerminals = useCallback((path: string, count: number) => { if (count) terminalCounts.current.set(path, count); else terminalCounts.current.delete(path); }, []);
  const [pendingClose, setPendingClose] = useState<{ path?: string; replaceWith?: string } | null>(null);
  const operations = useRef(new Set<string>());
  const opening = useRef(false);
  const busy = openingBusy || restoring;
  const activeTab = session.tabs.find((tab) => tab.repository.path === session.activePath) ?? null;
  const repository = activeTab?.repository ?? null;
  const tabKeyFor = (tab: RepositoryTabsState["tabs"][number], index: number, all = session.tabs) => {
    const family = worktreeFamily(tab.repository.gitDir);
    const firstIndex = all.findIndex((entry) => worktreeFamily(entry.repository.gitDir) === family);
    return firstIndex === index ? family : tab.repository.path;
  };
  const terminalKeyForPath = (targetPath: string) => {
    const index = session.tabs.findIndex((tab) => tab.repository.path === targetPath);
    return index >= 0 ? tabKeyFor(session.tabs[index], index) : targetPath;
  };

  const [tabStatus, setTabStatus] = useState<Record<string, TabStatus>>({});
  const reportStatus = useCallback((path: string, status: TabStatus) => setTabStatus((current) => {
    const previous = current[path];
    return previous && previous.changes === status.changes && previous.operation === status.operation && previous.conflicts === status.conflicts ? current : { ...current, [path]: status };
  }), []);
  const reportOperation = useCallback((path: string, pending: boolean) => {
    if (pending) operations.current.add(path); else operations.current.delete(path);
    setBusyPaths(new Set(operations.current));
  }, []);
  const reportBranchChange = useCallback((targetPath: string, branch: string | null) => {
    setSession((current) => updateTabBranch(current, targetPath, branch));
  }, []);
  const activeGroupIdentity = activeTab ? (activeTab.rootPath ?? activeTab.repository.path) : null;
  useEffect(() => { if (!restoring) setGroups((current) => followActivePath(current, activeGroupIdentity)); }, [restoring, activeGroupIdentity]);
  const tabs = visibleTabs(session.tabs, groups);
  const refreshRepository = useCallback((targetPath: string) => setSession((current) => {
    const target = current.tabs.find((tab) => tab.repository.path === targetPath);
    const family = target ? worktreeFamily(target.repository.gitDir) : null;
    return {
      ...current,
      tabs: current.tabs.map((tab) =>
        tab.repository.path === targetPath || (family && worktreeFamily(tab.repository.gitDir) === family)
          ? { ...tab, revision: tab.revision + 1 }
          : tab,
      ),
    };
  }), []);
  // Fetches one, several or all open repositories side by side, deduplicating worktrees sharing the same `.git`.
  async function fetchRepositories(paths: string[]) {
    const requested = session.tabs.filter((tab) => paths.includes(tab.repository.path) && !tab.repository.bare && !operations.current.has(tab.repository.path));
    const targets = deduplicateByWorktreeFamily(requested, (tab) => tab.repository.gitDir);
    if (!targets.length) return;
    const families = new Set(targets.map((tab) => worktreeFamily(tab.repository.gitDir)));
    const affected = session.tabs.filter((tab) => families.has(worktreeFamily(tab.repository.gitDir)));
    affected.forEach((tab) => reportOperation(tab.repository.path, true));
    const results = await Promise.allSettled(targets.map((tab) => invoke("repository_fetch", { path: tab.repository.path, remote: null, prune: gitPreferences().autoPrune })));
    affected.forEach((tab) => reportOperation(tab.repository.path, false));
    targets.forEach((tab) => refreshRepository(tab.repository.path));
    const failed = results.flatMap((result, index) => result.status === "rejected" ? [{ name: targets[index].rootName ?? targets[index].repository.name, error: String(result.reason) }] : []);
    const done = targets.length - failed.length;
    if (done) showToast({ text: t("groups.fetchCompleted", { count: done }) });
    for (const failure of failed) showToast({ error: true, title: t("groups.fetchFailedIn", { name: failure.name }), text: message(failure.error.replace(/^Error: /, "")) });
  }

  useEffect(() => {
    if (!desktop || !preferences.session.paths.length) return;
    let active = true;
    opening.current = true;
    restoreRepositoryTabs(preferences.session, (path) => invoke<Repository | null>("open_repository", { path, defaultPath: null, language }))
      .then(({ state, failures }) => {
        if (!active) return;
        setSession(state); setRestoreFailures(failures); setShowOpen(state.tabs.length === 0);
        const current = state.tabs.find((tab) => tab.repository.path === state.activePath)?.repository;
        setRecent((old) => {
          let next = state.tabs.reduce((entries, tab) => rememberRepository(entries, tab.repository), old);
          if (current) next = rememberRepository(next, current);
          return next;
        });
        if (current) setPath(current.path);
      }).finally(() => { if (active) { opening.current = false; setRestoring(false); } });
    return () => { active = false; };
    // Restore once; a language change must not reopen closed tabs.
  }, [desktop, preferences]);

  useEffect(() => {
    if (!desktop || restoring) return;
    try {
      localStorage.setItem("gitilla.repositorySession", JSON.stringify({ paths: session.tabs.map((tab) => tab.repository.path), activePath: session.activePath }));
      localStorage.setItem("gitilla.recentRepositories", JSON.stringify(recent));
      if (session.activePath) localStorage.setItem("gitilla.lastRepositoryPath", session.activePath);
    } catch { /* Tabs also work when storage is unavailable. */ }
  }, [desktop, restoring, session, recent]);

  function acceptRepository(result: Repository, requestedPath?: string, forceNewTab = false) {
    setSession((current) => {
      if (!forceNewTab) {
        const sibling = findTabByWorktreeFamily(current, result.gitDir);
        if (sibling && sibling.repository.path !== result.path) {
          return switchTabWorktree(current, sibling.repository.path, result);
        }
      }
      return addRepositoryTab(current, result);
    });
    setShowOpen(false); setPath(result.path); setError("");
    if (!isLinkedWorktree(result.gitDir)) {
      setRecent((current) => rememberRepository(current.filter((entry) => entry.path !== requestedPath), result));
    }
  }
  async function switchWorktreeInTab(currentPath: string, targetPath: string) {
    if (opening.current || busy || !desktop || currentPath === targetPath) return;
    if (session.tabs.some((tab) => tab.repository.path === targetPath)) {
      activate(targetPath);
      return;
    }
    opening.current = true; setOpeningBusy(true); setError("");
    try {
      const result = await invoke<Repository | null>("open_repository", { path: targetPath, defaultPath: currentPath, language });
      if (!result) return;
      setSession((current) => switchTabWorktree(current, currentPath, result));
      setShowOpen(false);
      setPath(result.path);
    } catch (cause) {
      showToast({ text: message(String(cause)), error: true });
    } finally {
      opening.current = false; setOpeningBusy(false);
    }
  }
  async function handleWorktreeRemoved(currentPath: string, removedPath: string, switchToPath: string | null) {
    if (switchToPath && currentPath === removedPath) {
      await switchWorktreeInTab(currentPath, switchToPath);
    }
    setSession((current) => {
      if (!current.tabs.some((tab) => tab.repository.path === removedPath)) return current;
      const next = closeRepositoryTab(current, removedPath);
      if (!next.tabs.length) setShowOpen(true);
      return next;
    });
    refreshRepository(switchToPath ?? currentPath);
  }
  type PendingPipelineJump = Omit<PipelineJumpTarget, "id"> & { repositoryPath: string };
  const [pipelineJump, setPipelineJump] = useState<(PipelineJumpTarget & { repositoryPath: string }) | null>(null);
  const [pendingPipelineJump, setPendingPipelineJump] = useState<PendingPipelineJump | null>(null);
  const pipelineJumpSeq = useRef(0);
  const clearPipelineJump = useCallback(() => setPipelineJump(null), []);
  function activate(path: string) {
    if (busy) return;
    setSession((current) => activateRepositoryTab(current, path)); setShowOpen(false);
    const result = session.tabs.find((tab) => tab.repository.path === path)?.repository;
    if (result) { setPath(path); setRecent((current) => rememberRepository(current, result)); }
  }
  const requestPipelineJump = useCallback((target: PendingPipelineJump) => {
    setSettingsOpen(false);
    setGroupViewOpen(false);
    setPendingPipelineJump(target);
  }, []);
  useEffect(() => {
    if (!pendingPipelineJump || busy) return;
    const target = pendingPipelineJump;
    setPendingPipelineJump(null);
    const open = session.tabs.some((tab) => tab.repository.path === target.repositoryPath);
    if (open) {
      activate(target.repositoryPath);
      setPipelineJump({ ...target, id: ++pipelineJumpSeq.current });
      return;
    }
    if (!desktop || opening.current) return;
    opening.current = true; setOpeningBusy(true); setError("");
    void invoke<Repository | null>("open_repository", { path: target.repositoryPath, defaultPath: null, language })
      .then((result) => {
        if (!result) return;
        acceptRepository(result, target.repositoryPath);
        setPipelineJump({ ...target, repositoryPath: result.path, id: ++pipelineJumpSeq.current });
      })
      .catch((cause) => showToast({ text: message(String(cause)), error: true }))
      .finally(() => { opening.current = false; setOpeningBusy(false); });
  }, [pendingPipelineJump, busy, session.tabs, desktop, language, message]);
  useEffect(() => {
    if (!desktop) return;
    const stop = listen<PushedRefs>("gitilla-push", ({ payload }) => {
      void watchPushedPipelines(payload).catch((error) => console.warn("Pipeline discovery failed", error));
      void watchPushedForgejoRuns(payload).catch((error) => console.warn("Forgejo Actions discovery failed", error));
    });
    return () => { void stop.then((unlisten) => unlisten()); };
  }, [desktop]);
  useEffect(() => {
    if (!desktop) return;
    return subscribeDesktopNotificationClicks((action) => {
      if (action.kind === "pipeline") {
        requestPipelineJump({
          provider: action.provider,
          repositoryPath: action.repositoryPath,
          remote: action.remote,
          instance: action.instance,
          pipelineId: action.pipelineId,
          jobId: action.jobId ?? null,
        });
      }
    });
  }, [desktop, requestPipelineJump]);
  useEffect(() => {
    configurePipelineNotifier({
      translate: t,
      navigate: ({ repositoryPath, remote, instance, pipelineId, job, jobId }) => {
        requestPipelineJump({
          provider: "gitlab",
          repositoryPath,
          remote,
          instance,
          pipelineId,
          job,
          jobId: jobId ?? job?.id ?? null,
        });
      },
    });
    configureForgejoNotifier({
      translate: t,
      navigate: ({ repositoryPath, remote, instance, runId, jobId }) => {
        requestPipelineJump({
          provider: "forgejo",
          repositoryPath,
          remote,
          instance,
          pipelineId: runId,
          jobId: jobId ?? null,
        });
      },
    });
    return () => {
      configurePipelineNotifier({ navigate: null });
      configureForgejoNotifier({ navigate: null });
    };
  }, [t, requestPipelineJump]);
  function closeTab(path: string, confirmed = false) {
    if (busy || operations.current.has(path)) return;
    if (!confirmed && terminalCounts.current.has(terminalKeyForPath(path))) { setPendingClose({ path }); return; }
    setPendingClose(null);
    let next = closeRepositoryTab(session, path);
    // The next tab comes from the same bar, so closing a tab never jumps to another group.
    const visible = visibleTabs(next.tabs, groups);
    const index = tabs.findIndex((tab) => tab.repository.path === path);
    if (session.activePath === path && visible.length) next = { ...next, activePath: visible[Math.min(Math.max(index, 0), visible.length - 1)].repository.path };
    setSession(next);
    if (!next.tabs.length) setShowOpen(true);
    else if (next.activePath && next.activePath !== session.activePath) {
      const repository = next.tabs.find((tab) => tab.repository.path === next.activePath)!.repository;
      setPath(repository.path); setRecent((current) => rememberRepository(current, repository)); refreshRepository(repository.path);
    }
  }
  /** ⌘W / Ctrl+W: closes the active tab; closing the last one shows the repository picker. */
  const closeActiveTab = useRef(() => {});
  closeActiveTab.current = () => {
    if (busy || tourRef.current === "active" || document.querySelector("dialog[open]")) return;
    if (showOpen) { if (session.activePath) setShowOpen(false); return; }
    if (session.activePath) closeTab(session.activePath);
  };
  useEffect(() => {
    // On macOS the app menu owns ⌘W and forwards it as an event; elsewhere the webview gets Ctrl+W.
    const keys = (event: KeyboardEvent) => {
      if (modifierKey === "⌘" || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "w") return;
      event.preventDefault(); event.stopPropagation();
      closeActiveTab.current();
    };
    window.addEventListener("keydown", keys, true);
    if (!desktop) return () => window.removeEventListener("keydown", keys, true);
    let active = true, stop: (() => void) | undefined;
    void listen("close-tab", () => closeActiveTab.current())
      .then((unlisten) => { if (active) stop = unlisten; else unlisten(); }).catch((error) => showToast({ text: String(error), error: true }));
    return () => { active = false; stop?.(); window.removeEventListener("keydown", keys, true); };
  }, [desktop]);
  useEffect(() => {
    // ⌘N / Ctrl+N: opens the repository picker as a new tab. Preventing the default also stops WebView2 from opening a new window on Windows.
    const keys = (event: KeyboardEvent) => {
      const mac = modifierKey === "⌘";
      if (event.defaultPrevented || event.altKey || event.shiftKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "n") return;
      event.preventDefault(); event.stopPropagation();
      if (busy || event.repeat || tourRef.current === "active" || document.querySelector("dialog[open]")) return;
      setShowOpen(true);
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [busy]);
  useEffect(() => {
    // A Windows console stealing focus can trigger another refresh as soon as it closes.
    const windows = navigator.platform.startsWith("Win");
    let lastFocusRefresh = -Infinity;
    const refresh = () => {
      if (!session.activePath || showOpen) return;
      const now = performance.now();
      if (windows && now - lastFocusRefresh < 1500) return;
      lastFocusRefresh = now;
      refreshRepository(session.activePath);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [session.activePath, showOpen, refreshRepository]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (busy || !session.tabs.length || event.defaultPrevented || !event.ctrlKey || event.metaKey || event.altKey || (event.target instanceof Element && event.target.closest("dialog[open]"))) return;
      const backwards = event.key === "PageUp" || (event.key === "Tab" && event.shiftKey);
      if (!["Tab", "PageUp", "PageDown"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const cycle = tabs.length ? tabs : session.tabs;
      const index = cycle.findIndex((tab) => tab.repository.path === session.activePath);
      activate(cycle[(index + (backwards ? -1 : 1) + cycle.length) % cycle.length].repository.path);
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [busy, session, groups]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const index = groupShortcut(event);
      if (index === null || busy || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (index > groups.groups.length || (index === groups.groups.length && !session.tabs.some((tab) => !isGrouped(groups, tab.repository.path)))) return;
      event.preventDefault(); event.stopPropagation();
      void switchGroup(groups.groups[index]?.id ?? null);
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [busy, session, groups]);

  useEffect(() => {
    if (!desktop) return;
    let active = true, stop: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested((event) => {
      if (terminalCounts.current.size) { event.preventDefault(); setPendingClose({}); }
      else if (operations.current.size || activeCloneRef.current) { event.preventDefault(); showToast({ text: t("window.finishOperationBeforeClose"), error: true }); }
    }).then((unlisten) => { if (active) stop = unlisten; else unlisten(); }).catch((error) => showToast({ text: String(error), error: true }));
    return () => { active = false; stop?.(); };
  }, [desktop]);
  async function confirmClose() {
    if (!pendingClose || busy || (pendingClose.path ? operations.current.has(pendingClose.path) : operations.current.size > 0)) return;
    if (pendingClose.path && pendingClose.replaceWith) { void openRecentInTab(pendingClose.replaceWith, true); return; }
    if (pendingClose.path) { closeTab(pendingClose.path, true); return; }
    try { await getCurrentWindow().destroy(); }
    catch (error) { showToast({ text: String(error), error: true }); }
  }

  /** Shows a group's tab bar, opening its repositories that are not open yet; the others stay loaded. */
  async function switchGroup(id: string | null) {
    if (busy || opening.current) return;
    const group = groups.groups.find((entry) => entry.id === id) ?? null;
    let tabsNow = session.tabs;
    const missing = group?.paths.filter((path) => !tabsNow.some((tab) => tab.repository.path === path)) ?? [];
    if (missing.length && desktop) {
      opening.current = true; setOpeningBusy(true);
      try {
        const results = await Promise.allSettled(missing.map((path) => invoke<Repository | null>("open_repository", { path, defaultPath: null, language })));
        const opened = results.flatMap((result) => result.status === "fulfilled" && result.value ? [result.value] : []);
        const failures = results.flatMap((result, index) => result.status === "rejected" ? [`${missing[index]}: ${message(String(result.reason))}`] : []);
        tabsNow = [...tabsNow, ...opened.filter((repository) => !tabsNow.some((tab) => tab.repository.path === repository.path)).map((repository) => ({ repository, revision: 0 }))];
        setSession((current) => opened.reduce((state, repository) => state.tabs.some((tab) => tab.repository.path === repository.path) ? state : { ...state, tabs: [...state.tabs, { repository, revision: 0 }] }, current));
        if (failures.length) showToast({ error: true, title: t("groups.someRepositoriesUnavailable"), text: failures.join("\n") });
      } finally { opening.current = false; setOpeningBusy(false); }
    }
    const next = { ...groups, activeId: group?.id ?? null };
    setGroups(next);
    const target = groupTargetPath(group, next, tabsNow);
    if (target) { setSession((current) => activateRepositoryTab(current, target)); setShowOpen(false); setPath(target); }
    else setShowOpen(true);
  }
  function selectGroupRepository(path: string, forceNewTab = false) {
    if (session.tabs.some((tab) => tab.repository.path === path)) activate(path);
    else void openRepository(false, path, forceNewTab);
  }
  function saveGroup(value: { id?: string; name: string; paths: string[] }) {
    const next = saveRepoGroup(groups, value);
    setGroupDialog(null);
    if (next === groups) return;
    setGroups(next);
    // Like picking it in the switcher: its repositories open and its tab bar shows.
    setPendingGroup({ id: value.id ?? next.activeId });
  }
  function deleteGroup(group: RepoGroup) {
    const before = groups;
    setGroups(deleteRepoGroup(groups, group.id));
    showToast({ text: t("groups.deleted", { name: group.name }), action: { label: "common.cancel", run: () => setGroups(before) } });
  }
  const [pendingGroup, setPendingGroup] = useState<{ id: string | null } | null>(null);
  useEffect(() => { if (pendingGroup) { setPendingGroup(null); void switchGroup(pendingGroup.id); } }, [pendingGroup]);

  async function openRepository(browse: boolean, requestedPath = path, forceNewTab = false) {
    if (opening.current || busy || !desktop) return;
    opening.current = true; setOpeningBusy(true); setError("");
    try {
      const result = await invoke<Repository | null>("open_repository", { path: browse ? null : requestedPath, defaultPath: repository?.path ?? (path || null), language });
      if (result) acceptRepository(result, browse ? undefined : requestedPath, forceNewTab);
    } catch (cause) { setError(String(cause)); }
    finally { opening.current = false; setOpeningBusy(false); }
  }

  async function startClone(params: StartCloneParams) {
    if (activeCloneRef.current || !desktop) return;
    try { localStorage.setItem("gitilla.lastCloneParent", params.parent); } catch { /* ignore */ }
    const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `clone-${Date.now()}`;
    const destination = `${params.parent.replace(/[\\/]+$/, "")}/${params.name}`;
    const initialJob: ActiveCloneJob = {
      id,
      url: params.url,
      parent: params.parent,
      name: params.name,
      destination,
      startedAt: Date.now(),
      phase: "connecting",
      percent: null,
      received: null,
      speed: null,
      detail: "",
      logs: [],
      reachedPhaseOrder: 0,
      cancelling: false,
    };
    setCloneError("");
    setActiveClone(initialJob);
    const onProgress = new Channel<CloneProgressEvent>();
    onProgress.onmessage = (event) => {
      setActiveClone((current) => current && current.id === id ? applyCloneProgress(current, event) : current);
    };
    try {
      const result = await invoke<Repository>("clone_repository", {
        url: params.url,
        parent: params.parent,
        name: params.name,
        options: {
          branch: params.branch ?? null,
          depth: params.depth ?? null,
          recurseSubmodules: params.recurseSubmodules,
        },
        cloneId: id,
        onProgress,
      });
      setActiveClone(null);
      setCloneDraft((current) => ({ ...current, url: "", name: "", branch: "" }));
      const watchingClone = (showOpenRef.current && openModeRef.current === "clone") || tabsCountRef.current === 0;
      if (watchingClone) {
        acceptRepository(result);
      } else {
        setSession((current) => current.tabs.some((tab) => tab.repository.path === result.path)
          ? current
          : { ...current, tabs: [...current.tabs, { repository: result, revision: 0 }] });
        setRecent((current) => rememberRepository(current, result));
        showToast({
          text: t("clone.completed", { name: result.name }),
          action: {
            label: "common.open",
            run: () => {
              setSession((current) => activateRepositoryTab(current, result.path));
              setShowOpen(false);
              setPath(result.path);
            },
          },
        });
      }
    } catch (cause) {
      const text = String(cause);
      setActiveClone(null);
      if (text.includes("clone.error.cancelled")) {
        showToast({ text: t("clone.cancelled") });
        return;
      }
      setCloneError(text);
      if (!showOpenRef.current || openModeRef.current !== "clone") {
        showToast({
          error: true,
          title: t("clone.failedInBackground", { name: params.name }),
          text: message(text),
          action: {
            label: "clone.viewDetails",
            run: () => { setOpenMode("clone"); setShowOpen(true); },
          },
        });
      }
    }
  }

  function cancelActiveClone() {
    const job = activeCloneRef.current;
    if (!job || job.cancelling) return;
    setActiveClone((current) => current && current.id === job.id ? { ...current, cancelling: true } : current);
    void invoke("cancel_clone", { cloneId: job.id }).catch(() => {});
  }

  /** Opens a recent repository in place of the active tab, so the tab bar does not grow. */
  async function openRecentInTab(requestedPath: string, confirmed = false) {
    if (opening.current || busy || !desktop) return;
    const current = session.activePath;
    if (session.tabs.some((tab) => tab.repository.path === requestedPath) || !current) { selectGroupRepository(requestedPath); return; }
    if (operations.current.has(current)) return;
    if (!confirmed && terminalCounts.current.has(terminalKeyForPath(current))) { setPendingClose({ path: current, replaceWith: requestedPath }); return; }
    setPendingClose(null);
    opening.current = true; setOpeningBusy(true);
    try {
      const result = await invoke<Repository | null>("open_repository", { path: requestedPath, defaultPath: current, language });
      if (!result) return;
      setSession((state) => replaceRepositoryTab(state, current, result)); setShowOpen(false); setPath(result.path); setError("");
      setRecent((entries) => rememberRepository(entries.filter((entry) => entry.path !== requestedPath), result));
    } catch (cause) { showToast({ text: message(String(cause)), error: true }); }
    finally { opening.current = false; setOpeningBusy(false); }
  }

  const openDropped = useRef(openRepository);
  openDropped.current = openRepository;
  useEffect(() => {
    if (!desktop || !showOpen) return;
    let stop: (() => void) | undefined, active = true;
    void getCurrentWebview().onDragDropEvent(({ payload }) => {
      setDropping(payload.type === "over" || payload.type === "enter");
      if (!busy && payload.type === "drop" && payload.paths[0]) { setOpenMode("open"); void openDropped.current(false, payload.paths[0]); }
    }).then((unlisten) => { if (active) stop = unlisten; else unlisten(); }).catch(() => {});
    return () => { active = false; stop?.(); setDropping(false); };
  }, [desktop, showOpen, busy]);

  const viewGroup = t("menu.view");
  const extendedLogging = useExtendedLogging();
  const appUpdate = useAppUpdate();
  useEffect(() => startAutoUpdatePolling(), []);
  useEffect(() => {
    if (!desktop || restoring || whatsNewChecked.current || import.meta.env.VITE_GITILLA_SANDBOX) return;
    let cancelled = false;
    void Promise.all([loadCurrentVersion(), whenStartupAnimationDone()]).then(([currentVersion]) => {
      if (cancelled || whatsNewChecked.current || !currentVersion) return;
      whatsNewChecked.current = true;
      const decision = evaluateUpdateWhatsNew(getBundledChangelog(), {
        currentVersion,
        lastSeenVersion: readLastSeenVersion(),
        hasPriorInstall: hadPriorInstall(),
        showOnUpdate: getShowWhatsNewOnUpdate(),
      });
      if (decision.nextLastSeenVersion) {
        saveLastSeenVersion(decision.nextLastSeenVersion);
      }
      if (decision.shouldShow && !settingsOpenRef.current && tourRef.current !== "active") {
        setWhatsNew({ fromVersion: decision.fromVersion, afterUpdate: true });
      }
    });
    return () => { cancelled = true; };
  }, [desktop, restoring]);
  const runUpdateDownload = useCallback(async () => {
    const result = await downloadAndInstallUpdate();
    if (result.phase === "ready") {
      showToast({
        text: t("updates.readyToast", { version: formatVersion(result.version ?? "") }),
        action: { label: "updates.restart", run: () => void restartToUpdate() },
      });
    } else if (result.phase === "error") {
      showToast({
        error: true,
        title: t("updates.installFailedTitle"),
        text: result.error ?? t("updates.checkFailed"),
        action: { label: "updates.openReleases", run: () => void openReleasesPage() },
      });
    }
  }, [t]);
  const runManualUpdateCheck = useCallback(async () => {
    const result = await checkForUpdate({ silent: false });
    if (result.phase === "available" && result.version) {
      showToast({
        text: t("updates.availableToast", { version: formatVersion(result.version) }),
        action: { label: "updates.download", run: () => void runUpdateDownload() },
      });
    } else if (result.phase === "up-to-date") {
      showToast({ text: result.currentVersion ? t("updates.upToDateVersion", { version: formatVersion(result.currentVersion) }) : t("updates.upToDate") });
    } else if (result.phase === "error") {
      showToast({
        error: true,
        title: t("updates.checkFailedTitle"),
        text: result.error ?? t("updates.checkFailed"),
        action: { label: "updates.openReleases", run: () => void openReleasesPage() },
      });
    }
  }, [t, runUpdateDownload]);
  const updateCommand: Command = appUpdate.phase === "ready"
    ? { id: "app-update", label: t("updates.restartToUpdate"), group: viewGroup, icon: "refresh-cw", disabled: !desktop, run: () => void restartToUpdate() }
    : appUpdate.phase === "available" && appUpdate.version
      ? { id: "app-update", label: t("updates.updateTo", { version: formatVersion(appUpdate.version) }), group: viewGroup, icon: "arrow-down-to-line", disabled: !desktop, run: () => void runUpdateDownload() }
      : { id: "app-update", label: t("updates.checkForUpdates"), group: viewGroup, icon: "refresh-cw", disabled: !desktop || appUpdate.phase === "checking" || appUpdate.phase === "downloading", disabledReason: !desktop ? t("repository.openDesktopAppHint") : undefined, run: () => void runManualUpdateCheck() };
  const diagnosticsGroup = t("diagnostics.group");
  const diagnosticsFailed = (cause: unknown) => showToast({ text: message(String(cause)), error: true });
  const diagnosticsCommands: Command[] = [
    { id: "diagnostics-open", label: t("diagnostics.open"), group: diagnosticsGroup, icon: "file", disabled: !desktop, disabledReason: t("repository.openDesktopAppHint"), run: () => void openDiagnosticsLog().catch(diagnosticsFailed) },
    { id: "diagnostics-reveal", label: t("diagnostics.reveal"), group: diagnosticsGroup, icon: "folder-open", disabled: !desktop, disabledReason: t("repository.openDesktopAppHint"), run: () => void revealDiagnosticsLog().catch(diagnosticsFailed) },
    { id: "diagnostics-export", label: t("diagnostics.exportEllipsis"), group: diagnosticsGroup, icon: "arrow-down-to-line", disabled: !desktop, disabledReason: t("repository.openDesktopAppHint"), run: () => void exportDiagnosticsLog(language).then((path) => { if (path) showToast({ text: t("diagnostics.exported", { path }) }); }, diagnosticsFailed) },
    { id: "diagnostics-extended", label: t(extendedLogging ? "diagnostics.disableExtended" : "diagnostics.enableExtended"), group: diagnosticsGroup, icon: "settings-2", disabled: !desktop, disabledReason: t("repository.openDesktopAppHint"), run: () => void saveExtendedLogging(!extendedLogging).then(() => showToast({ text: t(extendedLogging ? "diagnostics.extendedDisabled" : "diagnostics.extendedEnabled") }), diagnosticsFailed) },
  ];
  const paletteCommands: Command[] = [
    { id: "zoom-in", label: t("zoom.in"), group: viewGroup, icon: "plus", shortcut: [modifierKey, "+"], disabled: zoom >= zoomLevels[zoomLevels.length - 1], disabledReason: t("zoom.alreadyMax"), run: () => setZoom((current) => stepZoom(current, 1)) },
    { id: "zoom-out", label: t("zoom.out"), group: viewGroup, icon: "minus", shortcut: [modifierKey, "-"], disabled: zoom <= zoomLevels[0], disabledReason: t("zoom.alreadyMin"), run: () => setZoom((current) => stepZoom(current, -1)) },
    themePaletteCommand(theme, setTheme, t, viewGroup),
    { id: "zoom-reset", label: t("zoom.reset"), group: viewGroup, icon: "undo-2", shortcut: [modifierKey, "0"], disabled: zoom === defaultZoom, disabledReason: t("zoom.alreadyDefault"), run: () => setZoom(defaultZoom) },
    { id: "fetch-all-repositories", label: t("tabs.fetchAll", { count: session.tabs.length }), group: t("menu.goTo"), icon: "refresh-cw", disabled: !session.tabs.length || busy, run: () => void fetchRepositories(session.tabs.map((tab) => tab.repository.path)) },
    { id: "open-recent", label: t("repository.openRecent"), group: t("menu.goTo"), icon: "folder-open", placeholder: t("repository.searchRecent"), empty: t("repository.noOtherRecent"), disabled: busy || !desktop || !recent.some((entry) => entry.path !== session.activePath), disabledReason: t("repository.noOtherRecent"), run: () => {},
      items: () => recent.filter((entry) => entry.path !== session.activePath).map((entry) => {
        const open = session.tabs.some((tab) => tab.repository.path === entry.path);
        return { id: `recent:${entry.path}`, label: entry.name, detail: [open ? t("repository.alreadyOpenInTab") : entry.branch, entry.openedAt ? formatRelativeTime(entry.openedAt, locale) : ""].filter(Boolean).join(" · "), search: entry.path, icon: "folder-git-2", run: () => void openRecentInTab(entry.path) };
      }) },
    ...(repository ? [{ id: "close", label: t("tabs.closeRepository", { name: repository.name }), icon: "x", disabled: busy || busyPaths.has(repository.path), run: () => closeTab(repository.path) }] : []),
    { id: "group-new", label: t("groups.newEllipsis"), group: t("groups.title"), icon: "layers", disabled: busy, run: () => setGroupDialog({ group: null }) },
    ...(activeGroup(groups) ? [{ id: "group-edit", label: t("groups.editEllipsis", { name: activeGroup(groups)!.name }), group: t("groups.title"), icon: "square-pen", disabled: busy, run: () => setGroupDialog({ group: activeGroup(groups) }) }] : []),
    { id: "group-view", label: groupViewOpen ? t("groups.hideView") : t("groups.showView"), group: viewGroup, icon: "layers", disabled: !repository, disabledReason: t("groups.openRepositoryForView"), run: () => setGroupViewOpen((value) => !value) },
    ...groups.groups.filter((group) => group.id !== groups.activeId).map((group) => ({ id: `group:${group.id}`, label: t("groups.switchTo", { name: group.name }), group: t("groups.title"), icon: "layers", disabled: busy, run: () => void switchGroup(group.id) })),
    ...session.tabs.filter((tab) => tab.repository.path !== session.activePath).map((tab) => ({ id: `switch:${tab.repository.path}`, label: t("tabs.switchTo", { name: tab.repository.name }), group: t("menu.goTo"), icon: "folder-git-2", shortcut: ["Ctrl", "Tab"], disabled: busy, run: () => activate(tab.repository.path) })),
    updateCommand,
    { id: "feature-tour", label: t("tour.start"), group: viewGroup, icon: "sparkles", run: startTour },
    { id: "app-whats-new", label: t("whatsNew.command"), group: viewGroup, icon: "sparkles", run: openWhatsNew },
    ...diagnosticsCommands,
  ];
  // The start page has no repository to act on: it offers opening one, tabs, groups, zoom and settings.
  const repositoryGroup = t("common.repository");
  const buildStartCommands = (): Command[] => [
    { id: "start-open", label: t("repository.openLocalEllipsis"), group: repositoryGroup, icon: "folder-open", disabled: busy || !desktop, disabledReason: t("repository.openDesktopAppHint"), run: () => { setOpenMode("open"); void openRepository(true); } },
    { id: "start-recent", label: t("repository.openRecent"), group: repositoryGroup, icon: "folder-git-2", placeholder: t("repository.searchRecent"), empty: t("repository.noRecent"), disabled: busy || !desktop || !recent.length, disabledReason: t("repository.noRecent"), run: () => {},
      items: () => recent.map((entry) => {
        const open = session.tabs.some((tab) => tab.repository.path === entry.path);
        return { id: `recent:${entry.path}`, label: entry.name, detail: [open ? t("repository.alreadyOpenInTab") : entry.branch, entry.openedAt ? formatRelativeTime(entry.openedAt, locale) : ""].filter(Boolean).join(" · "), search: entry.path, icon: "folder-git-2", run: () => { if (open) activate(entry.path); else void openRepository(false, entry.path); } };
      }) },
    { id: "start-clone", label: t("clone.repositoryEllipsis"), group: repositoryGroup, icon: "arrow-down-to-line", disabled: busy, run: () => setOpenMode("clone") },
    { id: "start-init", label: t("init.repositoryEllipsis"), group: repositoryGroup, icon: "file-plus", disabled: busy, run: () => setOpenMode("init") },
    ...(repository ? [{ id: "start-return", label: t("repository.returnToName", { name: repository.name }), group: t("menu.goTo"), icon: "arrow-left", disabled: busy, run: () => setShowOpen(false) }] : []),
    ...paletteCommands.filter((command) => /^(zoom-|theme$|switch:|group-new|group-edit|group:|app-update$|feature-tour$|app-whats-new$|diagnostics-)/.test(command.id)),
    { id: "settings", label: t("settings.title"), icon: "settings-2", run: () => openSettings() },
  ];

  // On macOS the window has no title bar: tabs and actions share one row beside the traffic lights.
  const macTitleBar = desktop && typeof navigator !== "undefined" && /Mac/.test(navigator.platform || navigator.userAgent);
  return (
    <StartTour.Provider value={startTour}>
    <div className={`app-shell ${repository ? "workspace-shell" : ""}${macTitleBar ? " mac-title-bar" : ""}`}>
      {(settingsOpen || typeof document === "undefined") && <ThemeSettings open={settingsOpen} onClose={() => setSettingsOpen(false)} selected={theme} onChange={setTheme} editorPreferences={editorPreferences} onEditorPreferencesChange={setEditorPreferences} panelPreferences={panelPreferences} onPanelPreferencesChange={setPanelPreferences} gitAccounts={gitAccounts} onGitAccountsChange={setGitAccounts} currentGitAccount={repository && !showOpen ? repositoryAccounts[repository.path] ?? null : null} repositoryPaths={[...new Set([...session.tabs.map((tab) => tab.repository.path), ...recent.map((entry) => entry.path)])]} initialSection={settingsSection} zoom={zoom} onZoomChange={setZoom} onOpenWhatsNew={openWhatsNew} />}
      <header className="app-header" data-tauri-drag-region inert={tour === "active"}>
        {(session.tabs.length > 0 || groups.groups.length > 0) && <GroupSwitcher state={groups} tabs={session.tabs} busy={busy} onSwitch={(id) => void switchGroup(id)} onSelectTab={activate} onNew={() => setGroupDialog({ group: null })} onEdit={(group) => setGroupDialog({ group })} />}
        {tabs.length ? <RepositoryTabs tabs={tabs} status={tabStatus} activePath={session.activePath} showOpen={showOpen} busy={busy} busyPaths={busyPaths} onSelect={activate} onClose={closeTab} onFetch={(paths) => void fetchRepositories(paths)} groupWorktrees={panelPreferences.groupWorktreeTabs} onGroupWorktreesChange={(groupWorktreeTabs) => setPanelPreferences((current) => ({ ...current, groupWorktreeTabs }))} /> : <strong className="app-wordmark">gitilla</strong>}
        {activeClone && (
          <button
            type="button"
            className="clone-tab-pill"
            data-active={showOpen && openMode === "clone"}
            aria-label={t("clone.tabTitle", { name: activeClone.name })}
            title={`${activeClone.name} · ${activeClone.url}`}
            onClick={() => { setOpenMode("clone"); setShowOpen(true); }}
          >
            <span className="clone-spinner" aria-hidden="true" />
            <span className="clone-tab-pill-name">{activeClone.name}</span>
            {activeClone.percent !== null && <span className="clone-tab-pill-pct">{activeClone.percent}%</span>}
          </button>
        )}
        <button className="icon-button open-repository" disabled={busy} onClick={() => setShowOpen((value) => !value || !repository)} aria-label={showOpen && repository ? t("repository.returnTo") : t("repository.openTitle")} title={showOpen && repository ? t("repository.returnTo") : t("repository.openTitle")}><Icon name={showOpen && repository ? "x" : "plus"} /></button>
        {panelPreferences.singleRowHeader ? <div id="workspace-toolbar-slot" className="header-toolbar-slot" data-tauri-drag-region /> : <div className="header-spacer" data-tauri-drag-region />}
        {desktop && appUpdate.phase === "available" && appUpdate.version && (
          <button type="button" className="update-pill" title={t("updates.updateTo", { version: formatVersion(appUpdate.version) })} onClick={() => void runUpdateDownload()}>
            <Icon name="arrow-down-to-line" size={12} />
            <span>{t("updates.updateShort", { version: formatVersion(appUpdate.version) })}</span>
          </button>
        )}
        {desktop && appUpdate.phase === "downloading" && (
          <button type="button" className="update-pill is-downloading" disabled aria-busy="true">
            <span className="clone-spinner" aria-hidden="true" />
            <span>{t("updates.downloadingShort")}</span>
            {appUpdate.percent !== null && <span className="update-pill-pct">{appUpdate.percent}%</span>}
          </button>
        )}
        {desktop && appUpdate.phase === "ready" && (
          <button type="button" className="update-pill is-ready" title={t("updates.restartToUpdate")} onClick={() => void restartToUpdate()}>
            <Icon name="refresh-cw" size={12} />
            <span>{t("updates.restartToUpdate")}</span>
          </button>
        )}
        {(!repository || showOpen) && desktop && appUpdate.currentVersion && appUpdate.phase !== "available" && appUpdate.phase !== "downloading" && appUpdate.phase !== "ready" && (
          <button type="button" className="header-version-chip" title={t("updates.openAboutHint", { version: formatVersion(appUpdate.currentVersion) })} onClick={() => openSettings("about")}>
            {formatVersion(appUpdate.currentVersion)}
          </button>
        )}
        {(!repository || showOpen) && <button className="icon-button" aria-label={t("settings.title")} title={t("settings.title")} onClick={() => openSettings()}><Icon name="settings-2" />{(appUpdate.phase === "available" || appUpdate.phase === "ready") && <span className={`update-indicator-dot${appUpdate.phase === "ready" ? " is-ready" : ""}`} aria-hidden="true" />}</button>}
      </header>
      <main className={repository ? "has-repository" : undefined} inert={tour === "active"}>
        {restoreFailures.length > 0 && <ToastSlot><aside className="session-warning" role="alert"><div><strong>{t("session.someRepositoriesUnavailable")}</strong><ul>{restoreFailures.map((failure) => <li key={failure.path}><code>{failure.path}</code><p>{message(failure.error)}</p></li>)}</ul></div><button className="icon-button" aria-label={t("common.close")} title={t("common.close")} onClick={() => setRestoreFailures([])}><Icon name="x" size={14} /></button></aside></ToastSlot>}
        {showOpen && <section className={`open-panel${dropping ? " open-panel-dropping" : ""}`} aria-labelledby="open-title" aria-busy={busy}>
          <div className={`start-header${openMode !== "open" ? " is-form" : ""}`}>
            {openMode !== "open" && <button className="icon-button" disabled={busy} aria-label={t("start.back")} title={t("start.back")} onClick={() => setOpenMode("open")}><Icon name="arrow-left" /></button>}
            <h1 id="open-title">{t(openMode === "init" ? "init.title" : openMode === "clone" ? (activeClone ? "clone.cloning" : "clone.fromUrl") : "start.title")}</h1>
            {openMode === "open" ? (
              <div className="start-actions" role="group" aria-label={t("common.repository")}>
                <button disabled={busy} aria-pressed={false} onClick={() => setOpenMode("init")}><Icon name="file-plus" size={14} />{t("init.action")}</button>
                <button disabled={busy} aria-pressed={false} onClick={() => { setCloneError(""); setOpenMode("clone"); }}><Icon name="arrow-down-to-line" size={14} />{activeClone ? t("clone.cloning") : t("start.clone")}</button>
                <button className="primary" disabled={busy || !desktop} onClick={() => { setOpenMode("open"); void openRepository(true); }}><Icon name="folder-open" size={14} />{openingBusy ? t("repository.opening") : t("start.openFolder")}</button>
              </div>
            ) : !(openMode === "clone" && activeClone) ? (
              <div className="mode-switch" role="group" aria-label={t("common.repository")}>
                <button type="button" aria-pressed={openMode === "clone"} onClick={() => setOpenMode("clone")}><Icon name="arrow-down-to-line" size={13} />{t("start.clone")}</button>
                <button type="button" aria-pressed={openMode === "init"} onClick={() => setOpenMode("init")}><Icon name="file-plus" size={13} />{t("init.action")}</button>
              </div>
            ) : null}
          </div>
          {restoring ? <p className="intro" role="status">{t("session.restoring")}</p> : openMode !== "open" ? (
            <CloneForm
              mode={openMode}
              desktop={desktop}
              recentPaths={[...session.tabs.map((tab) => tab.repository.path), ...recent.map((entry) => entry.path)]}
              activeClone={activeClone}
              draft={cloneDraft}
              onDraftChange={setCloneDraft}
              error={cloneError}
              onClearError={() => setCloneError("")}
              onStartClone={(params) => void startClone(params)}
              onCancelClone={cancelActiveClone}
              onContinueInBackground={repository ? () => setShowOpen(false) : null}
              onBack={() => setOpenMode("open")}
              onOpen={acceptRepository}
            />
          ) : <>
          <StartPage recent={recent} tabs={session.tabs} status={tabStatus} busy={busy} desktop={desktop} onOpen={(target) => void openRepository(false, target)} onActivate={activate}
            onClone={(url) => { setCloneError(""); setCloneDraft((current) => ({ ...current, url, name: cloneName(url) })); setOpenMode("clone"); }} onRemove={(target) => setRecent((current) => current.filter((item) => item.path !== target))} />
          {!desktop && <p className="notice">{t("repository.openDesktopAppHint")}</p>}
          {error && <div className="error" id="open-error" role="alert"><strong>{t("repository.error.openFailed")}</strong><p>{message(error)}</p></div>}
          </>}
        </section>}
        {session.tabs.length > 0 && <FileViewProvider repositoryPath={session.activePath ?? session.tabs[0].repository.path}>
        {session.tabs.map((tab, index) => { const familyKey = tabKeyFor(tab, index); return <div id={`repository-panel-${index}`} key={familyKey} className="repository-workspace" role="tabpanel" aria-labelledby={`repository-tab-${index}`} hidden={showOpen || session.activePath !== tab.repository.path}>
          <Suspense fallback={<div role="status">{t("common.loading")}</div>}>
            <RepositoryWorkspace familyKey={familyKey} groupViewOpen={groupViewOpen} onGroupViewChange={setGroupViewOpen} groupView={!showOpen && session.activePath === tab.repository.path ? <GroupPanel state={groups} tabs={session.tabs} activePath={session.activePath} busyPaths={busyPaths} revision={tab.revision} onSelect={selectGroupRepository} onSwitch={(id) => void switchGroup(id)} onNew={() => setGroupDialog({ group: null })} onEdit={(group) => setGroupDialog({ group })} onDelete={deleteGroup} onOperation={reportOperation} onRefreshPath={refreshRepository} /> : null} onTerminalStateChange={reportTerminals} active={!showOpen && tour !== "active" && session.activePath === tab.repository.path} onOperationChange={reportOperation} onStatusChange={reportStatus} onBranchChange={reportBranchChange} paletteCommands={paletteCommands} onAccountStateChange={reportAccountState} onSettings={openSettings} editorPreferences={editorPreferences} onSplitConnectorsChange={(splitConnectors) => setEditorPreferences((current) => ({ ...current, splitConnectors }))} onWordWrapChange={(wordWrap) => setEditorPreferences((current) => ({ ...current, wordWrap }))} commitPanelInMenu={panelPreferences.commitPanelInMenu} compactGraph={panelPreferences.compactGraph} headerToolbar={panelPreferences.singleRowHeader} gitAccounts={gitAccounts} repositoryPath={tab.repository.path} repositoryName={tab.rootName ?? tab.repository.name} initialBranch={tab.repository.branch} gitDir={tab.repository.gitDir} bare={tab.repository.bare} refreshRevision={tab.revision} onRefresh={() => refreshRepository(tab.repository.path)} onOpen={() => setShowOpen(true)} onOpenRepository={(target) => selectGroupRepository(target, true)} onOpenRepositoryInPlace={(target) => void openRecentInTab(target)} onSwitchWorktree={(target) => void switchWorktreeInTab(tab.repository.path, target)} onWorktreeRemoved={(removedPath, switchToPath) => void handleWorktreeRemoved(tab.repository.path, removedPath, switchToPath)} pipelineJump={pipelineJump?.repositoryPath === tab.repository.path ? pipelineJump : null} onPipelineJumpHandled={clearPipelineJump} />
            {tour === "invite" && session.activePath === tab.repository.path && !showOpen && !restoring && !settingsOpen && !whatsNew && <TourInvite start={startTour} dismiss={closeTour} />}
          </Suspense>
        </div>; })}
        </FileViewProvider>}
        {groupDialog && <GroupDialog group={groupDialog.group} tabs={session.tabs} onSave={saveGroup} onClose={() => setGroupDialog(null)} />}
        {!session.tabs.length && !restoring && !recent.length && openMode === "open" && <aside className="empty-state"><BrandMark size={32} /><h2>{t("repository.noneOpen")}</h2><p>{t("welcome.description")}</p></aside>}
      </main>
      {pendingClose && <ConfirmDialog title={t("window.terminateTerminalsTitle")} description={t("window.terminateTerminalsDescription")} confirm={t("window.terminateAndClose")} busy={busy || (pendingClose.path ? busyPaths.has(pendingClose.path) : busyPaths.size > 0)} onConfirm={() => void confirmClose()} onClose={() => setPendingClose(null)} />}
      {whatsNew && <WhatsNewDialog currentVersion={appUpdate.currentVersion} fromVersion={whatsNew.fromVersion} afterUpdate={whatsNew.afterUpdate} onClose={() => setWhatsNew(null)} />}
      <CommandPalette active={(showOpen || !repository) && !restoring && tour !== "active"} commands={buildStartCommands} />
      <Toasts />
      {tour === "active" && <FeatureTour dismiss={closeTour} />}
    </div>
    </StartTour.Provider>
  );
}

export default App;
