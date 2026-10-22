import { useSyncExternalStore } from "react";

// How Gitilla runs Git for commits and pushes. Read when the command runs, so the
// commit form and the push menu don't need to pass it around.
// The AI that writes commit messages. Empty model and reasoning keep the provider's own
// configuration; the choice only applies to Gitilla.
export type AiProvider = "codex" | "openrouter";
export const aiProviders: { id: AiProvider; name: string }[] = [{ id: "codex", name: "Codex" }, { id: "openrouter", name: "OpenRouter" }];
export type GitPreferences = { skipHooks: boolean; commitMessagePrompt: string; aiProvider: AiProvider; aiModel: string; aiReasoning: string };
// Instructions the AI receives before the diff when the commit form generates a message.
export const defaultCommitMessagePrompt = `Write a Git commit message for the changes below, following the usual Git conventions.
- Summary line: imperative mood ("Add", "Fix", not "Added"), capitalized, ideally under 50 characters and never over 72, no trailing period. Match the style of the recent commit subjects: use Conventional Commits prefixes (feat:, fix:…) only if the repository already does.
- Then a blank line and a short description: always include one, in 1 to 3 short sentences or a few bullets, wrapped at 72 characters, explaining what changed and why rather than how.
- Write in English.`;
export const defaultGitPreferences: GitPreferences = { skipHooks: false, commitMessagePrompt: defaultCommitMessagePrompt, aiProvider: "codex", aiModel: "", aiReasoning: "" };
// Only values that differ from the default are stored, so improvements to the defaults
// (like the prompt) reach people who never changed them.
const storageKeys: Record<keyof GitPreferences, string> = { skipHooks: "gitilla.skipHooks", commitMessagePrompt: "gitilla.commitMessagePrompt", aiProvider: "gitilla.aiProvider", aiModel: "gitilla.aiModel", aiReasoning: "gitilla.aiReasoning" };
const fields = Object.keys(storageKeys) as (keyof GitPreferences)[];

const listeners = new Set<() => void>();
let memory: GitPreferences | null = null; // Used when storage is unavailable.
let cache = { key: null as string | null, value: defaultGitPreferences };
export function gitPreferences(): GitPreferences {
  if (memory) return memory;
  let saved: (string | null)[];
  try { saved = fields.map((field) => localStorage.getItem(storageKeys[field])); } catch { return defaultGitPreferences; }
  const key = JSON.stringify(saved);
  if (key === cache.key) return cache.value;
  const [skipHooks, prompt, provider, model, reasoning] = saved;
  cache = { key, value: { skipHooks: skipHooks === "true", commitMessagePrompt: prompt ?? defaultCommitMessagePrompt, aiProvider: aiProviders.find((item) => item.id === provider)?.id ?? defaultGitPreferences.aiProvider, aiModel: model ?? "", aiReasoning: reasoning ?? "" } };
  return cache.value;
}
export function setGitPreferences(update: Partial<GitPreferences>) {
  const next = { ...gitPreferences(), ...update };
  try {
    for (const field of fields) {
      if (next[field] === defaultGitPreferences[field]) localStorage.removeItem(storageKeys[field]);
      else localStorage.setItem(storageKeys[field], String(next[field]));
    }
    memory = null;
  }
  catch { memory = next; }
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useGitPreferences = () => useSyncExternalStore(subscribe, gitPreferences, gitPreferences);
