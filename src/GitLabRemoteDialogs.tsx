import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { gitLabError, selectGitLabRemote, type GitLabError, type GitLabRemote, type GitLabTarget } from "./gitlab";
import { gitHubError, githubPullRow, selectGitHubRemote, type GitHubPull, type GitHubRemote } from "./github";
import { useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import { invalidRemoteName, type RemoteInfo } from "./RemoteDialog";
import { gitPreferences } from "./gitPreferences";
import "./RepositoryDialogs.css";

type ProjectRemote = { id: number; path_with_namespace: string; http_url_to_repo: string; ssh_url_to_repo: string; web_url: string; namespace: { path: string } };
type MergeRequest = { iid: number; title: string; source_branch: string; target_branch: string; source_project_id: number | null; target_project_id: number | null; author: { name: string } | null; sha?: string; draft: boolean };

/** The GitLab project behind the repository's remotes, as the pipelines page picks it. */
function useGitLabTarget(repositoryPath: string) {
  const preferences = useGitLabPreferences();
  const saved = preferences.repositories[repositoryPath];
  const [remotes, setRemotes] = useState<GitLabRemote[] | null>(null);
  const [error, setError] = useState<GitLabError | null>(null);
  const instancesKey = JSON.stringify(preferences.connections.map((connection) => connection.instance));
  useEffect(() => {
    let current = true;
    invoke<GitLabRemote[]>("gitlab_remotes", { path: repositoryPath, instances: JSON.parse(instancesKey) })
      .then((value) => { if (current) setRemotes(value); })
      .catch((cause) => { if (current) setError(gitLabError(cause)); });
    return () => { current = false; };
  }, [repositoryPath, instancesKey]);
  const remote = selectGitLabRemote(remotes ?? [], saved?.remote, saved?.bindings ?? {});
  const instance = remote ? saved?.bindings[remote.name] ?? remote.instance : null;
  const connection = preferences.connections.find((item) => item.instance === instance) ?? null;
  const target: GitLabTarget | null = remote && instance && connection ? { path: repositoryPath, remote: remote.name, instance } : null;
  return { loading: remotes === null && !error, error, remote, connection, target, savedRemote: saved?.remote };
}

// The fork or source project is added with the same kind of URL as the remote it came from, so SSH users stay on SSH.
const urlLike = (project: ProjectRemote, example: string | undefined) => example && !/^https?:\/\//.test(example) ? project.ssh_url_to_repo : project.http_url_to_repo;
const sameRepository = (a: string, b: string) => a.replace(/\.git$/, "").replace(/\/$/, "") === b.replace(/\.git$/, "").replace(/\/$/, "");
function freeName(base: string, taken: string[]) {
  const clean = base.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[-.]+/, "") || "remote";
  if (!taken.includes(clean)) return clean;
  for (let index = 2; ; index++) if (!taken.includes(`${clean}-${index}`)) return `${clean}-${index}`;
}

function NotConnected({ loading, error, onSettings }: { loading: boolean; error: GitLabError | null; onSettings: () => void }) {
  const { t } = useI18n();
  if (loading) return <p className="dialog-note">{t("common.loading")}</p>;
  return <p className="dialog-note is-warning"><Icon name="info" size={14} /><span>{error ? t(`gitlab.error.${error.code}`) : t("gitlabRemotes.notConnected")} <button type="button" className="link-button" onClick={onSettings}>{t("gitlabRemotes.openSettings")}</button></span></p>;
}

function useModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  return dialog;
}

