import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import ResizeHandle from "./ResizeHandle";
import { useLayoutValue } from "./LayoutPreferences";
import GitLabJobLog from "./GitLabJobLog";
import { formatRelativeTime } from "./relativeTime";
import { activeStatus, pipelineStatuses, pipelineStatusKey, pollDelay, type JobLog } from "./gitlab";
import { bitbucketError, bitbucketFinal, bitbucketInstance, bitbucketDuration, bitbucketReads, matchesBitbucketRun, type BitbucketError, type BitbucketRun, type BitbucketRunPage, type BitbucketStep } from "./bitbucket";
import { formatDuration, pipelineFilters, ProviderBadge, ProviderLink, Status, useWindowFocus, type PipelineFilter } from "./PipelineShared";

/**
 * Loads `command` whenever its key or version changes while enabled. The last value for the key shows meanwhile, and
 * stays if the refresh fails. A result cached with the same `final` stamp is not loaded again, and one read before it
 * became final is read once more. A failed read is tried again on the next tick.
 */
function useRead<T>(scope: string, enabled: boolean, tick: number, command: string, args: Record<string, unknown> | null, version: string, final: string | null = null) {
  const key = args ? JSON.stringify(args) : "";
  const stamp = `${key}|${version}|${final}`;
  const cacheKey = `${scope}|${command}|${key}`;
  // A new object after every read, so the component always redraws with what the cache now holds.
  const [settled, setSettled] = useState<{ key: string; error: BitbucketError | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const done = useRef<{ stamp: string; failedAt: number | null } | null>(null);
  const startedAt = useRef(0);
  useEffect(() => {
    if (!enabled || !key) return;
    const cached = bitbucketReads.get(cacheKey);
    // A value can have left the cache since, and is then read again.
    if (done.current?.stamp === stamp && (done.current.failedAt === null ? cached : done.current.failedAt === tick)) return;
    if (cached && final !== null && cached.final === final) {
      bitbucketReads.set(cacheKey, cached);
      return;
    }
    let current = true;
    startedAt.current = Date.now();
    setBusy(true);
    invoke<T>(command, JSON.parse(key))
      .then((value) => {
        if (!current) return;
        bitbucketReads.set(cacheKey, { value, final, updated: new Date() });
        done.current = { stamp, failedAt: null };
        setSettled({ key, error: null });
      })
      .catch((cause) => {
        if (!current) return;
        done.current = { stamp, failedAt: tick };
        setSettled({ key, error: bitbucketError(cause) });
      })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; setBusy(false); };
  }, [enabled, tick, command, key, cacheKey, stamp, final]);
  const cached = key ? bitbucketReads.get(cacheKey) : undefined;
  return {
    busy,
    startedAt,
    value: (cached?.value ?? null) as T | null,
    updated: cached?.updated ?? null,
    error: key && settled?.key === key ? settled.error : null,
  };
}

