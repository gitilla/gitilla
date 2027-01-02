import { useEffect, useMemo, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

// Mirrors `Signature` and `Signing` in src-tauri/src/signing.rs.
export type CommitSignature = { id: string; status: "verified" | "other" | "unknown" | "unchecked" | "expired" | "revoked" | "bad"; signer: string; key: string };
export type Signing = { enabled: boolean; source: "account" | "git" | null };
export type Signatures = ReadonlyMap<string, CommitSignature | null>;

// Git starts a program for every signature it checks, so the graph does not wait for them: they
// arrive in small groups and are kept, since a commit never changes. `null` is an unsigned commit.
const batchSize = 40;
const none: Signatures = new Map();
const repositories = new Map<string, Signatures>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function save(path: string, signatures: Signatures) {
  repositories.set(path, signatures);
  for (const listener of listeners) listener();
}

// Commits being checked. Forgetting replaces the set, so an answer that was on its way is dropped.
const asked = new Map<string, Set<string>>();
function request(path: string, ids: string[]) {
  const pending = asked.get(path) ?? new Set<string>();
  asked.set(path, pending);
  ids = ids.filter((id) => !pending.has(id));
  if (!ids.length) return;
  for (const id of ids) pending.add(id);
  const finish = (found: unknown) => {
    if (asked.get(path) !== pending) return;
    const next = new Map(repositories.get(path));
    for (const id of ids) { pending.delete(id); next.set(id, null); }
    for (const signature of Array.isArray(found) ? found as CommitSignature[] : []) next.set(signature.id, signature);
    save(path, next);
  };
  // After a failure the next refresh asks again: saving nothing now avoids asking forever.
  invoke("repository_signatures", { path, ids }).then(finish, () => { for (const id of ids) pending.delete(id); });
}

/** Checks again the signatures already read, for when the trusted keys change: every repository shares them. */
export function forgetSignatures() {
  // A new map even where no answer has arrived yet, or the dropped one would not be asked again.
  for (const path of asked.keys()) repositories.set(path, new Map());
  asked.clear();
  for (const listener of listeners) listener();
}

/** Signatures of `ids` read so far, asking for the missing ones while `enabled`. */
export function useSignatures(path: string, ids: string[], enabled = true): Signatures {
  const signatures = useSyncExternalStore(subscribe, () => repositories.get(path) ?? none, () => none);
  const missing = useMemo(() => enabled && path ? ids.filter((id) => !signatures.has(id)).slice(0, batchSize) : [], [enabled, path, ids, signatures]);
  useEffect(() => { if (missing.length) request(path, missing); }, [path, missing]);
  return signatures;
}
