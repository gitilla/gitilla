import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import GitLabJobLog from "./GitLabJobLog";
import ConfirmDialog from "./ConfirmDialog";
import { showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import { activeStatus, canCancelPipeline, canRetryPipeline, createGitLabQueue, gitLabError, newPipelinePageUrl, pipelineStatuses, pipelineStatusKey, pollDelay, safeGitLabUrl, selectGitLabRemote, uncertainWrite, validVariables, type GitLabError, type JobLog, type PipelineJob, type GitLabProject, type GitLabRemote, type GitLabTarget, type Pipeline, type PipelineDetail, type PipelinePage, type PipelineVariable } from "./gitlab";
import { updateGitLabPreferences, useGitLabPreferences } from "./gitlabPreferences";
import "./GitLab.css";

function Status({ status, compact = false }: { status: string; compact?: boolean }) {
  const { t } = useI18n();
  const label = pipelineStatuses.includes(status as typeof pipelineStatuses[number]) ? t(pipelineStatusKey(status)) : status;
  return <span className="pipeline-status" data-status={status} title={compact ? label : undefined}><span aria-hidden="true" />{compact ? <span className="sr-only">{label}</span> : label}</span>;
}
function GitLabLink({ url, instance, children }: { url: string | null; instance: string; children: ReactNode }) {
  const { t } = useI18n();
  const safe = url ? safeGitLabUrl(url, instance) : null;
  return <button type="button" className="gitlab-link" disabled={!safe} title={safe ?? t("Collegamento non disponibile")} onClick={() => { if (safe) void openUrl(safe).catch(() => showToast({ error: true, text: t("Impossibile aprire GitLab.") })); }}>{children}<Icon name="arrow-right" size={12} /></button>;
}
function NewPipeline({ branch, busy, error, projectUrl, instance, onClose, onRun }: { branch: string | null; busy: boolean; error: GitLabError | null; projectUrl: string | null; instance: string; onClose: () => void; onRun: (reference: string, variables: PipelineVariable[]) => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [reference, setReference] = useState(branch ?? "");
  const [variables, setVariables] = useState<PipelineVariable[]>([]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => { dialog.current?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  const valid = validVariables(variables);
  const webForm = projectUrl ? newPipelinePageUrl(projectUrl, instance, reference.trim(), variables.map((v) => v.key)) : null;
  return <dialog ref={dialog} className="git-dialog new-pipeline" aria-labelledby="new-pipeline-title" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); if (reference.trim() && valid && !busy) onRun(reference.trim(), variables); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="workflow" /></span><h2 id="new-pipeline-title">{t("Nuova pipeline")}</h2></header>
      <p>{t("Verrà eseguito il codice già presente su GitLab, senza inviare le modifiche locali.")}</p>
      {error && <div className="gitlab-error" role="alert">{t(`gitlab.error.${error.code}`)}{error.reason && <pre>{error.reason}</pre>}{error.code === "workflow_rules" && <>
        <p>{t("Gitilla avvia la pipeline come il pulsante Run pipeline del sito (sorgente web) quando l’istanza GitLab lo consente, altrimenti tramite API (sorgente api). Se dal sito funziona, aggiungi questa regola in .gitlab-ci.yml, prima di eventuali regole when: never:")}</p>
        <pre>{"workflow:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == \"api\""}</pre>
        <p>{t("Se anche i job filtrano su $CI_PIPELINE_SOURCE == \"web\", aggiungi la stessa condizione alle loro regole. In alternativa puoi avviarla dal modulo di GitLab.")}</p>
        <button type="button" disabled={!webForm || !reference.trim()} onClick={() => { if (webForm) void openUrl(webForm).catch(() => showToast({ error: true, text: t("Impossibile aprire GitLab.") })); }}>{t("Avvia dal sito GitLab")}<Icon name="arrow-right" size={12} /></button>
      </>}</div>}
      <fieldset disabled={busy}>
        <label>{t("Branch o tag remoto")}<input autoFocus required value={reference} onChange={(event) => setReference(event.target.value)} autoComplete="off" spellCheck={false} /></label>
        <span>{t("Variabili facoltative")}</span>
        {variables.map((variable, index) => <div className="pipeline-variable" key={index}>
          <input aria-label={t("Nome variabile {number}", { number: index + 1 })} placeholder="KEY" value={variable.key} onChange={(event) => setVariables((rows) => rows.map((row, i) => i === index ? { ...row, key: event.target.value } : row))} autoComplete="off" spellCheck={false} />
          <input type="password" aria-label={t("Valore variabile {number}", { number: index + 1 })} placeholder={t("Valore")} value={variable.value} onChange={(event) => setVariables((rows) => rows.map((row, i) => i === index ? { ...row, value: event.target.value } : row))} autoComplete="new-password" />
          <button type="button" className="icon-button" aria-label={t("Rimuovi variabile {number}", { number: index + 1 })} onClick={() => setVariables((rows) => rows.filter((_, i) => i !== index))}><Icon name="x" /></button>
        </div>)}
        <button type="button" onClick={() => setVariables((rows) => [...rows, { key: "", value: "" }])}>{t("Aggiungi variabile")}</button>
        {!valid && <p className="gitlab-error" role="status">{t("Usa nomi univoci con lettere, numeri e underscore.")}</p>}
        <p>{t("I valori vengono inviati a GitLab e non vengono salvati da Gitilla.")}</p>
      </fieldset>
      <footer><button type="button" disabled={busy} onClick={onClose}>{t("Annulla")}</button><button className="primary" type="submit" disabled={busy || !reference.trim() || !valid}>{t(busy ? "Avvio…" : "Avvia pipeline")}</button></footer>
    </form>
  </dialog>;
}

type Filter = "branch" | "all" | "running" | "failed";
const filters: [Filter, string][] = [["branch", "Branch corrente"], ["all", "Tutte"], ["running", "In corso"], ["failed", "Fallite"]];
type Loaded = { list: { key: string; page: PipelinePage; updated: Date }; detail: { key: string; value: PipelineDetail } | null; log: { key: string; value: JobLog | null; error: GitLabError | null } | null };
function useWindowFocus() {
  const [focused, setFocused] = useState(() => document.visibilityState !== "hidden" && document.hasFocus());
  useEffect(() => {
    const changed = () => setFocused(document.visibilityState !== "hidden" && document.hasFocus());
    window.addEventListener("focus", changed); window.addEventListener("blur", changed); document.addEventListener("visibilitychange", changed);
    return () => { window.removeEventListener("focus", changed); window.removeEventListener("blur", changed); document.removeEventListener("visibilitychange", changed); };
  }, []);
  return focused;
}
export default function GitLabPipelines({ repositoryPath, branch, visible, refreshRevision, onSettings, onClose }: { repositoryPath: string; branch: string | null; visible: boolean; refreshRevision: number; onSettings: () => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const preferences = useGitLabPreferences();
  const saved = preferences.repositories[repositoryPath];
  const [remotes, setRemotes] = useState<GitLabRemote[] | null>(null);
  const [error, setError] = useState<GitLabError | null>(null);
  const [actionError, setActionError] = useState<GitLabError | null>(null);
  const [discoveryError, setDiscoveryError] = useState<GitLabError | null>(null);
  const [filter, setFilter] = useState<Filter>(branch ? "branch" : "all");
  const [pageNumber, setPageNumber] = useState(1);
  const [chosen, setChosen] = useState<number | null>(null);
  const [logSelection, setLogSelection] = useState<{ target: string; pipeline: number; job: PipelineJob } | null>(null);
  const [project, setProject] = useState<{ key: string; value: GitLabProject } | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [tick, setTick] = useState(0);
  const [readBusy, setReadBusy] = useState(false);
  const [writeBusy, setWriteBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [newPipeline, setNewPipeline] = useState(false);
  const [cancel, setCancel] = useState<Pipeline | null>(null);
  const [mappingRemote, setMappingRemote] = useState("");
  const [mappingInstance, setMappingInstance] = useState("");
  const focused = useWindowFocus();
  const queue = useRef(createGitLabQueue());
  const writing = useRef(false);
  const mounted = useRef(true);
  const retryAt = useRef(0);
  // Pipelines and jobs that can no longer change are fetched once; only active ones are polled.
  const finishedDetails = useRef(new Map<string, PipelineDetail>());
  const finishedLogs = useRef(new Map<string, JobLog>());
  const force = useRef(false);
  const lastList = useRef<{ key: string; tick: number; page: PipelinePage; updated: Date } | null>(null);
  const lastDetail = useRef<{ key: string; tick: number; value: PipelineDetail } | null>(null);
  // Only the repository tab in front, with this page open and the app focused, talks to GitLab.
  const enabled = visible && focused;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; queue.current.invalidate(); }; }, []);
  useEffect(() => { if (!visible) { setNewPipeline(false); setCancel(null); } }, [visible]);
  useEffect(() => { if (!branch && filter === "branch") setFilter("all"); }, [branch, filter]);
  const instancesKey = JSON.stringify(preferences.connections.map((c) => c.instance));
  useEffect(() => {
    if (!visible) return;
    let current = true;
    invoke<GitLabRemote[]>("gitlab_remotes", { path: repositoryPath, instances: JSON.parse(instancesKey) })
      .then((value) => { if (current) { setRemotes(value); setDiscoveryError(null); } })
      .catch((cause) => { if (current) setDiscoveryError(gitLabError(cause)); });
    return () => { current = false; };
  }, [repositoryPath, visible, instancesKey, refreshRevision]);
  const remote = selectGitLabRemote(remotes ?? [], saved?.remote, saved?.bindings ?? {});
  const instance = remote ? saved?.bindings[remote.name] ?? remote.instance : null;
  const connected = !!instance && preferences.connections.some((c) => c.instance === instance);
  const targetKey = remote && instance ? JSON.stringify({ path: repositoryPath, remote: remote.name, instance }) : "";
  const reference = filter === "branch" ? branch ?? "" : "";
  const status = filter === "running" || filter === "failed" ? filter : "";
  const listKey = JSON.stringify([targetKey, pageNumber, reference, status]);
  const list = loaded?.list.key === listKey ? loaded.list : null;
  const selected = chosen ?? list?.page.items[0]?.id ?? null;
  const detailKey = `${targetKey}|${selected}`;
  const detail = loaded?.detail?.key === detailKey ? loaded.detail.value : null;
  const logJob = logSelection?.target === targetKey && logSelection.pipeline === selected ? logSelection.job : null;
  const logKey = logJob ? `${targetKey}|${logJob.id}` : "";
  const log = logJob && loaded?.log?.key === logKey ? loaded.log : null;
  function receiveError(cause: unknown) {
    const value = gitLabError(cause);
    if (value.retryAfter) retryAt.current = Date.now() + value.retryAfter * 1000;
    setError(value);
  }
  useEffect(() => {
    if (!enabled || !connected || !targetKey || writing.current || Date.now() < retryAt.current) { setReadBusy(false); return; }
    let canceled = false;
    setReadBusy(true);
    const target: GitLabTarget = JSON.parse(targetKey);
    const forced = force.current;
    force.current = false;
    void queue.current.run(async (current) => {
      let listed = lastList.current;
      const listDue = forced || listed?.key !== listKey || listed.tick !== tick || Date.now() - listed.updated.getTime() >= pollDelay(listed.page.items.some((p) => activeStatus(p.status)));
      // Each call starts a glab process: independent ones run together, and the list shows before the jobs arrive.
      const [projectValue, page] = await Promise.all([
        project?.key !== targetKey ? invoke<GitLabProject>("gitlab_project", { target }) : null,
        listDue ? invoke<PipelinePage>("gitlab_pipelines", { target, pageNumber, reference, status }) : null,
      ]);
      if (!current()) return null;
      if (projectValue) setProject({ key: targetKey, value: projectValue });
      if (page) {
        const fresh = listed = lastList.current = { key: listKey, tick, page, updated: new Date() };
        setLoaded((old) => ({ list: fresh, detail: old?.detail ?? null, log: old?.log ?? null }));
      }
      if (!listed) return null;
      // The newest pipeline is shown right away, with its jobs, unless one was picked.
      const id = chosen ?? listed.page.items[0]?.id ?? null;
      let detailResult: Loaded["detail"] = null;
      let detailError: unknown = null;
      if (id) {
        const key = `${targetKey}|${id}`;
        const cached = finishedDetails.current.get(key);
        const summary = listed.page.items.find((p) => p.id === id);
        const recent = lastDetail.current?.key === key && lastDetail.current.tick === tick ? lastDetail.current.value : null;
        if (cached && !forced && (!summary || summary.status === cached.pipeline.status)) detailResult = { key, value: cached };
        else if (recent && !forced) detailResult = { key, value: recent };
        else {
          try {
            const value = await invoke<PipelineDetail>("gitlab_pipeline_detail", { target, pipelineId: id });
            if (activeStatus(value.pipeline.status)) finishedDetails.current.delete(key); else finishedDetails.current.set(key, value);
            lastDetail.current = { key, tick, value };
            detailResult = { key, value };
          } catch (cause) { detailError = cause; }
        }
      }
      let logResult: Loaded["log"] = null;
      if (logJob && logSelection?.pipeline === id && current()) {
        const key = `${targetKey}|${logJob.id}`;
        const job = [...detailResult?.value.jobs ?? []].find((j) => j.id === logJob.id) ?? logJob;
        const cached = finishedLogs.current.get(key);
        if (cached && !forced) logResult = { key, value: cached, error: null };
        else {
          try {
            const value = await invoke<JobLog>("gitlab_job_log", { target, jobId: logJob.id });
            if (!activeStatus(job.status)) finishedLogs.current.set(key, value);
            logResult = { key, value, error: null };
          } catch (cause) { logResult = { key, value: null, error: gitLabError(cause) }; }
        }
      }
      return { list: listed, detail: detailResult, log: logResult, detailError };
    }, (value) => {
      if (!value) return;
      setLoaded((old) => ({
        list: value.list,
        detail: value.detail ?? (old?.detail?.key === `${targetKey}|${chosen ?? value.list.page.items[0]?.id}` ? old.detail : null),
        log: value.log?.error && old?.log?.key === value.log.key && old.log.value ? { ...old.log, error: value.log.error } : value.log,
      }));
      if (value.detailError) receiveError(value.detailError); else setError(null);
      if (value.log?.error?.retryAfter) receiveError(value.log.error);
      setActionError((current) => current && uncertainWrite(current) ? null : current);
      setUncertain(false);
    }, receiveError).finally(() => { if (!canceled) setReadBusy(false); });
    return () => { canceled = true; queue.current.invalidate(); };
  }, [enabled, connected, targetKey, listKey, chosen, logKey, tick]);
  const anyActive = !!list?.page.items.some((p) => activeStatus(p.status)) || (!!detail && activeStatus(detail.pipeline.status));
  useEffect(() => {
    if (!enabled || !connected || newPipeline || cancel || readBusy) return;
    const timer = window.setTimeout(() => { if (!writing.current && Date.now() >= retryAt.current) setTick((value) => value + 1); }, pollDelay(anyActive));
    return () => window.clearTimeout(timer);
  }, [enabled, connected, newPipeline, cancel, readBusy, anyActive, tick]);
  const busy = readBusy || writeBusy;
  const rateLimited = Date.now() < retryAt.current;
  function refreshNow() { if (!busy && Date.now() >= retryAt.current) { force.current = true; setTick((value) => value + 1); } }
  function choose(next: Filter) { setFilter(next); setPageNumber(1); setChosen(null); setLogSelection(null); }
  useEffect(() => {
    if (!visible) return;
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || newPipeline || cancel || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (logJob) setLogSelection(null); else onClose();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [visible, newPipeline, cancel, logJob, onClose]);
  function rememberRemote(name: string) {
    setPageNumber(1); setChosen(null); setError(null); setActionError(null); retryAt.current = 0;
    try { updateGitLabPreferences((value) => ({ ...value, repositories: { ...value.repositories, [repositoryPath]: { ...value.repositories[repositoryPath], remote: name, bindings: value.repositories[repositoryPath]?.bindings ?? {} } } })); } catch { setError({ code: "storage" }); }
  }
  async function act(action: "create" | "cancel" | "retry", pipelineId: number | null = null, ref: string | null = null, variables: PipelineVariable[] = []) {
    if (writing.current || readBusy || !targetKey || (action === "create" && uncertain)) return;
    writing.current = true; setWriteBusy(true); setError(null); setActionError(null);
    try {
      const result = await invoke<Pipeline>("gitlab_pipeline_action", { target: JSON.parse(targetKey), action, pipelineId, reference: ref, variables });
      if (!mounted.current) return;
      finishedDetails.current.delete(`${targetKey}|${result.id}`);
      setNewPipeline(false); setCancel(null);
      if (action === "create") { setPageNumber(1); setFilter(branch && result.ref === branch ? "branch" : "all"); setLogSelection(null); }
      setChosen(result.id);
      showToast({ text: t(action === "create" ? "Pipeline avviata." : action === "cancel" ? "Annullamento richiesto." : "Retry richiesto.") });
    } catch (cause) {
      if (!mounted.current) return;
      const failure = gitLabError(cause);
      setActionError(failure);
      if (failure.retryAfter) retryAt.current = Date.now() + failure.retryAfter * 1000;
      if (action === "create" && uncertainWrite(cause)) { setUncertain(true); setNewPipeline(false); }
      setCancel(null);
    } finally {
      writing.current = false;
      if (mounted.current) { setWriteBusy(false); force.current = true; setTick((value) => value + 1); }
    }
  }
  const pipeline = detail?.pipeline ?? list?.page.items.find((p) => p.id === selected);
  const displayedError = actionError ?? error;
  const supported = (remotes ?? []).filter((r) => r.instance || saved?.bindings[r.name]);
  const stages = new Map<string, { job: PipelineJob; trigger: boolean }[]>();
  for (const [jobs, trigger] of [[detail?.jobs ?? [], false], [detail?.triggers ?? [], true]] as const) {
    for (const job of jobs) { const stage = stages.get(job.stage) ?? []; stage.push({ job, trigger }); stages.set(job.stage, stage); }
  }
  const mapping = remotes && remotes.length > 0 && <details className="pipeline-mapping"><summary>{t("Associa remote a un’istanza GitLab")}</summary><form onSubmit={(event) => {
    event.preventDefault(); if (!mappingRemote || !mappingInstance) return;
    try {
      updateGitLabPreferences((value) => ({ ...value, repositories: { ...value.repositories, [repositoryPath]: { remote: mappingRemote, bindings: { ...value.repositories[repositoryPath]?.bindings, [mappingRemote]: mappingInstance } } } }));
      setPageNumber(1); setChosen(null); setError(null); setActionError(null); retryAt.current = 0;
    } catch { setError({ code: "storage" }); }
  }}><label>{t("Remote")}<select aria-label={t("Scegli remote")} required disabled={busy} value={mappingRemote} onChange={(event) => setMappingRemote(event.target.value)}><option value="">{t("Scegli remote")}</option>{remotes.map((r) => <option key={r.name} value={r.name}>{r.name} · {r.host}/{r.project}</option>)}</select></label>
    <label>{t("Istanza GitLab")}<select aria-label={t("Istanza GitLab")} required disabled={busy} value={mappingInstance} onChange={(event) => setMappingInstance(event.target.value)}><option value="">{t("Scegli istanza")}</option>{preferences.connections.map((c) => <option key={c.instance}>{c.instance}</option>)}</select></label>
    <button type="submit" disabled={busy || !mappingRemote || !mappingInstance}>{t("Associa")}</button>
    {!!remote && !!saved?.bindings[remote.name] && <button type="button" disabled={busy} onClick={() => { try { updateGitLabPreferences((value) => { const entry = value.repositories[repositoryPath]; const bindings = { ...entry.bindings }; delete bindings[remote.name]; return { ...value, repositories: { ...value.repositories, [repositoryPath]: { ...entry, bindings } } }; }); } catch { setError({ code: "storage" }); } }}>{t("Rimuovi associazione")}</button>}
  </form></details>;
  return <section className="gitlab-pipelines" aria-label={t("Pipeline GitLab")} hidden={!visible}>
    <header className="pipelines-bar">
      <button type="button" className="pipelines-back" onClick={onClose} title={t("Torna al grafo")}><Icon name="arrow-right" size={14} />{t("Grafo")}<kbd>Esc</kbd></button>
      <span className="pipelines-divider" aria-hidden="true" />
      <h2>{t("Pipeline")}</h2>
      <span className="pipelines-project">{project?.key === targetKey ? project.value.path_with_namespace : remote?.project ?? ""}</span>
      {remote && connected && <div className="pipelines-filter" role="group" aria-label={t("Filtra pipeline")}>{filters.map(([value, label]) => <button type="button" key={value} aria-pressed={filter === value} disabled={writeBusy || (value === "branch" && !branch)} title={value === "branch" && branch ? branch : undefined} onClick={() => choose(value)}>{t(label)}</button>)}</div>}
      <div className="pipelines-bar-actions">
        <span className="pipelines-updated" role="status">{readBusy ? t("Aggiornamento…") : list ? t("Aggiornato alle {time}", { time: list.updated.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) }) : ""}</span>
        <button type="button" className="icon-button" disabled={busy || !connected || rateLimited} onClick={refreshNow} aria-label={t("Aggiorna")} title={t("Aggiorna")}><Icon name="refresh-cw" size={14} /></button>
        <button type="button" className="primary" disabled={busy || !connected || !remote || uncertain || rateLimited} title={uncertain ? t("Aggiorna l’elenco prima di avviare un’altra pipeline.") : undefined} onClick={() => { setActionError(null); setNewPipeline(true); }}><Icon name="plus" size={14} />{t("Nuova pipeline")}</button>
      </div>
    </header>
    {discoveryError && <p className="gitlab-error" role="alert">{t(`gitlab.error.${discoveryError.code}`)}</p>}
    {displayedError && <div className="gitlab-error" role="alert">{t(`gitlab.error.${displayedError.code}`)}{displayedError.retryAfter ? ` ${t("Riprova tra {seconds} secondi.", { seconds: displayedError.retryAfter })}` : ""}{displayedError.reason && <pre>{displayedError.reason}</pre>}<button type="button" className="icon-button" aria-label={t("Chiudi errore")} onClick={() => { setError(null); setActionError(null); }}><Icon name="x" size={12} /></button></div>}
    {uncertain && <p className="gitlab-error" role="alert">{t("Esito dell’avvio incerto. Controlla le pipeline aggiornate prima di riprovare.")}</p>}
    {!remotes && !discoveryError && <Skeleton rows={4} label={t("Lettura remote…")} />}
    {remotes && !remote && <div className="pipelines-empty"><Icon name="workflow" size={24} /><h3>{t(supported.length ? "Scegli un remote GitLab" : "Nessun remote GitLab riconosciuto")}</h3><p>{t("Collega l’istanza nelle impostazioni. Per gli alias SSH, associa il remote qui sotto.")}</p>{supported.length > 0 && <select aria-label={t("Remote")} value="" onChange={(event) => rememberRemote(event.target.value)}><option value="" disabled>{t("Scegli un remote GitLab")}</option>{supported.map((r) => <option key={r.name} value={r.name}>{r.name} · {r.host}/{r.project}</option>)}</select>}<button type="button" onClick={onSettings}>{t("Impostazioni GitLab")}</button>{mapping}</div>}
    {remote && !connected && <div className="pipelines-empty"><h3>{t("Collega questa istanza GitLab")}</h3><p>{instance}</p><button type="button" onClick={onSettings}>{t("Impostazioni GitLab")}</button>{mapping}</div>}
    {remote && connected && <div className="pipelines-body" aria-busy={readBusy}>
      <nav className="pipelines-list" aria-label={t("Elenco pipeline")}>
        <div className="pipelines-rows">
          {!list && readBusy && <Skeleton rows={6} label={t("Caricamento pipeline…")} />}
          {list?.page.items.map((item) => <button type="button" className="pipeline-row" key={item.id} aria-pressed={selected === item.id} disabled={writeBusy} onClick={() => { setChosen(item.id); setLogSelection(null); }}>
            <Status status={item.status} compact />
            <span className="pipeline-row-text"><span className="pipeline-row-ref">{item.ref}</span><small>#{item.iid ?? item.id} · <code>{item.sha.slice(0, 8)}</code>{item.source ? ` · ${item.source}` : ""}</small></span>
            <time dateTime={item.created_at} title={new Date(item.created_at).toLocaleString(locale)}>{formatRelativeTime(Date.parse(item.created_at), locale)}</time>
          </button>)}
          {list && !list.page.items.length && <div className="pipelines-empty"><p>{filter === "branch" && branch ? t("Nessuna pipeline su {branch}.", { branch }) : t("Nessuna pipeline per questi filtri.")}</p>{filter !== "all" && <button type="button" onClick={() => choose("all")}>{t("Mostra tutte")}</button>}</div>}
        </div>
        {(pageNumber > 1 || list?.page.nextPage) && <footer className="pipelines-pagination"><button type="button" disabled={busy || pageNumber <= 1} onClick={() => { setPageNumber((v) => v - 1); setChosen(null); setLogSelection(null); }}>{t("Precedente")}</button><span>{t("Pagina {number}", { number: pageNumber })}</span><button type="button" disabled={busy || !list?.page.nextPage} onClick={() => { setPageNumber(list!.page.nextPage!); setChosen(null); setLogSelection(null); }}>{t("Successiva")}</button></footer>}
        <footer className="pipelines-remote">
          {supported.length > 1 ? <select aria-label={t("Remote")} disabled={busy} value={remote.name} onChange={(event) => rememberRemote(event.target.value)}>{supported.map((r) => <option key={r.name} value={r.name}>{r.name} · {r.host}/{r.project}</option>)}</select> : <span>{remote.name} · {instance}</span>}
          {mapping}
        </footer>
      </nav>
      <div className="pipeline-detail" aria-label={t("Dettaglio pipeline")}>
        {!selected && list && <div className="pipelines-empty"><Icon name="workflow" size={24} /><p>{t("Seleziona una pipeline per vedere stage e job.")}</p></div>}
        {selected && !pipeline && readBusy && <Skeleton rows={5} label={t("Caricamento dettaglio…")} />}
        {pipeline && <>
          <header className="pipeline-summary">
            <div>
              <h3>{t("Pipeline #{id}", { id: pipeline.iid ?? pipeline.id })} <Status status={pipeline.status} /></h3>
              <p><Icon name="git-branch" size={12} /><code>{pipeline.ref}</code> · <code>{pipeline.sha.slice(0, 8)}</code>{pipeline.user ? ` · ${pipeline.user.name}` : ""}{pipeline.duration != null ? ` · ${formatDuration(pipeline.duration)}` : ""} · <time dateTime={pipeline.created_at}>{formatRelativeTime(Date.parse(pipeline.created_at), locale)}</time></p>
            </div>
            <div className="pipeline-actions">
              <button type="button" disabled={busy || rateLimited || !canCancelPipeline(pipeline.status)} title={!canCancelPipeline(pipeline.status) ? t("La pipeline non è attiva.") : undefined} onClick={() => setCancel(pipeline)}><Icon name="x" size={12} />{t("Annulla pipeline")}</button>
              <button type="button" disabled={busy || rateLimited || !canRetryPipeline(pipeline.status)} title={!canRetryPipeline(pipeline.status) ? t("Il retry richiede una pipeline fallita o annullata.") : undefined} onClick={() => void act("retry", pipeline.id)}><Icon name="refresh-cw" size={12} />{t("Riprova job falliti/annullati")}</button>
              <GitLabLink instance={instance!} url={pipeline.web_url}>{t("Apri in GitLab")}</GitLabLink>
            </div>
          </header>
          {!detail ? <Skeleton rows={3} label={t("Caricamento dettaglio…")} /> : <><div className="pipeline-stages">
            {[...stages].map(([stage, jobs], index) => <section className="pipeline-stage" key={stage} aria-label={stage}>
              {index > 0 && <span className="pipeline-stage-link" aria-hidden="true" />}
              <h4>{stage}</h4>
              {jobs.sort((a, b) => a.job.id - b.job.id).map(({ job, trigger }) => trigger
                ? <GitLabLink key={`trigger:${job.id}`} instance={instance!} url={job.downstream_pipeline?.web_url ?? job.web_url}><span className="pipeline-job" data-status={job.status}><Status status={job.downstream_pipeline?.status ?? job.status} compact /><span className="pipeline-job-name">{job.name}</span><small>{t("Pipeline downstream")}</small></span></GitLabLink>
                : <button type="button" key={`job:${job.id}`} className="pipeline-job" aria-pressed={logJob?.id === job.id} title={t("Mostra log di {name}", { name: job.name })} onClick={() => setLogSelection(logJob?.id === job.id ? null : { target: targetKey, pipeline: pipeline.id, job })}>
                    <Status status={job.status} compact /><span className="pipeline-job-name">{job.name}</span>{job.duration !== null ? <small>{formatDuration(job.duration)}</small> : job.allow_failure ? <small>{t("Fallimento consentito")}</small> : null}
                  </button>)}
            </section>)}
            {!stages.size && <p className="pipelines-empty">{t("Nessun job disponibile.")}</p>}
          </div>
          {logJob ? <GitLabJobLog key={logJob.id} name={logJob.name} status={<Status status={detail?.jobs.find((j) => j.id === logJob.id)?.status ?? logJob.status} compact />} jobLink={<GitLabLink instance={instance!} url={logJob.web_url}>{t("Apri job su GitLab")}</GitLabLink>} log={log?.value ?? null} error={log?.error ?? null} busy={busy} onRefresh={refreshNow} onClose={() => setLogSelection(null)} />
            : stages.size > 0 && <p className="pipeline-job-hint">{t("Seleziona un job per leggerne il log.")}</p>}
          </>}
        </>}
      </div>
    </div>}
    {newPipeline && <NewPipeline branch={branch} busy={busy} error={actionError} projectUrl={project?.key === targetKey ? project.value.web_url : null} instance={instance!} onClose={() => setNewPipeline(false)} onRun={(ref, variables) => void act("create", null, ref, variables)} />}
    {cancel && <ConfirmDialog title={t("Annulla pipeline")} description={t("Annullare la pipeline #{id} su {ref}? I job già completati non vengono annullati.", { id: cancel.iid ?? cancel.id, ref: cancel.ref })} confirm={t("Annulla pipeline")} busy={busy} onClose={() => setCancel(null)} onConfirm={() => void act("cancel", cancel.id)} />}
  </section>;
}
function formatDuration(seconds: number) {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
