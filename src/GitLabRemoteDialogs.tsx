import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import {
  gitLabError,
  safeGitLabUrl,
  selectGitLabRemote,
  type GitLabError,
  type GitLabRemote,
  type GitLabTarget,
} from "./gitlab";
import {
  canListGitHubPulls,
  gitHubError,
  githubPullRow,
  safeGitHubUrl,
  selectGitHubRemote,
  type GitHubPull,
  type GitHubRemote,
} from "./github";
import {
  forgejoError,
  forgejoPullRow,
  safeForgejoUrl,
  selectForgejoRemote,
  type ForgejoPull,
  type ForgejoRemote,
} from "./forgejo";
import { useGitHubPreferences } from "./githubPreferences";
import { useGitLabPreferences } from "./gitlabPreferences";
import { useForgejoPreferences } from "./forgejoPreferences";
import { invalidRemoteName, type RemoteInfo } from "./RemoteDialog";
import { gitPreferences } from "./gitPreferences";
import "./RepositoryDialogs.css";

type ProjectRemote = {
  id: number;
  path_with_namespace: string;
  http_url_to_repo: string;
  ssh_url_to_repo: string;
  web_url: string;
  namespace: { path: string };
};
type MergeRequest = {
  iid: number;
  title: string;
  source_branch: string;
  target_branch: string;
  source_project_id: number | null;
  target_project_id: number | null;
  author: { name: string } | null;
  sha?: string;
  web_url?: string;
  html_url?: string;
  draft: boolean;
};

/** The GitLab project behind the repository's remotes, as the pipelines page picks it. */
function useGitLabTarget(repositoryPath: string) {
  const preferences = useGitLabPreferences();
  const saved = preferences.repositories[repositoryPath];
  const [remotes, setRemotes] = useState<GitLabRemote[] | null>(null);
  const [error, setError] = useState<GitLabError | null>(null);
  const instancesKey = JSON.stringify(
    preferences.connections.map((connection) => connection.instance),
  );
  useEffect(() => {
    let current = true;
    invoke<GitLabRemote[]>("gitlab_remotes", {
      path: repositoryPath,
      instances: JSON.parse(instancesKey),
    })
      .then((value) => {
        if (current) setRemotes(value);
      })
      .catch((cause) => {
        if (current) setError(gitLabError(cause));
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, instancesKey]);
  const remote = selectGitLabRemote(remotes ?? [], saved?.remote, saved?.bindings ?? {});
  const instance = remote ? (saved?.bindings[remote.name] ?? remote.instance) : null;
  const connection = preferences.connections.find((item) => item.instance === instance) ?? null;
  const target: GitLabTarget | null =
    remote && instance && connection
      ? { path: repositoryPath, remote: remote.name, instance }
      : null;
  return {
    loading: remotes === null && !error,
    error,
    remote,
    connection,
    target,
    savedRemote: saved?.remote,
  };
}

// The fork or source project is added with the same kind of URL as the remote it came from, so SSH users stay on SSH.
const urlLike = (project: ProjectRemote, example: string | undefined) =>
  example && !/^https?:\/\//.test(example) ? project.ssh_url_to_repo : project.http_url_to_repo;
const sameRepository = (a: string, b: string) =>
  a.replace(/\.git$/, "").replace(/\/$/, "") === b.replace(/\.git$/, "").replace(/\/$/, "");
function freeName(base: string, taken: string[]) {
  const clean = base.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[-.]+/, "") || "remote";
  if (!taken.includes(clean)) return clean;
  for (let index = 2; ; index++)
    if (!taken.includes(`${clean}-${index}`)) return `${clean}-${index}`;
}

function NotConnected({
  loading,
  error,
  onSettings,
}: {
  loading: boolean;
  error: GitLabError | null;
  onSettings: () => void;
}) {
  const { t } = useI18n();
  if (loading) return <p className="dialog-note">{t("common.loading")}</p>;
  return (
    <p className="dialog-note is-warning">
      <Icon name="info" size={14} />
      <span>
        {error ? t(`gitlab.error.${error.code}`) : t("gitlabRemotes.notConnected")}{" "}
        <button type="button" className="link-button" onClick={onSettings}>
          {t("gitlabRemotes.openSettings")}
        </button>
      </span>
    </p>
  );
}

function useModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return dialog;
}

