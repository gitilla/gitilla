import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Update } from "@tauri-apps/plugin-updater";

export const RELEASES_URL = "https://github.com/gitilla/gitilla/releases";
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const LAST_CHECK_KEY = "gitilla.lastUpdateCheck";

export type UpdatePhase = "idle" | "checking" | "up-to-date" | "available" | "downloading" | "ready" | "error";

export type UpdateState = {
  phase: UpdatePhase;
  currentVersion: string | null;
  version: string | null;
  notes: string | null;
  percent: number | null;
  error: string | null;
  checkedAt: number | null;
};

const listeners = new Set<() => void>();
let pendingUpdate: Update | null = null;
let state: UpdateState = {
  phase: "idle",
  currentVersion: null,
  version: null,
  notes: null,
  percent: null,
  error: null,
  checkedAt: readLastCheckedAt(),
};

function notify() {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  notify();
}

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

export async function openReleasesPage(): Promise<void> {
  if (isTauri()) {
    await openUrl(RELEASES_URL);
  } else if (typeof window !== "undefined") {
    window.open(RELEASES_URL, "_blank", "noopener,noreferrer");
  }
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
      // Background checks stay quiet when offline or rate-limited.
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
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}

/** Starts background update checks (once shortly after startup, then periodically). */
export function startAutoUpdatePolling(): () => void {
  if (!isTauri()) return () => {};
  void loadCurrentVersion();
  const initialTimer = setTimeout(() => {
    if (shouldAutoCheck(state.checkedAt, Date.now())) {
      void checkForUpdate({ silent: true });
    }
  }, 5000);
  const interval = setInterval(() => {
    if (shouldAutoCheck(state.checkedAt, Date.now())) {
      void checkForUpdate({ silent: true });
    }
  }, AUTO_CHECK_INTERVAL_MS);
  return () => {
    clearTimeout(initialTimer);
    clearInterval(interval);
  };
}
