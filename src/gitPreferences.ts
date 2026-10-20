import { useSyncExternalStore } from "react";

// How Gitilla runs Git for commits and pushes. Read when the command runs, so the
// commit form and the push menu don't need to pass it around.
export type GitPreferences = { skipHooks: boolean };
export const defaultGitPreferences: GitPreferences = { skipHooks: false };
const skipHooksKey = "gitilla.skipHooks";

const listeners = new Set<() => void>();
let memory: GitPreferences | null = null; // Used when storage is unavailable.
let cache = { key: null as string | null, value: defaultGitPreferences };
export function gitPreferences(): GitPreferences {
  if (memory) return memory;
  let saved: string | null = null;
  try { saved = localStorage.getItem(skipHooksKey); } catch { return defaultGitPreferences; }
  if (saved !== cache.key) cache = { key: saved, value: { skipHooks: saved === "true" } };
  return cache.value;
}
export function setGitPreferences(update: Partial<GitPreferences>) {
  const next = { ...gitPreferences(), ...update };
  try { localStorage.setItem(skipHooksKey, String(next.skipHooks)); memory = null; }
  catch { memory = next; }
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useGitPreferences = () => useSyncExternalStore(subscribe, gitPreferences, gitPreferences);