/** Forks the GitLab project into the user's namespace and adds the fork as a remote. */
export function ForkDialog({
  repositoryPath,
  remotes,
  busy,
  operation,
  onBusyChange,
  onClose,
  onRefresh,
  onDone,
  onSettings,
}: {
  repositoryPath: string;
  remotes: RemoteInfo[];
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
  onDone: (text: string, error?: boolean) => void;
  onSettings: () => void;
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
  const problem = invalidRemoteName(remoteName)
    ? t("remote.error.invalidName")
    : taken.includes(remoteName)
      ? t("remote.error.nameTaken", { name: remoteName })
      : "";
  return (
    <dialog
      ref={dialog}
      className="git-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!operation.current) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault();
          if (operation.current || busy || problem || !gitlab.target) return;
          operation.current = true;
          onBusyChange(true);
          setError("");
          let added = false;
          try {
            const fork = await invoke<ProjectRemote>("gitlab_fork", { target: gitlab.target });
            const example = remotes.find(
              (remote) => remote.name === gitlab.target!.remote,
            )?.fetchUrl;
            await invoke("repository_add_remote", {
              path: repositoryPath,
              name: remoteName,
              fetchUrl: urlLike(fork, example),
              pushUrl: null,
            });
            added = true;
            onClose();
            // GitLab copies a new fork in the background: until it is ready the fetch can fail, and the remote stays.
            try {
              await invoke("repository_fetch", {
                path: repositoryPath,
                remote: remoteName,
                prune: gitPreferences().autoPrune,
              });
              onDone(
                t("gitlabRemotes.forkAdded", {
                  project: fork.path_with_namespace,
                  remote: remoteName,
                }),
              );
            } catch {
              onDone(
                t("gitlabRemotes.forkAddedNotFetched", {
                  project: fork.path_with_namespace,
                  remote: remoteName,
                }),
              );
            }
          } catch (cause) {
            const gitLab = gitLabError(cause);
            if (!added)
              setError(
                gitLab.code !== "internal"
                  ? t(`gitlab.error.${gitLab.code}`) + (gitLab.reason ? `\n${gitLab.reason}` : "")
                  : message(String(cause)),
              );
          } finally {
            operation.current = false;
            onBusyChange(false);
            onRefresh();
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="git-fork" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("gitlabRemotes.forkTitle")}</h2>
            {gitlab.remote && (
              <p>
                <code>{gitlab.remote.project}</code>
              </p>
            )}
          </div>
        </header>
        <fieldset disabled={busy || !gitlab.target}>
          {gitlab.target ? (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              {t("gitlabRemotes.forkDescription", { user: gitlab.connection?.username ?? "" })}
            </p>
          ) : (
            <NotConnected
              loading={gitlab.loading}
              error={gitlab.error}
              onSettings={() => {
                onClose();
                onSettings();
              }}
            />
          )}
          <label className="dialog-field">
            {t("remote.name")}
            <input
              value={name}
              placeholder={suggested}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!problem}
            />
          </label>
          {(problem || error) && (
            <p className="error" role="alert">
              {problem || error}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button className="primary" disabled={!!problem || !gitlab.target}>
              {busy ? t("common.pleaseWait") : t("gitlabRemotes.forkAndAdd")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function usePullTarget(repositoryPath: string) {
  const gitlab = useGitLabTarget(repositoryPath);
  const ghPreferences = useGitHubPreferences();
  const fjPreferences = useForgejoPreferences();
  const savedGh = ghPreferences.repositories[repositoryPath];
  const savedFj = fjPreferences.repositories[repositoryPath];
  const ghInstances = JSON.stringify(ghPreferences.connections.map((item) => item.instance));
  const fjInstances = JSON.stringify(fjPreferences.connections.map((item) => item.instance));
  const [ghRemotes, setGhRemotes] = useState<GitHubRemote[] | null>(null);
  const [fjRemotes, setFjRemotes] = useState<ForgejoRemote[] | null>(null);
  useEffect(() => {
    let current = true;
    invoke<GitHubRemote[]>("github_remotes", {
      path: repositoryPath,
      instances: JSON.parse(ghInstances),
    })
      .then((items) => {
        if (current) setGhRemotes(items);
      })
      .catch(() => {
        if (current) setGhRemotes([]);
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, ghInstances]);
  useEffect(() => {
    let current = true;
    invoke<ForgejoRemote[]>("forgejo_remotes", {
      path: repositoryPath,
      instances: JSON.parse(fjInstances),
    })
      .then((items) => {
        if (current) setFjRemotes(items);
      })
      .catch(() => {
        if (current) setFjRemotes([]);
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, fjInstances]);

  const ghRemote = selectGitHubRemote(ghRemotes ?? [], savedGh?.remote, savedGh?.bindings ?? {});
  const ghInstance = ghRemote && (savedGh?.bindings[ghRemote.name] ?? ghRemote.instance);
  const ghConnected = Boolean(
    ghInstance && ghPreferences.connections.some((c) => c.instance === ghInstance),
  );

  const fjRemote = selectForgejoRemote(fjRemotes ?? [], savedFj?.remote, savedFj?.bindings ?? {});
  const fjInstance = fjRemote && (savedFj?.bindings[fjRemote.name] ?? fjRemote.instance);
  const fjConnected = Boolean(
    fjInstance && fjPreferences.connections.some((c) => c.instance === fjInstance),
  );

  const loading = ghRemotes === null || fjRemotes === null || gitlab.loading;

  if (
    fjRemote &&
    fjInstance &&
    fjConnected &&
    (fjRemote.name === savedFj?.remote ||
      (!gitlab.target && !ghConnected) ||
      (gitlab.remote?.name !== gitlab.savedRemote &&
        ghRemote?.name !== savedGh?.remote &&
        fjRemote.name === "origin"))
  ) {
    return {
      loading,
      kind: "forgejo" as const,
      remote: fjRemote,
      target: { path: repositoryPath, remote: fjRemote.name, instance: fjInstance },
      error: null,
    };
  }
  if (
    ghRemote &&
    ghInstance &&
    canListGitHubPulls(ghInstance, ghConnected, !!gitlab.target) &&
    (ghRemote.name === savedGh?.remote ||
      !gitlab.target ||
      (gitlab.remote?.name !== gitlab.savedRemote && ghRemote.name === "origin"))
  ) {
    return {
      loading,
      kind: "github" as const,
      remote: ghRemote,
      target: { path: repositoryPath, remote: ghRemote.name, instance: ghInstance },
      error: null,
    };
  }
  return { ...gitlab, loading, kind: "gitlab" as const };
}

export function MergeRequestsDialog({
  repositoryPath,
  remotes,
  busy,
  operation,
  onBusyChange,
  onClose,
  onRefresh,
  onDone,
  onSettings,
}: {
  repositoryPath: string;
  remotes: RemoteInfo[];
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
  onDone: (text: string, error?: boolean) => void;
  onSettings: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useModal();
  const provider = usePullTarget(repositoryPath);
  const { kind } = provider;
  const isPullRequest = kind === "github" || kind === "forgejo";
  const [requests, setRequests] = useState<MergeRequest[] | null>(null);
  const [error, setError] = useState("");
  const targetKey = !provider.loading && provider.target ? JSON.stringify(provider.target) : "";
  useEffect(() => {
    if (!targetKey) return;
    let current = true;
    setRequests(null);
    setError("");
    const args = { target: JSON.parse(targetKey) };
    const load =
      kind === "github"
        ? invoke<GitHubPull[]>("github_pull_requests", args).then((items) =>
            items.map(githubPullRow),
          )
        : kind === "forgejo"
          ? invoke<ForgejoPull[]>("forgejo_pull_requests", args).then((items) =>
              items.map(forgejoPullRow),
            )
          : invoke<MergeRequest[]>("gitlab_merge_requests", args);
    load
      .then((value) => {
        if (current) setRequests(value);
      })
      .catch((cause) => {
        if (!current) return;
        setError(
          kind === "github"
            ? t(`github.error.${gitHubError(cause).code}`)
            : kind === "forgejo"
              ? t(`forgejo.error.${forgejoError(cause).code}`)
              : t(`gitlab.error.${gitLabError(cause).code}`),
        );
        setRequests([]);
      });
    return () => {
      current = false;
    };
  }, [targetKey, kind]);
  function safeUrlFor(request: MergeRequest): string | null {
    const raw = request.html_url ?? request.web_url;
    const instance = provider.target?.instance;
    if (!raw || !instance) return null;
    if (kind === "forgejo") return safeForgejoUrl(raw, instance);
    if (kind === "github") return safeGitHubUrl(raw, instance);
    return safeGitLabUrl(raw, instance);
  }
  async function checkout(request: MergeRequest) {
    if (operation.current || busy || !provider.target) return;
    operation.current = true;
    onBusyChange(true);
    setError("");
    try {
      let remote = provider.target.remote;
      if (kind === "github" || kind === "forgejo") {
        const command = kind === "forgejo" ? "forgejo_checkout_pull" : "github_checkout_pull";
        const branch = await invoke<string>(command, {
          path: repositoryPath,
          remote,
          number: request.iid,
          sha: request.sha,
        });
        onClose();
        onDone(t("github.pullCheckedOut", { iid: request.iid, branch }));
        return;
      }
      if (
        request.source_project_id !== null &&
        request.source_project_id !== request.target_project_id
      ) {
        const source = await invoke<ProjectRemote>("gitlab_project_remote", {
          target: provider.target,
          projectId: request.source_project_id,
        });
        const existing = remotes.find((item) =>
          [source.http_url_to_repo, source.ssh_url_to_repo].some((url) =>
            sameRepository(item.fetchUrl, url),
          ),
        );
        if (existing) remote = existing.name;
        else {
          remote = freeName(
            source.namespace.path,
            remotes.map((item) => item.name),
          );
          const example = remotes.find((item) => item.name === provider.target!.remote)?.fetchUrl;
          await invoke("repository_add_remote", {
            path: repositoryPath,
            name: remote,
            fetchUrl: urlLike(source, example),
            pushUrl: null,
          });
        }
      }
      await invoke("repository_fetch", { path: repositoryPath, remote, prune: false });
      const result = await invoke<{ branch: string | null }>("repository_branch", {
        path: repositoryPath,
        action: "checkout",
        kind: "remote",
        name: `${remote}/${request.source_branch}`,
        newName: "",
      });
      onClose();
      onDone(
        t("gitlabRemotes.checkedOut", {
          iid: request.iid,
          branch: result.branch ?? request.source_branch,
        }),
      );
    } catch (cause) {
      const gitLab = gitLabError(cause);
      setError(
        gitLab.code !== "internal" ? t(`gitlab.error.${gitLab.code}`) : message(String(cause)),
      );
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }
  return (
    <dialog
      ref={dialog}
      className="git-dialog merge-requests-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!operation.current) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="dialog-header">
        <span className="dialog-glyph">
          <Icon name="git-pull-request" size={14} />
        </span>
        <div>
          <h2 id={titleId}>
            {t(
              provider.loading || isPullRequest
                ? "github.pullTitle"
                : "gitlabRemotes.mergeRequestsTitle",
            )}
          </h2>
          {provider.remote ? (
            <p>
              <code>{provider.remote.project}</code>
            </p>
          ) : null}
        </div>
      </header>
      <fieldset disabled={busy}>
        {provider.loading ? (
          <p className="dialog-note">{t("common.loading")}</p>
        ) : !provider.target ? (
          <NotConnected
            loading={provider.loading}
            error={provider.error}
            onSettings={() => {
              onClose();
              onSettings();
            }}
          />
        ) : requests === null ? (
          <p className="dialog-note">{t("common.loading")}</p>
        ) : !requests.length && !error ? (
          <p className="dialog-note">
            {t(isPullRequest ? "github.noPulls" : "gitlabRemotes.noMergeRequests")}
          </p>
        ) : (
          <ul className="merge-request-list">
            {requests.map((request) => {
              const url = safeUrlFor(request);
              return (
                <li key={request.iid}>
                  <div className="merge-request-text">
                    <strong>
                      {request.draft && (
                        <span className="merge-request-draft">{t("gitlabRemotes.draft")}</span>
                      )}
                      {isPullRequest ? "#" : "!"}
                      {request.iid} {request.title}
                    </strong>
                    <small>
                      {request.author ? `${request.author.name} · ` : ""}
                      <code>{request.source_branch}</code> → <code>{request.target_branch}</code>
                      {request.source_project_id !== request.target_project_id
                        ? ` · ${t("gitlabRemotes.fromFork")}`
                        : ""}
                    </small>
                  </div>
                  <div className="merge-request-actions">
                    {url && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t("forgejo.openPullInBrowser")}
                        title={t("forgejo.openPullInBrowser")}
                        onClick={() => {
                          void openUrl(url).catch(() => setError(t("pipelines.error.openFailed")));
                        }}
                      >
                        <Icon name="square-arrow-out-up-right" size={13} />
                      </button>
                    )}
                    <button type="button" onClick={() => void checkout(request)}>
                      {t("gitlabRemotes.checkout")}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <span className="dialog-spacer" />
          <button type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </footer>
      </fieldset>
    </dialog>
  );
}
