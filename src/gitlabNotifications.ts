import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  accountPushPipelines,
  activeStatus,
  type GitLabConnection,
  formatPipelineDuration,
  gitLabError,
  gitlabNotificationPreferences,
  pipelinesForPush,
  pollDelay,
  type GitLabRemote,
  type PipelinePage,
  type PushedRefs,
  shouldNotifyPipelineStatus,
  type GitLabTarget,
  type Pipeline,
  type PipelineDetail,
  type PipelineJob,
} from "./gitlab";
import { getGitLabPreferences, useGitLabPreferences } from "./gitlabPreferences";
import { sendDesktopNotification } from "./desktopNotifications";
import { showToast } from "./Toasts";

export type WatchedPipeline = {
  key: string;
  targetKey: string;
  repositoryPath: string;
  target: GitLabTarget;
  projectLabel: string;
  pipelineId: number;
  iid: number | null;
  ref: string;
  title: string | null;
  status: string;
  addedAt: number;
  lastCheckedAt: number;
  retryAt: number;
  failures: number;
};

export type PipelineWatchInput = {
  targetKey: string;
  repositoryPath: string;
  target: GitLabTarget;
  projectLabel: string;
  pipelineId: number;
  iid: number | null;
  ref: string;
  title: string | null;
  status: string;
};

export type PipelineAlert = {
  id: string;
  repositoryPath: string;
  remote: string;
  instance: string;
  pipelineId: number;
  iid: number | null;
  ref: string;
  title: string | null;
  projectLabel: string;
  outcome: "success" | "failed";
  failedJob: PipelineJob | null;
  duration: number | null;
  passedJobs: number;
  totalJobs: number;
  finishedAt: number;
};

export type PipelineNavigationRequest = {
  repositoryPath: string;
  remote?: string;
  instance?: string;
  pipelineId: number;
  job?: PipelineJob | null;
  jobId?: number | null;
};

export type PipelineWatchSnapshot = {
  watched: WatchedPipeline[];
  unreadByRepo: Record<string, PipelineAlert[]>;
};

type Translator = (key: string, parameters?: Record<string, string | number>) => string;
type Navigator = (request: PipelineNavigationRequest) => void;

const MAX_CONSECUTIVE_POLL_FAILURES = 5;
const RECENT_OBSERVATION_MS = 12000;

export function pipelineWatchKey(targetKey: string, pipelineId: number) {
  return `${targetKey}|${pipelineId}`;
}

export function summarizePipelineAlert(
  watch: Pick<
    WatchedPipeline,
    "repositoryPath" | "pipelineId" | "iid" | "ref" | "title" | "projectLabel"
  > & {
    target?: Pick<GitLabTarget, "remote" | "instance">;
  },
  detail: PipelineDetail | null,
  outcome: "success" | "failed",
  now = Date.now(),
): PipelineAlert {
  const pipeline = detail?.pipeline;
  const jobs = detail?.jobs ?? [];
  const triggers = detail?.triggers ?? [];
  const allStatuses = [
    ...jobs.map((job) => job.status),
    ...triggers.map((job) => job.downstream_pipeline?.status ?? job.status),
  ];
  const passedJobs = allStatuses.filter((status) => status === "success").length;
  const failedJob =
    outcome === "failed"
      ? (jobs.find((job) => job.status === "failed" && !job.allow_failure) ??
        jobs.find((job) => job.status === "failed") ??
        null)
      : null;
  return {
    id: `${watch.repositoryPath}|${watch.pipelineId}|${now}`,
    repositoryPath: watch.repositoryPath,
    remote: watch.target?.remote ?? "",
    instance: watch.target?.instance ?? "",
    pipelineId: watch.pipelineId,
    iid: pipeline?.iid ?? watch.iid,
    ref: pipeline?.ref ?? watch.ref,
    title: pipeline?.title ?? watch.title,
    projectLabel: watch.projectLabel,
    outcome,
    failedJob,
    duration: pipeline?.duration ?? null,
    passedJobs,
    totalJobs: allStatuses.length,
    finishedAt: now,
  };
}

