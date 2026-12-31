import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Update } from "@tauri-apps/plugin-updater";

export const REPO_URL = "https://github.com/gitilla/gitilla";
export const SPONSORS_URL = "https://github.com/sponsors/gitilla";
export const CHANGELOG_URL = "https://github.com/gitilla/gitilla/blob/main/CHANGELOG.md";
export const RELEASES_URL = "https://github.com/gitilla/gitilla/releases";

export const UPDATE_CHECK_INTERVALS = ["15m", "30m", "1h", "6h", "manual"] as const;
export type UpdateCheckInterval = (typeof UPDATE_CHECK_INTERVALS)[number];
export const DEFAULT_UPDATE_CHECK_INTERVAL: UpdateCheckInterval = "30m";
export const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;

const LAST_CHECK_KEY = "gitilla.lastUpdateCheck";
const CHECK_INTERVAL_KEY = "gitilla.updateCheckInterval";

export type UpdatePhase = "idle" | "checking" | "up-to-date" | "available" | "downloading" | "ready" | "error";

export type UpdateState = {
  phase: UpdatePhase;
  currentVersion: string | null;
  version: string | null;
  notes: string | null;
  percent: number | null;
  error: string | null;
  checkedAt: number | null;
  checkInterval: UpdateCheckInterval;
};

export function parseUpdateCheckInterval(raw: string | null | undefined): UpdateCheckInterval {
  if (!raw) return DEFAULT_UPDATE_CHECK_INTERVAL;
  return (UPDATE_CHECK_INTERVALS as readonly string[]).includes(raw)
    ? (raw as UpdateCheckInterval)
    : DEFAULT_UPDATE_CHECK_INTERVAL;
}

export function updateIntervalMs(interval: UpdateCheckInterval): number | null {
  switch (interval) {
    case "15m": return 15 * 60 * 1000;
    case "30m": return 30 * 60 * 1000;
    case "1h": return 60 * 60 * 1000;
    case "6h": return 6 * 60 * 60 * 1000;
    case "manual": return null;
  }
}

const listeners = new Set<() => void>();
let pendingUpdate: Update | null = null;
let activeReschedule: (() => void) | null = null;

function readLastCheckedAt(): number | null {
  try {
    const raw = localStorage.getItem(LAST_CHECK_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function saveLastCheckedAt(timestamp: number) {
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(timestamp));
  } catch {
    // Update checks still work when localStorage is unavailable.
  }
}

function readCheckInterval(): UpdateCheckInterval {
  try {
    return parseUpdateCheckInterval(localStorage.getItem(CHECK_INTERVAL_KEY));
  } catch {
    return DEFAULT_UPDATE_CHECK_INTERVAL;
  }
}

function saveCheckInterval(interval: UpdateCheckInterval) {
  try {
    localStorage.setItem(CHECK_INTERVAL_KEY, interval);
  } catch {
    // Preference still applies for the current session.
  }
}

let state: UpdateState = {
  phase: "idle",
  currentVersion: null,
  version: null,
  notes: null,
  percent: null,
  error: null,
  checkedAt: readLastCheckedAt(),
  checkInterval: readCheckInterval(),
};

function notify() {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  notify();
}

/** Computes a clamped 0..100 download percentage, or null when total length is unknown. */
export function computeDownloadPercent(downloaded: number, total: number | null | undefined): number | null {
  if (!total || total <= 0 || !Number.isFinite(total)) return null;
  return Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
}

/** Returns true when enough time has elapsed since the previous automatic check. */
export function shouldAutoCheck(lastCheckedAt: number | null, now: number, intervalMs = AUTO_CHECK_INTERVAL_MS): boolean {
  if (lastCheckedAt === null) return true;
  return now - lastCheckedAt >= intervalMs;
}

/** Formats a version string consistently with a leading `v` (e.g. `0.6.0` -> `v0.6.0`). */
export function formatVersion(version: string): string {
  const trimmed = version.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

export function getUpdateState(): UpdateState {
  return state;
}

export function setUpdateCheckInterval(interval: UpdateCheckInterval): void {
  const normalized = parseUpdateCheckInterval(interval);
  if (state.checkInterval === normalized) return;
  saveCheckInterval(normalized);
  setState({ checkInterval: normalized });
  activeReschedule?.();
}

export function useAppUpdate(): UpdateState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getUpdateState,
    getUpdateState,
  );
}

