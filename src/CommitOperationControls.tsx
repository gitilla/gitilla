import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Commit } from "./HistoryGraph";
import { fuzzyMatch } from "./fuzzy";
import { branchColorIndex, remoteBranchName } from "./graph";
import { nextItemIndex } from "./keyboard";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import { showToast } from "./Toasts";
import "./RepositoryDialogs.css";

export type CommitOperationKind = "cherry-pick" | "revert" | "rebase" | "merge";
export type CommitOperationState = { kind: CommitOperationKind | null; active: boolean; conflicts: number; detail: string };
export type MergeSource = { ref: string; name: string; remote: boolean };
type Request = { kind: CommitOperationKind; commits: Commit[]; head: string; branch: string; onto?: string; interactive?: boolean; sources?: MergeSource[] };

export function MergeDialog({ request, busy, error, onClose, onSubmit }: { request: Request; busy: boolean; error: string; onClose: () => void; onSubmit: (source: string) => void }) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState(request.onto ?? request.sources?.[0]?.ref ?? "");
  const [filter, setFilter] = useState("");
  const listId = useId();
  useEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null;
    element.showModal(); element.querySelector<HTMLElement>("input")?.focus();
    return () => { element.close(); previous?.focus(); };
  }, []);
  const sources = (request.sources ?? []).flatMap((item) => { const match = fuzzyMatch(item.name, filter); return match ? [{ ...item, match }] : []; });
  const selectedIndex = sources.findIndex((item) => item.ref === source);
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onKeyDown={(event) => event.stopPropagation()} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (!busy && source) onSubmit(source); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="git-merge" size={14} /></span><div><h2 id={titleId}>{t("Merge")}</h2><p>{t("Sei su")} <code style={{ "--lane": `var(--lane-${branchColorIndex(request.branch)})` } as CSSProperties}>{request.branch}</code></p></div></header>
      <fieldset disabled={busy}><div className="ref-picker"><label className="ref-filter"><Icon name="search" size={14} /><input role="combobox" aria-label={t("Branch da unire")} aria-expanded="true" aria-controls={listId} aria-activedescendant={selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined} placeholder={t("Cerca branch o tag…")} value={filter} autoComplete="off" spellCheck={false} onChange={(event) => { setFilter(event.target.value); const first = (request.sources ?? []).find((item) => fuzzyMatch(item.name, event.target.value)); setSource(first?.ref ?? ""); }} onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const next = nextItemIndex(selectedIndex, sources.length, event.key === "ArrowUp");
        if (sources[next]) { setSource(sources[next].ref); document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" }); }
      }} /></label><div className="ref-list" id={listId} role="listbox" aria-label={t("Branch da unire")}>
        {[false, true].map((remote) => sources.some((item) => item.remote === remote) && <div role="group" aria-label={t(remote ? "Remoti" : "Locali")} key={String(remote)}><div className="ref-group" aria-hidden="true">{t(remote ? "Remoti" : "Locali")}</div>{sources.map((item, index) => item.remote === remote && <div id={`${listId}-${index}`} key={item.ref} className="ref-option" role="option" aria-selected={source === item.ref} onClick={() => { if (!busy) setSource(item.ref); }} onDoubleClick={() => { if (!busy) onSubmit(item.ref); }}><span className="ref-dot" style={{ "--lane": `var(--lane-${branchColorIndex(item.remote ? remoteBranchName(item.name) : item.name)})` } as CSSProperties} /><span className="ref-name">{[...item.name].map((char, position) => item.match.marks.includes(position) ? <mark key={position}>{char}</mark> : char)}</span></div>)}</div>)}
        {!sources.length && <p className="ref-empty">{t("Nessun risultato per “{query}”", { query: filter })}</p>}
      </div></div></fieldset>
      <p className="hint">{t("Avanza il branch quando possibile; altrimenti crea un commit di merge. La directory di lavoro deve essere pulita.")}</p>
      {error && <p className="error" role="alert">{message(error)}</p>}
      <fieldset disabled={busy}><footer><button type="button" onClick={onClose}>{t("Annulla")}</button><button className="primary" disabled={!source}>{busy ? t("Attendi…") : t("Merge")}</button></footer></fieldset>
    </form>
  </dialog>;
}

