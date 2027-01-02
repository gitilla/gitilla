import { useSyncExternalStore } from "react";
import { bitbucketReads, readBitbucketAccount, type BitbucketUser } from "./bitbucket";

const key = "gitilla.bitbucket";
let current: BitbucketUser | null;
try { current = readBitbucketAccount(localStorage.getItem(key)); } catch { current = null; }
const listeners = new Set<() => void>();
let revision = 0;

export function setBitbucketAccount(value: BitbucketUser | null) {
  const next = readBitbucketAccount(JSON.stringify(value));
  // The keychain has already changed, so the app follows it even when saving fails.
  current = next;
  revision++;
  // Another account may not be allowed to see what this one loaded.
  bitbucketReads.clear();
  listeners.forEach((listener) => listener());
  try { localStorage.setItem(key, JSON.stringify(next)); } catch { throw { code: "storage" }; }
}

/** Changes with every connect and disconnect, even for the same user, so nothing read with an earlier token is shown. */
export const bitbucketRevision = () => revision;

export function useBitbucketAccount() {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => current,
    () => current,
  );
}
