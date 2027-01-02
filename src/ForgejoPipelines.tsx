import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import ResizeHandle from "./ResizeHandle";
import { useLayoutValue } from "./LayoutPreferences";
import GitLabJobLog from "./GitLabJobLog";
import ConfirmDialog from "./ConfirmDialog";
import { showToast } from "./Toasts";
import { formatRelativeTime } from "./relativeTime";
import {
  createGitLabQueue,
  pipelineStatuses,
  pipelineStatusKey,
  pollDelay,
  type JobLog,
} from "./gitlab";
import {
  forgejoDurationSeconds,
  forgejoError,
  forgejoNotificationPreferences,
  isForgejoActiveStatus,
  type ForgejoActionJob,
  type ForgejoActionRun,
  type ForgejoError,
  type ForgejoNotificationPreferences,
  type ForgejoProject,
  type ForgejoRunPage,
  type ForgejoTarget,
} from "./forgejo";
import { updateForgejoPreferences, useForgejoPreferences } from "./forgejoPreferences";
import {
  isForgejoRunWatched,
  syncObservedForgejoRuns,
  toggleWatchForgejoRun,
  unwatchForgejoRun,
  useForgejoWatches,
  type WatchedForgejoRun,
} from "./forgejoNotifications";
import { requestNotificationPermission } from "./gitlabNotifications";
import {
  formatDuration,
  pipelineFilters,
  ProviderBadge,
  ProviderLink,
  Status,
  useWindowFocus,
  type PipelineFilter,
} from "./PipelineShared";

const MAX_FINISHED_LOGS = 6;
const MAX_FINISHED_LOG_CHARS = 4 * 1024 * 1024;

function setBoundedLogs(map: Map<string, JobLog>, key: string, value: JobLog) {
  map.delete(key);
  if (value.text.length > MAX_FINISHED_LOG_CHARS) return;
  map.set(key, value);
  let total = 0;
  for (const entry of map.values()) total += entry.text.length;
  while (map.size > MAX_FINISHED_LOGS || (total > MAX_FINISHED_LOG_CHARS && map.size > 1)) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    total -= map.get(oldest)?.text.length ?? 0;
    map.delete(oldest);
  }
}

export type ForgejoJumpTarget = {
  id: number;
  runId: number;
  jobId?: number | null;
};