let snapshot: PipelineWatchSnapshot = { watched: [], unreadByRepo: {} };
const listeners = new Set<() => void>();
const visibleRepos = new Set<string>();
let translator: Translator = (key) => key;
let navigatorHandler: Navigator | null = null;
let pollTimer: number | null = null;
let polling = false;

function emit() {
  listeners.forEach((listener) => listener());
}

function updateSnapshot(next: PipelineWatchSnapshot) {
  snapshot = next;
  emit();
  schedulePoll();
}

export function configurePipelineNotifier(options: {
  translate?: Translator;
  navigate?: Navigator | null;
}) {
  if (options.translate) translator = options.translate;
  if ("navigate" in options) navigatorHandler = options.navigate ?? null;
}

export function setPipelinesViewVisible(repositoryPath: string, visible: boolean) {
  if (visible) {
    visibleRepos.add(repositoryPath);
    if (snapshot.unreadByRepo[repositoryPath]?.length) {
      clearUnreadPipelineAlerts(repositoryPath);
    }
  } else {
    visibleRepos.delete(repositoryPath);
  }
}

export function clearUnreadPipelineAlerts(repositoryPath: string) {
  if (!snapshot.unreadByRepo[repositoryPath]?.length) return;
  const unreadByRepo = { ...snapshot.unreadByRepo };
  delete unreadByRepo[repositoryPath];
  updateSnapshot({ ...snapshot, unreadByRepo });
}

export function isPipelineWatched(targetKey: string, pipelineId: number) {
  const key = pipelineWatchKey(targetKey, pipelineId);
  return snapshot.watched.some((entry) => entry.key === key);
}

// A manual dismissal or a fast completion can race an in-flight discovery request.
const recentlyStopped = new Set<string>();
function rememberStopped(key: string) {
  recentlyStopped.add(key);
  window.setTimeout(() => recentlyStopped.delete(key), 120000);
}

function watchDiscovered(target: GitLabTarget, projectLabel: string, items: Pipeline[]) {
  const targetKey = JSON.stringify(target);
  const finished: Pipeline[] = [];
  const { mode } = gitlabNotificationPreferences(getGitLabPreferences());
  for (const item of items) {
    // Pipeline IDs are unique across projects on the same GitLab instance.
    const key = pipelineWatchKey(target.instance, item.id);
    if (
      recentlyStopped.has(key) ||
      snapshot.watched.some(
        (entry) => entry.target.instance === target.instance && entry.pipelineId === item.id,
      )
    )
      continue;
    if (!activeStatus(item.status) && !shouldNotifyPipelineStatus(item.status, mode)) continue;
    registerWatch({
      targetKey,
      target,
      repositoryPath: target.path,
      projectLabel,
      pipelineId: item.id,
      iid: item.iid,
      ref: item.ref,
      title: item.title ?? null,
      status: item.status,
    });
    if (!activeStatus(item.status)) finished.push(item);
  }
  if (finished.length) syncObservedPipelineList(targetKey, finished, projectLabel);
}