const dirtyMergeError = "Salva o metti in stash le modifiche locali prima del merge.";
type MergeMode = "start" | "fast-forward" | "no-ff";
type BlockedMerge = { request: Request; mode: MergeMode };
const shortRef = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, "");

/** Local changes stop a merge before it starts: say so plainly and offer the way out. */
export function MergeBlockedDialog({ blocked, busy, error, onClose, onShowChanges, onStashAndMerge }: { blocked: BlockedMerge; busy: boolean; error: string; onClose: () => void; onShowChanges: () => void; onStashAndMerge: () => void }) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null;
    element.showModal(); element.querySelector<HTMLElement>("button.primary")?.focus();
    return () => { element.close(); previous?.focus(); };
  }, []);
  const source = shortRef(blocked.request.onto ?? "");
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onKeyDown={(event) => event.stopPropagation()} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form aria-busy={busy} onSubmit={(event) => { event.preventDefault(); onStashAndMerge(); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="git-merge" size={14} /></span><div><h2 id={titleId}>{t("Merge non avviato")}</h2><p><code style={{ "--lane": `var(--lane-${branchColorIndex(source)})` } as CSSProperties}>{source}</code> {t("in")} <code style={{ "--lane": `var(--lane-${branchColorIndex(blocked.request.branch)})` } as CSSProperties}>{blocked.request.branch}</code></p></div></header>
      <p className="dialog-note is-warning"><Icon name="info" size={14} />{t("Ci sono modifiche locali non salvate in un commit. Git non avvia il merge finché la directory di lavoro non è pulita.")}</p>
      <p className="hint">{t("Stash e merge mette da parte tutte le modifiche, inclusi i file non tracciati, e poi esegue il merge. Dopo potrai riapplicarle con Pop.")}</p>
      {error && <p className="error" role="alert">{message(error)}</p>}
      <fieldset disabled={busy}><footer><button type="button" onClick={onClose}>{t("Annulla")}</button><button type="button" onClick={onShowChanges}>{t("Mostra modifiche")}</button><button className="primary">{busy ? t("Attendi…") : t("Stash e merge")}</button></footer></fieldset>
    </form>
  </dialog>;
}

export function CommitOperationDialog({ request, busy, error, onClose, onSubmit }: { request: Request; busy: boolean; error: string; onClose: () => void; onSubmit: (mainline: number | null, commits: Commit[]) => void }) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const reverting = request.kind === "revert";
  const rebasing = request.kind === "rebase";
  const [commits, setCommits] = useState(request.commits);
  useEffect(() => setCommits(request.commits), [request]);
  const parents = reverting && request.commits[0]?.parents.length > 1 ? request.commits[0].parents : [];
  const [parent, setParent] = useState("");
  useEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null;
    element.showModal(); element.querySelector<HTMLElement>("input, .primary")?.focus();
    return () => { element.close(); previous?.focus(); };
  }, []);
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onKeyDown={(event) => event.stopPropagation()} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (!busy && (!parents.length || parent)) onSubmit(parents.length ? Number(parent) : null, commits); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name={rebasing ? "git-branch" : reverting ? "undo-2" : "git-commit-horizontal"} size={14} /></span><h2 id={titleId}>{rebasing ? t(request.interactive ? "Rebase interattivo di {branch}" : "Rebase di {branch}", { branch: request.branch }) : reverting ? t("Revert su {branch}", { branch: request.branch }) : t("Cherry-pick su {branch}", { branch: request.branch })}</h2></header>
      <p>{rebasing ? t("I commit verranno riscritti a partire da {onto}:", { onto: request.onto?.slice(0, 7) ?? "" }) : reverting ? t("Un nuovo commit annullerà le modifiche del commit selezionato:") : t("I commit saranno copiati sul branch corrente in questo ordine:")}</p>
      <ol className="cherry-pick-commits">{commits.map((commit, index) => <li key={commit.id}><code>{commit.id.slice(0, 7)}</code> {commit.subject}{rebasing && request.interactive && <span><button type="button" disabled={busy || index === 0} aria-label={t("Sposta commit in alto")} title={t("Sposta commit in alto")} onClick={() => setCommits((items) => { const next = [...items]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })}><Icon name="arrow-up-from-line" size={14} /></button><button type="button" disabled={busy || index === commits.length - 1} aria-label={t("Sposta commit in basso")} title={t("Sposta commit in basso")} onClick={() => setCommits((items) => { const next = [...items]; [next[index], next[index + 1]] = [next[index + 1], next[index]]; return next; })}><Icon name="arrow-down-to-line" size={14} /></button></span>}</li>)}</ol>
      <p className="hint">{rebasing ? t("Il rebase riscrive gli SHA dei commit selezionati. La directory di lavoro deve essere pulita.") : reverting ? t("La cronologia esistente resta invariata. La directory di lavoro deve essere pulita.") : t("Il branch sorgente resta invariato. La directory di lavoro deve essere pulita.")}</p>
      {parents.length > 0 && <fieldset disabled={busy}><div className="reset-modes" role="radiogroup" aria-label={t("Genitore di riferimento del merge")}>{parents.map((id, index) => <label className="reset-mode" key={id}><input type="radio" name={`${titleId}-parent`} value={index + 1} checked={parent === String(index + 1)} onChange={(event) => setParent(event.target.value)} /><span>{t("Genitore {number}", { number: index + 1 })} · <code>{id.slice(0, 7)}</code></span></label>)}</div><p>{t("Il revert annulla le modifiche introdotte dal merge rispetto al genitore scelto. Questo influisce anche sui merge futuri.")}</p></fieldset>}
      {error && <p className="error" role="alert">{message(error)}</p>}
      <fieldset disabled={busy}><footer><button type="button" onClick={onClose}>{t("Annulla")}</button><button className="primary" disabled={(parents.length > 0 && !parent) || !commits.length}>{busy ? t("Attendi…") : rebasing ? t("Avvia rebase") : reverting ? t("Revert commit") : t("Cherry-pick")}</button></footer></fieldset>
    </form>
  </dialog>;
}

