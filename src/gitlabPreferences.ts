import { useSyncExternalStore } from "react";
import { readGitLabPreferences, type GitLabPreferences } from "./gitlab";
const key = "gitilla.gitlab";
let current: GitLabPreferences;
try {
  current = readGitLabPreferences(localStorage.getItem(key));
} catch {
  current = readGitLabPreferences(null);
}
const listeners = new Set<() => void>();
export function updateGitLabPreferences(update: (value: GitLabPreferences) => GitLabPreferences) {
  const value = update(current);
  // Sanitize metadata so credentials can never accidentally enter preferences.
  const next = readGitLabPreferences(JSON.stringify(value));
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    throw { code: "storage" };
  }
  current = next;
  listeners.forEach((listener) => listener());
}
export function getGitLabPreferences() {
  return current;
}
export function useGitLabPreferences() {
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
