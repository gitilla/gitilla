import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  activeStatus,
  formatPipelineDuration,
  gitLabError,
  gitlabNotificationPreferences,
  pollDelay,
  shouldNotifyPipelineStatus,
  type GitLabTarget,
  type Pipeline,
  type PipelineDetail,
  type PipelineJob,
} from "./gitlab";
import { getGitLabPreferences } from "./gitlabPreferences";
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
  pipelineId: number;
  job?: PipelineJob | null;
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
  watch: Pick<WatchedPipeline, "repositoryPath" | "pipelineId" | "iid" | "ref" | "title" | "projectLabel">,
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
  const failedJob = outcome === "failed"
    ? (jobs.find((job) => job.status === "failed" && !job.allow_failure)
      ?? jobs.find((job) => job.status === "failed")
      ?? null)
    : null;
  return {
    id: `${watch.repositoryPath}|${watch.pipelineId}|${now}`,
    repositoryPath: watch.repositoryPath,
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

export function configurePipelineNotifier(options: { translate?: Translator; navigate?: Navigator | null }) {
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

export function watchPipeline(input: PipelineWatchInput): boolean {
  if (!activeStatus(input.status)) return false;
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

export function requestBrowserNotificationPermission() {
  if (typeof window === "undefined" || isTauri()) return;
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    void Notification.requestPermission().catch(() => undefined);
  }
}

function sendOsNotification(title: string, body: string, critical: boolean) {
  if (typeof window === "undefined") return;
  if (isTauri()) {
    void invoke("send_desktop_notification", {
      title,
      body,
      urgency: critical ? "critical" : "normal",
    }).catch(() => undefined);
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      new Notification(title, { body });
    } catch {
      /* Ignore browser notification restrictions. */
    }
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
    parts.push(translator("pipelines.progressCompleted", { done: alert.passedJobs, total: alert.totalJobs }));
  }
  if (alert.duration != null) {
    parts.push(formatPipelineDuration(alert.duration));
  }
  const toastBody = parts.join(" · ");

  showToast({
    error: isFailed,
    title: toastTitle,
    text: toastBody,
    action: navigatorHandler
      ? {
          label: isFailed && alert.failedJob ? "pipelines.notify.openLog" : "pipelines.notify.openPipeline",
          run: () => {
            navigatorHandler?.({
              repositoryPath: alert.repositoryPath,
              pipelineId: alert.pipelineId,
              job: isFailed ? alert.failedJob : null,
            });
          },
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
      osParts.push(translator("pipelines.progressCompleted", { done: alert.passedJobs, total: alert.totalJobs }));
    }
    if (alert.duration != null) osParts.push(formatPipelineDuration(alert.duration));
    sendOsNotification(osTitle, osParts.join(" · "), isFailed);
  }
}

function finalizeWatch(entry: WatchedPipeline, status: string, detail: PipelineDetail | null) {
  // Remove from watched immediately so concurrent list/detail refreshes can never double-fire.
  if (!snapshot.watched.some((item) => item.key === entry.key)) return;
  const remaining = snapshot.watched.filter((item) => item.key !== entry.key);
  const prefs = gitlabNotificationPreferences(getGitLabPreferences());
  const outcome = shouldNotifyPipelineStatus(status, prefs.mode);
  if (!outcome) {
    updateSnapshot({ ...snapshot, watched: remaining });
    return;
  }
  const alert = summarizePipelineAlert(entry, detail, outcome);
  const shouldMarkUnread = !visibleRepos.has(entry.repositoryPath)
    || (typeof document !== "undefined" && (document.visibilityState === "hidden" || !document.hasFocus()));
  const unreadByRepo = shouldMarkUnread
    ? {
        ...snapshot.unreadByRepo,
        [entry.repositoryPath]: [alert, ...(snapshot.unreadByRepo[entry.repositoryPath] ?? [])].slice(0, 10),
      }
    : snapshot.unreadByRepo;
  updateSnapshot({ watched: remaining, unreadByRepo });
  deliverNotification(alert);
}

/** Called when GitLabPipelines already loaded a fresh pipeline list so the watcher stays in sync without extra API calls. */
export function syncObservedPipelineList(targetKey: string, items: Pipeline[], projectLabel?: string) {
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
export function syncObservedPipelineDetail(targetKey: string, detail: PipelineDetail, projectLabel?: string) {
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
    ...snapshot.watched.map((entry) => Math.max(entry.retryAt, entry.lastCheckedAt + pollDelay(true))),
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
        const terminalError = ["unauthorized", "forbidden", "not_found", "glab_missing"].includes(error.code);
        if (terminalError || failures >= MAX_CONSECUTIVE_POLL_FAILURES) {
          unwatchPipeline(fresh.targetKey, fresh.pipelineId);
        } else {
          const retryAt = error.retryAfter ? Date.now() + error.retryAfter * 1000 : Date.now() + pollDelay(true);
          updateSnapshot({
            ...snapshot,
            watched: snapshot.watched.map((item) =>
              item.key === current.key ? { ...item, lastCheckedAt: Date.now(), retryAt, failures } : item,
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
