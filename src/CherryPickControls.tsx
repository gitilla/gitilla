import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Commit } from "./HistoryGraph";
import { useI18n } from "./i18n";
import "./RepositoryDialogs.css";

export type CherryPickState = { active: boolean; conflicts: number; detail: string };
type Request = { commits: Commit[]; head: string; branch: string };

export function CherryPickDialog({ request, busy, error, onClose, onSubmit }: { request: Request; busy: boolean; error: string; onClose: () => void; onSubmit: () => void }) {
  const { t, message } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null;
    element.showModal(); element.querySelector<HTMLButtonElement>(".primary")?.focus();
    return () => { element.close(); previous?.focus(); };
  }, []);
  return <dialog ref={dialog} className="git-dialog" aria-labelledby="cherry-pick-title" onKeyDown={(event) => event.stopPropagation()} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (!busy) onSubmit(); }}>
      <h2 id="cherry-pick-title">{t("Cherry-pick su {branch}", { branch: request.branch })}</h2>
      <p>{t("I commit saranno copiati sul branch corrente in questo ordine:")}</p>
      <ol className="cherry-pick-commits">{request.commits.map((commit) => <li key={commit.id}><code>{commit.id.slice(0, 7)}</code> {commit.subject}</li>)}</ol>
      <p className="hint">{t("Il branch sorgente resta invariato. La directory di lavoro deve essere pulita.")}</p>
      {error && <p className="error" role="alert">{message(error)}</p>}
      <fieldset disabled={busy}><footer><button type="button" onClick={onClose}>{t("Annulla")}</button><button className="primary">{busy ? t("Attendi…") : t("Cherry-pick")}</button></footer></fieldset>
    </form>
  </dialog>;
}

export function CherryPickProgress({ state, busy, onAction, onWorktree }: { state: CherryPickState; busy: boolean; onAction: (action: "continue" | "skip" | "abort") => void; onWorktree: () => void }) {
  const { t } = useI18n();
  return <section className="cherry-pick-progress" aria-label={t("Cherry-pick in corso")}>
    <strong>{t("Cherry-pick in corso")}</strong>
    <p>{state.conflicts ? t("Risolvi i conflitti nel tuo editor e aggiungi i file risolti allo stage con git add. Poi premi Continua.") : t("Controlla lo stage prima di continuare. Se il commit è vuoto o già applicato, premi Salta commit.")}</p>
    <div><button disabled={busy} onClick={onWorktree}>{t("Mostra modifiche")}</button><button disabled={busy || state.conflicts > 0} onClick={() => onAction("continue")}>{t("Continua")}</button><button disabled={busy} onClick={() => onAction("skip")}>{t("Salta commit")}</button><button disabled={busy} onClick={() => onAction("abort")}>{t("Annulla cherry-pick")}</button></div>
    <small>{t("Annulla ripristina il branch prima della sequenza. Salta scarta le modifiche del commit corrente.")}</small>
  </section>;
}

export default function useCherryPick({ repositoryPath, refreshRevision, bare, operation, busy, onBusyChange, onRefresh, onWorktree }: {
  repositoryPath: string; refreshRevision: number; bare: boolean; operation: { current: boolean }; busy: boolean;
  onBusyChange: (value: boolean) => void; onRefresh: () => void; onWorktree: () => void;
}) {
  const { t, message } = useI18n();
  const [state, setState] = useState<CherryPickState | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    if (bare) { setChecking(false); return; }
    let active = true; setChecking(true);
    invoke<CherryPickState>("repository_cherry_pick", { path: repositoryPath, action: "status", ids: [], expectedHead: "", expectedBranch: "" })
      .then((value) => { if (active) setState(value); })
      .catch((cause) => { if (active) { setState(null); setError(String(cause)); } })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [repositoryPath, refreshRevision, bare]);
  async function run(action: "start" | "continue" | "skip" | "abort") {
    if (operation.current || busy || (action === "start" && !request)) return;
    operation.current = true; onBusyChange(true); setError(""); setNotice("");
    try {
      const result = await invoke<CherryPickState>("repository_cherry_pick", { path: repositoryPath, action, ids: request?.commits.map((commit) => commit.id) ?? [], expectedHead: request?.head ?? "", expectedBranch: request?.branch ?? "" });
      setState(result); setRequest(null); setError(result.detail);
      if (!result.active) setNotice(action === "abort" ? t("Cherry-pick annullato.") : t("Cherry-pick completato."));
      onWorktree();
    } catch (cause) { setError(String(cause)); }
    finally { operation.current = false; onBusyChange(false); onRefresh(); }
  }
  return {
    active: !!state?.active,
    disabled: bare || busy || checking || !state || state.active,
    open(commits: Commit[], head: string | null, branch: string | null) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch) return;
      setError(""); setNotice(""); setRequest({ commits, head, branch });
    },
    progress: <>
      {state?.active && <CherryPickProgress state={state} busy={busy || checking} onAction={(action) => void run(action)} onWorktree={onWorktree} />}
      {!request && (error || notice) && <div className="cherry-pick-notice" role={error ? "alert" : "status"}><p>{error ? message(error) : notice}</p><button onClick={() => { setError(""); setNotice(""); }}>{t("Chiudi")}</button></div>}
    </>,
    dialog: request && <CherryPickDialog request={request} busy={busy} error={error} onClose={() => { if (!operation.current) { setRequest(null); setError(""); } }} onSubmit={() => void run("start")} />,
  };
}