// Discover pushes from any client without installing Git hooks or reading shell history.
export function useExternalPushDiscovery(path: string) {
  const prefs = useGitLabPreferences();
  const enabled = gitlabNotificationPreferences(prefs).autoWatch && prefs.connections.length > 0;
  const accounts = JSON.stringify(prefs.connections);
  const bindings = JSON.stringify(prefs.repositories[path]?.bindings ?? {});
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    const connections: GitLabConnection[] = JSON.parse(accounts);
    const mapping: Record<string, string> = JSON.parse(bindings);
    const instances = connections.map((account) => account.instance);
    const started = Date.now();
    const cursors = new Map<string, number>();
    const retryAt = new Map<string, number>();
    let stopped = false;
    let timer: number;
    let remotes: GitLabRemote[] = [];
    let refreshAt = 0;

    async function check() {
      try {
        if (Date.now() >= refreshAt) {
          remotes = await invoke<GitLabRemote[]>("gitlab_remotes", { path, instances });
          refreshAt = Date.now() + 300000;
        }
        const checked = new Set<string>();
        for (const remote of remotes) {
          if (stopped) return;
          const instance = mapping[remote.name] ?? remote.instance;
          const username = connections.find((account) => account.instance === instance)?.username;
          if (!instance || !username || Date.now() < (retryAt.get(instance) ?? 0)) continue;
          const project = JSON.stringify([instance, remote.project]);
          if (checked.has(project)) continue;
          checked.add(project);
          const target = { path, remote: remote.name, instance };
          const before = Date.now();
          const since = cursors.get(project) ?? started;
          const discovery = { username, createdAfter: new Date(since).toISOString() };
          try {
            let pageNumber: number | null = 1;
            do {
              const page: PipelinePage = await invoke("gitlab_pipelines", {
                target,
                pageNumber,
                reference: "",
                status: "",
                discovery,
              });
              if (stopped) return;
              watchDiscovered(
                target,
                remote.project,
                accountPushPipelines(page.items, username, since),
              );
              const last = page.items[page.items.length - 1];
              pageNumber =
                last &&
                Date.parse(last.created_at) >= since &&
                page.nextPage &&
                page.nextPage > pageNumber
                  ? page.nextPage
                  : null;
            } while (pageNumber !== null);
            // Overlap requests to catch pipelines indexed after their creation time.
            cursors.set(project, Math.max(started, before - 10000));
          } catch (cause) {
            const error = gitLabError(cause);
            if (error.retryAfter) retryAt.set(instance, Date.now() + error.retryAfter * 1000);
            if (["unauthorized", "glab_missing"].includes(error.code))
              retryAt.set(instance, Date.now() + 300000);
          }
        }
      } catch {
        // The repository may be temporarily unavailable.
      } finally {
        if (!stopped) timer = window.setTimeout(check, 30000);
      }
    }

    timer = window.setTimeout(check, 30000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [path, enabled, accounts, bindings]);
}

export async function watchPushedPipelines(push: PushedRefs) {
  const prefs = getGitLabPreferences();
  const instances = prefs.connections.map((connection) => connection.instance);
  const refs = Object.keys(push.refs);
  if (!refs.length || !instances.length || !gitlabNotificationPreferences(prefs).autoWatch) return;
  const remotes = await invoke<GitLabRemote[]>("gitlab_remotes", { path: push.path, instances });
  const remote = remotes.find((item) => item.name === push.remote);
  const instance = prefs.repositories[push.path]?.bindings[push.remote] ?? remote?.instance;
  if (!remote || !instance || !instances.includes(instance)) return;
  const target = { path: push.path, remote: push.remote, instance };
  const enabled = () => {
    const current = getGitLabPreferences();
    return (
      gitlabNotificationPreferences(current).autoWatch &&
      current.connections.some((connection) => connection.instance === instance)
    );
  };

  // GitLab creates pipelines asynchronously. Keep retries bounded even when CI is skipped.
  const pending = new Set(refs);
  for (const delay of [1000, 3000, 6000, 12000, 20000, 30000]) {
    await new Promise((resolve) => window.setTimeout(resolve, delay));
    if (!enabled()) return;
    try {
      let pageNumber: number | null = 1;
      while (pageNumber !== null && enabled()) {
        const page: PipelinePage = await invoke<PipelinePage>("gitlab_pipelines", {
          target,
          pageNumber,
          reference: refs.length === 1 ? refs[0] : "",
          status: "",
        });
        if (!enabled()) return;
        const matches = pipelinesForPush(page.items, push);
        for (const item of matches) pending.delete(item.ref);
        watchDiscovered(target, remote.project, matches);
        // Only page through recent launches when a bulk push can span multiple pages.
        const last = page.items[page.items.length - 1];
        pageNumber =
          pending.size &&
          refs.length > 1 &&
          last &&
          Date.parse(last.created_at) >= push.startedAt - 1000 &&
          page.nextPage &&
          page.nextPage > pageNumber
            ? page.nextPage
            : null;
      }
      if (!pending.size) return;
    } catch (cause) {
      const error = gitLabError(cause);
      if (
        error.retryAfter ||
        ["unauthorized", "forbidden", "not_found", "glab_missing"].includes(error.code)
      )
        return;
    }
  }
}

export function watchPipeline(input: PipelineWatchInput): boolean {
  return activeStatus(input.status) && registerWatch(input);
}