export default function ForgejoPipelines({
  repositoryPath,
  remoteName,
  remoteProject,
  instance,
  branch,
  visible,
  refreshRevision,
  jumpTarget = null,
  onJumpHandled,
  remoteFooter,
  onClose,
}: {
  repositoryPath: string;
  remoteName: string;
  remoteProject: string;
  instance: string;
  branch: string | null;
  visible: boolean;
  refreshRevision: number;
  jumpTarget?: ForgejoJumpTarget | null;
  onJumpHandled?: () => void;
  remoteFooter: ReactNode;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const preferences = useForgejoPreferences();
  const notifyPrefs = forgejoNotificationPreferences(preferences);
  const watches = useForgejoWatches();
  const [listSize, setListSize] = useLayoutValue("pipelineListSize");
  const [filter, setFilter] = useState<PipelineFilter>(branch ? "branch" : "all");
  const [search, setSearch] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [chosen, setChosen] = useState<number | null>(null);
  const [logSelection, setLogSelection] = useState<{
    target: string;
    runId: number;
    job: ForgejoActionJob;
  } | null>(null);
  const [pendingJobId, setPendingJobId] = useState<{
    target: string;
    runId: number;
    jobId: number;
  } | null>(null);
  const [project, setProject] = useState<{ key: string; value: ForgejoProject } | null>(null);
  const [listState, setListState] = useState<{
    key: string;
    page: ForgejoRunPage;
    updated: Date;
  } | null>(null);
  const [jobsState, setJobsState] = useState<{ key: string; items: ForgejoActionJob[] } | null>(
    null,
  );
  const [logState, setLogState] = useState<{
    key: string;
    value: JobLog | null;
    error: ForgejoError | null;
  } | null>(null);
  const [error, setError] = useState<ForgejoError | null>(null);
  const [actionError, setActionError] = useState<ForgejoError | null>(null);
  const [readBusy, setReadBusy] = useState(false);
  const [writeBusy, setWriteBusy] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<ForgejoActionRun | null>(null);
  const [tick, setTick] = useState(0);
  const [bellOpen, setBellOpen] = useState(false);

  const focused = useWindowFocus();
  const enabled = visible && focused;
  const mounted = useRef(true);
  const writing = useRef(false);
  const force = useRef(false);
  const retryAt = useRef(0);
  const lastHandledJumpId = useRef<number | null>(null);
  const prevFocused = useRef(true);
  const queue = useRef(createGitLabQueue());
  const rows = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLDivElement>(null);
  const finishedLogs = useRef(new Map<string, JobLog>());
  const lastList = useRef<{
    key: string;
    tick: number;
    page: ForgejoRunPage;
    updated: Date;
  } | null>(null);

  const target: ForgejoTarget = { path: repositoryPath, remote: remoteName, instance };
  const targetKey = JSON.stringify(target);
  const projectLabel = project?.key === targetKey ? project.value.full_name : remoteProject;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queue.current.invalidate();
    };
  }, []);
  useEffect(() => {
    if (!visible) {
      setBellOpen(false);
      setCancelTarget(null);
      setPendingJobId(null);
      finishedLogs.current.clear();
      setLogState(null);
    }
  }, [visible]);
  useEffect(() => {
    if (!bellOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!bellRef.current?.contains(event.target as Node)) setBellOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [bellOpen]);
  useEffect(() => {
    if (!branch && filter === "branch") setFilter("all");
  }, [branch, filter]);
  useEffect(() => {
    if (visible) {
      force.current = true;
      setTick((value) => value + 1);
    }
  }, [refreshRevision, visible]);
  useEffect(() => {
    if (!jumpTarget || lastHandledJumpId.current === jumpTarget.id) return;
    lastHandledJumpId.current = jumpTarget.id;
    setFilter("all");
    setSearch("");
    setPageNumber(1);
    setChosen(jumpTarget.runId);
    setLogSelection(null);
    setPendingJobId(
      jumpTarget.jobId
        ? { target: targetKey, runId: jumpTarget.runId, jobId: jumpTarget.jobId }
        : null,
    );
    force.current = true;
    setTick((value) => value + 1);
    onJumpHandled?.();
  }, [jumpTarget?.id, jumpTarget?.runId, jumpTarget?.jobId, targetKey, onJumpHandled]);

  const reference = filter === "branch" ? (branch ?? "") : "";
  const status = filter === "running" || filter === "failed" ? filter : "";
  const listKey = JSON.stringify([targetKey, pageNumber, reference, status]);
  const list = listState?.key === listKey ? listState : null;

  const searchTerm = search.trim().toLowerCase();
  const visibleItems = (list?.page.items ?? []).filter((item) => {
    if (!searchTerm) return true;
    const idStr = String(item.run_number || item.id);
    return (
      (item.title?.toLowerCase().includes(searchTerm) ?? false) ||
      item.workflow_name.toLowerCase().includes(searchTerm) ||
      item.ref.toLowerCase().includes(searchTerm) ||
      item.sha.toLowerCase().includes(searchTerm) ||
      idStr.includes(searchTerm) ||
      `#${idStr}`.includes(searchTerm)
    );
  });

  const selected = chosen ?? list?.page.items[0]?.id ?? null;
  const run = list?.page.items.find((item) => item.id === selected) ?? null;
  const jobs = run
    ? run.jobs.length > 0
      ? run.jobs
      : jobsState && jobsState.key.startsWith(`${targetKey}|${run.id}|`)
        ? jobsState.items
        : []
    : [];
  const jobsReady =
    !!run &&
    (run.jobs.length > 0 ||
      (jobsState !== null && jobsState.key.startsWith(`${targetKey}|${run.id}|`)));
  useEffect(() => {
    if (!pendingJobId || pendingJobId.target !== targetKey) return;
    if (selected !== pendingJobId.runId) {
      setPendingJobId(null);
      return;
    }
    if (!jobsReady || !run || run.id !== pendingJobId.runId) return;
    const job = jobs.find((entry) => entry.id === pendingJobId.jobId) ?? null;
    if (job) setLogSelection({ target: targetKey, runId: run.id, job });
    setPendingJobId(null);
  }, [pendingJobId, targetKey, selected, jobsReady, run, jobs]);

  const logJob =
    logSelection?.target === targetKey && logSelection.runId === selected ? logSelection.job : null;
  const currentLogJob = logJob ? (jobs.find((j) => j.id === logJob.id) ?? logJob) : null;
  const logKey = logJob ? `${targetKey}|${logJob.id}` : "";
  const activeLog = logJob && logState?.key === logKey ? logState : null;

  function receiveError(cause: unknown) {
    const value = forgejoError(cause);
    if (value.retryAfter) retryAt.current = Date.now() + value.retryAfter * 1000;
    setError(value);
  }

  useEffect(() => {
    if (!enabled || writing.current || Date.now() < retryAt.current) {
      setReadBusy(false);
      return;
    }
    let canceled = false;
    setReadBusy(true);
    const parsedTarget: ForgejoTarget = JSON.parse(targetKey);
    const forced = force.current;
    force.current = false;

    void queue.current
      .run(
        async (current) => {
          let listed = lastList.current;
          const listDue =
            forced ||
            listed?.key !== listKey ||
            listed.tick !== tick ||
            Date.now() - listed.updated.getTime() >=
              pollDelay(listed.page.items.some((r) => isForgejoActiveStatus(r.status)));

          const [projectValue, page] = await Promise.all([
            project?.key !== targetKey
              ? invoke<ForgejoProject>("forgejo_project", { target: parsedTarget })
              : null,
            listDue
              ? invoke<ForgejoRunPage>("forgejo_runs", {
                  target: parsedTarget,
                  pageNumber,
                  reference,
                  status,
                })
              : null,
          ]);
          if (!current()) return null;
          if (projectValue) setProject({ key: targetKey, value: projectValue });
          if (page) {
            listed = lastList.current = { key: listKey, tick, page, updated: new Date() };
            syncObservedForgejoRuns(targetKey, page.items, projectValue?.full_name ?? projectLabel);
          }
          if (!listed) return null;

          const activeId = chosen ?? listed.page.items[0]?.id ?? null;
          const activeRun = listed.page.items.find((r) => r.id === activeId) ?? null;
          let loadedJobs: { key: string; items: ForgejoActionJob[] } | null = null;
          if (activeRun && activeRun.jobs.length === 0 && current()) {
            try {
              const items = await invoke<ForgejoActionJob[]>("forgejo_run_jobs", {
                target: parsedTarget,
                runId: activeRun.id,
              });
              loadedJobs = {
                key: `${targetKey}|${activeRun.id}|${activeRun.status}|${tick}`,
                items,
              };
            } catch {
              loadedJobs = {
                key: `${targetKey}|${activeRun.id}|${activeRun.status}|${tick}`,
                items: [],
              };
            }
          }

          let logResult: { key: string; value: JobLog | null; error: ForgejoError | null } | null =
            null;
          if (logJob && logSelection?.runId === activeId && current()) {
            const latestJob =
              loadedJobs?.items.find((j) => j.id === logJob.id) ??
              activeRun?.jobs.find((j) => j.id === logJob.id) ??
              logJob;
            const cached = finishedLogs.current.get(logKey);
            if (cached && !forced) {
              logResult = { key: logKey, value: cached, error: null };
            } else {
              try {
                const value = await invoke<JobLog>("forgejo_job_log", {
                  target: parsedTarget,
                  jobId: logJob.id,
                });
                if (!isForgejoActiveStatus(latestJob.status))
                  setBoundedLogs(finishedLogs.current, logKey, value);
                logResult = { key: logKey, value, error: null };
              } catch (cause) {
                logResult = { key: logKey, value: null, error: forgejoError(cause) };
              }
            }
          }

          return { list: listed, jobs: loadedJobs, log: logResult };
        },
        (result) => {
          if (!result) return;
          setListState(result.list);
          if (result.jobs) setJobsState(result.jobs);
          if (result.log) {
            setLogState((old) =>
              result.log?.error && old?.key === result.log.key && old.value
                ? { ...old, error: result.log.error }
                : result.log,
            );
          }
          setError(null);
        },
        receiveError,
      )
      .finally(() => {
        if (!canceled) setReadBusy(false);
      });

    return () => {
      canceled = true;
      queue.current.invalidate();
    };
  }, [enabled, targetKey, listKey, chosen, logKey, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const anyActive = !!list?.page.items.some((r) => isForgejoActiveStatus(r.status));
  useEffect(() => {
    const regained = focused && !prevFocused.current;
    prevFocused.current = focused;
    if (!regained || !visible) return;
    if (!readBusy && !writing.current && Date.now() >= retryAt.current) {
      const age = lastList.current ? Date.now() - lastList.current.updated.getTime() : Infinity;
      if (age >= 5000) {
        force.current = true;
        setTick((value) => value + 1);
      }
    }
  }, [focused, visible, readBusy]);

  useEffect(() => {
    if (!enabled || readBusy || writeBusy || cancelTarget) return;
    const timer = window.setTimeout(() => {
      if (!writing.current && Date.now() >= retryAt.current) setTick((value) => value + 1);
    }, pollDelay(anyActive));
    return () => window.clearTimeout(timer);
  }, [enabled, readBusy, writeBusy, cancelTarget, anyActive, tick]);

  useEffect(() => {
    if (!visible) return;
    const keys = (event: KeyboardEvent) => {
      const focus = document.activeElement;
      if (
        ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.defaultPrevented &&
        (!focus || focus === document.body || rows.current?.contains(focus)) &&
        !document.querySelector("dialog[open]")
      ) {
        if (!visibleItems.length) return;
        event.preventDefault();
        if (writeBusy) return;
        const index = visibleItems.findIndex((item) => item.id === selected);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? visibleItems.length - 1
              : Math.max(
                  0,
                  Math.min(visibleItems.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)),
                );
        if (next !== index) {
          setChosen(visibleItems[next].id);
          setLogSelection(null);
        }
        rows.current
          ?.querySelectorAll<HTMLButtonElement>(".pipeline-row")
          [next]?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        cancelTarget ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      if (bellOpen) setBellOpen(false);
      else if (logJob) setLogSelection(null);
      else onClose();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [visible, bellOpen, cancelTarget, logJob, onClose, visibleItems, selected, writeBusy]);

  const busy = readBusy || writeBusy;
  const rateLimited = Date.now() < retryAt.current;
  function refreshNow() {
    if (!busy && Date.now() >= retryAt.current) {
      force.current = true;
      setTick((value) => value + 1);
    }
  }
  function choose(next: PipelineFilter) {
    setFilter(next);
    setPageNumber(1);
    setChosen(null);
    setLogSelection(null);
  }

  async function cancelRun(targetRun: ForgejoActionRun) {
    if (writing.current || readBusy) return;
    writing.current = true;
    setWriteBusy(true);
    setActionError(null);
    try {
      await invoke("forgejo_cancel_run", { target: JSON.parse(targetKey), runId: targetRun.id });
      if (!mounted.current) return;
      setCancelTarget(null);
      showToast({ text: t("forgejo.cancelRequested") });
    } catch (cause) {
      if (!mounted.current) return;
      const failure = forgejoError(cause);
      setActionError(failure);
      if (failure.retryAfter) retryAt.current = Date.now() + failure.retryAfter * 1000;
      setCancelTarget(null);
    } finally {
      writing.current = false;
      if (mounted.current) {
        setWriteBusy(false);
        force.current = true;
        setTick((value) => value + 1);
      }
    }
  }

  function saveNotifyPrefs(patch: Partial<ForgejoNotificationPreferences>) {
    if (patch.os) requestNotificationPermission();
    try {
      updateForgejoPreferences((value) => ({
        ...value,
        notifications: { ...forgejoNotificationPreferences(value), ...patch },
      }));
    } catch {
      setError({ code: "storage" });
    }
  }

  function toggleWatch(item: ForgejoActionRun) {
    if (!isForgejoActiveStatus(item.status)) return;
    toggleWatchForgejoRun({
      targetKey,
      repositoryPath,
      target,
      projectLabel,
      runId: item.id,
      runNumber: item.run_number,
      ref: item.ref,
      title: item.title,
      status: item.status,
    });
  }

  function focusWatched(entry: WatchedForgejoRun) {
    setBellOpen(false);
    if (entry.repositoryPath !== repositoryPath) return;
    setFilter("all");
    setSearch("");
    setPageNumber(1);
    setChosen(entry.runId);
    setLogSelection(null);
  }

  const repoWatches = watches.watched.filter((entry) => entry.repositoryPath === repositoryPath);
  const otherWatches = watches.watched.filter((entry) => entry.repositoryPath !== repositoryPath);
  const totalWatchCount = watches.watched.length;
  const selectedWatched = !!run && isForgejoRunWatched(targetKey, run.id);

  const totalJobs = jobs.length;
  const successCount = jobs.filter((j) => j.status === "success").length;
  const failedCount = jobs.filter((j) => j.status === "failed").length;
  const runningCount = jobs.filter((j) => j.status === "running").length;
  const pendingCount = jobs.filter((j) => j.status === "pending").length;
  const otherCount = Math.max(
    0,
    totalJobs - successCount - failedCount - runningCount - pendingCount,
  );
  const progressText =
    failedCount > 0
      ? t("pipelines.progressFailed", { count: failedCount, done: successCount, total: totalJobs })
      : runningCount > 0 || pendingCount > 0
        ? t("pipelines.progressRunning", { running: runningCount, pending: pendingCount })
        : t("pipelines.progressCompleted", { done: successCount, total: totalJobs });

  const focusJob =
    jobs.find((j) => j.status === "failed") ??
    jobs.find((j) => j.status === "running") ??
    jobs[0] ??
    null;

  const runDuration = run
    ? forgejoDurationSeconds(
        run.run_started_at ?? run.created_at,
        isForgejoActiveStatus(run.status) ? null : run.updated_at,
      )
    : null;
  const displayedError = actionError ?? error;
  const actionsDisabled =
    error?.code === "actions_unavailable" ||
    (project?.key === targetKey && !project.value.has_actions);

  return (
    <section className="gitlab-pipelines" aria-label={t("forgejo.actionsTitle")} hidden={!visible}>
      <header className="pipelines-bar">
        <div className="pipelines-bar-left">
          <button
            type="button"
            className="pipelines-back"
            onClick={onClose}
            title={t("pipelines.returnToGraph")}
          >
            <Icon name="arrow-left" size={14} />
            {t("common.graph")}
            <kbd>Esc</kbd>
          </button>
          <span className="pipelines-divider" aria-hidden="true" />
          <div className="pipelines-breadcrumb">
            <h2>{t("pipelines.title")}</h2>
            <ProviderBadge provider="forgejo" />
            {projectLabel && (
              <>
                <span className="pipelines-slash" aria-hidden="true">
                  /
                </span>
                <span className="pipelines-project" title={projectLabel}>
                  {projectLabel}
                </span>
              </>
            )}
          </div>
        </div>
        <div className="pipelines-bar-actions">
          {(readBusy || list) && (
            <span
              className="pipelines-sync-pill"
              role="status"
              title={
                list && !readBusy
                  ? t("pipelines.updatedAt", {
                      time: list.updated.toLocaleTimeString(locale, {
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                    })
                  : undefined
              }
            >
              <span
                className={readBusy ? "pipelines-sync-dot is-busy" : "pipelines-sync-dot"}
                aria-hidden="true"
              />
              {readBusy
                ? t("common.refreshing")
                : list?.updated.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
          <div className="pipelines-bell-anchor" ref={bellRef}>
            <button
              type="button"
              className={`icon-button pipelines-bar-icon pipelines-bell-trigger${totalWatchCount > 0 || bellOpen ? " is-active" : ""}`}
              aria-expanded={bellOpen}
              aria-haspopup="dialog"
              aria-label={t("pipelines.notify.menuTitle")}
              title={
                totalWatchCount > 0
                  ? t("pipelines.notify.activeCountTitle", { count: totalWatchCount })
                  : t("pipelines.notify.menuTitle")
              }
              onClick={() => setBellOpen((open) => !open)}
            >
              <Icon name="bell" size={14} />
              {totalWatchCount > 0 && (
                <span className="pipelines-bell-badge" aria-hidden="true">
                  {totalWatchCount}
                </span>
              )}
            </button>
            {bellOpen && (
              <div
                className="pipelines-bell-popover"
                role="dialog"
                aria-label={t("pipelines.notify.menuTitle")}
              >
                <header className="pipelines-bell-head">
                  <span className="pipelines-bell-title">
                    <Icon name="bell" size={13} />
                    {t("pipelines.notify.menuTitle")}
                  </span>
                  <button
                    type="button"
                    className="icon-button pipelines-bell-close"
                    aria-label={t("common.close")}
                    onClick={() => setBellOpen(false)}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </header>
                <div className="pipelines-bell-section">
                  <span className="pipelines-bell-kicker">
                    {t("pipelines.notify.watchedHeading", { count: repoWatches.length })}
                  </span>
                  {repoWatches.length > 0 ? (
                    <div className="pipelines-watched-list">
                      {repoWatches.map((entry) => (
                        <div className="pipelines-watched-item" key={entry.key}>
                          <button
                            type="button"
                            className="pipelines-watched-jump"
                            onClick={() => focusWatched(entry)}
                          >
                            <Status status={entry.status} compact size={13} />
                            <span className="pipelines-watched-info">
                              <span className="pipelines-watched-name">
                                #{entry.runNumber || entry.runId}
                                {entry.title ? ` · ${entry.title}` : ""}
                              </span>
                              <span className="pipelines-watched-meta">
                                {entry.ref} ·{" "}
                                {pipelineStatuses.includes(
                                  entry.status as (typeof pipelineStatuses)[number],
                                )
                                  ? t(pipelineStatusKey(entry.status))
                                  : entry.status}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="icon-button pipelines-watched-remove"
                            aria-label={t("pipelines.notify.stopWatching")}
                            title={t("pipelines.notify.stopWatching")}
                            onClick={() => unwatchForgejoRun(entry.targetKey, entry.runId)}
                          >
                            <Icon name="x" size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="pipelines-watched-empty">{t("pipelines.notify.noneWatched")}</p>
                  )}
                  {otherWatches.length > 0 && (
                    <>
                      <span className="pipelines-bell-kicker pipelines-bell-kicker-sub">
                        {t("pipelines.notify.otherReposHeading", { count: otherWatches.length })}
                      </span>
                      <div className="pipelines-watched-list">
                        {otherWatches.map((entry) => (
                          <div className="pipelines-watched-item" key={entry.key}>
                            <div className="pipelines-watched-static">
                              <Status status={entry.status} compact size={13} />
                              <span className="pipelines-watched-info">
                                <span className="pipelines-watched-name">
                                  {entry.projectLabel || entry.repositoryPath} · #
                                  {entry.runNumber || entry.runId}
                                </span>
                                <span className="pipelines-watched-meta">{entry.ref}</span>
                              </span>
                            </div>
                            <button
                              type="button"
                              className="icon-button pipelines-watched-remove"
                              aria-label={t("pipelines.notify.stopWatching")}
                              title={t("pipelines.notify.stopWatching")}
                              onClick={() => unwatchForgejoRun(entry.targetKey, entry.runId)}
                            >
                              <Icon name="x" size={11} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
                <div className="pipelines-bell-section">
                  <span className="pipelines-bell-kicker">{t("pipelines.notify.whenHeading")}</span>
                  <div
                    className="pipelines-bell-mode"
                    role="group"
                    aria-label={t("pipelines.notify.whenHeading")}
                  >
                    <button
                      type="button"
                      aria-pressed={notifyPrefs.mode === "both"}
                      onClick={() => saveNotifyPrefs({ mode: "both" })}
                    >
                      {t("pipelines.notify.modeBoth")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={notifyPrefs.mode === "failed"}
                      onClick={() => saveNotifyPrefs({ mode: "failed" })}
                    >
                      {t("pipelines.notify.modeFailed")}
                    </button>
                  </div>
                  <label className="pipelines-bell-toggle">
                    <span className="pipelines-bell-toggle-text">
                      <strong>{t("pipelines.notify.osTitle")}</strong>
                      <small>{t("pipelines.notify.osHint")}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={notifyPrefs.os}
                      onChange={(event) => saveNotifyPrefs({ os: event.target.checked })}
                    />
                  </label>
                  <label className="pipelines-bell-toggle">
                    <span className="pipelines-bell-toggle-text">
                      <strong>{t("pipelines.notify.autoWatchTitle")}</strong>
                      <small>{t("pipelines.notify.autoWatchHint")}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={notifyPrefs.autoWatch}
                      onChange={(event) => saveNotifyPrefs({ autoWatch: event.target.checked })}
                    />
                  </label>
                </div>
                <footer className="pipelines-bell-foot">
                  <Icon name="info" size={12} />
                  <span>{t("pipelines.notify.backgroundHint")}</span>
                </footer>
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button pipelines-bar-icon"
            disabled={busy || rateLimited}
            onClick={refreshNow}
            aria-label={t("common.refresh")}
            title={t("common.refresh")}
          >
            <Icon name="refresh-cw" size={14} />
          </button>
        </div>
      </header>

      {displayedError && !actionsDisabled && (
        <div className="gitlab-error" role="alert">
          {t(`forgejo.error.${displayedError.code}`)}
          {displayedError.retryAfter
            ? ` ${t("pipelines.retryInSeconds", { seconds: displayedError.retryAfter })}`
            : ""}
          {displayedError.reason && <pre>{displayedError.reason}</pre>}
          <button
            type="button"
            className="icon-button"
            aria-label={t("common.dismissError")}
            onClick={() => {
              setError(null);
              setActionError(null);
            }}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}

      {actionsDisabled ? (
        <div className="pipelines-empty-stage">
          <div className="pipelines-connect-card">
            <div className="pipelines-connect-head">
              <span className="dialog-glyph">
                <Icon name="workflow" size={16} />
              </span>
              <div>
                <h3>{t("forgejo.actionsUnavailableTitle")}</h3>
                <p>{t("forgejo.actionsUnavailableHint")}</p>
              </div>
            </div>
            {project?.key === targetKey && project.value.html_url && (
              <div className="pipelines-connect-actions">
                <ProviderLink
                  provider="forgejo"
                  instance={instance}
                  url={project.value.html_url}
                  className="pipeline-action-btn"
                >
                  {t("forgejo.openInForgejo")}
                </ProviderLink>
              </div>
            )}
            {remoteFooter}
          </div>
        </div>
      ) : (
        <div
          className="pipelines-body"
          aria-busy={readBusy}
          style={{ "--pipeline-list-size": `${listSize}%` } as CSSProperties}
        >
          <nav className="pipelines-list" aria-label={t("pipelines.list")}>
            <div className="pipelines-sidebar-controls">
              <div
                className="pipelines-filter"
                role="group"
                aria-label={t("pipelines.filter.label")}
              >
                {pipelineFilters.map(([value, label]) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={filter === value}
                    disabled={writeBusy || (value === "branch" && !branch)}
                    title={
                      value === "branch"
                        ? branch
                          ? `${t("pipelines.filter.currentBranch")} (${branch})`
                          : t("pipelines.filter.currentBranch")
                        : t(label)
                    }
                    onClick={() => choose(value)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
              <label className="pipelines-search">
                <Icon name="search" size={12} />
                <input
                  type="text"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("pipelines.searchPlaceholder")}
                  aria-label={t("pipelines.searchPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                />
                {search && (
                  <button
                    type="button"
                    className="icon-button pipelines-search-clear"
                    onClick={() => setSearch("")}
                    aria-label={t("pipelines.searchClear")}
                    title={t("pipelines.searchClear")}
                  >
                    <Icon name="x" size={11} />
                  </button>
                )}
              </label>
            </div>
            <div className="pipelines-rows" ref={rows}>
              {!list && readBusy && <Skeleton rows={6} label={t("pipelines.loading")} />}
              {visibleItems.map((item) => {
                const canWatch = isForgejoActiveStatus(item.status);
                const watched = canWatch && isForgejoRunWatched(targetKey, item.id);
                const timestamp = item.run_started_at || item.created_at || item.updated_at;
                return (
                  <div
                    className={`pipeline-row-wrap${canWatch ? " has-bell" : ""}${watched ? " is-watched" : ""}`}
                    key={item.id}
                  >
                    <button
                      type="button"
                      className="pipeline-row"
                      aria-pressed={selected === item.id}
                      disabled={writeBusy}
                      onClick={() => {
                        setChosen(item.id);
                        setLogSelection(null);
                      }}
                    >
                      <span className="pipeline-row-status">
                        <Status status={item.status} compact size={14} />
                      </span>
                      <span className="pipeline-row-text">
                        {item.title ? (
                          <span className="pipeline-row-title" title={item.title}>
                            {item.title}
                          </span>
                        ) : (
                          <span className="pipeline-row-ref">{item.ref || item.workflow_name}</span>
                        )}
                        <small>
                          <span className="pipeline-row-meta">
                            {item.ref && <code className="pipeline-ref-tag">{item.ref}</code>}
                            <span className="pipeline-row-id">
                              #{item.run_number || item.id}
                              {item.sha ? ` · ${item.sha.slice(0, 7)}` : ""}
                            </span>
                          </span>
                          {timestamp && (
                            <time
                              dateTime={timestamp}
                              title={new Date(timestamp).toLocaleString(locale)}
                            >
                              {formatRelativeTime(Date.parse(timestamp), locale)}
                            </time>
                          )}
                        </small>
                        {item.jobs.length > 0 && (
                          <span className="pipeline-row-pips" aria-hidden="true">
                            {item.jobs.slice(0, 12).map((job) => (
                              <span
                                key={job.id}
                                className="pipeline-row-pip"
                                data-status={job.status}
                              />
                            ))}
                          </span>
                        )}
                      </span>
                    </button>
                    {canWatch && (
                      <button
                        type="button"
                        className={`icon-button pipeline-row-bell${watched ? " is-watched" : ""}`}
                        aria-pressed={watched}
                        aria-label={t(
                          watched
                            ? "pipelines.notify.stopWatching"
                            : "pipelines.notify.watchPipeline",
                        )}
                        title={t(
                          watched
                            ? "pipelines.notify.stopWatching"
                            : "pipelines.notify.watchPipeline",
                        )}
                        onClick={() => toggleWatch(item)}
                      >
                        <Icon name="bell" size={12} />
                      </button>
                    )}
                  </div>
                );
              })}
              {list && !list.page.items.length && (
                <div className="pipelines-empty">
                  <p>
                    {filter === "branch" && branch
                      ? t("pipelines.noneOnBranch", { branch })
                      : t("pipelines.noneForFilters")}
                  </p>
                  {filter !== "all" && (
                    <button type="button" onClick={() => choose("all")}>
                      {t("common.showAll")}
                    </button>
                  )}
                </div>
              )}
              {list && list.page.items.length > 0 && !visibleItems.length && (
                <div className="pipelines-empty">
                  <p>{t("common.noResultsFor", { query: search })}</p>
                  <button type="button" onClick={() => setSearch("")}>
                    {t("pipelines.searchClear")}
                  </button>
                </div>
              )}
            </div>
            <footer className="pipelines-footer">
              {(pageNumber > 1 || list?.page.nextPage) && (
                <div className="pipelines-pagination">
                  <button
                    type="button"
                    disabled={busy || pageNumber <= 1}
                    onClick={() => {
                      setPageNumber((v) => v - 1);
                      setChosen(null);
                      setLogSelection(null);
                    }}
                  >
                    {t("common.previous")}
                  </button>
                  <span>{t("pipelines.page", { number: pageNumber })}</span>
                  <button
                    type="button"
                    disabled={busy || !list?.page.nextPage}
                    onClick={() => {
                      setPageNumber(list!.page.nextPage!);
                      setChosen(null);
                      setLogSelection(null);
                    }}
                  >
                    {t("common.next")}
                  </button>
                </div>
              )}
              {remoteFooter}
            </footer>
          </nav>

          <ResizeHandle
            className="pipelines-resizer"
            label={t("layout.pipelineListWidth")}
            orientation="vertical"
            value={listSize}
            min={15}
            max={50}
            onChange={setListSize}
          />

          <div className="pipeline-detail" aria-label={t("pipelines.details")}>
            {!selected && list && (
              <div className="pipelines-empty">
                <Icon name="workflow" size={24} />
                <p>{t("pipelines.selectPipeline")}</p>
              </div>
            )}
            {run && (
              <>
                <header className="pipeline-summary">
                  <div className="pipeline-summary-top">
                    <div className="pipeline-summary-heading">
                      <div className="pipeline-summary-kicker">
                        <span className="pipeline-summary-num">
                          {t("pipelines.number", { id: run.run_number || run.id })}
                        </span>
                        <Status status={run.status} />
                        <span className="pipeline-workflow-tag" title={run.workflow_name}>
                          {run.workflow_name}
                        </span>
                      </div>
                      <h3 className="pipeline-summary-title" title={run.title ?? run.ref}>
                        {run.title ?? run.ref}
                      </h3>
                    </div>
                    <div className="pipeline-actions">
                      {isForgejoActiveStatus(run.status) && (
                        <>
                          <button
                            type="button"
                            className={`pipeline-action-btn pipeline-watch-btn${selectedWatched ? " is-watched" : ""}`}
                            aria-pressed={selectedWatched}
                            title={t(
                              selectedWatched
                                ? "pipelines.notify.stopWatching"
                                : "pipelines.notify.watchPipeline",
                            )}
                            onClick={() => toggleWatch(run)}
                          >
                            <Icon name="bell" size={12} />
                            <span>
                              {t(
                                selectedWatched
                                  ? "pipelines.notify.watching"
                                  : "pipelines.notify.watch",
                              )}
                            </span>
                            {selectedWatched && (
                              <span className="pipeline-watch-dot" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            className="pipeline-action-btn is-danger"
                            disabled={busy || rateLimited}
                            onClick={() => setCancelTarget(run)}
                          >
                            <Icon name="x" size={12} />
                            {t("pipelines.cancel")}
                          </button>
                        </>
                      )}
                      <ProviderLink
                        provider="forgejo"
                        instance={instance}
                        url={run.html_url}
                        className="pipeline-action-btn"
                      >
                        {t("forgejo.openInForgejo")}
                      </ProviderLink>
                    </div>
                  </div>
                  <div className="pipeline-meta-chips">
                    {run.ref && (
                      <span className="pipeline-meta-chip">
                        <Icon name="git-branch" size={11} />
                        <code>{run.ref}</code>
                      </span>
                    )}
                    {run.sha && (
                      <span className="pipeline-meta-chip">
                        <code>{run.sha.slice(0, 8)}</code>
                      </span>
                    )}
                    {run.event && <span className="pipeline-meta-text">· {run.event}</span>}
                    {(run.run_started_at || run.created_at) && (
                      <span className="pipeline-meta-text">
                        ·{" "}
                        <time
                          dateTime={run.run_started_at || run.created_at}
                          title={new Date(run.run_started_at || run.created_at).toLocaleString(
                            locale,
                          )}
                        >
                          {formatRelativeTime(
                            Date.parse(run.run_started_at || run.created_at),
                            locale,
                          )}
                        </time>
                      </span>
                    )}
                  </div>
                  {totalJobs > 0 && (
                    <div className="pipeline-progress">
                      <div className="pipeline-progress-track" aria-hidden="true">
                        {successCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="success"
                            style={{ width: `${(successCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {failedCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="failed"
                            style={{ width: `${(failedCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {runningCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="running"
                            style={{ width: `${(runningCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {pendingCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="pending"
                            style={{ width: `${(pendingCount / totalJobs) * 100}%` }}
                          />
                        )}
                        {otherCount > 0 && (
                          <span
                            className="pipeline-progress-seg"
                            data-status="skipped"
                            style={{ width: `${(otherCount / totalJobs) * 100}%` }}
                          />
                        )}
                      </div>
                      <span className="pipeline-progress-label">
                        {progressText}
                        {runDuration !== null ? ` · ${formatDuration(runDuration)}` : ""}
                      </span>
                    </div>
                  )}
                </header>

                <section
                  className="pipeline-dag-section"
                  aria-label={t("github.jobsCount", { count: totalJobs })}
                >
                  {totalJobs > 0 ? (
                    <>
                      <div className="pipeline-dag-header">
                        <span className="pipeline-dag-label">
                          {t("github.jobsCount", { count: totalJobs })}
                        </span>
                        <span className="pipeline-dag-hint">
                          {t(logJob ? "pipelines.closeJobHint" : "pipelines.selectJob")}
                        </span>
                      </div>
                      <div className="pipeline-jobs-grid">
                        {jobs.map((job) => {
                          const dur = forgejoDurationSeconds(
                            job.started_at,
                            isForgejoActiveStatus(job.status) ? null : job.updated_at,
                          );
                          const statusLabel = pipelineStatuses.includes(
                            job.status as (typeof pipelineStatuses)[number],
                          )
                            ? t(pipelineStatusKey(job.status))
                            : job.status;
                          return (
                            <div className="pipeline-job-row" key={job.id}>
                              <button
                                type="button"
                                className="pipeline-job"
                                data-status={job.status}
                                aria-pressed={logJob?.id === job.id}
                                title={t("pipelines.showJobLogs", { name: job.name })}
                                onClick={() =>
                                  setLogSelection(
                                    logJob?.id === job.id
                                      ? null
                                      : { target: targetKey, runId: run.id, job },
                                  )
                                }
                              >
                                <Status status={job.status} compact size={15} />
                                <span className="pipeline-job-info">
                                  <span className="pipeline-job-name" title={job.name}>
                                    {job.name}
                                  </span>
                                  <span className="pipeline-job-sub">
                                    {dur !== null
                                      ? `${statusLabel} · ${formatDuration(dur)}`
                                      : statusLabel}
                                  </span>
                                </span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <p className="pipelines-empty">{t("pipelines.noJobs")}</p>
                  )}
                </section>

                {logJob ? (
                  <GitLabJobLog
                    key={logJob.id}
                    name={logJob.name}
                    stage={run.workflow_name}
                    live={isForgejoActiveStatus(currentLogJob?.status ?? logJob.status)}
                    status={
                      <Status status={currentLogJob?.status ?? logJob.status} compact size={13} />
                    }
                    errorPrefix="forgejo"
                    jobLink={
                      <ProviderLink
                        provider="forgejo"
                        instance={instance}
                        url={logJob.html_url ?? run.html_url}
                      >
                        {t("forgejo.openJobInForgejo")}
                      </ProviderLink>
                    }
                    log={activeLog?.value ?? null}
                    error={activeLog?.error ?? null}
                    busy={busy}
                    onRefresh={refreshNow}
                    onClose={() => setLogSelection(null)}
                  />
                ) : (
                  totalJobs > 0 && (
                    <div className="pipeline-log-empty">
                      <div className="pipeline-log-empty-icon">
                        <Icon name="terminal" size={16} />
                      </div>
                      <h4>{t("pipelines.noLogOpen")}</h4>
                      <p>{t("pipelines.selectJob")}</p>
                      {focusJob && (
                        <button
                          type="button"
                          className="pipeline-action-btn"
                          onClick={() =>
                            setLogSelection({ target: targetKey, runId: run.id, job: focusJob })
                          }
                        >
                          {t("pipelines.openJobLog", { name: focusJob.name })}
                        </button>
                      )}
                    </div>
                  )
                )}
              </>
            )}
          </div>
        </div>
      )}

      {cancelTarget && (
        <ConfirmDialog
          title={t("pipelines.cancel")}
          description={t("pipelines.cancelConfirm", {
            id: cancelTarget.run_number || cancelTarget.id,
            ref: cancelTarget.ref || cancelTarget.workflow_name,
          })}
          confirm={t("pipelines.cancel")}
          busy={busy}
          onClose={() => setCancelTarget(null)}
          onConfirm={() => void cancelRun(cancelTarget)}
        />
      )}
    </section>
  );
}
