import { useI18n } from "./i18n";
import { useGitPreferences } from "./gitPreferences";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { History } from "./historyTypes";
import { showToast } from "./Toasts";

// One background fetch at a time across every open repository, so tabs never fetch in parallel.
let backgroundFetchRunning = false;
// Counters older than this read as possibly stale.
const staleFetchSeconds = 15 * 60;

export type SyncStatus = { ahead: number; behind: number; published: number };

export function useSyncStatus(repositoryPath: string, refreshRevision: number) {
  const [sync, setSync] = useState<SyncStatus | null>(null);
  useEffect(() => {
    let current = true;
    invoke<SyncStatus | null>("repository_sync_status", {
      path: repositoryPath,
    })
      .then((value) => {
        if (current) setSync(value);
      })
      .catch(() => {
        if (current) setSync(null);
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, refreshRevision]);
  return sync;
}

// FETCH_HEAD uses seconds. The display clock uses milliseconds and only ticks on the active tab.
export function useFetchClock(
  repositoryPath: string,
  refreshRevision: number,
  bare: boolean,
  active: boolean,
) {
  const [lastFetch, setLastFetch] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (bare) return;
    let current = true;
    invoke<number | null>("repository_last_fetch", { path: repositoryPath })
      .then((value) => {
        if (current) setLastFetch(value);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [repositoryPath, refreshRevision, bare]);
  useEffect(() => {
    if (!active) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return { clock, lastFetch };
}

type RepositoryFetchOptions = {
  repositoryPath: string;
  active: boolean;
  bare: boolean;
  history: History | null;
  operation: { current: boolean };
  mutating: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  clock: number;
  lastFetch: number | null;
};

export function useRepositoryFetch({
  repositoryPath,
  active,
  bare,
  history,
  operation,
  mutating,
  onBusyChange,
  onRefresh,
  clock,
  lastFetch,
}: RepositoryFetchOptions) {
  const { message } = useI18n();
  const lastAttempt = useRef(0);
  const { autoFetchMinutes, autoPrune } = useGitPreferences();
  // The last background fetch that failed, shown on the fetch time in the status bar until a fetch succeeds.
  const [backgroundFetchError, setBackgroundFetchError] = useState<string | null>(null);
  async function fetchRemotes(remote: string | null) {
    if (operation.current || mutating) return;
    operation.current = true;
    onBusyChange(true);
    try {
      const result = await invoke<{ message: string }>("repository_fetch", {
        path: repositoryPath,
        remote,
        prune: autoPrune,
      });
      if (!remote) setBackgroundFetchError(null);
      showToast({ text: message(result.message) });
    } catch (error) {
      showToast({ text: message(String(error)), error: true });
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }

  // Only the active tab fetches in the background, silently, at most once per interval (also after a failure),
  // and never while another operation runs; switching back to a tab or the window catches up at once.
  const autoFetch = useRef(() => {});
  autoFetch.current = () => {
    if (
      !active ||
      bare ||
      !autoFetchMinutes ||
      backgroundFetchRunning ||
      operation.current ||
      mutating
    ) {
      return;
    }
    if (!history?.refs.some((reference) => reference.kind === "remote")) return;
    const interval = autoFetchMinutes * 60_000;
    if (
      (lastFetch !== null && Date.now() - lastFetch * 1000 < interval) ||
      Date.now() - lastAttempt.current < interval
    ) {
      return;
    }
    backgroundFetchRunning = true;
    lastAttempt.current = Date.now();
    // A remote that fails does not stop the others; the failure stays visible in the status bar.
    invoke("repository_fetch", { path: repositoryPath, remote: null, prune: autoPrune })
      .then(
        () => setBackgroundFetchError(null),
        (error) => setBackgroundFetchError(String(error)),
      )
      .finally(() => {
        backgroundFetchRunning = false;
        onRefresh();
      });
  };
  useEffect(() => {
    autoFetch.current();
  }, [active, clock, lastFetch, autoFetchMinutes, history]);
  useEffect(() => {
    const focus = () => autoFetch.current();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);
  const fetchAge = lastFetch === null ? null : clock / 1000 - lastFetch;
  const fetchStale = fetchAge === null || fetchAge > staleFetchSeconds;

  return { fetchRemotes, backgroundFetchError, fetchStale };
}
