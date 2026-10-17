import { useEffect, useRef, useState } from "react";
import "./CommitForm.css";
import { Icon, WipButton } from "./WorkspaceControls";

export default function CommitForm({ staged, conflicts, pending, loading, onCommit, branch }: {
  branch: string; staged: number; conflicts: number; pending: boolean; loading: boolean; onCommit: (summary: string, description: string) => Promise<void>;
}) {
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const remaining = 72 - Array.from(summary).length;
  const reason = pending ? "Creazione commit…" : loading ? "Attendi l’aggiornamento" : conflicts ? "Risolvi i conflitti prima del commit" : !staged ? "Aggiungi file allo stage" : !summary.trim() ? "Scrivi un riepilogo" : "";
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!form.current?.offsetParent || event.defaultPrevented || event.repeat || !(event.metaKey || event.ctrlKey) || event.altKey || (event.target instanceof Element && event.target.closest("dialog[open]"))) return;
      if (event.shiftKey && event.key.toLowerCase() === "m") { event.preventDefault(); title.current?.focus(); }
      else if (!event.shiftKey && event.key === "Enter") { event.preventDefault(); form.current.requestSubmit(); }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return <form ref={form} className="commit-form" aria-labelledby="commit-form-title" aria-busy={pending} onSubmit={async (event) => {
    event.preventDefault();
    if (reason || submitting.current) return;
    submitting.current = true; setError("");
    try { await onCommit(summary, description); setSummary(""); setDescription(""); title.current?.focus({ preventScroll: true }); }
    catch (cause) { setError(String(cause)); }
    finally { submitting.current = false; }
  }}>
    <header><h2 id="commit-form-title"><Icon name="git-commit-horizontal" />Commit to {branch}</h2><WipButton label="Generate commit message" icon="sparkles" className="icon-only generate-message" /></header>
    <fieldset disabled={pending}>
      <div className="commit-summary-field"><label className="sr-only" htmlFor="commit-summary">Riepilogo del commit</label><input ref={title} id="commit-summary" value={summary} placeholder="Commit summary" autoComplete="off" spellCheck={false} aria-describedby="commit-summary-count" onChange={(event) => setSummary(event.target.value)} onKeyDown={(event) => {
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); body.current?.focus(); }
      }} /><span id="commit-summary-count" className={remaining < 0 ? "commit-length-warning" : ""} title="72 caratteri consigliati; puoi superarli">{remaining}</span></div>
      <label className="sr-only" htmlFor="commit-description">Descrizione del commit</label><textarea ref={body} id="commit-description" value={description} placeholder="Add an optional description…" rows={3} spellCheck={false} onChange={(event) => setDescription(event.target.value)} />
      <div className="commit-options"><WipButton label="Amend last commit" className="amend-option" /><kbd>⌘ ↵</kbd></div>
      {error && <div className="commit-error" role="alert"><strong>Commit non creato</strong><p>{error}</p></div>}
      <button className="create-commit" type="submit" disabled={!!reason} title={reason || "Crea commit (⌘/Ctrl+Invio)"}><Icon name="check" />{pending ? "Creazione commit…" : `Commit ${staged} staged ${staged === 1 ? "file" : "files"}`}</button>
    </fieldset>
    <div className="commit-author-settings"><WipButton label="Commit author" icon="user-round" /><WipButton label="Signed commit" icon="shield-check" /></div>
  </form>;
}
