import { useSyncExternalStore } from "react";

export const railItems = [
  "repository",
  "group",
  "commit",
  "issues",
  "pull-requests",
  "pipelines",
  "workflows",
  "terminal",
] as const;
export type RailItem = (typeof railItems)[number];

const storageKey = "gitilla.railOrder";

// Unknown entries are dropped and missing ones keep their default place, so new activity bar items still show up.
export function readRailOrder(raw: string | null): RailItem[] {
  let saved: unknown = null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    /* Fall back to the default order. */
  }
  const known = Array.isArray(saved)
    ? saved.filter(
        (item, index): item is RailItem =>
          railItems.includes(item) && saved.indexOf(item) === index,
      )
    : [];
  const order = [...known];
  railItems.forEach((item, index) => {
    if (order.includes(item)) return;
    const before = railItems
      .slice(0, index)
      .reverse()
      .find((previous) => order.includes(previous));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, item);
  });
  return order;
}

export function moveRailItem(
  order: readonly RailItem[],
  item: RailItem,
  target: RailItem,
  after: boolean,
): RailItem[] {
  if (item === target) return [...order];
  const next = order.filter((entry) => entry !== item);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, item);
  return next;
}

let current: RailItem[] | null = null;
const listeners = new Set<() => void>();

function snapshot() {
  if (!current) {
    let raw = null;
    try {
      raw = localStorage.getItem(storageKey);
    } catch {
      /* Use the default order. */
    }
    current = readRailOrder(raw);
  }
  return current;
}

export function setRailOrder(order: RailItem[]) {
  current = order;
  try {
    localStorage.setItem(storageKey, JSON.stringify(order));
  } catch {
    /* Keep the order for this session. */
  }
  listeners.forEach((listener) => listener());
}

// Every open repository shares the same activity bar order.
export function useRailOrder() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot,
    snapshot,
  );
}