/** Forks the GitLab project into the user's namespace and adds the fork as a remote. */
export function ForkDialog({ repositoryPath, remotes, busy, operation, onBusyChange, onClose, onRefresh, onDone, onSettings }: {
  repositoryPath: string; remotes: RemoteInfo[]; busy: boolean; operation: { current: boolean };
  onBusyChange: (busy: boolean) => void; onClose: () => void; onRefresh: () => void; onDone: (text: string, error?: boolean) => void; onSettings: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useModal();
  const gitlab = useGitLabTarget(repositoryPath);
  const taken = remotes.map((remote) => remote.name);
  const [name, setName] = useState("");
  const suggested = gitlab.connection ? freeName(gitlab.connection.username, taken) : "fork";
  const remoteName = (name || suggested).trim();
  const [error, setError] = useState("");
  const problem = invalidRemoteName(remoteName) ? t("remote.error.invalidName") : taken.includes(remoteName) ? t("remote.error.nameTaken", { name: remoteName }) : "";
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!operation.current) onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
    <form aria-busy={busy} onSubmit={async (event) => {
      event.preventDefault(); if (operation.current || busy || problem || !gitlab.target) return;
      operation.current = true; onBusyChange(true); setError("");
      let added = false;
      try {
        const fork = await invoke<ProjectRemote>("gitlab_fork", { target: gitlab.target });
        const example = remotes.find((remote) => remote.name === gitlab.target!.remote)?.fetchUrl;
        await invoke("repository_add_remote", { path: repositoryPath, name: remoteName, fetchUrl: urlLike(fork, example), pushUrl: null });
        added = true;
        onClose();
        // GitLab copies a new fork in the background: until it is ready the fetch can fail, and the remote stays.
        try { await invoke("repository_fetch", { path: repositoryPath, remote: remoteName, prune: gitPreferences().autoPrune }); onDone(t("gitlabRemotes.forkAdded", { project: fork.path_with_namespace, remote: remoteName })); }
        catch { onDone(t("gitlabRemotes.forkAddedNotFetched", { project: fork.path_with_namespace, remote: remoteName })); }
      } catch (cause) {
        const gitLab = gitLabError(cause);
        if (!added) setError(gitLab.code !== "internal" ? t(`gitlab.error.${gitLab.code}`) + (gitLab.reason ? `\n${gitLab.reason}` : "") : message(String(cause)));
      } finally { operation.current = false; onBusyChange(false); onRefresh(); }
    }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="git-fork" size={14} /></span><div>
        <h2 id={titleId}>{t("gitlabRemotes.forkTitle")}</h2>
        {gitlab.remote && <p><code>{gitlab.remote.project}</code></p>}
      </div></header>
      <fieldset disabled={busy || !gitlab.target}>
        {gitlab.target ? <p className="dialog-note"><Icon name="info" size={14} />{t("gitlabRemotes.forkDescription", { user: gitlab.connection?.username ?? "" })}</p> : <NotConnected loading={gitlab.loading} error={gitlab.error} onSettings={() => { onClose(); onSettings(); }} />}
        <label className="dialog-field">{t("remote.name")}<input value={name} placeholder={suggested} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!problem} /></label>
        {(problem || error) && <p className="error" role="alert">{problem || error}</p>}
        <footer><span className="dialog-spacer" /><button type="button" onClick={onClose}>{t("common.cancel")}</button><button className="primary" disabled={!!problem || !gitlab.target}>{busy ? t("common.pleaseWait") : t("gitlabRemotes.forkAndAdd")}</button></footer>
      </fieldset>
    </form>
  </dialog>;
}

function usePullTarget(repositoryPath: string) {
  const gitlab = useGitLabTarget(repositoryPath);
  const preferences = useGitHubPreferences();
  const saved = preferences.repositories[repositoryPath];
  const instances = JSON.stringify(preferences.connections.map((item) => item.instance));
  const [remotes, setRemotes] = useState<GitHubRemote[] | null>(null);
  useEffect(() => {
    let current = true;
    invoke<GitHubRemote[]>("github_remotes", { path: repositoryPath, instances: JSON.parse(instances) })
      .then((items) => { if (current) setRemotes(items); })
      .catch(() => { if (current) setRemotes([]); });
    return () => { current = false; };
  }, [repositoryPath, instances]);
  const remote = selectGitHubRemote(remotes ?? [], saved?.remote, saved?.bindings ?? {});
  const instance = remote && (saved?.bindings[remote.name] ?? remote.instance);
  const loading = remotes === null || gitlab.loading;
  // Match the pipelines page: prefer the saved remote, then origin.
  if (remote && instance && (remote.name === saved?.remote || !gitlab.remote ||
    (gitlab.remote.name !== gitlab.savedRemote && remote.name === "origin"))) {
    return { loading, github: true, remote, target: { path: repositoryPath, remote: remote.name, instance }, error: null };
  }
  return { ...gitlab, loading, github: false };
}

