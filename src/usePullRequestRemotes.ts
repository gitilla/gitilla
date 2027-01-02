import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { type PipelineProvider, type UnifiedRemote } from "./PipelineShared";
import { useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import { useForgejoPreferences } from "./forgejoPreferences";
import { useBitbucketAccount } from "./bitbucketPreferences";
import { type GitLabRemote } from "./gitlab";
import { type GitHubRemote } from "./github";
import { type ForgejoRemote } from "./forgejo";
import { bitbucketInstance, usableRemotes, type BitbucketRemote } from "./bitbucket";
import { forgePullRequestError, type ForgePullRequestError } from "./pullRequests";

const selectionStorageKey = "gitilla.pullRequestsSelection";
function setIfJsonChanged<T>(setter: Dispatch<SetStateAction<T | null>>, next: NoInfer<T>) {
  setter((prev) => (prev !== null && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
}

function isProvider(value: unknown): value is PipelineProvider {
  return value === "github" || value === "gitlab" || value === "forgejo" || value === "bitbucket";
}

function readSavedSelection(
  repositoryPath: string,
): { provider: PipelineProvider; remote: string } | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(selectionStorageKey) ?? "null");
    const entry = parsed?.[repositoryPath];
    if (entry && isProvider(entry.provider) && typeof entry.remote === "string") {
      return entry;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function saveSelection(repositoryPath: string, provider: PipelineProvider, remote: string) {
  try {
    const parsed = JSON.parse(localStorage.getItem(selectionStorageKey) ?? "{}");
    const next =
      parsed && typeof parsed === "object"
        ? { ...parsed, [repositoryPath]: { provider, remote } }
        : { [repositoryPath]: { provider, remote } };
    localStorage.setItem(selectionStorageKey, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

export function usePullRequestRemotes(
  repositoryPath: string,
  visible: boolean,
  refreshRevision: number,
) {
  const glPreferences = useGitLabPreferences();
  const ghPreferences = useGitHubPreferences();
  const fjPreferences = useForgejoPreferences();
  // A new object on every connect, so the effects below also retry after a token is replaced for the same user.
  const bbAccount = useBitbucketAccount();
  const bbUsername = bbAccount?.username ?? "";
  const [pickedRemote, setPickedRemote] = useState<{
    provider: PipelineProvider;
    remote: string;
  } | null>(() => readSavedSelection(repositoryPath));
  const [glRemotes, setGlRemotes] = useState<GitLabRemote[] | null>(null);
  const [ghRemotes, setGhRemotes] = useState<GitHubRemote[] | null>(null);
  const [fjRemotes, setFjRemotes] = useState<ForgejoRemote[] | null>(null);
  const [bbRemotes, setBbRemotes] = useState<BitbucketRemote[] | null>(null);
  const [discoveryError, setDiscoveryError] = useState<ForgePullRequestError | null>(null);

  const discoveredKeyRef = useRef("");
  const savedGl = glPreferences.repositories[repositoryPath];
  const savedGh = ghPreferences.repositories[repositoryPath];
  const savedFj = fjPreferences.repositories[repositoryPath];

  const glInstancesKey = JSON.stringify(glPreferences.connections.map((c) => c.instance));
  const ghInstancesKey = JSON.stringify(ghPreferences.connections.map((c) => c.instance));
  const fjInstancesKey = JSON.stringify(fjPreferences.connections.map((c) => c.instance));
  const discoveryKey = `${repositoryPath}|${glInstancesKey}|${ghInstancesKey}|${fjInstancesKey}|${refreshRevision}`;

  useEffect(() => {
    if (!visible || discoveredKeyRef.current === discoveryKey) return;
    let active = true;
    Promise.allSettled([
      invoke<GitLabRemote[]>("gitlab_remotes", {
        path: repositoryPath,
        instances: JSON.parse(glInstancesKey),
      }),
      invoke<GitHubRemote[]>("github_remotes", {
        path: repositoryPath,
        instances: JSON.parse(ghInstancesKey),
      }),
      invoke<ForgejoRemote[]>("forgejo_remotes", {
        path: repositoryPath,
        instances: JSON.parse(fjInstancesKey),
      }),
      invoke<BitbucketRemote[]>("bitbucket_remotes", { path: repositoryPath }),
    ]).then(([glRes, ghRes, fjRes, bbRes]) => {
      if (!active) return;
      if (glRes.status === "fulfilled") setIfJsonChanged(setGlRemotes, glRes.value);
      if (ghRes.status === "fulfilled") setIfJsonChanged(setGhRemotes, ghRes.value);
      if (fjRes.status === "fulfilled") setIfJsonChanged(setFjRemotes, fjRes.value);
      if (bbRes.status === "fulfilled") setIfJsonChanged(setBbRemotes, bbRes.value);
      if (
        glRes.status === "rejected" &&
        ghRes.status === "rejected" &&
        fjRes.status === "rejected" &&
        bbRes.status === "rejected"
      ) {
        setDiscoveryError(forgePullRequestError(ghRes.reason));
      } else {
        discoveredKeyRef.current = discoveryKey;
        setDiscoveryError((prev) => (prev ? null : prev));
        if (glRes.status === "rejected") setIfJsonChanged(setGlRemotes, []);
        if (ghRes.status === "rejected") setIfJsonChanged(setGhRemotes, []);
        if (fjRes.status === "rejected") setIfJsonChanged(setFjRemotes, []);
        if (bbRes.status === "rejected") setIfJsonChanged(setBbRemotes, []);
      }
    });
    return () => {
      active = false;
    };
  }, [repositoryPath, visible, glInstancesKey, ghInstancesKey, fjInstancesKey, discoveryKey]);

  const remotesLoaded =
    glRemotes !== null && ghRemotes !== null && fjRemotes !== null && bbRemotes !== null;

  const unifiedRemotes = useMemo<UnifiedRemote[]>(() => {
    const list: UnifiedRemote[] = [];
    for (const r of glRemotes ?? []) {
      const inst = savedGl?.bindings[r.name] ?? r.instance;
      if (inst)
        list.push({
          provider: "gitlab",
          name: r.name,
          host: r.host,
          project: r.project,
          instance: inst,
        });
    }
    for (const r of ghRemotes ?? []) {
      const inst = savedGh?.bindings[r.name] ?? r.instance;
      if (inst && !list.some((u) => u.name === r.name && u.provider === "github")) {
        list.push({
          provider: "github",
          name: r.name,
          host: r.host,
          project: r.project,
          instance: inst,
        });
      }
    }
    for (const r of fjRemotes ?? []) {
      const inst = savedFj?.bindings[r.name] ?? r.instance;
      if (inst && !list.some((u) => u.name === r.name && u.provider === "forgejo")) {
        list.push({
          provider: "forgejo",
          name: r.name,
          host: r.host,
          project: r.project,
          instance: inst,
        });
      }
    }
    if (bbUsername) {
      for (const r of bbRemotes ?? []) {
        list.push({
          provider: "bitbucket",
          name: r.name,
          host: "bitbucket.org",
          project: r.project,
          instance: bitbucketInstance,
        });
      }
    }
    return list;
  }, [glRemotes, ghRemotes, fjRemotes, bbRemotes, bbUsername, savedGl, savedGh, savedFj]);

  const activeRemote = useMemo<UnifiedRemote | undefined>(() => {
    if (pickedRemote) {
      const exact = unifiedRemotes.find(
        (u) => u.provider === pickedRemote.provider && u.name === pickedRemote.remote,
      );
      if (exact) return exact;
    }
    if (savedGl?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "gitlab" && u.name === savedGl.remote,
      );
      if (match) return match;
    }
    if (savedGh?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "github" && u.name === savedGh.remote,
      );
      if (match) return match;
    }
    if (savedFj?.remote) {
      const match = unifiedRemotes.find(
        (u) => u.provider === "forgejo" && u.name === savedFj.remote,
      );
      if (match) return match;
    }
    const candidates = usableRemotes(unifiedRemotes, !!bbUsername);
    return candidates.find((u) => u.name === "origin") ?? candidates[0];
  }, [unifiedRemotes, pickedRemote, savedGl, savedGh, savedFj, bbUsername]);

  const connectedUsername = useMemo(() => {
    // Without a name to match, every comment control stays hidden: Bitbucket is read-only here.
    if (!activeRemote || activeRemote.provider === "bitbucket") return null;
    if (activeRemote.provider === "gitlab") {
      return (
        glPreferences.connections.find((c) => c.instance === activeRemote.instance)?.username ??
        null
      );
    }
    if (activeRemote.provider === "github") {
      return (
        ghPreferences.connections.find((c) => c.instance === activeRemote.instance)?.username ??
        null
      );
    }
    return (
      fjPreferences.connections.find((c) => c.instance === activeRemote.instance)?.username ?? null
    );
  }, [
    activeRemote,
    glPreferences.connections,
    ghPreferences.connections,
    fjPreferences.connections,
  ]);

  function selectRemote(value: string) {
    const [provider, ...rest] = value.split(":");
    const name = rest.join(":");
    if (isProvider(provider)) {
      setPickedRemote({ provider, remote: name });
      saveSelection(repositoryPath, provider, name);
    }
  }
  return {
    activeRemote,
    connectedUsername,
    unifiedRemotes,
    remotesLoaded,
    discoveryError,
    selectRemote,
    glInstancesKey,
    ghInstancesKey,
    fjInstancesKey,
    bbUsername,
    bbAccount,
    bbRemotes,
  };
}
