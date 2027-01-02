import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  forgejoError,
  forgejoNotificationPreferences,
  isForgejoActiveStatus,
  type ForgejoActionRun,
  type ForgejoRemote,
  type ForgejoRunPage,
  type ForgejoTarget,
} from "./forgejo";
import { getForgejoPreferences } from "./forgejoPreferences";
import { pollDelay, shouldNotifyPipelineStatus, type PushedRefs } from "./gitlab";
import { sendDesktopNotification } from "./desktopNotifications";
import { requestNotificationPermission } from "./gitlabNotifications";
import { showToast } from "./Toasts";

export type WatchedForgejoRun = {
  key: string;
  targetKey: string;
  repositoryPath: string;
  target: ForgejoTarget;
  projectLabel: string;
  runId: number;
  runNumber: number;
  ref: string;
  title: string | null;
  status: string;
  addedAt: number;
  lastCheckedAt: number;
  retryAt: number;
  failures: number;
};

export type ForgejoWatchInput = {
  targetKey: string;
  repositoryPath: string;
  target: ForgejoTarget;
  projectLabel: string;
  runId: number;
  runNumber: number;
  ref: string;
  title: string | null;
  status: string;
};

export type ForgejoWatchSnapshot = {
  watched: WatchedForgejoRun[];
};

type Translator = (key: string, parameters?: Record<string, string | number>) => string;
export type ForgejoNavigationRequest = {
  repositoryPath: string;
  remote?: string;
  instance?: string;
  runId: number;
  jobId?: number | null;
};
type Navigator = (request: ForgejoNavigationRequest) => void;

const MAX_CONSECUTIVE_POLL_FAILURES = 5;
const RECENT_OBSERVATION_MS = 12000;

export function forgejoWatchKey(targetKey: string, runId: number) {
  return `${targetKey}|${runId}`;
}

let snapshot: ForgejoWatchSnapshot = { watched: [] };
const listeners = new Set<() => void>();
let translator: Translator = (key) => key;
let navigatorHandler: Navigator | null = null;
let pollTimer: number | null = null;
let polling = false;
const recentlyStopped = new Set<string>();

function emit() {
  listeners.forEach((listener) => listener());
}

function updateSnapshot(next: ForgejoWatchSnapshot) {
  snapshot = next;
  emit();
  schedulePoll();
}

function rememberStopped(key: string) {
  recentlyStopped.add(key);
  if (typeof window !== "undefined") {
    window.setTimeout(() => recentlyStopped.delete(key), 120000);
  }
}

export function configureForgejoNotifier(options: {
  translate?: Translator;
  navigate?: Navigator | null;
}) {
  if (options.translate) translator = options.translate;
  if ("navigate" in options) navigatorHandler = options.navigate ?? null;
}

export function isForgejoRunWatched(targetKey: string, runId: number) {
  const key = forgejoWatchKey(targetKey, runId);
  return snapshot.watched.some((entry) => entry.key === key);
}

