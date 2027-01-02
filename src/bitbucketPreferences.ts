import { useSyncExternalStore } from "react";
import { readBitbucketAccount, type BitbucketUser } from "./bitbucket";

const key = "gitilla.bitbucket";
let current: BitbucketUser | null;
try {
  current = readBitbucketAccount(localStorage.getItem(key));
} catch {
  current = null;
}
const listeners = new Set<() => void>();

export function setBitbucketAccount(value: BitbucketUser | null) {
  const next = readBitbucketAccount(JSON.stringify(value));
  // The keychain has already changed, so the app follows it even when saving fails.
  current = next;
  listeners.forEach((listener) => listener());
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    throw { code: "storage" };
  }
}

export function useBitbucketAccount() {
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