export function CommitOperationProgress({ state, busy, onAction, onWorktree }: { state: CommitOperationState; busy: boolean; onAction: (action: "continue" | "skip" | "abort") => void; onWorktree: () => void }) {
  const { t, message } = useI18n();
  const reverting = state.kind === "revert";
  const rebasing = state.kind === "rebase";
  const merging = state.kind === "merge";
  const title = merging ? t("Merge in corso") : rebasing ? t("Rebase in corso") : reverting ? t("Revert in corso") : t("Cherry-pick in corso");
  const abortHelp = merging ? t("Annulla riporta il branch allo stato precedente al merge.") : rebasing ? t("Annulla riporta il branch allo stato precedente al rebase. Salta esclude il commit corrente.") : reverting ? t("Annulla ripristina il branch prima del revert. Salta scarta le modifiche del commit corrente.") : t("Annulla ripristina il branch prima della sequenza. Salta scarta le modifiche del commit corrente.");
  // A state bar, not a message: it stays while the operation is open and holds its actions.
  return <section className={`operation-bar${state.conflicts ? " is-conflicted" : ""}`} aria-label={title}>
    <span className="dialog-glyph"><Icon name={merging ? "git-merge" : "git-branch"} size={14} /></span>
    <div className="operation-bar-text">
      <strong>{title}{state.conflicts > 0 && <span className="operation-bar-count">{t("Conflitti: {count}", { count: state.conflicts })}</span>}</strong>
      <p>{state.conflicts ? t("Seleziona i file in conflitto e risolvili nell’app. Poi premi Continua.") : merging ? t("Controlla lo stage, poi premi Continua per creare il commit di merge.") : t("Controlla lo stage prima di continuare. Se il commit è vuoto o già applicato, premi Salta commit.")}</p>
      {state.detail && <p className="operation-bar-detail" role="alert">{message(state.detail)}</p>}
    </div>
    <div className="operation-bar-actions"><button disabled={busy} onClick={onWorktree}>{t("Mostra modifiche")}</button>{!merging && <button disabled={busy} title={abortHelp} onClick={() => onAction("skip")}>{t("Salta commit")}</button>}<button disabled={busy} title={abortHelp} onClick={() => onAction("abort")}>{merging ? t("Annulla merge") : rebasing ? t("Annulla rebase") : reverting ? t("Annulla revert") : t("Annulla cherry-pick")}</button><button className="primary" title={state.conflicts ? t("Risolvi prima i conflitti") : undefined} disabled={busy || state.conflicts > 0} onClick={() => onAction("continue")}>{t("Continua")}</button></div>
  </section>;
}