export function MergeRequestsDialog({ repositoryPath, remotes, busy, operation, onBusyChange, onClose, onRefresh, onDone, onSettings }: {
  repositoryPath: string; remotes: RemoteInfo[]; busy: boolean; operation: { current: boolean };
  onBusyChange: (busy: boolean) => void; onClose: () => void; onRefresh: () => void; onDone: (text: string, error?: boolean) => void; onSettings: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useModal();
  const provider = usePullTarget(repositoryPath);
  const { github } = provider;
  const [requests, setRequests] = useState<MergeRequest[] | null>(null);
  const [error, setError] = useState("");
  const targetKey = !provider.loading && provider.target ? JSON.stringify(provider.target) : "";
  useEffect(() => {
    if (!targetKey) return;
    let current = true;
    setRequests(null);
    setError("");
    const args = { target: JSON.parse(targetKey) };
    const load = github
      ? invoke<GitHubPull[]>("github_pull_requests", args).then((items) => items.map(githubPullRow))
      : invoke<MergeRequest[]>("gitlab_merge_requests", args);
    load
      .then((value) => { if (current) setRequests(value); })
      .catch((cause) => {
        if (!current) return;
        setError(github ? t(`github.error.${gitHubError(cause).code}`) : t(`gitlab.error.${gitLabError(cause).code}`));
        setRequests([]);
      });
    return () => { current = false; };
  }, [targetKey, github]);
  async function checkout(request: MergeRequest) {
    if (operation.current || busy || !provider.target) return;
    operation.current = true; onBusyChange(true); setError("");
    try {
      let remote = provider.target.remote;
      if (github) {
        const branch = await invoke<string>("github_checkout_pull", { path: repositoryPath, remote, number: request.iid, sha: request.sha });
        onClose();
        onDone(t("github.pullCheckedOut", { iid: request.iid, branch }));
        return;
      }
      if (request.source_project_id !== null && request.source_project_id !== request.target_project_id) {
        const source = await invoke<ProjectRemote>("gitlab_project_remote", { target: provider.target, projectId: request.source_project_id });
        const existing = remotes.find((item) => [source.http_url_to_repo, source.ssh_url_to_repo].some((url) => sameRepository(item.fetchUrl, url)));
        if (existing) remote = existing.name;
        else {
          remote = freeName(source.namespace.path, remotes.map((item) => item.name));
          const example = remotes.find((item) => item.name === provider.target!.remote)?.fetchUrl;
          await invoke("repository_add_remote", { path: repositoryPath, name: remote, fetchUrl: urlLike(source, example), pushUrl: null });
        }
      }
      await invoke("repository_fetch", { path: repositoryPath, remote, prune: false });
      const result = await invoke<{ branch: string | null }>("repository_branch", { path: repositoryPath, action: "checkout", kind: "remote", name: `${remote}/${request.source_branch}`, newName: "" });
      onClose();
      onDone(t("gitlabRemotes.checkedOut", { iid: request.iid, branch: result.branch ?? request.source_branch }));
    } catch (cause) {
      const gitLab = gitLabError(cause);
      setError(gitLab.code !== "internal" ? t(`gitlab.error.${gitLab.code}`) : message(String(cause)));
    } finally { operation.current = false; onBusyChange(false); onRefresh(); }
  }
  return <dialog ref={dialog} className="git-dialog merge-requests-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!operation.current) onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
    <header className="dialog-header"><span className="dialog-glyph"><Icon name="git-pull-request" size={14} /></span><div>
      <h2 id={titleId}>{t(github ? "github.pullTitle" : "gitlabRemotes.mergeRequestsTitle")}</h2>
      {provider.remote ? <p><code>{provider.remote.project}</code></p> : null}
    </div></header>
    <fieldset disabled={busy}>
      {provider.loading ? <p className="dialog-note">{t("common.loading")}</p> : !provider.target ? <NotConnected loading={provider.loading} error={provider.error} onSettings={() => { onClose(); onSettings(); }} />
        : requests === null ? <p className="dialog-note">{t("common.loading")}</p>
        : !requests.length && !error ? <p className="dialog-note">{t(github ? "github.noPulls" : "gitlabRemotes.noMergeRequests")}</p>
        : <ul className="merge-request-list">{requests.map((request) => <li key={request.iid}>
          <div className="merge-request-text"><strong>{request.draft && <span className="merge-request-draft">{t("gitlabRemotes.draft")}</span>}{github ? "#" : "!"}{request.iid} {request.title}</strong><small>{request.author ? `${request.author.name} · ` : ""}<code>{request.source_branch}</code> → <code>{request.target_branch}</code>{request.source_project_id !== request.target_project_id ? ` · ${t("gitlabRemotes.fromFork")}` : ""}</small></div>
          <button type="button" onClick={() => void checkout(request)}>{t("gitlabRemotes.checkout")}</button>
        </li>)}</ul>}
      {error && <p className="error" role="alert">{error}</p>}
      <footer><span className="dialog-spacer" /><button type="button" onClick={onClose}>{t("common.close")}</button></footer>
    </fieldset>
  </dialog>;
}
