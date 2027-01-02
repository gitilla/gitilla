import type { PipelineProvider, UnifiedRemote } from "./PipelineShared";
import type { GitLabRemote, GitLabPreferences } from "./gitlab";
import type { GitHubRemote } from "./github";
import type { ForgejoRemote } from "./forgejo";
import type { PipelineJumpTarget } from "./GitLabPipelines";

type RemotePreferences = GitLabPreferences["repositories"][string];
type PipelineRemoteOptions = {
  remotes: GitLabRemote[] | null;
  ghRemotes: GitHubRemote[] | null;
  fjRemotes: ForgejoRemote[] | null;
  saved?: RemotePreferences;
  savedGh?: RemotePreferences;
  savedFj?: RemotePreferences;
  jumpTarget: PipelineJumpTarget | null;
  pickedRemote: { provider: PipelineProvider; remote: string } | null;
};

export function resolvePipelineRemotes({
  remotes,
  ghRemotes,
  fjRemotes,
  saved,
  savedGh,
  savedFj,
  jumpTarget,
  pickedRemote,
}: PipelineRemoteOptions) {
  const unifiedRemotes: UnifiedRemote[] = [];
  function addRemotes(
    provider: PipelineProvider,
    candidates: GitLabRemote[] | null,
    preferences?: RemotePreferences,
  ) {
    const seen = new Set<string>();
    for (const { name, host, project, instance: detected } of candidates ?? []) {
      const instance = preferences?.bindings[name] ?? detected;
      if (!instance || (provider !== "github" && seen.has(name))) continue;
      seen.add(name);
      unifiedRemotes.push({ provider, name, host, project, instance });
    }
  }
  addRemotes("github", ghRemotes, savedGh);
  addRemotes("gitlab", remotes, saved);
  addRemotes("forgejo", fjRemotes, savedFj);

  function rawRemotes() {
    const map = new Map<string, { name: string; host: string; project: string }>();
    for (const r of remotes ?? [])
      map.set(r.name, { name: r.name, host: r.host, project: r.project });
    for (const r of ghRemotes ?? [])
      if (!map.has(r.name)) map.set(r.name, { name: r.name, host: r.host, project: r.project });
    for (const r of fjRemotes ?? [])
      if (!map.has(r.name)) map.set(r.name, { name: r.name, host: r.host, project: r.project });
    return [...map.values()];
  }

  function selectRemote(): UnifiedRemote | undefined {
    if (jumpTarget) {
      const exactRemote = jumpTarget.remote
        ? unifiedRemotes.find(
            (u) =>
              u.provider === jumpTarget.provider &&
              u.name === jumpTarget.remote &&
              (!jumpTarget.instance || u.instance === jumpTarget.instance),
          )
        : undefined;
      const byInstance = jumpTarget.instance
        ? unifiedRemotes.find(
            (u) => u.provider === jumpTarget.provider && u.instance === jumpTarget.instance,
          )
        : undefined;
      const preferredName =
        jumpTarget.provider === "gitlab"
          ? (saved?.remote ?? "origin")
          : (savedFj?.remote ?? "origin");
      const fallback =
        unifiedRemotes.find(
          (u) => u.provider === jumpTarget.provider && u.name === preferredName,
        ) ?? unifiedRemotes.find((u) => u.provider === jumpTarget.provider);
      const matched = exactRemote ?? byInstance ?? fallback;
      if (matched) return matched;
    }
    if (pickedRemote) {
      const exact = unifiedRemotes.find(
        (u) => u.provider === pickedRemote.provider && u.name === pickedRemote.remote,
      );
      if (exact) return exact;
    }
    if (savedFj?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "forgejo" && u.name === savedFj.remote,
      );
      if (match) return match;
    }
    if (savedGh?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "github" && u.name === savedGh.remote,
      );
      if (match) return match;
    }
    if (saved?.remote) {
      const match = unifiedRemotes.find((u) => u.provider === "gitlab" && u.name === saved.remote);
      if (match) return match;
    }
    const origin = unifiedRemotes.find((u) => u.name === "origin");
    if (origin) return origin;
    return unifiedRemotes.length === 1 ? unifiedRemotes[0] : undefined;
  }
  return { unifiedRemotes, allRawRemotes: rawRemotes(), activeRemote: selectRemote() };
}
