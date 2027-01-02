import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

// The apps Gitilla hands files and folders to. Each setting is a program, optionally
// followed by arguments ("code -n"); on macOS an app name like "iTerm" works too.
export type ExternalTools = { editor: string; terminal: string };
const platform = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent;
const terminalDefault = /Mac|iPhone|iPad/.test(platform)
  ? "Terminal"
  : /Win/.test(platform)
    ? "wt"
    : "x-terminal-emulator";
export const defaultExternalTools: ExternalTools = { editor: "code", terminal: terminalDefault };
const storageKeys: Record<keyof ExternalTools, string> = {
  editor: "gitilla.externalEditor",
  terminal: "gitilla.externalTerminal",
};
const fields = Object.keys(storageKeys) as (keyof ExternalTools)[];

const listeners = new Set<() => void>();
let memory: ExternalTools | null = null; // Used when storage is unavailable.
let cache = { key: null as string | null, value: defaultExternalTools };
export function externalTools(): ExternalTools {
  if (memory) return memory;
  let saved: (string | null)[];
  try {
    saved = fields.map((field) => localStorage.getItem(storageKeys[field]));
  } catch {
    return defaultExternalTools;
  }
  const key = JSON.stringify(saved);
  if (key === cache.key) return cache.value;
  const [editor, terminal] = saved;
  cache = {
    key,
    value: {
      editor: editor ?? defaultExternalTools.editor,
      terminal: terminal ?? defaultExternalTools.terminal,
    },
  };
  return cache.value;
}
// Only values that differ from the default are stored; an emptied field falls back to it.
export function setExternalTools(update: Partial<ExternalTools>) {
  const next = { ...externalTools(), ...update };
  try {
    for (const field of fields) {
      if (next[field] === defaultExternalTools[field] || !next[field].trim())
        localStorage.removeItem(storageKeys[field]);
      else localStorage.setItem(storageKeys[field], next[field]);
    }
    memory = null;
  } catch {
    memory = next;
  }
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useExternalTools = () => useSyncExternalStore(subscribe, externalTools, externalTools);

const setting = (field: keyof ExternalTools) =>
  externalTools()[field].trim() || defaultExternalTools[field];
// `paths` are relative to the repository; without them the editor opens the whole folder.
export const openWithDefaultApp = (repositoryPath: string, paths: string[]) =>
  invoke("open_with_default_app", { repository: repositoryPath, paths });
export const openInExternalEditor = (repositoryPath: string, paths?: string[]) =>
  invoke("open_in_external_editor", {
    repository: repositoryPath,
    paths: paths ?? null,
    editor: setting("editor"),
  });
export const openInExternalTerminal = (repositoryPath: string) =>
  invoke("open_in_external_terminal", {
    repository: repositoryPath,
    terminal: setting("terminal"),
  });
