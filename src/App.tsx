import { useI18n } from "./i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import "./App.css";
import "./themes.css";
import ThemeSettings, { type SettingsSection } from "./ThemeSettings";
import { applyTheme, savedTheme, systemDarkQuery } from "./themes";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import ConfirmDialog from "./ConfirmDialog";
import Toasts, { ToastSlot, showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import RepositoryWorkspace from "./RepositoryWorkspace";
import BrandMark from "./BrandMark";
import CloneForm from "./CloneForm";
import { Icon } from "./WorkspaceControls";
import { modifierKey, type Command } from "./CommandPalette";
import { defaultZoom, readZoom, setAppliedZoom, stepZoom, zoomLevels, zoomShortcut } from "./zoom";

import RepositoryTabs from "./RepositoryTabs";
import { GroupDialog, GroupPanel, GroupSwitcher } from "./RepoGroupViews";
import { activeGroup, deleteRepoGroup, followActivePath, groupShortcut, groupTargetPath, isGrouped, readRepoGroups, saveRepoGroup, visibleTabs, type RepoGroup, type RepoGroups } from "./repoGroups";
import { defaultEditorPreferences, readEditorPreferences, type EditorPreferences } from "./editorPreferences";
import { defaultPanelPreferences, readPanelPreferences, type PanelPreferences } from "./panelPreferences";
import { readGitAccounts, type GitAccount, type RepositoryGitAccount } from "./gitAccounts";
import { activateRepositoryTab, addRepositoryTab, closeRepositoryTab, loadRepositoryPreferences, rememberRepository, restoreRepositoryTabs, type Repository, type RepositoryTabsState } from "./repositorySession";
export type { Repository } from "./repositorySession";

function App() {
  const { t, message, language, locale } = useI18n();
  const [theme, setTheme] = useState(savedTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const openSettings = useCallback((section: SettingsSection = "general") => { setSettingsSection(section); setSettingsOpen(true); }, []);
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
  const [session, setSession] = useState<RepositoryTabsState>({ tabs: [], activePath: null });
  const [recent, setRecent] = useState(preferences.recent);
  const [restoring, setRestoring] = useState(desktop && preferences.session.paths.length > 0);
  const [restoreFailures, setRestoreFailures] = useState<{ path: string; error: string }[]>([]);
  const [showOpen, setShowOpen] = useState(true);
  const [openMode, setOpenMode] = useState<"open" | "clone" | "init">("open");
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
  const [pendingClose, setPendingClose] = useState<{ path?: string } | null>(null);
  const operations = useRef(new Set<string>());
  const opening = useRef(false);
  const busy = openingBusy || restoring;
  const repository = session.tabs.find((tab) => tab.repository.path === session.activePath)?.repository ?? null;

  const reportOperation = useCallback((path: string, pending: boolean) => {
    if (pending) operations.current.add(path); else operations.current.delete(path);
    setBusyPaths(new Set(operations.current));
  }, []);
  useEffect(() => { if (!restoring) setGroups((current) => followActivePath(current, session.activePath)); }, [restoring, session.activePath]);
  const tabs = visibleTabs(session.tabs, groups);
  const refreshRepository = useCallback((path: string) => setSession((current) => ({ ...current, tabs: current.tabs.map((tab) => tab.repository.path === path ? { ...tab, revision: tab.revision + 1 } : tab) })), []);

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

  function acceptRepository(result: Repository, requestedPath?: string) {
    setSession((current) => addRepositoryTab(current, result)); setShowOpen(false); setPath(result.path); setError("");
    setRecent((current) => rememberRepository(current.filter((entry) => entry.path !== requestedPath), result));
  }
  function activate(path: string) {
    if (busy) return;
    setSession((current) => activateRepositoryTab(current, path)); setShowOpen(false);
    const result = session.tabs.find((tab) => tab.repository.path === path)?.repository;
    if (result) { setPath(path); setRecent((current) => rememberRepository(current, result)); }
  }
  function closeTab(path: string, confirmed = false) {
    if (busy || operations.current.has(path)) return;
    if (!confirmed && terminalCounts.current.has(path)) { setPendingClose({ path }); return; }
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
  useEffect(() => {
    const refresh = () => { if (session.activePath && !showOpen) refreshRepository(session.activePath); };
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
      else if (operations.current.size) { event.preventDefault(); showToast({ text: t("Completa o annulla l’operazione in corso prima di chiudere la finestra."), error: true }); }
    }).then((unlisten) => { if (active) stop = unlisten; else unlisten(); }).catch((error) => showToast({ text: String(error), error: true }));
    return () => { active = false; stop?.(); };
  }, [desktop]);
  async function confirmClose() {
    if (!pendingClose || busy || (pendingClose.path ? operations.current.has(pendingClose.path) : operations.current.size > 0)) return;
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
        if (failures.length) showToast({ error: true, title: t("Alcuni repository del gruppo non sono disponibili."), text: failures.join("\n") });
      } finally { opening.current = false; setOpeningBusy(false); }
    }
    const next = { ...groups, activeId: group?.id ?? null };
    setGroups(next);
    const target = groupTargetPath(group, next, tabsNow);
    if (target) { setSession((current) => activateRepositoryTab(current, target)); setShowOpen(false); setPath(target); }
    else setShowOpen(true);
  }
  function selectGroupRepository(path: string) {
    if (session.tabs.some((tab) => tab.repository.path === path)) activate(path);
    else void openRepository(false, path);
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
    showToast({ text: t("Gruppo {name} eliminato. I repository restano aperti.", { name: group.name }), action: { label: "Annulla", run: () => setGroups(before) } });
  }
  const [pendingGroup, setPendingGroup] = useState<{ id: string | null } | null>(null);
  useEffect(() => { if (pendingGroup) { setPendingGroup(null); void switchGroup(pendingGroup.id); } }, [pendingGroup]);

  async function openRepository(browse: boolean, requestedPath = path) {
    if (opening.current || busy || !desktop) return;
    opening.current = true; setOpeningBusy(true); setError("");
    try {
      const result = await invoke<Repository | null>("open_repository", { path: browse ? null : requestedPath, defaultPath: repository?.path ?? (path || null), language });
      if (result) acceptRepository(result, browse ? undefined : requestedPath);
    } catch (cause) { setError(String(cause)); }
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

  const viewGroup = t("Vista");
  const paletteCommands: Command[] = [
    { id: "zoom-in", label: t("Aumenta zoom"), group: viewGroup, icon: "plus", shortcut: [modifierKey, "+"], disabled: zoom >= zoomLevels[zoomLevels.length - 1], disabledReason: t("Lo zoom è già al massimo."), run: () => setZoom((current) => stepZoom(current, 1)) },
    { id: "zoom-out", label: t("Riduci zoom"), group: viewGroup, icon: "minus", shortcut: [modifierKey, "-"], disabled: zoom <= zoomLevels[0], disabledReason: t("Lo zoom è già al minimo."), run: () => setZoom((current) => stepZoom(current, -1)) },
    { id: "zoom-reset", label: t("Ripristina zoom"), group: viewGroup, icon: "undo-2", shortcut: [modifierKey, "0"], disabled: zoom === defaultZoom, disabledReason: t("Lo zoom è già al 100%."), run: () => setZoom(defaultZoom) },
    ...(repository ? [{ id: "close", label: t("Chiudi repository {name}", { name: repository.name }), icon: "x", disabled: busy || busyPaths.has(repository.path), run: () => closeTab(repository.path) }] : []),
    { id: "group-new", label: t("Nuovo gruppo di repository…"), group: t("Gruppi"), icon: "layers", disabled: busy, run: () => setGroupDialog({ group: null }) },
    ...(activeGroup(groups) ? [{ id: "group-edit", label: t("Modifica gruppo {name}…", { name: activeGroup(groups)!.name }), group: t("Gruppi"), icon: "square-pen", disabled: busy, run: () => setGroupDialog({ group: activeGroup(groups) }) }] : []),
    { id: "group-view", label: groupViewOpen ? t("Nascondi vista gruppo") : t("Mostra vista gruppo"), group: viewGroup, icon: "layers", disabled: !repository, disabledReason: t("Apri un repository per vedere la vista gruppo."), run: () => setGroupViewOpen((value) => !value) },
    ...groups.groups.filter((group) => group.id !== groups.activeId).map((group) => ({ id: `group:${group.id}`, label: t("Passa al gruppo {name}", { name: group.name }), group: t("Gruppi"), icon: "layers", disabled: busy, run: () => void switchGroup(group.id) })),
    ...session.tabs.filter((tab) => tab.repository.path !== session.activePath).map((tab) => ({ id: `switch:${tab.repository.path}`, label: t("Passa a {name}", { name: tab.repository.name }), group: t("Vai a"), icon: "folder-git-2", shortcut: ["Ctrl", "Tab"], disabled: busy, run: () => activate(tab.repository.path) })),
  ];

  // On macOS the window has no title bar: tabs and actions share one row beside the traffic lights.
  const macTitleBar = desktop && typeof navigator !== "undefined" && /Mac/.test(navigator.platform || navigator.userAgent);
  return (
    <div className={`app-shell ${repository ? "workspace-shell" : ""}${macTitleBar ? " mac-title-bar" : ""}`}>
      <ThemeSettings open={settingsOpen} onClose={() => setSettingsOpen(false)} selected={theme} onChange={setTheme} editorPreferences={editorPreferences} onEditorPreferencesChange={setEditorPreferences} panelPreferences={panelPreferences} onPanelPreferencesChange={setPanelPreferences} gitAccounts={gitAccounts} onGitAccountsChange={setGitAccounts} currentGitAccount={repository && !showOpen ? repositoryAccounts[repository.path] ?? null : null} initialSection={settingsSection} zoom={zoom} onZoomChange={setZoom} />
      <header className="app-header" data-tauri-drag-region>
        <span className="app-brand" title="Gitilla"><BrandMark /><span className="sr-only">Gitilla</span></span>
        {(session.tabs.length > 0 || groups.groups.length > 0) && <GroupSwitcher state={groups} tabs={session.tabs} busy={busy} onSwitch={(id) => void switchGroup(id)} onSelectTab={activate} onNew={() => setGroupDialog({ group: null })} onEdit={(group) => setGroupDialog({ group })} />}
        {tabs.length ? <RepositoryTabs tabs={tabs} activePath={session.activePath} showOpen={showOpen} busy={busy} busyPaths={busyPaths} onSelect={activate} onClose={closeTab} /> : <strong className="app-wordmark">gitilla</strong>}
        <button className="icon-button open-repository" disabled={busy} onClick={() => setShowOpen((value) => !value)} aria-label={showOpen && repository ? t("Torna al repository") : t("Apri repository")} title={showOpen && repository ? t("Torna al repository") : t("Apri repository")}><Icon name={showOpen && repository ? "x" : "plus"} /></button>
        {panelPreferences.singleRowHeader ? <div id="workspace-toolbar-slot" className="header-toolbar-slot" data-tauri-drag-region /> : <div className="header-spacer" data-tauri-drag-region />}
        {(!repository || showOpen) && <button className="icon-button" aria-label={t("Settings")} title={t("Settings")} onClick={() => openSettings()}><Icon name="settings-2" /></button>}
      </header>
      <main className={repository ? "has-repository" : undefined}>
        {restoreFailures.length > 0 && <ToastSlot><aside className="session-warning" role="alert"><div><strong>{t("Alcuni repository non sono disponibili.")}</strong><ul>{restoreFailures.map((failure) => <li key={failure.path}><code>{failure.path}</code><p>{message(failure.error)}</p></li>)}</ul></div><button className="icon-button" aria-label={t("Chiudi")} title={t("Chiudi")} onClick={() => setRestoreFailures([])}><Icon name="x" size={14} /></button></aside></ToastSlot>}
        {showOpen && <section className={`open-panel${dropping ? " open-panel-dropping" : ""}`} aria-labelledby="open-title" aria-busy={busy}>
          <div className="open-tabs" role="group" aria-label={t("Repository")}><button disabled={busy} aria-pressed={openMode === "open"} onClick={() => setOpenMode("open")}>{t("Apri")}</button><button disabled={busy} aria-pressed={openMode === "clone"} onClick={() => setOpenMode("clone")}>{t("Clona da URL")}</button><button disabled={busy} aria-pressed={openMode === "init"} onClick={() => setOpenMode("init")}>{t("Inizializza")}</button></div>
          <h1 id="open-title">{t(openMode === "init" ? "Inizializza un repository locale" : openMode === "clone" ? "Clona da URL" : "Apri un repository locale")}</h1>
          {restoring ? <p className="intro" role="status">{t("Ripristino dei repository aperti…")}</p> : openMode !== "open" ? <CloneForm key={openMode} mode={openMode} desktop={desktop} busy={busy} onBusyChange={setOpeningBusy} onOpen={acceptRepository} /> : <>
          {recent.length > 0 && <section className="recent-repositories" aria-labelledby="recent-repositories-title"><h2 id="recent-repositories-title">{t("Repository recenti")}</h2><ul>{recent.map((entry) => <li key={entry.path}><button className="recent-repository" disabled={busy || !desktop} title={entry.path} onClick={() => void openRepository(false, entry.path)}><Icon name="folder-git-2" /><span><strong>{entry.name}</strong>{(entry.branch || entry.openedAt) && <small className="recent-repository-meta">{entry.branch && <em>{entry.branch}</em>}{entry.branch && entry.openedAt ? " · " : ""}{entry.openedAt ? formatRelativeTime(entry.openedAt, locale) : ""}</small>}<small>{entry.path}</small></span><Icon name="arrow-right" size={14} /></button><button className="icon-button" disabled={busy} aria-label={t("Rimuovi {name} dai recenti", { name: entry.name })} title={t("Rimuovi {name} dai recenti", { name: entry.name })} onClick={() => setRecent((current) => current.filter((item) => item.path !== entry.path))}><Icon name="x" size={12} /></button></li>)}</ul></section>}
          <p className="intro">{t("Scegli una cartella Git già presente sul tuo computer per iniziare.")}</p>
          <button className="primary browse" disabled={busy || !desktop} onClick={() => openRepository(true)}>
            <Icon name="folder-open" /> {busy ? t("Apertura in corso…") : t("Sfoglia cartelle…")}
          </button>
          <div className="separator"><span>{t("oppure inserisci il percorso")}</span></div>
          <form onSubmit={(event) => { event.preventDefault(); void openRepository(false); }}>
            <label htmlFor="repository-path">{t("Percorso del repository")}</label>
            <div className="path-row">
              <input id="repository-path" value={path} onChange={(event) => setPath(event.target.value)}
                placeholder="/percorso/al/repository" autoComplete="off" spellCheck={false}
                disabled={busy || !desktop} aria-describedby={error ? "open-error" : "path-hint"} />
              <button type="submit" disabled={busy || !desktop || !path.trim()}>{t("Apri")}</button>
            </div>
            <p className="hint" id="path-hint">{t("La cartella verrà verificata prima dell’apertura.")} {desktop && t("Puoi anche trascinarla nella finestra.")}</p>
          </form>
          {!desktop && <p className="notice">{t("Apri Gitilla come applicazione desktop per accedere ai repository locali.")}</p>}
          {error && <div className="error" id="open-error" role="alert"><strong>{t("Apertura non riuscita")}</strong><p>{message(error)}</p></div>}
          </>}
        </section>}
        {session.tabs.map((tab, index) => <div id={`repository-panel-${index}`} key={tab.repository.path} className="repository-workspace" role="tabpanel" aria-labelledby={`repository-tab-${index}`} hidden={showOpen || session.activePath !== tab.repository.path}>
          <RepositoryWorkspace groupViewOpen={groupViewOpen} onGroupViewChange={setGroupViewOpen} groupView={!showOpen && session.activePath === tab.repository.path ? <GroupPanel state={groups} tabs={session.tabs} activePath={session.activePath} busyPaths={busyPaths} revision={tab.revision} onSelect={selectGroupRepository} onSwitch={(id) => void switchGroup(id)} onNew={() => setGroupDialog({ group: null })} onEdit={(group) => setGroupDialog({ group })} onDelete={deleteGroup} onOperation={reportOperation} onRefreshPath={refreshRepository} /> : null} onTerminalStateChange={reportTerminals} active={!showOpen && session.activePath === tab.repository.path} onOperationChange={reportOperation} paletteCommands={paletteCommands} onAccountStateChange={reportAccountState} onSettings={openSettings} editorPreferences={editorPreferences} commitPanelInMenu={panelPreferences.commitPanelInMenu} compactGraph={panelPreferences.compactGraph} headerToolbar={panelPreferences.singleRowHeader} gitAccounts={gitAccounts} repositoryPath={tab.repository.path} repositoryName={tab.repository.name} initialBranch={tab.repository.branch} gitDir={tab.repository.gitDir} bare={tab.repository.bare} refreshRevision={tab.revision} onRefresh={() => refreshRepository(tab.repository.path)} onOpen={() => setShowOpen(true)} />
        </div>)}
        {groupDialog && <GroupDialog group={groupDialog.group} tabs={session.tabs} onSave={saveGroup} onClose={() => setGroupDialog(null)} />}
        {!session.tabs.length && !restoring && !recent.length && <aside className="empty-state"><BrandMark size={32} /><h2>{t("Nessun repository aperto")}</h2><p>{t("Apri una cartella Git o clonane una da URL per vedere qui branch, commit e modifiche.")}</p></aside>}
      </main>
      {pendingClose && <ConfirmDialog title={t("Terminare i terminali e chiudere?")} description={t("I processi dei terminali verranno interrotti e l’output delle sessioni chiuse verrà perso. L’operazione non può essere annullata.")} confirm={t("Termina e chiudi")} busy={busy || (pendingClose.path ? busyPaths.has(pendingClose.path) : busyPaths.size > 0)} onConfirm={() => void confirmClose()} onClose={() => setPendingClose(null)} />}
      <Toasts />
    </div>
  );
}

export default App;
