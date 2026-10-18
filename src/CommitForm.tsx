import { useI18n } from "./i18n";
import { useEffect, useId, useRef, useState } from "react";
import "./CommitForm.css";
import { Icon, WipButton } from "./WorkspaceControls";
import { invoke } from "@tauri-apps/api/core";
import type { CommitDetails } from "./CommitDetailsPanel";
import { LayoutDetails, useLayoutSection } from "./LayoutPreferences";

export default function CommitForm({ staged, unstaged = 0, conflicts, pending, loading, onCommit, branch, repositoryPath, head }: {
  repositoryPath: string; head: string | null; branch: string; staged: number; unstaged?: number; conflicts: number; pending: boolean; loading: boolean; onCommit: (summary: string, description: string, amendHead: string | null, stageAll?: boolean) => Promise<void>;
}) {
  const { t, message } = useI18n();
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionOpen, setDescriptionOpen] = useLayoutSection("commit:description", false);
  const [error, setError] = useState("");
  const [amendHead, setAmendHead] = useState<string | null>(null);
  const [loadingMessage, setLoadingMessage] = useState(false);
  const draft = useRef<{ summary: string; description: string; descriptionOpen: boolean } | null>(null);
  const request = useRef(0);
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const length = Array.from(summary).length;
  const remaining = 72 - length;
  const reason = pending ? t("Creazione commit…") : loading || loadingMessage ? t("Attendi l’aggiornamento") : amendHead && amendHead !== head ? t("Il commit corrente è cambiato. Ricarica il messaggio prima dell’amend.") : conflicts ? t("Risolvi i conflitti prima del commit") : !staged && !amendHead ? t("Aggiungi file allo stage") : !summary.trim() ? t("Scrivi un riepilogo") : "";
  const canStageAll = !staged && unstaged > 0 && !amendHead && !conflicts && !pending && !loading && !loadingMessage && !!summary.trim();
  useEffect(() => () => { ++request.current; }, []);
  async function submit(stageAll: boolean) {
    if ((stageAll ? !canStageAll : !!reason) || submitting.current) return;
    submitting.current = true; setError("");
    try { await onCommit(summary, description, amendHead, stageAll); setSummary(""); setDescription(""); setAmendHead(null); draft.current = null; title.current?.focus({ preventScroll: true }); }
    catch (cause) { setError(String(cause)); }
    finally { submitting.current = false; }
  }
  async function toggleAmend(checked: boolean) {
    const id = ++request.current; setError("");
    if (!checked) {
      setAmendHead(null); setLoadingMessage(false);
      if (draft.current) { setSummary(draft.current.summary); setDescription(draft.current.description); setDescriptionOpen(draft.current.descriptionOpen); draft.current = null; }
      return;
    }
    if (!head) return;
    draft.current = { summary, description, descriptionOpen }; setLoadingMessage(true); setAmendHead(head);
    try {
      const details = await invoke<CommitDetails>("repository_commit_details", { path: repositoryPath, commitId: head });
      if (id !== request.current) return;
      const body = details.message.split("\n").slice(1).join("\n").trim();
      setSummary(details.subject); setDescription(body);
      if (body) setDescriptionOpen(true);
    } catch (cause) { if (id === request.current) { setError(String(cause)); setAmendHead(null); draft.current = null; } }
    finally { if (id === request.current) setLoadingMessage(false); }
  }
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!form.current?.offsetParent || event.defaultPrevented || event.repeat || !(event.metaKey || event.ctrlKey) || event.altKey || (event.target instanceof Element && event.target.closest("dialog[open]"))) return;
      if (event.shiftKey && event.key.toLowerCase() === "m") { event.preventDefault(); title.current?.focus(); }
      else if (!event.shiftKey && event.key === "Enter") { event.preventDefault(); form.current.requestSubmit(); }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return <form ref={form} className="commit-form" aria-labelledby={`${formId}-commit-form-title`} aria-busy={pending} onSubmit={async (event) => {
    event.preventDefault();
    await submit(!!reason && canStageAll);
  }}>
    <header><h2 id={`${formId}-commit-form-title`}><Icon name="git-commit-horizontal" />{t("Commit to")}{" "}{branch}</h2><WipButton label={t("Generate commit message")} icon="sparkles" className="icon-only generate-message" /></header>
    <fieldset disabled={pending || loadingMessage}>
      <div className="commit-summary-field"><label className="sr-only" htmlFor={`${formId}-commit-summary`}>{t("Riepilogo del commit")}</label><input ref={title} id={`${formId}-commit-summary`} value={summary} placeholder={t("Commit summary")} autoComplete="off" spellCheck={false} aria-describedby={`${formId}-commit-summary-count ${formId}-commit-ready-hint`} onChange={(event) => setSummary(event.target.value)} onKeyDown={(event) => {
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); setDescriptionOpen(true); requestAnimationFrame(() => body.current?.focus()); }
      }} /><span id={`${formId}-commit-summary-count`} className={remaining < 0 ? "commit-length-warning" : ""} title={t("72 caratteri consigliati; puoi superarli")}>{remaining}</span><span className="commit-length-meter" aria-hidden="true"><i className={length > 72 ? "over" : length > 50 ? "long" : ""} style={{ width: `${Math.min(length / 72, 1) * 100}%` }} /></span></div>
      <LayoutDetails className="commit-description" section="commit:description" defaultOpen={false}>
        <summary><Icon name="chevron-down" size={14} /><span>{t("Descrizione del commit")}</span>{description.trim() && <span className="commit-description-preview">{description.trim().split("\n")[0]}</span>}</summary>
        <label className="sr-only" htmlFor={`${formId}-commit-description`}>{t("Descrizione del commit")}</label><textarea ref={body} id={`${formId}-commit-description`} value={description} placeholder={t("Add an optional description…")} rows={3} spellCheck={false} onChange={(event) => setDescription(event.target.value)} />
      </LayoutDetails>
      <div className="commit-options"><label className="amend-checkbox"><input type="checkbox" checked={!!amendHead} disabled={!head || pending || loading} onChange={(event) => void toggleAmend(event.target.checked)} />{t("Amend last commit")}</label><kbd>⌘ ↵</kbd></div>
      {amendHead && <p className="amend-warning">{t("Riscrive l’ultimo commit e include lo stage. Se è già pubblicato, coordina la modifica con chi collabora.")}</p>}
      {error && <div className="commit-error" role="alert"><strong>{t("Commit non creato")}</strong><p>{message(error)}</p></div>}
      <p id={`${formId}-commit-ready-hint`} className="commit-ready-hint">{reason || t("Pronto per il commit")}</p>
      <button className="create-commit" type="submit" disabled={!!reason} title={reason || t("Crea commit (⌘/Ctrl+Invio)")}><Icon name="check" />{pending ? t("Creazione commit…") : amendHead ? t("Amend ultimo commit") : t(staged === 1 ? "Commit {count} staged file" : "Commit {count} staged files", { count: staged })}</button>
      {!staged && unstaged > 0 && !amendHead && <button className="stage-all-commit" type="button" disabled={!canStageAll} title={t("Mette in stage tutte le modifiche e crea il commit (⌘/Ctrl+Invio)")} onClick={() => void submit(true)}><Icon name="check" />{t("Stage di {count} file e commit", { count: unstaged })}</button>}
    </fieldset>
    <div className="commit-author-settings"><WipButton label={t("Signed commit")} icon="shield-check" /></div>
  </form>;
}