/** Read-only view of Bitbucket Pipelines: runs, their steps and step logs. */
export default function BitbucketPipelines({ scope, repositoryPath, remoteName, remoteProject, branch, visible, refreshRevision, remoteFooter, onClose }: {
  /** Everything that decides which data may be shown: repository, remote, project and connection. */
  scope: string;
  repositoryPath: string;
  remoteName: string;
  remoteProject: string;
  branch: string | null;
  visible: boolean;
  refreshRevision: number;
  remoteFooter: ReactNode;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [listSize, setListSize] = useLayoutValue("pipelineListSize");
  const [filter, setFilter] = useState<PipelineFilter>(branch ? "branch" : "all");
  const [search, setSearch] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [chosen, setChosen] = useState<BitbucketRun | null>(null);
  const [logStep, setLogStep] = useState<BitbucketStep | null>(null);
  const [tick, setTick] = useState(0);
  const [manual, setManual] = useState(0);
  const rows = useRef<HTMLDivElement>(null);
  const enabled = useWindowFocus() && visible;
  const target = { path: repositoryPath, remote: remoteName };
  const revision = `${refreshRevision}|${manual}`;

  useEffect(() => {
    if (filter !== "branch") return;
    turn(1);
    if (!branch) setFilter("all");
  }, [branch]);

  const list = useRead<BitbucketRunPage>(scope, enabled, tick, "bitbucket_runs", {
    target,
    pageNumber,
    reference: filter === "branch" ? branch ?? "" : "",
    status: filter === "running" || filter === "failed" ? filter : "",
  }, `${revision}|${tick}`);
  const items = list.value?.items ?? [];
  const visibleItems = items.filter((item) => matchesBitbucketRun(item, search));
  const listed = items.find((item) => item.uuid === chosen?.uuid);
  const run = listed ?? chosen ?? items[0] ?? null;
  // A pipeline that the filter or page does not list is followed on its own until it ends.
  const single = useRead<BitbucketRun>(scope, enabled, tick, "bitbucket_run",
    chosen && !listed && (activeStatus(chosen.status) || chosen.status === "manual") ? { target, number: chosen.number } : null, `${revision}|${tick}`);
  useEffect(() => { if (single.value && single.value.uuid === chosen?.uuid) setChosen(single.value); }, [single.value, chosen?.uuid]);

  // Finished runs and steps cannot change, so only active ones follow the polling tick.
  const steps = useRead<BitbucketStep[]>(scope, enabled, tick, "bitbucket_steps", run && { target, run: run.uuid, number: run.number },
    `${revision}|${run?.status}|${run && activeStatus(run.status) ? tick : ""}`, run && bitbucketFinal(run.status, run.created_at, run.duration));
  const stepItems = steps.value ?? [];
  const openStep = logStep && (stepItems.find((step) => step.uuid === logStep.uuid) ?? logStep);
  // A step has no log before it starts.
  const log = useRead<JobLog>(scope, enabled, tick, "bitbucket_step_log", run && openStep?.started_at ? { target, run: run.uuid, step: openStep.uuid } : null,
    `${revision}|${openStep?.status}|${openStep && activeStatus(openStep.status) ? tick : ""}`, openStep && bitbucketFinal(openStep.status, openStep.started_at, openStep.duration));

  const busy = list.busy || single.busy || steps.busy || log.busy;
  const error = list.error ?? single.error ?? steps.error;
  const retryAfter = error?.retryAfter ?? log.error?.retryAfter ?? 0;
  const delay = Math.max(pollDelay([...items, ...(run ? [run] : [])].some((item) => activeStatus(item.status))), retryAfter * 1000);
  useEffect(() => {
    if (!enabled || busy) return;
    // Time spent in the background counts, so coming back to a stale view refreshes it at once.
    const timer = window.setTimeout(() => setTick((value) => value + 1), Math.max(0, list.startedAt.current + delay - Date.now()));
    return () => window.clearTimeout(timer);
  }, [enabled, busy, delay, tick]);

  function select(next: BitbucketRun | null) { setChosen(next); setLogStep(null); }
  function choose(next: PipelineFilter) { setFilter(next); setPageNumber(1); select(null); }
  function turn(page: number) { setPageNumber(page); select(null); }
  const refresh = () => { bitbucketReads.expire(); setManual((value) => value + 1); };

  useEffect(() => {
    if (!visible) return;
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
      const focus = document.activeElement;
      if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
        && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
        && (!focus || focus === document.body || rows.current?.contains(focus))) {
        if (!visibleItems.length) return;
        event.preventDefault();
        const last = visibleItems.length - 1;
        const index = visibleItems.findIndex((item) => item.uuid === run?.uuid);
        const next = event.key === "Home" ? 0 : event.key === "End" ? last : Math.max(0, Math.min(last, index + (event.key === "ArrowDown" ? 1 : -1)));
        if (next !== index) select(visibleItems[next]);
        rows.current?.querySelectorAll<HTMLButtonElement>(".pipeline-row")[next]?.scrollIntoView({ block: "nearest" });
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (logStep) setLogStep(null); else onClose();
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [visible, logStep, onClose, visibleItems, run?.uuid]);

  const statusLabel = (status: string) => pipelineStatuses.includes(status as typeof pipelineStatuses[number]) ? t(pipelineStatusKey(status)) : status;
  const stepName = (step: BitbucketStep) => step.name ?? t("bitbucket.unnamedStep", { number: stepItems.findIndex((item) => item.uuid === step.uuid) + 1 });
  const runDuration = run && bitbucketDuration(run.status, run.created_at, run.duration);
  const time = (value: string) => <time dateTime={value} title={new Date(value).toLocaleString(locale)}>{formatRelativeTime(Date.parse(value), locale)}</time>;
  const updatedAt = list.updated?.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });

  return (
    <section className="gitlab-pipelines" aria-label={t("pipelines.title")} hidden={!visible}>
      <header className="pipelines-bar">
        <div className="pipelines-bar-left">
          <button type="button" className="pipelines-back" onClick={onClose} title={t("pipelines.returnToGraph")}>
            <Icon name="arrow-left" size={14} />{t("common.graph")}<kbd>Esc</kbd>
          </button>
          <span className="pipelines-divider" aria-hidden="true" />
          <div className="pipelines-breadcrumb">
            <h2>{t("pipelines.title")}</h2>
            <ProviderBadge provider="bitbucket" />
            <span className="pipelines-slash" aria-hidden="true">/</span>
            <span className="pipelines-project" title={remoteProject}>{remoteProject}</span>
          </div>
        </div>
        <div className="pipelines-bar-actions">
          {(busy || updatedAt) && (
            <span className="pipelines-sync-pill" role="status" title={updatedAt && !busy ? t("pipelines.updatedAt", { time: updatedAt }) : undefined}>
              <span className={busy ? "pipelines-sync-dot is-busy" : "pipelines-sync-dot"} aria-hidden="true" />
              {busy ? t("common.refreshing") : updatedAt}
            </span>
          )}
          <button type="button" className="icon-button pipelines-bar-icon" disabled={busy} onClick={refresh} aria-label={t("common.refresh")} title={t("common.refresh")}>
            <Icon name="refresh-cw" size={14} />
          </button>
        </div>
      </header>

      {error && (
        <div className="gitlab-error" role="alert">
          {t(`bitbucket.error.${error.code}`)}
          {error.retryAfter ? ` ${t("pipelines.retryInSeconds", { seconds: error.retryAfter })}` : ""}
        </div>
      )}

      <div className="pipelines-body" aria-busy={busy} style={{ "--pipeline-list-size": `${listSize}%` } as CSSProperties}>
        <nav className="pipelines-list" aria-label={t("pipelines.list")}>
          <div className="pipelines-sidebar-controls">
            <div className="pipelines-filter" role="group" aria-label={t("pipelines.filter.label")}>
              {pipelineFilters.map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={filter === value}
                  disabled={value === "branch" && !branch}
                  title={value === "branch" ? `${t("pipelines.filter.currentBranch")}${branch ? ` (${branch})` : ""}` : t(label)}
                  onClick={() => choose(value)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
            <label className="pipelines-search">
              <Icon name="search" size={12} />
              <input type="text" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("pipelines.searchPlaceholder")} aria-label={t("pipelines.searchPlaceholder")} autoComplete="off" spellCheck={false} />
              {search && (
                <button type="button" className="icon-button pipelines-search-clear" onClick={() => setSearch("")} aria-label={t("pipelines.searchClear")} title={t("pipelines.searchClear")}>
                  <Icon name="x" size={11} />
                </button>
              )}
            </label>
          </div>
          <div className="pipelines-rows" ref={rows}>
            {!list.value && list.busy && <Skeleton rows={6} label={t("pipelines.loading")} />}
            {visibleItems.map((item) => (
              <div className="pipeline-row-wrap" key={item.uuid}>
                <button type="button" className="pipeline-row" aria-pressed={run?.uuid === item.uuid} onClick={() => select(item)}>
                  <span className="pipeline-row-status"><Status status={item.status} compact size={14} /></span>
                  <span className="pipeline-row-text">
                    <span className="pipeline-row-title" title={item.title ?? undefined}>{item.title ?? item.pipeline ?? item.ref}</span>
                    <small>
                      <span className="pipeline-row-meta">
                        {item.ref && <code className="pipeline-ref-tag">{item.ref}</code>}
                        <span className="pipeline-row-id">#{item.number}{item.sha ? ` · ${item.sha.slice(0, 7)}` : ""}</span>
                      </span>
                      {time(item.created_at)}
                    </small>
                  </span>
                </button>
              </div>
            ))}
            {list.value && !items.length && (
              <div className="pipelines-empty">
                <p>{filter === "branch" && branch ? t("pipelines.noneOnBranch", { branch }) : t("pipelines.noneForFilters")}</p>
                {filter !== "all" && <button type="button" onClick={() => choose("all")}>{t("common.showAll")}</button>}
              </div>
            )}
            {items.length > 0 && !visibleItems.length && (
              <div className="pipelines-empty">
                <p>{t("common.noResultsFor", { query: search })}</p>
                <button type="button" onClick={() => setSearch("")}>{t("pipelines.searchClear")}</button>
              </div>
            )}
          </div>
          <footer className="pipelines-footer">
            {(pageNumber > 1 || list.value?.nextPage) && (
              <div className="pipelines-pagination">
                <button type="button" disabled={list.busy || pageNumber <= 1} onClick={() => turn(pageNumber - 1)}>{t("common.previous")}</button>
                <span>{t("pipelines.page", { number: pageNumber })}</span>
                <button type="button" disabled={list.busy || !list.value?.nextPage} onClick={() => turn(pageNumber + 1)}>{t("common.next")}</button>
              </div>
            )}
            {remoteFooter}
          </footer>
        </nav>

        <ResizeHandle className="pipelines-resizer" label={t("layout.pipelineListWidth")} orientation="vertical" value={listSize} min={15} max={50} onChange={setListSize} />

        <div className="pipeline-detail" aria-label={t("pipelines.details")}>
          {!run && list.value && (
            <div className="pipelines-empty"><Icon name="workflow" size={24} /><p>{t("pipelines.selectPipeline")}</p></div>
          )}
          {run && <>
            <header className="pipeline-summary">
              <div className="pipeline-summary-top">
                <div className="pipeline-summary-heading">
                  <div className="pipeline-summary-kicker">
                    <span className="pipeline-summary-num">{t("pipelines.number", { id: run.number })}</span>
                    <Status status={run.status} />
                    {run.pipeline && <span className="pipeline-workflow-tag" title={run.pipeline}>{run.pipeline}</span>}
                  </div>
                  <h3 className="pipeline-summary-title" title={run.title ?? run.ref}>{run.title ?? run.ref}</h3>
                </div>
                <div className="pipeline-actions">
                  <ProviderLink provider="bitbucket" instance={bitbucketInstance} url={run.html_url} className="pipeline-action-btn">{t("bitbucket.openInBitbucket")}</ProviderLink>
                </div>
              </div>
              <div className="pipeline-meta-chips">
                {run.ref && <span className="pipeline-meta-chip"><Icon name="git-branch" size={11} /><code>{run.ref}</code></span>}
                {run.sha && <span className="pipeline-meta-chip"><code>{run.sha.slice(0, 8)}</code></span>}
                {run.trigger && <span className="pipeline-meta-text">· {run.trigger}</span>}
                <span className="pipeline-meta-text">· {time(run.created_at)}</span>
                {runDuration !== null && <span className="pipeline-meta-text">· {formatDuration(runDuration)}</span>}
              </div>
            </header>

            <section className="pipeline-dag-section" aria-label={t("bitbucket.steps")}>
              {!steps.value && steps.busy && <Skeleton rows={2} label={t("pipelines.loading")} />}
              {steps.value && !stepItems.length && <p className="pipelines-empty">{t("bitbucket.noSteps")}</p>}
              {stepItems.length > 0 && <>
                <div className="pipeline-dag-header"><span className="pipeline-dag-label">{t("bitbucket.steps")}</span></div>
                <div className="pipeline-jobs-grid">
                  {stepItems.map((step) => {
                    const duration = bitbucketDuration(step.status, step.started_at, step.duration);
                    return (
                      <div className="pipeline-job-row" key={step.uuid}>
                        <button
                          type="button"
                          className="pipeline-job"
                          data-status={step.status}
                          aria-pressed={openStep?.uuid === step.uuid}
                          title={t("pipelines.showJobLogs", { name: stepName(step) })}
                          onClick={() => {
                            // Stay on this pipeline when a newer one tops the list.
                            setChosen(run);
                            setLogStep(openStep?.uuid === step.uuid ? null : step);
                          }}
                        >
                          <Status status={step.status} compact size={15} />
                          <span className="pipeline-job-info">
                            <span className="pipeline-job-name" title={stepName(step)}>{stepName(step)}</span>
                            <span className="pipeline-job-sub">{statusLabel(step.status)}{duration !== null ? ` · ${formatDuration(duration)}` : ""}</span>
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>}
            </section>

            {openStep && (
              <GitLabJobLog
                key={openStep.uuid}
                name={stepName(openStep)}
                live={activeStatus(openStep.status)}
                status={<Status status={openStep.status} compact size={13} />}
                errorPrefix="bitbucket"
                jobLink={<ProviderLink provider="bitbucket" instance={bitbucketInstance} url={openStep.html_url}>{t("bitbucket.openInBitbucket")}</ProviderLink>}
                log={log.value}
                error={openStep.started_at ? log.error : { code: "log_unavailable" }}
                busy={busy}
                onRefresh={refresh}
                onClose={() => setLogStep(null)}
              />
            )}
          </>}
        </div>
      </div>
    </section>
  );
}
