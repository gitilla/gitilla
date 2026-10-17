import { LanguageSelector, useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import "./App.css";
import "./themes.css";
import ThemeSettings from "./ThemeSettings";
import { applyTheme, savedTheme } from "./themes";
import RepositoryWorkspace from "./RepositoryWorkspace";
import CloneForm from "./CloneForm";
import { Icon, WipButton } from "./WorkspaceControls";

export type Repository = {
  name: string;
  path: string;
  gitDir: string;
  branch: string | null;
  head: string | null;
  bare: boolean;
};

function App() {
  const { t, message, language } = useI18n();
  const [theme, setTheme] = useState(savedTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem("gitilla.theme", theme); } catch { /* Theme selection works without storage. */ }
  }, [theme]);
  const [repository, setRepository] = useState<Repository | null>(null);
  const [showOpen, setShowOpen] = useState(true);
  const [cloning, setCloning] = useState(false);
  const [openRevision, setOpenRevision] = useState(0);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [path, setPath] = useState(() => {
    try { return localStorage.getItem("gitilla.lastRepositoryPath") ?? ""; }
    catch { return ""; }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const opening = useRef(false);
  const desktop = isTauri();

  function acceptRepository(result: Repository) {
    setRepository(result); setShowOpen(false); setOpenRevision((value) => value + 1); setPath(result.path);
    try { localStorage.setItem("gitilla.lastRepositoryPath", result.path); }
    catch { /* L’apertura resta disponibile se lo storage locale è disabilitato. */ }
  }

  const refreshRepository = () => setRefreshRevision((value) => value + 1);
  useEffect(() => {
    window.addEventListener("focus", refreshRepository);
    return () => window.removeEventListener("focus", refreshRepository);
  }, []);

  async function openRepository(browse: boolean) {
    if (opening.current) return;
    opening.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<Repository | null>("open_repository", {
        path: browse ? null : path,
        defaultPath: repository?.path ?? (path || null),
        language,
      });
      if (result) {
        acceptRepository(result);
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      opening.current = false;
      setBusy(false);
    }
  }

  return (
    <div className={`app-shell ${repository ? "workspace-shell" : ""}`}>
      <ThemeSettings open={settingsOpen} onClose={() => setSettingsOpen(false)} selected={theme} onChange={setTheme} />
      <header className="app-header">
        <Icon name="git-fork" /><strong>Gitilla</strong>
        {repository && <div className="repository-tab"><Icon name="folder-git-2" /><span title={repository.path}>{repository.name}</span><WipButton label={t("Close repository tab")} icon="x" className="icon-only" /></div>}
        <button className="icon-button open-repository" disabled={busy} onClick={() => setShowOpen((value) => !value)} aria-label={showOpen && repository ? t("Torna al repository") : t("Apri repository")} title={showOpen && repository ? t("Torna al repository") : t("Apri repository")}><Icon name={showOpen && repository ? "x" : "plus"} /></button>
        <div className="header-spacer" />
        <LanguageSelector />
        <button className="icon-button" aria-label={t("Settings")} title={t("Settings")} onClick={() => setSettingsOpen(true)}><Icon name="settings-2" /></button>
        <WipButton label={t("Search anything")} icon="search" className="global-search" /><kbd>⌘ K</kbd>
        <WipButton label={t("Notifications")} icon="bell" className="icon-only" />
      </header>
      <main className={repository ? "has-repository" : undefined}>
        {showOpen && <section className="open-panel" aria-labelledby="open-title" aria-busy={busy}>
          <div className="eyebrow">{t("IL TUO CODICE, DA QUI")}</div>
          <div className="open-tabs" role="group" aria-label={t("Repository")}><button disabled={busy} aria-pressed={!cloning} onClick={() => setCloning(false)}>{t("Apri")}</button><button disabled={busy} aria-pressed={cloning} onClick={() => setCloning(true)}>{t("Clona da URL")}</button></div>
          <h1 id="open-title">{t(cloning ? "Clona da URL" : "Apri un repository locale")}</h1>
          {cloning ? <CloneForm desktop={desktop} busy={busy} onBusyChange={setBusy} onOpen={acceptRepository} /> : <>
          <p className="intro">{t("Scegli una cartella Git già presente sul tuo computer per iniziare.")}</p>
          <button className="primary browse" disabled={busy || !desktop} onClick={() => openRepository(true)}>
            <span aria-hidden="true">▱</span> {busy ? t("Apertura in corso…") : t("Sfoglia cartelle…")}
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
            <p className="hint" id="path-hint">{t("La cartella verrà verificata prima dell’apertura.")}</p>
          </form>
          {!desktop && <p className="notice">{t("Apri Gitilla come applicazione desktop per accedere ai repository locali.")}</p>}
          {error && <div className="error" id="open-error" role="alert"><strong>{t("Apertura non riuscita")}</strong><p>{message(error)}</p></div>}
          </>}
        </section>}
        {repository ? (
          <div className="repository-workspace" hidden={showOpen}>
            <RepositoryWorkspace onSettings={() => setSettingsOpen(true)} key={`${repository.path}:${openRevision}`} repositoryPath={repository.path} repositoryName={repository.name} initialBranch={repository.branch} gitDir={repository.gitDir} bare={repository.bare} refreshRevision={refreshRevision} onRefresh={refreshRepository} onOpen={() => setShowOpen(true)} />
          </div>
        ) : (
          <aside className="empty-state"><span aria-hidden="true">⑂</span><h2>{t("Un punto di partenza per il tuo progetto")}</h2><p>{t("Quando apri un repository, qui trovi il percorso, il branch e il commit corrente.")}</p></aside>
        )}
      </main>
    </div>
  );
}

export default App;