export default function useCommitOperation({ repositoryPath, refreshRevision, bare, operation, busy, onBusyChange, onRefresh, onWorktree }: {
  repositoryPath: string; refreshRevision: number; bare: boolean; operation: { current: boolean }; busy: boolean;
  onBusyChange: (value: boolean) => void; onRefresh: () => void; onWorktree: () => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<CommitOperationState | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState<BlockedMerge | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    if (bare) { setChecking(false); return; }
    let active = true; setChecking(true);
    invoke<CommitOperationState>("repository_commit_operation", { path: repositoryPath, action: "status", kind: "cherry-pick", mainline: null, ids: [], expectedHead: "", expectedBranch: "", onto: null, interactive: false })
      .then((value) => { if (active) setState(value); })
      .catch((cause) => { if (active) { setState(null); showToast({ error: true, title: t("Stato dell’operazione non disponibile"), text: String(cause) }); } })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [repositoryPath, refreshRevision, bare]);
  async function run(action: "start" | "fast-forward" | "no-ff" | "continue" | "skip" | "abort", mainline: number | null = null, commits?: Commit[], onto?: string, direct?: Request) {
    const req = direct ?? request;
    const starting = action === "start" || action === "fast-forward" || action === "no-ff";
    if (operation.current || busy || (starting && !req)) return;
    const kind = req?.kind ?? state?.kind ?? "cherry-pick";
    operation.current = true; onBusyChange(true); setError("");
    try {
      const result = await invoke<CommitOperationState>("repository_commit_operation", { path: repositoryPath, action, kind, mainline, ids: (commits ?? req?.commits)?.map((commit) => commit.id) ?? [], expectedHead: req?.head ?? "", expectedBranch: req?.branch ?? "", onto: onto ?? req?.onto ?? null, interactive: req?.interactive ?? false });
      setState(result); setRequest(null);
      if (!result.active && result.detail) fail(kind, result.detail);
      else if (!result.active) showToast({ text: kind === "merge" ? action === "abort" ? t("Merge annullato.") : action === "fast-forward" ? t("Fast-forward completato.") : t("Merge completato.") : kind === "rebase" ? action === "abort" ? t("Rebase annullato.") : t("Rebase completato.") : kind === "revert"
        ? action === "abort" ? t("Revert annullato.") : action === "skip" ? t("Revert saltato.") : t("Revert completato.")
        : action === "abort" ? t("Cherry-pick annullato.") : t("Cherry-pick completato.") });
      onWorktree();
    } catch (cause) {
      // A dirty working directory is the common, fixable case: show the dedicated dialog instead of a bare error line.
      if (starting && kind === "merge" && req && String(cause) === dirtyMergeError) { setRequest(null); setBlocked({ request: req, mode: action as MergeMode }); }
      else if (!direct && request) setError(String(cause));
      else fail(kind, String(cause));
    }
    finally { operation.current = false; onBusyChange(false); onRefresh(); }
  }
  // Failures outside a dialog become a titled error toast that stays until closed.
  function fail(kind: CommitOperationKind, cause: string) {
    const title = kind === "merge" ? t("Merge non completato") : kind === "rebase" ? t("Rebase non completato") : kind === "revert" ? t("Revert non completato") : t("Cherry-pick non completato");
    showToast({ error: true, title, text: cause.replace(/^[^:\n]+ non completato:\s*/, "") });
  }
  async function stashAndMerge() {
    if (!blocked || operation.current || busy) return;
    const { request: req, mode } = blocked;
    operation.current = true; onBusyChange(true); setError("");
    try {
      await invoke("repository_stash_create", { path: repositoryPath, message: t("Prima del merge di {source}", { source: shortRef(req.onto ?? "") }), paths: null });
    } catch (cause) { setError(String(cause)); operation.current = false; onBusyChange(false); onRefresh(); return; }
    operation.current = false; onBusyChange(false); setBlocked(null);
    showToast({ text: t("Modifiche locali messe in stash. Riapplicale con Pop quando il merge è finito.") });
    await run(mode, null, [], req.onto, req);
  }
  return {
    active: !!state?.active,
    disabled: bare || busy || checking || !state || state.active,
    open(kind: CommitOperationKind, commits: Commit[], head: string | null, branch: string | null) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch) return;
      setError(""); setRequest({ kind, commits, head, branch });
    },
    openMerge(sources: MergeSource[], source: string | null, head: string | null, branch: string | null) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch) return;
      setError(""); setRequest({ kind: "merge", commits: [], head, branch, onto: source ?? undefined, sources });
    },
    // Explicit choice from a menu or a drop: runs at once, without the dialog.
    merge(source: string, mode: "fast-forward" | "no-ff", head: string | null, branch: string | null) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch) return;
      void run(mode, null, [], source, { kind: "merge", commits: [], head, branch, onto: source });
    },
    async openRebase(onto: string, interactive: boolean, head: string | null, branch: string | null) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch) return;
      setError(""); onBusyChange(true);
      try {
        const preview = await invoke<{ branch: string; head: string; onto: string; commits: { id: string; subject: string }[] }>("repository_rebase_preview", { path: repositoryPath, onto });
        setRequest({ kind: "rebase", branch: preview.branch, head: preview.head, onto: preview.onto, interactive, commits: preview.commits.map((commit) => ({ ...commit, parents: [], author: "", timestamp: 0 })) });
      } catch (cause) { fail("rebase", String(cause)); }
      finally { onBusyChange(false); }
    },
    progress: <>
      {state?.active && <CommitOperationProgress state={state} busy={busy || checking} onAction={(action) => void run(action)} onWorktree={onWorktree} />}
    </>,
    dialog: blocked ? <MergeBlockedDialog blocked={blocked} busy={busy} error={error} onClose={() => { if (!operation.current) { setBlocked(null); setError(""); } }} onShowChanges={() => { if (!operation.current) { setBlocked(null); setError(""); onWorktree(); } }} onStashAndMerge={() => void stashAndMerge()} /> : request?.kind === "merge" ? <MergeDialog request={request} busy={busy} error={error} onClose={() => { if (!operation.current) { setRequest(null); setError(""); } }} onSubmit={(source) => void run("start", null, [], source)} /> : request && <CommitOperationDialog request={request} busy={busy} error={error} onClose={() => { if (!operation.current) { setRequest(null); setError(""); } }} onSubmit={(mainline, commits) => void run("start", mainline, commits)} />,
  };
}
