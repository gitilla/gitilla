import { usePull } from "./usePull";
import { useI18n } from "./i18n";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { gitPreferences } from "./gitPreferences";
import "./RepositoryDialogs.css";
import "./PushButton.css";

type PushInfo = {
  branch: string;
  remotes: string[];
  defaultRemote: string | null;
  upstreamRemote: string | null;
  upstreamBranch: string | null;
};
const targetFor = (info: PushInfo, remote: string) =>
  info.upstreamRemote === remote ? (info.upstreamBranch ?? info.branch) : info.branch;
export function configuredDestination(info: PushInfo) {
  return info.defaultRemote &&
    info.defaultRemote === info.upstreamRemote &&
    info.upstreamBranch &&
    info.remotes.includes(info.defaultRemote)
    ? { remote: info.defaultRemote, branch: info.upstreamBranch }
    : null;
}

type RemoteCommit = { sha: string; shortSha: string; subject: string; author: string };
type Rejection = {
  expected: string | null;
  incoming: number;
  commits: RemoteCommit[];
  outgoing: number;
};
type Attempt = { source: PushInfo; remote: string; target: string; upstream: boolean };
type ForcePush = Attempt & { expected: string; lost: number; commits: RemoteCommit[] };
type RejectedPush = Attempt & Rejection & { expected: string; detail: string };
// Porcelain status flags are not translated, so a rejected update is recognisable in any locale.
const rejectedByRemoteWork = /\[rejected\] \((non-fast-forward|fetch first)\)/;
// Integrating follows the pull preference when it can join diverged histories, otherwise rebases.
function integrationMode(): "merge" | "rebase" {
  try {
    return localStorage.getItem("gitilla.pullMode") === "merge" ? "merge" : "rebase";
  } catch {
    return "rebase";
  }
}

function RemoteCommits({ commits, total }: { commits: RemoteCommit[]; total: number }) {
  const { t } = useI18n();
  return (
    <ul className="push-remote-commits">
      {commits.map((commit) => (
        <li key={commit.sha}>
          <code>{commit.shortSha}</code>
          <span title={commit.subject}>{commit.subject}</span>
          <small>{commit.author}</small>
        </li>
      ))}
      {total > commits.length && (
        <li className="push-remote-more">
          {t("push.rejected.more", { count: total - commits.length })}
        </li>
      )}
    </ul>
  );
}

function useModal(onCancel: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return {
    ref: dialog,
    onCancel: (event: SyntheticEvent) => {
      event.preventDefault();
      onCancel();
    },
    onKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
  };
}