function registerWatch(input: PipelineWatchInput): boolean {
  const key = pipelineWatchKey(input.targetKey, input.pipelineId);
  const now = Date.now();
  const existing = snapshot.watched.find((entry) => entry.key === key);
  if (existing) {
    updateSnapshot({
      ...snapshot,
      watched: snapshot.watched.map((entry) =>
        entry.key === key
          ? {
              ...entry,
              projectLabel: input.projectLabel || entry.projectLabel,
              iid: input.iid ?? entry.iid,
              ref: input.ref || entry.ref,
              title: input.title ?? entry.title,
              status: input.status,
              lastCheckedAt: now,
            }
          : entry,
      ),
    });
    return true;
  }
  if (gitlabNotificationPreferences(getGitLabPreferences()).os) requestNotificationPermission();
  const entry: WatchedPipeline = {
    ...input,
    key,
    addedAt: now,
    lastCheckedAt: now,
    retryAt: 0,
    failures: 0,
  };
  updateSnapshot({ ...snapshot, watched: [entry, ...snapshot.watched] });
  return true;
}

export function unwatchPipeline(targetKey: string, pipelineId: number) {
  const key = pipelineWatchKey(targetKey, pipelineId);
  if (!snapshot.watched.some((entry) => entry.key === key)) return;
  rememberStopped(pipelineWatchKey(JSON.parse(targetKey).instance, pipelineId));
  updateSnapshot({
    ...snapshot,
    watched: snapshot.watched.filter((entry) => entry.key !== key),
  });
}

export function toggleWatchPipeline(input: PipelineWatchInput): boolean {
  if (isPipelineWatched(input.targetKey, input.pipelineId)) {
    unwatchPipeline(input.targetKey, input.pipelineId);
    return false;
  }
  return watchPipeline(input);
}

function reportNotificationError(error: unknown) {
  const key =
    error === "notification_denied" ? "pipelines.notify.denied" : "pipelines.notify.deliveryFailed";
  showToast({ error: true, text: translator(key) });
}

export function requestNotificationPermission() {
  if (typeof window === "undefined") return;
  if (isTauri()) {
    void invoke("request_notification_permission").catch(reportNotificationError);
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    void Notification.requestPermission().catch(() => undefined);
  }
}

function deliverNotification(alert: PipelineAlert) {
  const id = alert.iid ?? alert.pipelineId;
  const isFailed = alert.outcome === "failed";
  const toastTitle = translator(
    isFailed ? "pipelines.notify.failedTitle" : "pipelines.notify.passedTitle",
    { id },
  );
  const parts: string[] = [];
  if (alert.projectLabel) parts.push(alert.projectLabel);
  if (alert.ref) parts.push(alert.ref);
  if (isFailed && alert.failedJob) {
    parts.push(translator("pipelines.notify.failedJob", { name: alert.failedJob.name }));
  } else if (alert.totalJobs > 0) {
    parts.push(
      translator("pipelines.progressCompleted", { done: alert.passedJobs, total: alert.totalJobs }),
    );
  }
  if (alert.duration != null) {
    parts.push(formatPipelineDuration(alert.duration));
  }
  const toastBody = parts.join(" · ");
  const actionLabelKey =
    isFailed && alert.failedJob ? "pipelines.notify.openLog" : "pipelines.notify.openPipeline";
  const openTarget = () => {
    navigatorHandler?.({
      repositoryPath: alert.repositoryPath,
      remote: alert.remote || undefined,
      instance: alert.instance || undefined,
      pipelineId: alert.pipelineId,
      job: isFailed ? alert.failedJob : null,
      jobId: isFailed ? (alert.failedJob?.id ?? null) : null,
    });
  };

  showToast({
    error: isFailed,
    title: toastTitle,
    text: toastBody,
    action: navigatorHandler
      ? {
          label: actionLabelKey,
          run: openTarget,
        }
      : undefined,
  });

  const prefs = gitlabNotificationPreferences(getGitLabPreferences());
  if (prefs.os) {
    const osTitle = alert.projectLabel ? `${toastTitle} · ${alert.projectLabel}` : toastTitle;
    const osParts: string[] = [];
    if (alert.ref) osParts.push(alert.ref);
    if (isFailed && alert.failedJob) {
      osParts.push(translator("pipelines.notify.failedJob", { name: alert.failedJob.name }));
    } else if (alert.title) {
      osParts.push(alert.title);
    }
    if (!isFailed && alert.totalJobs > 0) {
      osParts.push(
        translator("pipelines.progressCompleted", {
          done: alert.passedJobs,
          total: alert.totalJobs,
        }),
      );
    }
    if (alert.duration != null) osParts.push(formatPipelineDuration(alert.duration));
    sendDesktopNotification({
      title: osTitle,
      body: osParts.join(" · "),
      critical: isFailed,
      actionLabel: translator(actionLabelKey),
      action: {
        kind: "pipeline",
        provider: "gitlab",
        repositoryPath: alert.repositoryPath,
        remote: alert.remote || undefined,
        instance: alert.instance || undefined,
        pipelineId: alert.pipelineId,
        jobId: isFailed ? (alert.failedJob?.id ?? null) : null,
      },
      onClick: openTarget,
      onError: reportNotificationError,
    });
  }
}

