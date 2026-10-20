import { useSyncExternalStore } from "react";

// How Gitilla runs Git for commits and pushes. Read when the command runs, so the
// commit form and the push menu don't need to pass it around.
export type GitPreferences = { skipHooks: boolean; commitMessagePrompt: string };
// Instructions Codex receives before the diff when the commit form generates a message.
export const defaultCommitMessagePrompt = `Write a Git commit message for the changes below.
- Summary: imperative mood, at most 72 characters, no trailing period. Match the style of the recent commit subjects (use Conventional Commits prefixes only if the repository already does).
- Description: optional. Add it only when the change needs context: explain what changed and why in a few short lines or bullets, not how.
- Write in English.`;
export const defaultGitPreferences: GitPreferences = { skipHooks: false, commitMessagePrompt: defaultCommitMessagePrompt };
const skipHooksKey = "gitilla.skipHooks";
const commitMessagePromptKey = "gitilla.commitMessagePrompt";

const listeners = new Set<() => void>();
let memory: GitPreferences | null = null; // Used when storage is unavailable.
let cache = { key: null as string | null, value: defaultGitPreferences };
export function gitPreferences(): GitPreferences {
  if (memory) return memory;
  let skipHooks: string | null = null, prompt: string | null = null;
  try { skipHooks = localStorage.getItem(skipHooksKey); prompt = localStorage.getItem(commitMessagePromptKey); } catch { return defaultGitPreferences; }
  const key = JSON.stringify([skipHooks, prompt]);
  if (key !== cache.key) cache = { key, value: { skipHooks: skipHooks === "true", commitMessagePrompt: prompt ?? defaultCommitMessagePrompt } };
  return cache.value;
}
export function setGitPreferences(update: Partial<GitPreferences>) {
  const next = { ...gitPreferences(), ...update };
  try {
    localStorage.setItem(skipHooksKey, String(next.skipHooks));
    // The default is not stored, so improvements to it reach people who never edited it.
    if (next.commitMessagePrompt !== defaultCommitMessagePrompt) localStorage.setItem(commitMessagePromptKey, next.commitMessagePrompt);
    else localStorage.removeItem(commitMessagePromptKey);
    memory = null;
  }
  catch { memory = next; }
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useGitPreferences = () => useSyncExternalStore(subscribe, gitPreferences, gitPreferences);