function PushRejectedDialog({
  request,
  busy,
  onIntegrate,
  onForce,
  onClose,
}: {
  request: RejectedPush;
  busy: boolean;
  onIntegrate: () => void;
  onForce: () => void;
  onClose: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const modal = useModal(() => {
    if (!busy) onClose();
  });
  const destination = `${request.remote}/${request.target}`;
  const mode = integrationMode();
  return (
    <dialog {...modal} className="git-dialog push-rejected-dialog" aria-labelledby={titleId}>
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onIntegrate();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="arrow-down-to-line" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("push.rejected.title", { destination })}</h2>
            <p>
              {t("push.rejected.summary", {
                count: request.incoming,
                destination,
                branch: request.source.branch,
              })}
            </p>
          </div>
        </header>
        <fieldset disabled={busy}>
          <RemoteCommits commits={request.commits} total={request.incoming} />
          <p className="dialog-note">
            <Icon name="info" size={14} />
            {t(mode === "merge" ? "push.rejected.mergeNote" : "push.rejected.rebaseNote", {
              count: request.outgoing,
              branch: request.source.branch,
            })}
          </p>
          <details className="push-git-output">
            <summary>{t("push.rejected.gitOutput")}</summary>
            <pre>{message(request.detail)}</pre>
          </details>
          <footer>
            <button type="button" className="push-force-link" onClick={onForce}>
              {t("push.rejected.forceInstead")}
            </button>
            <span className="dialog-spacer" />
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button className="primary" data-autofocus>
              {busy
                ? t("common.pleaseWait")
                : t(
                    mode === "merge" ? "push.rejected.mergeAndPush" : "push.rejected.rebaseAndPush",
                  )}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function ForcePushDialog({
  request,
  busy,
  onConfirm,
  onClose,
}: {
  request: ForcePush;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const modal = useModal(() => {
    if (!busy) onClose();
  });
  const destination = `${request.remote}/${request.target}`;
  return (
    <dialog {...modal} className="git-dialog push-rejected-dialog" aria-labelledby={titleId}>
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onConfirm();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="arrow-up-from-line" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("push.force.title")}</h2>
            <p>{t("push.force.rejected", { destination })}</p>
          </div>
        </header>
        <fieldset disabled={busy}>
          <p className="dialog-note is-danger">
            <Icon name="info" size={14} />
            {request.lost > 0
              ? t("push.force.lost", {
                  count: request.lost,
                  destination,
                  branch: request.source.branch,
                })
              : t("push.force.replaces", { destination, branch: request.source.branch })}
          </p>
          {request.commits.length > 0 && (
            <RemoteCommits commits={request.commits} total={request.lost} />
          )}
          <p className="dialog-note">
            <Icon name="info" size={14} />
            {t("push.force.leaseNote", { destination })}
          </p>
          <footer>
            <span className="dialog-spacer" />
            <button type="button" data-autofocus onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button className="dialog-danger">
              {busy ? t("common.pleaseWait") : t("push.force.confirm")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function PushSetupDialog({
  id,
  onClose,
  children,
}: {
  id: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const modal = useModal(onClose);
  return (
    <dialog {...modal} id={id} className="git-dialog push-setup" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t("push.destination")}</h2>
      {children}
    </dialog>
  );
}

export default function PushButton({
  count,
  published,
  repositoryPath,
  refreshRevision,
  onRefresh,
  onConflicts,
  operation,
  busy,
  onBusyChange,
}: {
  count?: number;
  published?: number;
  repositoryPath: string;
  refreshRevision: number;
  onRefresh: () => void;
  onConflicts?: () => void;
  operation: { current: boolean };
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const { runPull, pullDialog } = usePull(repositoryPath);
  const pushId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [setupInfo, setSetupInfo] = useState<PushInfo | null>(null);
  const request = useRef(0);
  const [info, setInfo] = useState<PushInfo | null>(null);
  const [remote, setRemote] = useState("");
  const [targetBranch, setTargetBranch] = useState("");
  const [setUpstream, setSetUpstream] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [forcePush, setForcePush] = useState<ForcePush | null>(null);
  const [rejected, setRejected] = useState<RejectedPush | null>(null);
  const destination = info && configuredDestination(info);
  const destinationTitle = destination
    ? t("push.toRemoteBranch", { remote: destination.remote, branch: destination.branch })
    : t("push.chooseDestination");
  // Merging an already pushed branch inflates the count; say how many commits the remote already has.
  const pushTitle =
    count && published
      ? `${destinationTitle}\n${t("push.commitsToPush", { count })}, ${t("push.alreadyOnRemote", { count: published })}`
      : destinationTitle;

  useEffect(() => {
    if (operation.current) return;
    let active = true;
    setLoading(true);
    invoke<PushInfo>("repository_push_info", { path: repositoryPath })
      .then((result) => {
        if (active && !operation.current) setInfo(result);
      })
      .catch(() => {
        if (active && !operation.current) setInfo(null);
      })
      .finally(() => {
        if (active && !operation.current) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, refreshRevision]);
  useEffect(
    () => () => {
      ++request.current;
    },
    [],
  );
  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(""), 6000);
    return () => window.clearTimeout(timeout);
  }, [message]);

  function closeSetup() {
    setSetupInfo(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  useEffect(() => {
    if (message) {
      showToast({ text: message });
      setMessage("");
    }
  }, [message]);
  useEffect(() => {
    if (error) {
      showToast({ error: true, title: t("push.failed"), text: error });
      setError("");
    }
  }, [error, t]);
  async function send(source: PushInfo, selectedRemote: string, target: string, upstream: boolean) {
    setPending(true);
    setError("");
    setMessage("");
    try {
      await invoke<void>("repository_push", {
        path: repositoryPath,
        branch: source.branch,
        remote: selectedRemote,
        targetBranch: target,
        setUpstream: upstream,
        skipHooks: gitPreferences().skipHooks,
      });
      setMessage(t("push.completed", { branch: source.branch, remote: selectedRemote, target }));
      closeSetup();
    } catch (cause) {
      const text = String(cause);
      // The remote has work this branch lacks: show whose, fetched now, instead of git's hints.
      const rejection = rejectedByRemoteWork.test(text)
        ? await invoke<Rejection>("repository_push_rejection", {
            path: repositoryPath,
            remote: selectedRemote,
            targetBranch: target,
            refresh: true,
          }).catch(() => null)
        : null;
      if (rejection?.expected && rejection.incoming > 0)
        setRejected({
          source,
          remote: selectedRemote,
          target,
          upstream,
          ...rejection,
          expected: rejection.expected,
          detail: text,
        });
      else setError(text);
    } finally {
      setPending(false);
    }
  }

  async function integrateAndPush(request: RejectedPush) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    setPending(true);
    let integrated = false;
    try {
      const result = await runPull({
        branch: request.source.branch,
        remote: request.remote,
        targetBranch: request.target,
        mode: integrationMode(),
      });
      if (result) setRejected(null);
      if (result?.status === "conflicts") {
        showToast({
          error: true,
          title: t("pull.stoppedByConflicts"),
          text: result.message,
          action: onConflicts && { label: "pull.showConflictedFiles", run: onConflicts },
        });
        onConflicts?.();
      } else integrated = result?.status === "completed";
    } catch (cause) {
      setRejected(null);
      setError(String(cause));
    } finally {
      setPending(false);
    }
    try {
      if (integrated) await send(request.source, request.remote, request.target, request.upstream);
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }

  async function confirmForcePush(request: ForcePush) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    setPending(true);
    try {
      await invoke<void>("repository_force_push", {
        path: repositoryPath,
        branch: request.source.branch,
        remote: request.remote,
        targetBranch: request.target,
        setUpstream: request.upstream,
        expected: request.expected,
        confirmed: true,
        skipHooks: gitPreferences().skipHooks,
      });
      setMessage(
        t("push.force.completed", {
          branch: request.source.branch,
          remote: request.remote,
          target: request.target,
        }),
      );
      closeSetup();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setForcePush(null);
      setPending(false);
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }

  async function start(chooseDestination: boolean) {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    const id = ++request.current;
    setError("");
    setMessage("");
    setLoading(true);
    try {
      const result = await invoke<PushInfo>("repository_push_info", { path: repositoryPath });
      if (id !== request.current) return;
      setInfo(result);
      const current = configuredDestination(result);
      // If the branch or destination changed, make it visible before pushing.
      if (
        !chooseDestination &&
        current &&
        info?.branch === result.branch &&
        destination?.remote === current.remote &&
        destination.branch === current.branch
      ) {
        await send(result, current.remote, current.branch, false);
      } else {
        const selected = result.defaultRemote ?? "";
        setRemote(selected);
        setTargetBranch(targetFor(result, selected));
        setSetUpstream(!result.upstreamRemote);
        setSetupInfo(result);
      }
    } catch (cause) {
      if (id === request.current) setError(String(cause));
    } finally {
      operation.current = false;
      onBusyChange(false);
      if (id === request.current) {
        setLoading(false);
        onRefresh();
      }
    }
  }

  return (
    <div className={`push-control${info && !info.upstreamRemote ? " push-publish" : ""}`}>
      <button
        ref={trigger}
        type="button"
        className={`push-trigger${pending ? " push-pending" : ""}`}
        aria-label={
          count ? `${t("push.title")} · ${t("push.commitsToPush", { count })}` : t("push.title")
        }
        aria-busy={pending}
        title={pushTitle}
        disabled={loading || pending || busy}
        onClick={() => void start(false)}
      >
        <span className="sync-glyph">
          <Icon name={pending ? "refresh-cw" : "arrow-up-from-line"} />
          {!pending && !!count && <span className="sync-count">{count > 99 ? "99+" : count}</span>}
        </span>
        <span className="control-label">
          {pending ? "Push…" : info && !info.upstreamRemote ? t("push.publishBranch") : "Push"}
        </span>
      </button>
      <button
        type="button"
        className="icon-button push-options"
        aria-label={t("push.destination")}
        title={t("push.chooseRemoteAndBranch")}
        disabled={loading || pending || busy}
        aria-haspopup="dialog"
        aria-expanded={!!setupInfo}
        aria-controls={`${pushId}-setup`}
        onClick={() => void start(true)}
      >
        <Icon name="chevron-down" size={12} />
      </button>
      {pending && (
        <span className="sr-only" role="status">
          {t("push.pushing")}
        </span>
      )}
      {setupInfo && (
        <PushSetupDialog
          id={`${pushId}-setup`}
          onClose={() => {
            if (!operation.current) closeSetup();
          }}
        >
          <form
            aria-busy={pending}
            onSubmit={async (event) => {
              event.preventDefault();
              if (!remote || !targetBranch.trim() || loading || busy || operation.current) return;
              operation.current = true;
              onBusyChange(true);
              try {
                await send(setupInfo, remote, targetBranch.trim(), setUpstream);
              } finally {
                operation.current = false;
                onBusyChange(false);
                onRefresh();
              }
            }}
          >
            <p>
              {t("push.source")} <code>{setupInfo.branch}</code>
            </p>
            {!setupInfo.remotes.length ? (
              <p>{t("push.error.noRemotes")}</p>
            ) : (
              <fieldset disabled={pending || busy}>
                <label>
                  Remote
                  <select
                    data-autofocus
                    value={remote}
                    onChange={(event) => {
                      setRemote(event.target.value);
                      setTargetBranch(targetFor(setupInfo, event.target.value));
                    }}
                  >
                    {setupInfo.remotes.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("push.targetBranch")}
                  <input
                    value={targetBranch}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setTargetBranch(event.target.value)}
                  />
                </label>
                <label className="push-upstream">
                  <input
                    type="checkbox"
                    checked={setUpstream}
                    onChange={(event) => setSetUpstream(event.target.checked)}
                  />
                  {t("push.setUpstream")}
                </label>
              </fieldset>
            )}
            <footer>
              <button type="button" disabled={pending} onClick={closeSetup}>
                {t("common.cancel")}
              </button>
              <button
                className="primary"
                type="submit"
                disabled={pending || loading || busy || !remote || !targetBranch.trim()}
              >
                {pending ? t("push.pushing") : t("push.pushCommits")}
              </button>
            </footer>
          </form>
        </PushSetupDialog>
      )}
      {pullDialog}
      {rejected && (
        <PushRejectedDialog
          request={rejected}
          busy={pending}
          onClose={() => setRejected(null)}
          onIntegrate={() => void integrateAndPush(rejected)}
          onForce={() => {
            setRejected(null);
            setForcePush({
              source: rejected.source,
              remote: rejected.remote,
              target: rejected.target,
              upstream: rejected.upstream,
              expected: rejected.expected,
              lost: rejected.incoming,
              commits: rejected.commits,
            });
          }}
        />
      )}
      {forcePush && (
        <ForcePushDialog
          request={forcePush}
          busy={pending}
          onClose={() => setForcePush(null)}
          onConfirm={() => void confirmForcePush(forcePush)}
        />
      )}
    </div>
  );
}
