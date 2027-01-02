// Feeds the diagnostics log file (see src-tauri/src/diagnostics.rs) from the web view: every
// backend command that fails, commands slower than slowMs, uncaught errors and render crashes.
// With extended logging every command timing is recorded too.

import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export type LogEntry = {
  level: "error" | "warn" | "info" | "perf" | "debug";
  category: string;
  message: string;
  durationMs?: number;
};

export const slowMs = 1000;
let extended = false;
let queue: LogEntry[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let send: typeof invoke | undefined;

// Settings and the command palette both toggle the level, so they read this one store.
const listeners = new Set<() => void>();
function setExtendedLogging(value: boolean) {
  extended = value;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useExtendedLogging = () =>
  useSyncExternalStore(
    subscribe,
    () => extended,
    () => extended,
  );

/** Saves the level in the backend, which keeps it across restarts. */
export async function saveExtendedLogging(value: boolean) {
  await invoke("diagnostics_set_extended", { extended: value });
  setExtendedLogging(value);
}
export const openDiagnosticsLog = () => invoke("diagnostics_open");
export const revealDiagnosticsLog = () => invoke("diagnostics_reveal");
/** Resolves to the exported file, or null when the save dialog was cancelled. */
export const exportDiagnosticsLog = (language: string) =>
  invoke<string | null>("diagnostics_export", { language });

// Keystrokes and resizes in the terminal and the log's own commands would only add noise.
const quiet = /^(diagnostics_|terminal_write$|terminal_resize$|plugin:event\|)/;

/** The entry a finished command leaves in the log, or null when it is not worth keeping. */
export function commandEntry(
  command: string,
  durationMs: number,
  error: unknown,
  extendedLogging: boolean,
): LogEntry | null {
  if (quiet.test(command)) return null;
  const durationMsRounded = Math.round(durationMs);
  if (error !== undefined)
    return {
      level: "error",
      category: command,
      message: error instanceof Error ? error.stack || error.message : String(error),
      durationMs: durationMsRounded,
    };
  if (extendedLogging || durationMs >= slowMs)
    return {
      level: "perf",
      category: command,
      message: "completed",
      durationMs: durationMsRounded,
    };
  return null;
}

export function logEntry(entry: LogEntry) {
  if (!send) return;
  queue.push(entry);
  if (queue.length > 500) queue = queue.slice(-500);
  if (entry.level === "error") flush();
  else if (!timer) timer = setTimeout(flush, 2000);
}

function flush() {
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
  }
  if (!send || !queue.length) return;
  const entries = queue;
  queue = [];
  void send("diagnostics_record", { entries }).catch(() => {});
}

/** Called by src/tauriCore.ts when a command settles; `error` is set when it failed. */
export function recordCommand(command: string, durationMs: number, error?: unknown) {
  const entry = commandEntry(command, durationMs, error, extended);
  if (entry) logEntry(entry);
}

export function installDiagnostics() {
  if (send || !isTauri()) return;
  send = invoke;
  window.addEventListener("error", (event) =>
    logEntry({
      level: "error",
      category: "webview",
      message:
        event.error instanceof Error
          ? event.error.stack || event.error.message
          : `${event.message} (${event.filename}:${event.lineno}:${event.colno})`,
    }),
  );
  window.addEventListener("unhandledrejection", (event) =>
    logEntry({
      level: "error",
      category: "webview",
      message: `Unhandled rejection: ${event.reason instanceof Error ? event.reason.stack || event.reason.message : String(event.reason)}`,
    }),
  );
  window.addEventListener("pagehide", flush);
  void invoke<{ extended: boolean }>("diagnostics_info").then(
    (info) => setExtendedLogging(info.extended),
    () => {},
  );
}