export function useForgejoWatches() {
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

function registerWatch(input: ForgejoWatchInput): boolean {
  const key = forgejoWatchKey(input.targetKey, input.runId);
  const now = Date.now();
  const existing = snapshot.watched.find((entry) => entry.key === key);
  if (existing) {
    updateSnapshot({
      watched: snapshot.watched.map((entry) =>
        entry.key === key
          ? {
              ...entry,
              projectLabel: input.projectLabel || entry.projectLabel,
              runNumber: input.runNumber || entry.runNumber,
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
  if (forgejoNotificationPreferences(getForgejoPreferences()).os) requestNotificationPermission();
  const entry: WatchedForgejoRun = {
    ...input,
    key,
    addedAt: now,
    lastCheckedAt: now,
    retryAt: 0,
    failures: 0,
  };
  updateSnapshot({ watched: [entry, ...snapshot.watched] });
  return true;
}

export function watchForgejoRun(input: ForgejoWatchInput): boolean {
  return isForgejoActiveStatus(input.status) && registerWatch(input);
}

export function unwatchForgejoRun(targetKey: string, runId: number) {
  const key = forgejoWatchKey(targetKey, runId);
  if (!snapshot.watched.some((entry) => entry.key === key)) return;
  try {
    rememberStopped(forgejoWatchKey(JSON.parse(targetKey).instance, runId));
  } catch {
    /* ignore */
  }
  updateSnapshot({
    watched: snapshot.watched.filter((entry) => entry.key !== key),
  });
}

export function toggleWatchForgejoRun(input: ForgejoWatchInput): boolean {
  if (isForgejoRunWatched(input.targetKey, input.runId)) {
    unwatchForgejoRun(input.targetKey, input.runId);
    return false;
  }
  return watchForgejoRun(input);
}

function deliverForgejoNotification(
  watch: WatchedForgejoRun,
  run: ForgejoActionRun,
  outcome: "success" | "failed",
) {
  const isFailed = outcome === "failed";
  const id = run.run_number || watch.runNumber || watch.runId;
  const toastTitle = translator(
    isFailed ? "pipelines.notify.failedTitle" : "pipelines.notify.passedTitle",
    { id },
  );
  const parts: string[] = [];
  if (watch.projectLabel) parts.push(watch.projectLabel);
  if (run.ref || watch.ref) parts.push(run.ref || watch.ref);
  const failedJob = isFailed ? run.jobs.find((job) => job.status === "failed") : null;
  if (failedJob) {
    parts.push(translator("pipelines.notify.failedJob", { name: failedJob.name }));
  } else if (run.jobs.length > 0) {
    const passed = run.jobs.filter((job) => job.status === "success").length;
    parts.push(translator("pipelines.progressCompleted", { done: passed, total: run.jobs.length }));
  }
  const detail = parts.join(" · ");
  const actionLabelKey =
    isFailed && failedJob ? "pipelines.notify.openLog" : "pipelines.notify.openPipeline";
  const openTarget = () => {
    navigatorHandler?.({
      repositoryPath: watch.repositoryPath,
      remote: watch.target.remote,
      instance: watch.target.instance,
      runId: watch.runId,
      jobId: failedJob?.id ?? null,
    });
  };

  showToast({
    title: toastTitle,
    text: detail || watch.title || run.title || "",
    error: isFailed,
    action: navigatorHandler
      ? {
          label: actionLabelKey,
          run: openTarget,
        }
      : undefined,
  });

  if (forgejoNotificationPreferences(getForgejoPreferences()).os) {
    sendDesktopNotification({
      title: toastTitle,
      body: detail || watch.title || run.title || "",
      critical: isFailed,
      actionLabel: translator(actionLabelKey),
      action: {
        kind: "pipeline",
        provider: "forgejo",
        repositoryPath: watch.repositoryPath,
        remote: watch.target.remote,
        instance: watch.target.instance,
        pipelineId: watch.runId,
        jobId: failedJob?.id ?? null,
      },
      onClick: openTarget,
    });
  }
}

function finalizeWatch(watch: WatchedForgejoRun, run: ForgejoActionRun) {
  const key = watch.key;
  if (!snapshot.watched.some((entry) => entry.key === key)) return;
  rememberStopped(forgejoWatchKey(watch.target.instance, watch.runId));
  updateSnapshot({
    watched: snapshot.watched.filter((entry) => entry.key !== key),
  });
  const prefs = forgejoNotificationPreferences(getForgejoPreferences());
  if (!shouldNotifyPipelineStatus(run.status, prefs.mode)) return;
  const outcome: "success" | "failed" = run.status === "failed" ? "failed" : "success";
  deliverForgejoNotification(watch, run, outcome);
}

export function syncObservedForgejoRuns(
  targetKey: string,
  runs: ForgejoActionRun[],
  projectLabel?: string,
) {
  if (!snapshot.watched.length || !runs.length) return;
  const byId = new Map(runs.map((run) => [run.id, run]));
  const now = Date.now();
  const completed: { watch: WatchedForgejoRun; run: ForgejoActionRun }[] = [];
  let changed = false;
  const nextWatched: WatchedForgejoRun[] = [];

  for (const entry of snapshot.watched) {
    if (entry.targetKey !== targetKey) {
      nextWatched.push(entry);
      continue;
    }
    const run = byId.get(entry.runId);
    if (!run) {
      nextWatched.push(entry);
      continue;
    }
    if (isForgejoActiveStatus(run.status)) {
      changed = true;
      nextWatched.push({
        ...entry,
        projectLabel: projectLabel || entry.projectLabel,
        ref: run.ref || entry.ref,
        title: run.title ?? entry.title,
        status: run.status,
        lastCheckedAt: now,
        failures: 0,
      });
    } else {
      completed.push({ watch: entry, run });
      nextWatched.push(entry);
    }
  }

  if (changed) updateSnapshot({ watched: nextWatched });
  for (const item of completed) finalizeWatch(item.watch, item.run);
}

function schedulePoll() {
  if (typeof window === "undefined") return;
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (!snapshot.watched.length) return;
  const now = Date.now();
  const nextAt = snapshot.watched.reduce((earliest, entry) => {
    const due = Math.max(entry.retryAt, entry.lastCheckedAt + pollDelay(true));
    return Math.min(earliest, due);
  }, Infinity);
  const delay = Math.max(1500, Math.min(30000, nextAt - now));
  pollTimer = window.setTimeout(() => {
    void pollWatchedRuns();
  }, delay);
}

async function pollWatchedRuns() {
  if (polling || !snapshot.watched.length) return;
  polling = true;
  try {
    const now = Date.now();
    const byTarget = new Map<string, WatchedForgejoRun[]>();
    for (const entry of snapshot.watched) {
      if (now < entry.retryAt || now - entry.lastCheckedAt < RECENT_OBSERVATION_MS) continue;
      const list = byTarget.get(entry.targetKey) ?? [];
      list.push(entry);
      byTarget.set(entry.targetKey, list);
    }

    for (const [targetKey, entries] of byTarget) {
      const target = entries[0].target;
      try {
        const page = await invoke<ForgejoRunPage>("forgejo_runs", {
          target,
          pageNumber: 1,
          reference: "",
          status: "",
        });
        syncObservedForgejoRuns(targetKey, page.items);
      } catch (cause) {
        const err = forgejoError(cause);
        const drop = [
          "unauthorized",
          "forbidden",
          "not_found",
          "actions_unavailable",
          "not_connected",
          "keychain",
        ].includes(err.code);
        const waitMs = err.retryAfter ? err.retryAfter * 1000 : 30000;
        const checkedAt = Date.now();
        updateSnapshot({
          watched: snapshot.watched.flatMap((entry) => {
            if (entry.targetKey !== targetKey) return [entry];
            const failures = entry.failures + 1;
            if (drop || failures >= MAX_CONSECUTIVE_POLL_FAILURES) return [];
            return [{ ...entry, failures, lastCheckedAt: checkedAt, retryAt: checkedAt + waitMs }];
          }),
        });
      }
    }
  } finally {
    polling = false;
    schedulePoll();
  }
}

export async function watchPushedForgejoRuns(push: PushedRefs) {
  const prefs = getForgejoPreferences();
  const instances = prefs.connections.map((connection) => connection.instance);
  const refs = Object.keys(push.refs);
  if (!refs.length || !instances.length || !forgejoNotificationPreferences(prefs).autoWatch) return;
  let remotes: ForgejoRemote[];
  try {
    remotes = await invoke<ForgejoRemote[]>("forgejo_remotes", { path: push.path, instances });
  } catch {
    return;
  }
  const remote = remotes.find((item) => item.name === push.remote);
  const instance = prefs.repositories[push.path]?.bindings[push.remote] ?? remote?.instance;
  if (!remote || !instance || !instances.includes(instance)) return;
  const target: ForgejoTarget = { path: push.path, remote: push.remote, instance };
  const targetKey = JSON.stringify(target);
  const enabled = () => {
    const current = getForgejoPreferences();
    return (
      forgejoNotificationPreferences(current).autoWatch &&
      current.connections.some((connection) => connection.instance === instance)
    );
  };

  const pending = new Set(refs);
  for (const delay of [1500, 4000, 8000, 15000, 25000]) {
    await new Promise((resolve) => window.setTimeout(resolve, delay));
    if (!enabled()) return;
    try {
      const page = await invoke<ForgejoRunPage>("forgejo_runs", {
        target,
        pageNumber: 1,
        reference: refs.length === 1 ? refs[0] : "",
        status: "",
      });
      if (!enabled()) return;
      const matches = page.items.filter((run) => {
        const expectedSha = push.refs[run.ref];
        return (
          expectedSha &&
          run.sha &&
          (run.sha === expectedSha ||
            run.sha.startsWith(expectedSha) ||
            expectedSha.startsWith(run.sha))
        );
      });
      const finished: ForgejoActionRun[] = [];
      const { mode } = forgejoNotificationPreferences(getForgejoPreferences());
      for (const run of matches) {
        pending.delete(run.ref);
        const stopKey = forgejoWatchKey(instance, run.id);
        if (
          recentlyStopped.has(stopKey) ||
          snapshot.watched.some(
            (entry) => entry.target.instance === instance && entry.runId === run.id,
          )
        ) {
          continue;
        }
        if (!isForgejoActiveStatus(run.status) && !shouldNotifyPipelineStatus(run.status, mode))
          continue;
        registerWatch({
          targetKey,
          repositoryPath: push.path,
          target,
          projectLabel: remote.project,
          runId: run.id,
          runNumber: run.run_number,
          ref: run.ref,
          title: run.title,
          status: run.status,
        });
        if (!isForgejoActiveStatus(run.status)) finished.push(run);
      }
      if (finished.length) syncObservedForgejoRuns(targetKey, finished, remote.project);
      if (!pending.size) return;
    } catch (cause) {
      const err = forgejoError(cause);
      if (
        err.retryAfter ||
        [
          "unauthorized",
          "forbidden",
          "not_found",
          "actions_unavailable",
          "not_connected",
          "keychain",
        ].includes(err.code)
      ) {
        return;
      }
    }
  }
}
