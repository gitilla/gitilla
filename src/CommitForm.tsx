import { useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import "./CommitForm.css";
import { Icon, WipButton } from "./WorkspaceControls";

export default function CommitForm({ staged, conflicts, pending, loading, onCommit, branch }: {
  branch: string; staged: number; conflicts: number; pending: boolean; loading: boolean; onCommit: (summary: string, description: string) => Promise<void>;
}) {
  const { t, message } = useI18n();
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const remaining = 72 - Array.from(summary).length;
  const reason = pending ? t("Creazione commit…") : loading ? t("Attendi l’aggiornamento") : conflicts ? t("Risolvi i conflitti prima del commit") : !staged ? t("Aggiungi file allo stage") : !summary.trim() ? t("Scrivi un riepilogo") : "";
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
    <header><h2 id="commit-form-title"><Icon name="git-commit-horizontal" />{t("Commit to")}{" "}{branch}</h2><WipButton label={t("Generate commit message")} icon="sparkles" className="icon-only generate-message" /></header>
    <fieldset disabled={pending}>
      <div className="commit-summary-field"><label className="sr-only" htmlFor="commit-summary">{t("Riepilogo del commit")}</label><input ref={title} id="commit-summary" value={summary} placeholder={t("Commit summary")} autoComplete="off" spellCheck={false} aria-describedby="commit-summary-count" onChange={(event) => setSummary(event.target.value)} onKeyDown={(event) => {
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); body.current?.focus(); }
      }} /><span id="commit-summary-count" className={remaining < 0 ? "commit-length-warning" : ""} title={t("72 caratteri consigliati; puoi superarli")}>{remaining}</span></div>
      <label className="sr-only" htmlFor="commit-description">{t("Descrizione del commit")}</label><textarea ref={body} id="commit-description" value={description} placeholder={t("Add an optional description…")} rows={3} spellCheck={false} onChange={(event) => setDescription(event.target.value)} />
      <div className="commit-options"><WipButton label={t("Amend last commit")} className="amend-option" /><kbd>⌘ ↵</kbd></div>
      {error && <div className="commit-error" role="alert"><strong>{t("Commit non creato")}</strong><p>{message(error)}</p></div>}
      <button className="create-commit" type="submit" disabled={!!reason} title={reason || t("Crea commit (⌘/Ctrl+Invio)")}><Icon name="check" />{pending ? t("Creazione commit…") : t(staged === 1 ? "Commit {count} staged file" : "Commit {count} staged files", { count: staged })}</button>
    </fieldset>
    <div className="commit-author-settings"><WipButton label={t("Commit author")} icon="user-round" /><WipButton label={t("Signed commit")} icon="shield-check" /></div>
  </form>;
}