function finalizeWatch(entry: WatchedPipeline, status: string, detail: PipelineDetail | null) {
  // Remove from watched immediately so concurrent list/detail refreshes can never double-fire.
  if (!snapshot.watched.some((item) => item.key === entry.key)) return;
  rememberStopped(pipelineWatchKey(entry.target.instance, entry.pipelineId));
  const remaining = snapshot.watched.filter((item) => item.key !== entry.key);
  const prefs = gitlabNotificationPreferences(getGitLabPreferences());
  const outcome = shouldNotifyPipelineStatus(status, prefs.mode);
  if (!outcome) {
    updateSnapshot({ ...snapshot, watched: remaining });
    return;
  }
  const alert = summarizePipelineAlert(entry, detail, outcome);
  const shouldMarkUnread =
    !visibleRepos.has(entry.repositoryPath) ||
    (typeof document !== "undefined" &&
      (document.visibilityState === "hidden" || !document.hasFocus()));
  const unreadByRepo = shouldMarkUnread
    ? {
        ...snapshot.unreadByRepo,
        [entry.repositoryPath]: [
          alert,
          ...(snapshot.unreadByRepo[entry.repositoryPath] ?? []),
        ].slice(0, 10),
      }
    : snapshot.unreadByRepo;
  updateSnapshot({ watched: remaining, unreadByRepo });
  deliverNotification(alert);
}

/** Called when GitLabPipelines already loaded a fresh pipeline list so the watcher stays in sync without extra API calls. */
export function syncObservedPipelineList(
  targetKey: string,
  items: Pipeline[],
  projectLabel?: string,
) {
  if (!snapshot.watched.length) return;
  const now = Date.now();
  let changed = false;
  const toResolve: { entry: WatchedPipeline; item: Pipeline }[] = [];
  const nextWatched = snapshot.watched.map((entry) => {
    if (entry.targetKey !== targetKey) return entry;
    const item = items.find((pipeline) => pipeline.id === entry.pipelineId);
    if (!item) return entry;
    if (!activeStatus(item.status)) {
      toResolve.push({ entry, item });
      return entry;
    }
    changed = true;
    return {
      ...entry,
      projectLabel: projectLabel || entry.projectLabel,
      iid: item.iid ?? entry.iid,
      ref: item.ref || entry.ref,
      title: item.title ?? entry.title,
      status: item.status,
      lastCheckedAt: now,
      failures: 0,
    };
  });
  if (changed) {
    updateSnapshot({ ...snapshot, watched: nextWatched });
  }
  for (const { entry, item } of toResolve) {
    const mergedEntry: WatchedPipeline = {
      ...entry,
      projectLabel: projectLabel || entry.projectLabel,
      iid: item.iid ?? entry.iid,
      ref: item.ref || entry.ref,
      title: item.title ?? entry.title,
      status: item.status,
    };
    const prefs = gitlabNotificationPreferences(getGitLabPreferences());
    const outcome = shouldNotifyPipelineStatus(item.status, prefs.mode);
    if (outcome) {
      // Fetch detail once so the notification includes job counts / failed job name.
      void invoke<PipelineDetail>("gitlab_pipeline_detail", {
        target: entry.target,
        pipelineId: entry.pipelineId,
      })
        .then((detail) => finalizeWatch(mergedEntry, detail.pipeline.status, detail))
        .catch(() => finalizeWatch(mergedEntry, item.status, null));
    } else {
      finalizeWatch(mergedEntry, item.status, null);
    }
  }
}

