import { useSyncExternalStore } from "react";
import { readGitHubPreferences, type GitHubPreferences } from "./github";

const key = "gitilla.github";
let current: GitHubPreferences;
try {
  current = readGitHubPreferences(localStorage.getItem(key));
} catch {
  current = readGitHubPreferences(null);
}
const listeners = new Set<() => void>();

export function updateGitHubPreferences(update: (value: GitHubPreferences) => GitHubPreferences) {
  const value = update(current);
  // Sanitize metadata so credentials can never accidentally enter preferences.
  const next = readGitHubPreferences(JSON.stringify(value));
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    throw { code: "storage" };
  }
  current = next;
  listeners.forEach((listener) => listener());
}

export function useGitHubPreferences() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => current,
    () => current,
  );
}
