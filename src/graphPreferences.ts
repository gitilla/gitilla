import { useSyncExternalStore } from "react";

// Graph aids someone may not want. They are toggled from the graph header menu and from
// Settings › Graph, so both read this one store and stay in sync.
export type GraphPreferences = {
  hover: boolean;
  fuseRemotes: boolean;
  refLinks: boolean;
  timeSeparators: boolean;
};
export const defaultGraphPreferences: GraphPreferences = {
  hover: true,
  fuseRemotes: true,
  refLinks: true,
  timeSeparators: true,
};
const aidsKey = "gitilla.graphAids",
  separatorsKey = "gitilla.graphTimeSeparators";

export function readGraphPreferences(
  aids: string | null,
  separators: string | null,
): GraphPreferences {
  let saved: unknown = null;
  try {
    saved = JSON.parse(aids ?? "null");
  } catch {
    /* Keep the defaults. */
  }
  const value =
    saved && typeof saved === "object" && !Array.isArray(saved)
      ? (saved as Record<string, unknown>)
      : {};
  const flag = (key: "hover" | "fuseRemotes" | "refLinks") =>
    typeof value[key] === "boolean" ? (value[key] as boolean) : true;
  return {
    hover: flag("hover"),
    fuseRemotes: flag("fuseRemotes"),
    refLinks: flag("refLinks"),
    timeSeparators: separators !== "false",
  };
}

const listeners = new Set<() => void>();
let memory: GraphPreferences | null = null; // Used when storage is unavailable.
let cache = { key: "", value: defaultGraphPreferences };
export function graphPreferences(): GraphPreferences {
  if (memory) return memory;
  let aids: string | null = null,
    separators: string | null = null;
  try {
    aids = localStorage.getItem(aidsKey);
    separators = localStorage.getItem(separatorsKey);
  } catch {
    return defaultGraphPreferences;
  }
  const key = `${aids}\n${separators}`;
  if (key !== cache.key) cache = { key, value: readGraphPreferences(aids, separators) };
  return cache.value;
}
export function setGraphPreferences(update: Partial<GraphPreferences>) {
  const next = { ...graphPreferences(), ...update };
  try {
    localStorage.setItem(
      aidsKey,
      JSON.stringify({ hover: next.hover, fuseRemotes: next.fuseRemotes, refLinks: next.refLinks }),
    );
    localStorage.setItem(separatorsKey, String(next.timeSeparators));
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
export const useGraphPreferences = () =>
  useSyncExternalStore(subscribe, graphPreferences, graphPreferences);
