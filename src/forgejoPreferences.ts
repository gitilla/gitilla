import { useSyncExternalStore } from "react";
import { readForgejoPreferences, type ForgejoPreferences } from "./forgejo";

const key = "gitilla.forgejo";
let current: ForgejoPreferences;
try {
  current = readForgejoPreferences(localStorage.getItem(key));
} catch {
  current = readForgejoPreferences(null);
}
const listeners = new Set<() => void>();

export function updateForgejoPreferences(
  update: (value: ForgejoPreferences) => ForgejoPreferences,
) {
  const value = update(current);
  // Sanitize metadata so credentials can never accidentally enter preferences.
  const next = readForgejoPreferences(JSON.stringify(value));
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    throw { code: "storage" };
  }
  current = next;
  listeners.forEach((listener) => listener());
}

export function getForgejoPreferences() {
  return current;
}

export function useForgejoPreferences() {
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
