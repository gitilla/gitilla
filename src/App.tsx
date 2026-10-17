import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import "./App.css";
import RepositoryWorkspace from "./RepositoryWorkspace";
import KeyboardHelp from "./KeyboardHelp";

type Repository = {
  name: string;
  path: string;
  gitDir: string;
  branch: string | null;
  head: string | null;
  bare: boolean;
};

function App() {
  const [repository, setRepository] = useState<Repository | null>(null);
  const [showOpen, setShowOpen] = useState(true);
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
      });
      if (result) {
        setRepository(result);
        setShowOpen(false);
        setOpenRevision((value) => value + 1);
        setPath(result.path);
        try { localStorage.setItem("gitilla.lastRepositoryPath", result.path); }
        catch { /* L’apertura resta disponibile se lo storage locale è disabilitato. */ }
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      opening.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <span className="brand-mark" aria-hidden="true">⑂</span>
        <strong>gitilla</strong>
        <span className="header-label">Repository locali</span>
        <KeyboardHelp />
      </header>
      <main className={repository ? "has-repository" : undefined}>
        {repository && <div className="repo-header"><div><div className="repository-heading"><span className="success-dot" /> Repository aperto</div><h1>{repository.name}</h1><p className="repo-path">{repository.path}</p></div><div className="repo-header-actions"><details className="repo-metadata"><summary aria-label="Informazioni sul repository" title="Informazioni sul repository">ⓘ</summary><div><strong>{repository.bare ? "Repository bare" : "Directory di lavoro"}</strong><p>{repository.path}</p><p>Directory Git: <code>{repository.gitDir}</code></p></div></details><button disabled={busy} onClick={() => setShowOpen((value) => !value)}>{showOpen ? "Chiudi apertura" : "Cambia repository"}</button></div></div>}
        {showOpen && <section className="open-panel" aria-labelledby="open-title" aria-busy={busy}>
          <div className="eyebrow">IL TUO CODICE, DA QUI</div>
          <h1 id="open-title">Apri un repository locale</h1>
          <p className="intro">Scegli una cartella Git già presente sul tuo computer per iniziare.</p>
          <button className="primary browse" disabled={busy || !desktop} onClick={() => openRepository(true)}>
            <span aria-hidden="true">▱</span> {busy ? "Apertura in corso…" : "Sfoglia cartelle…"}
          </button>
          <div className="separator"><span>oppure inserisci il percorso</span></div>
          <form onSubmit={(event) => { event.preventDefault(); void openRepository(false); }}>
            <label htmlFor="repository-path">Percorso del repository</label>
            <div className="path-row">
              <input id="repository-path" value={path} onChange={(event) => setPath(event.target.value)}
                placeholder="/percorso/al/repository" autoComplete="off" spellCheck={false}
                disabled={busy || !desktop} aria-describedby={error ? "open-error" : "path-hint"} />
              <button type="submit" disabled={busy || !desktop || !path.trim()}>Apri</button>
            </div>
            <p className="hint" id="path-hint">La cartella verrà verificata prima dell’apertura.</p>
          </form>
          {!desktop && <p className="notice">Apri Gitilla come applicazione desktop per accedere ai repository locali.</p>}
          {error && <div className="error" id="open-error" role="alert"><strong>Apertura non riuscita</strong><p>{error}</p></div>}
        </section>}
        {repository ? (
          <div className="repository-workspace" hidden={showOpen}>
            <RepositoryWorkspace key={`${repository.path}:${openRevision}`} repositoryPath={repository.path} refreshRevision={refreshRevision} onRefresh={refreshRepository} />
          </div>
        ) : (
          <aside className="empty-state"><span aria-hidden="true">⑂</span><h2>Un punto di partenza per il tuo progetto</h2><p>Quando apri un repository, qui trovi il percorso, il branch e il commit corrente.</p></aside>
        )}
      </main>
    </div>
  );
}

export default App;