export async function loadCurrentVersion(): Promise<string | null> {
  if (!isTauri()) return null;
  if (state.currentVersion) return state.currentVersion;
  try {
    const version = await getVersion();
    setState({ currentVersion: version });
    return version;
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauri()) {
    await openUrl(url);
  } else if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function openReleasesPage(): Promise<void> {
  await openExternalUrl(RELEASES_URL);
}

export async function checkForUpdate(options: { silent?: boolean } = {}): Promise<UpdateState> {
  const silent = options.silent ?? false;
  if (!isTauri()) return state;
  if (state.phase === "checking" || state.phase === "downloading" || state.phase === "ready") return state;

  await loadCurrentVersion();
  if (!silent) setState({ phase: "checking", error: null });

  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    const now = Date.now();
    saveLastCheckedAt(now);

    if (update) {
      if (pendingUpdate && pendingUpdate !== update) {
        void pendingUpdate.close().catch(() => {});
      }
      pendingUpdate = update;
      setState({
        phase: "available",
        version: update.version,
        notes: update.body ?? null,
        percent: null,
        error: null,
        checkedAt: now,
      });
    } else {
      pendingUpdate = null;
      setState({
        phase: silent ? "idle" : "up-to-date",
        version: null,
        notes: null,
        percent: null,
        error: null,
        checkedAt: now,
      });
    }
  } catch (cause) {
    if (silent) {
      // Background checks stay quiet when offline or unreachable.
      return state;
    }
    setState({ phase: "error", error: String(cause) });
  }

  return state;
}

export async function downloadAndInstallUpdate(): Promise<UpdateState> {
  if (!isTauri()) return state;
  if (state.phase === "downloading" || state.phase === "ready") return state;

  if (!pendingUpdate) {
    const checked = await checkForUpdate({ silent: false });
    if (checked.phase !== "available" || !pendingUpdate) return checked;
  }

  const update = pendingUpdate;
  let downloaded = 0;
  let total: number | null = null;
  setState({ phase: "downloading", percent: 0, error: null });

  try {
    await update.downloadAndInstall((event) => {
      if (event.event === "Started") {
        total = event.data.contentLength ?? null;
        downloaded = 0;
        setState({ percent: total ? 0 : null });
      } else if (event.event === "Progress") {
        downloaded += event.data.chunkLength;
        setState({ percent: computeDownloadPercent(downloaded, total) });
      } else if (event.event === "Finished") {
        setState({ percent: 100 });
      }
    });
    pendingUpdate = null;
    setState({ phase: "ready", percent: 100, error: null });
  } catch (cause) {
    setState({ phase: "error", percent: null, error: String(cause) });
  }

  return state;
}

export async function restartToUpdate(): Promise<void> {
  if (!isTauri()) return;
  await invoke("relaunch_app");
}

/** Starts background update checks (once shortly after startup, periodically, and on focus when due). */
export function startAutoUpdatePolling(): () => void {
  if (!isTauri()) return () => {};
  void loadCurrentVersion();

  let intervalHandle: ReturnType<typeof setInterval> | null = null;

  const schedule = () => {
    if (intervalHandle !== null) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
    const ms = updateIntervalMs(state.checkInterval);
    if (ms === null) return;
    intervalHandle = setInterval(() => {
      if (shouldAutoCheck(state.checkedAt, Date.now(), ms)) {
        void checkForUpdate({ silent: true });
      }
    }, ms);
  };

  activeReschedule = schedule;
  schedule();

  // Always perform one background check shortly after launch unless automatic checks are off.
  const initialTimer = setTimeout(() => {
    if (state.checkInterval !== "manual") {
      void checkForUpdate({ silent: true });
    }
  }, 3000);

  const onFocus = () => {
    const ms = updateIntervalMs(state.checkInterval);
    if (ms !== null && shouldAutoCheck(state.checkedAt, Date.now(), ms)) {
      void checkForUpdate({ silent: true });
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onFocus);
  }

  return () => {
    clearTimeout(initialTimer);
    if (intervalHandle !== null) clearInterval(intervalHandle);
    if (activeReschedule === schedule) activeReschedule = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", onFocus);
    }
  };
}