/** Called when GitLabPipelines loaded a fresh pipeline detail. */
export function syncObservedPipelineDetail(
  targetKey: string,
  detail: PipelineDetail,
  projectLabel?: string,
) {
  const key = pipelineWatchKey(targetKey, detail.pipeline.id);
  const entry = snapshot.watched.find((item) => item.key === key);
  if (!entry) return;
  const updated: WatchedPipeline = {
    ...entry,
    projectLabel: projectLabel || entry.projectLabel,
    iid: detail.pipeline.iid ?? entry.iid,
    ref: detail.pipeline.ref || entry.ref,
    title: detail.pipeline.title ?? entry.title,
    status: detail.pipeline.status,
    lastCheckedAt: Date.now(),
    failures: 0,
  };
  if (!activeStatus(detail.pipeline.status)) {
    finalizeWatch(updated, detail.pipeline.status, detail);
    return;
  }
  updateSnapshot({
    ...snapshot,
    watched: snapshot.watched.map((item) => (item.key === key ? updated : item)),
  });
}

function schedulePoll() {
  if (typeof window === "undefined") return;
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (!snapshot.watched.length || polling) return;
  const now = Date.now();
  const nextDue = Math.min(
    ...snapshot.watched.map((entry) =>
      Math.max(entry.retryAt, entry.lastCheckedAt + pollDelay(true)),
    ),
  );
  const delay = Math.max(1000, nextDue - now);
  pollTimer = window.setTimeout(() => {
    pollTimer = null;
    void pollWatchedPipelines();
  }, delay);
}

async function pollWatchedPipelines() {
  if (polling || !snapshot.watched.length) return;
  polling = true;
  try {
    const queue = [...snapshot.watched];
    for (const candidate of queue) {
      const current = snapshot.watched.find((item) => item.key === candidate.key);
      if (!current) continue;
      const now = Date.now();
      if (now < current.retryAt || now - current.lastCheckedAt < RECENT_OBSERVATION_MS) continue;
      try {
        const detail = await invoke<PipelineDetail>("gitlab_pipeline_detail", {
          target: current.target,
          pipelineId: current.pipelineId,
        });
        const fresh = snapshot.watched.find((item) => item.key === current.key);
        if (!fresh) continue;
        const nextEntry: WatchedPipeline = {
          ...fresh,
          iid: detail.pipeline.iid ?? fresh.iid,
          ref: detail.pipeline.ref || fresh.ref,
          title: detail.pipeline.title ?? fresh.title,
          status: detail.pipeline.status,
          lastCheckedAt: Date.now(),
          retryAt: 0,
          failures: 0,
        };
        if (!activeStatus(detail.pipeline.status)) {
          finalizeWatch(nextEntry, detail.pipeline.status, detail);
        } else {
          updateSnapshot({
            ...snapshot,
            watched: snapshot.watched.map((item) => (item.key === current.key ? nextEntry : item)),
          });
        }
      } catch (cause) {
        const error = gitLabError(cause);
        const fresh = snapshot.watched.find((item) => item.key === current.key);
        if (!fresh) continue;
        const failures = fresh.failures + 1;
        const terminalError = ["unauthorized", "forbidden", "not_found", "glab_missing"].includes(
          error.code,
        );
        if (terminalError || failures >= MAX_CONSECUTIVE_POLL_FAILURES) {
          unwatchPipeline(fresh.targetKey, fresh.pipelineId);
        } else {
          const retryAt = error.retryAfter
            ? Date.now() + error.retryAfter * 1000
            : Date.now() + pollDelay(true);
          updateSnapshot({
            ...snapshot,
            watched: snapshot.watched.map((item) =>
              item.key === current.key
                ? { ...item, lastCheckedAt: Date.now(), retryAt, failures }
                : item,
            ),
          });
        }
      }
    }
  } finally {
    polling = false;
    schedulePoll();
  }
}

export function usePipelineWatches() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => snapshot,
    () => snapshot,
  );
}
