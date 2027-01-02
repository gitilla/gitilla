import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { requestUndo } from "./UndoControls";
import { invoke } from "@tauri-apps/api/core";
import {
  BisectBar,
  BisectDialog,
  type BisectSession,
  type BisectView,
  type BisectSubmit,
} from "./BisectControls";
import type { Commit, History } from "./HistoryGraph";
import { fuzzyMatch } from "./fuzzy";
import { branchColorIndex, remoteBranchName } from "./graph";
import { nextItemIndex } from "./keyboard";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import { showToast } from "./Toasts";
import ConfirmDialog from "./ConfirmDialog";
import "./RepositoryDialogs.css";

export type CommitOperationKind = "cherry-pick" | "revert" | "rebase" | "merge";
export type CommitOperationState = {
  kind: CommitOperationKind | "bisect" | null;
  active: boolean;
  conflicts: number;
  detail: string;
  source?: string | null;
  target?: string | null;
  recoveryIds?: string[];
  bisect?: BisectSession | null;
};

export type MergeSource = { ref: string; name: string; remote: boolean };
/** What the interactive rebase does with each commit. */
export type RebaseAction = "pick" | "squash" | "drop";
const rebaseActions: RebaseAction[] = ["pick", "squash", "drop"];
type Request = {
  kind: CommitOperationKind;
  commits: Commit[];
  head: string;
  branch: string;
  onto?: string;
  interactive?: boolean;
  sources?: MergeSource[];
  actions?: Record<string, RebaseAction>;
  /** Rebase only: commits already on a remote, where they are, local changes, and whether it was opened to drop commits. */
  published?: Record<string, boolean>;
  publishedOn?: string | null;
  dirty?: boolean;
  dropping?: boolean;
};

/** With local changes the dialog says so up front and offers Stash and merge, instead of failing after Merge. */
export function MergeDialog({
  request,
  busy,
  error,
  onClose,
  onSubmit,
  onStashAndSubmit,
  onShowChanges,
}: {
  request: Request;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (source: string) => void;
  onStashAndSubmit: (source: string) => void;
  onShowChanges: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState(request.onto ?? request.sources?.[0]?.ref ?? "");
  const [filter, setFilter] = useState("");
  const listId = useId();
  useEffect(() => {
    const element = dialog.current!,
      previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLElement>("input")?.focus();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);
  const sources = (request.sources ?? []).flatMap((item) => {
    const match = fuzzyMatch(item.name, filter);
    return match ? [{ ...item, match }] : [];
  });
  const selectedIndex = sources.findIndex((item) => item.ref === source);
  return (
    <dialog
      ref={dialog}
      className="git-dialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && source) (request.dirty ? onStashAndSubmit : onSubmit)(source);
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="git-merge" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("merge.title")}</h2>
            <p>
              {t("branch.youAreOn")}{" "}
              <code
                style={
                  { "--lane": `var(--lane-${branchColorIndex(request.branch)})` } as CSSProperties
                }
              >
                {request.branch}
              </code>
            </p>
          </div>
        </header>
        <fieldset disabled={busy}>
          <div className="ref-picker">
            <label className="ref-filter">
              <Icon name="search" size={14} />
              <input
                role="combobox"
                aria-label={t("merge.branchToMerge")}
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={
                  selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined
                }
                placeholder={t("branch.searchPlaceholder")}
                value={filter}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setFilter(event.target.value);
                  const first = (request.sources ?? []).find((item) =>
                    fuzzyMatch(item.name, event.target.value),
                  );
                  setSource(first?.ref ?? "");
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                  event.preventDefault();
                  const next = nextItemIndex(
                    selectedIndex,
                    sources.length,
                    event.key === "ArrowUp",
                  );
                  if (sources[next]) {
                    setSource(sources[next].ref);
                    document
                      .getElementById(`${listId}-${next}`)
                      ?.scrollIntoView({ block: "nearest" });
                  }
                }}
              />
            </label>
            <div
              className="ref-list"
              id={listId}
              role="listbox"
              aria-label={t("merge.branchToMerge")}
            >
              {[false, true].map(
                (remote) =>
                  sources.some((item) => item.remote === remote) && (
                    <div
                      role="group"
                      aria-label={t(remote ? "branch.remote" : "branch.local")}
                      key={String(remote)}
                    >
                      <div className="ref-group" aria-hidden="true">
                        {t(remote ? "branch.remote" : "branch.local")}
                      </div>
                      {sources.map(
                        (item, index) =>
                          item.remote === remote && (
                            <div
                              id={`${listId}-${index}`}
                              key={item.ref}
                              className="ref-option"
                              role="option"
                              aria-selected={source === item.ref}
                              onClick={() => {
                                if (!busy) setSource(item.ref);
                              }}
                              onDoubleClick={() => {
                                if (!busy) onSubmit(item.ref);
                              }}
                            >
                              <span
                                className="ref-dot"
                                style={
                                  {
                                    "--lane": `var(--lane-${branchColorIndex(item.remote ? remoteBranchName(item.name) : item.name)})`,
                                  } as CSSProperties
                                }
                              />
                              <span className="ref-name">
                                {[...item.name].map((char, position) =>
                                  item.match.marks.includes(position) ? (
                                    <mark key={position}>{char}</mark>
                                  ) : (
                                    char
                                  ),
                                )}
                              </span>
                            </div>
                          ),
                      )}
                    </div>
                  ),
              )}
              {!sources.length && (
                <p className="ref-empty">{t("common.noResultsFor", { query: filter })}</p>
              )}
            </div>
          </div>
        </fieldset>
        {request.dirty ? (
          <>
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("merge.dirtyWorkingTreeDescription")}
            </p>
            <p className="hint">{t("merge.stashAndMergeDescription")}</p>
          </>
        ) : (
          <p className="hint">{t("merge.fastForwardDescription")}</p>
        )}
        {error && (
          <p className="error" role="alert">
            {message(error)}
          </p>
        )}
        <fieldset disabled={busy}>
          <footer>
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            {request.dirty && (
              <button type="button" onClick={onShowChanges}>
                {t("operation.showChanges")}
              </button>
            )}
            <button className="primary" disabled={!source}>
              {busy
                ? t("common.pleaseWait")
                : t(request.dirty ? "merge.stashAndMerge" : "merge.title")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

const dirtyMergeError = "Salva o metti in stash le modifiche locali prima del merge.";
type MergeMode = "start" | "fast-forward" | "no-ff";
type BlockedMerge = { request: Request; mode: MergeMode };
const shortRef = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, "");

/** Local changes stop a merge before it starts: say so plainly and offer the way out. */
export function MergeBlockedDialog({
  blocked,
  busy,
  error,
  onClose,
  onShowChanges,
  onStashAndMerge,
}: {
  blocked: BlockedMerge;
  busy: boolean;
  error: string;
  onClose: () => void;
  onShowChanges: () => void;
  onStashAndMerge: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!,
      previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLElement>("button.primary")?.focus();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);
  const source = shortRef(blocked.request.onto ?? "");
  return (
    <dialog
      ref={dialog}
      className="git-dialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          onStashAndMerge();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="git-merge" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("merge.notStarted")}</h2>
            <p>
              <code
                style={{ "--lane": `var(--lane-${branchColorIndex(source)})` } as CSSProperties}
              >
                {source}
              </code>{" "}
              {t("merge.intoLower")}{" "}
              <code
                style={
                  {
                    "--lane": `var(--lane-${branchColorIndex(blocked.request.branch)})`,
                  } as CSSProperties
                }
              >
                {blocked.request.branch}
              </code>
            </p>
          </div>
        </header>
        <p className="dialog-note is-warning">
          <Icon name="info" size={14} />
          {t("merge.dirtyWorkingTreeDescription")}
        </p>
        <p className="hint">{t("merge.stashAndMergeDescription")}</p>
        {error && (
          <p className="error" role="alert">
            {message(error)}
          </p>
        )}
        <fieldset disabled={busy}>
          <footer>
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button type="button" onClick={onShowChanges}>
              {t("operation.showChanges")}
            </button>
            <button className="primary">
              {busy ? t("common.pleaseWait") : t("merge.stashAndMerge")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

export function CommitOperationDialog({
  request,
  busy,
  error,
  onClose,
  onSubmit,
  onStashAndSubmit,
}: {
  request: Request;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (mainline: number | null, commits: Commit[], actions: RebaseAction[] | null) => void;
  onStashAndSubmit: (commits: Commit[], actions: RebaseAction[] | null) => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const reverting = request.kind === "revert";
  const rebasing = request.kind === "rebase";
  const [commits, setCommits] = useState(request.commits);
  const [actions, setActions] = useState<Record<string, RebaseAction>>(request.actions ?? {});
  useEffect(() => {
    setCommits(request.commits);
    setActions(request.actions ?? {});
  }, [request]);
  const actionOf = (id: string) => actions[id] ?? "pick";
  const interactive = rebasing && !!request.interactive;
  // Squash joins the previous kept commit, so the first kept one can't be squashed.
  const firstKept = commits.findIndex((commit) => actionOf(commit.id) !== "drop");
  const invalidActions =
    interactive && (firstKept < 0 || actionOf(commits[firstKept].id) === "squash");
  const parents =
    reverting && request.commits[0]?.parents.length > 1 ? request.commits[0].parents : [];
  // Dropping one commit shows just that commit; the full editor stays one click away.
  const [editAll, setEditAll] = useState(!request.dropping);
  const dropped = commits.filter((commit) => actionOf(commit.id) === "drop");
  const publishedCount = rebasing
    ? commits.filter((commit) => request.published?.[commit.id]).length
    : 0;
  const stashFirst = rebasing && !!request.dirty;
  const submitLabel = rebasing
    ? !editAll
      ? t("rebase.dropCommits", { count: dropped.length })
      : stashFirst
        ? t("rebase.stashAndStart")
        : t("rebase.start")
    : reverting
      ? t("revert.commit")
      : t("cherryPick.title");
  const [parent, setParent] = useState("");
  useEffect(() => {
    const element = dialog.current!,
      previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLElement>("input, .primary")?.focus();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="git-dialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || (parents.length && !parent) || invalidActions) return;
          const chosen = interactive ? commits.map((commit) => actionOf(commit.id)) : null;
          if (stashFirst) onStashAndSubmit(commits, chosen);
          else onSubmit(parents.length ? Number(parent) : null, commits, chosen);
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon
              name={rebasing ? "git-branch" : reverting ? "undo-2" : "git-commit-horizontal"}
              size={14}
            />
          </span>
          <h2 id={titleId}>
            {rebasing && !editAll
              ? t("rebase.dropTitle", { count: dropped.length, branch: request.branch })
              : rebasing
                ? t(request.interactive ? "rebase.interactiveTitle" : "rebase.branchTitle", {
                    branch: request.branch,
                  })
                : reverting
                  ? t("revert.onBranch", { branch: request.branch })
                  : t("cherryPick.ontoBranch", { branch: request.branch })}
          </h2>
        </header>
        {!editAll ? (
          <>
            <ol className="cherry-pick-commits rebase-commits">
              {dropped.map((commit) => (
                <li key={commit.id}>
                  <code>{commit.id.slice(0, 7)}</code>{" "}
                  <span className="rebase-subject">{commit.subject}</span>
                  {request.published?.[commit.id] && <PublishedMark remote={request.publishedOn} />}
                </li>
              ))}
            </ol>
            {commits.length > dropped.length && (
              <p className="hint">
                {t("rebase.dropRewritesLater", { count: commits.length - dropped.length })}{" "}
                <button type="button" className="rebase-edit-all" onClick={() => setEditAll(true)}>
                  {t("rebase.editAll")}
                </button>
              </p>
            )}
          </>
        ) : (
          <>
            <p>
              {rebasing
                ? t("rebase.rewriteFrom", { onto: request.onto?.slice(0, 7) ?? "" })
                : reverting
                  ? t("revert.intro")
                  : t("cherryPick.commitOrderIntro")}
            </p>
            <ol className={`cherry-pick-commits${interactive ? " rebase-commits" : ""}`}>
              {commits.map((commit, index) => (
                <li key={commit.id} data-action={interactive ? actionOf(commit.id) : undefined}>
                  {interactive && (
                    <select
                      className="rebase-action"
                      aria-label={t("rebase.actionFor", { commit: commit.id.slice(0, 7) })}
                      value={actionOf(commit.id)}
                      disabled={busy}
                      onChange={(event) => {
                        const value = event.target.value as RebaseAction;
                        setActions((current) => ({ ...current, [commit.id]: value }));
                      }}
                    >
                      {rebaseActions.map((action) => (
                        <option key={action} value={action}>
                          {t(`rebase.action.${action}`)}
                        </option>
                      ))}
                    </select>
                  )}
                  <code>{commit.id.slice(0, 7)}</code>{" "}
                  <span className="rebase-subject">{commit.subject}</span>
                  {request.published?.[commit.id] && <PublishedMark remote={request.publishedOn} />}
                  {interactive && (
                    <span>
                      <button
                        type="button"
                        disabled={busy || index === 0}
                        aria-label={t("rebase.moveCommitUp")}
                        title={t("rebase.moveCommitUp")}
                        onClick={() =>
                          setCommits((items) => {
                            const next = [...items];
                            [next[index - 1], next[index]] = [next[index], next[index - 1]];
                            return next;
                          })
                        }
                      >
                        <Icon name="arrow-up-from-line" size={14} />
                      </button>
                      <button
                        type="button"
                        disabled={busy || index === commits.length - 1}
                        aria-label={t("rebase.moveCommitDown")}
                        title={t("rebase.moveCommitDown")}
                        onClick={() =>
                          setCommits((items) => {
                            const next = [...items];
                            [next[index], next[index + 1]] = [next[index + 1], next[index]];
                            return next;
                          })
                        }
                      >
                        <Icon name="arrow-down-to-line" size={14} />
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ol>
            {interactive && <p className="hint">{t("rebase.actionsHint")}</p>}
          </>
        )}
        {publishedCount > 0 && (
          <p className="dialog-note is-warning">
            <Icon name="cloud" size={14} />
            {t("rebase.publishedWarning", {
              count: publishedCount,
              remote: request.publishedOn ?? "remote",
            })}
          </p>
        )}
        {stashFirst && (
          <p className="dialog-note">
            <Icon name="info" size={14} />
            {t("rebase.stashFirstNote")}
          </p>
        )}
        {invalidActions && (
          <p className="error" role="alert">
            {firstKept < 0 ? t("rebase.error.allDropped") : t("rebase.error.squashFirst")}
          </p>
        )}
        <p className="hint">
          {rebasing
            ? t("rebase.rewritesIdsHint")
            : reverting
              ? t("operation.historyUnchangedHint")
              : t("merge.sourceUnchangedHint")}
        </p>
        {parents.length > 0 && (
          <fieldset disabled={busy}>
            <div className="reset-modes" role="radiogroup" aria-label={t("revert.mainlineParent")}>
              {parents.map((id, index) => (
                <label className="reset-mode" key={id}>
                  <input
                    type="radio"
                    name={`${titleId}-parent`}
                    value={index + 1}
                    checked={parent === String(index + 1)}
                    onChange={(event) => setParent(event.target.value)}
                  />
                  <span>
                    {t("revert.parentNumber", { number: index + 1 })} ·{" "}
                    <code>{id.slice(0, 7)}</code>
                  </span>
                </label>
              ))}
            </div>
            <p>{t("revert.mergeDescription")}</p>
          </fieldset>
        )}
        {error && (
          <p className="error" role="alert">
            {message(error)}
          </p>
        )}
        <fieldset disabled={busy}>
          <footer>
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button
              className={dropped.length ? "dialog-danger" : "primary"}
              disabled={(parents.length > 0 && !parent) || !commits.length || invalidActions}
            >
              {busy ? t("common.pleaseWait") : submitLabel}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function PublishedMark({ remote }: { remote?: string | null }) {
  const { t } = useI18n();
  const label = t("rebase.publishedOn", { remote: remote ?? "remote" });
  return (
    <span className="rebase-published" title={label} aria-label={label}>
      <Icon name="cloud" size={12} />
    </span>
  );
}

export function CommitOperationProgress({
  state,
  busy,
  changesShown,
  onAction,
  onWorktree,
  bisectControls,
}: {
  state: CommitOperationState;
  busy: boolean;
  changesShown: boolean;
  onAction: (action: "continue" | "skip" | "abort") => void;
  onWorktree: () => void;
  bisectControls?: Parameters<typeof BisectBar>[0]["controls"];
}) {
  const { t, message } = useI18n();
  const [confirmAbort, setConfirmAbort] = useState(false);
  const reverting = state.kind === "revert";
  const rebasing = state.kind === "rebase";
  const merging = state.kind === "merge";
  if (state.kind === "bisect") {
    if (!state.bisect || !bisectControls) return null;
    return (
      <BisectBar
        session={state.bisect}
        controls={bisectControls}
        busy={busy}
        onWorktree={onWorktree}
        changesShown={changesShown}
      />
    );
  }
  const named = !!state.source && !!state.target;
  const title = merging
    ? named
      ? t("merge.mergingInto", { source: state.source!, target: state.target! })
      : t("merge.inProgress")
    : rebasing
      ? named
        ? t("rebase.rebasingOnto", { branch: state.target!, onto: state.source! })
        : t("rebase.inProgress")
      : reverting
        ? t("revert.inProgress")
        : t("cherryPick.inProgress");
  // The most conflicts seen since the bar appeared: progress reads as files resolved out of that.
  const peak = useRef(0);
  peak.current = Math.max(peak.current, state.conflicts);
  const total = peak.current,
    resolved = total - state.conflicts;
  const abortHelp = merging
    ? t("merge.abortHint")
    : rebasing
      ? t("rebase.abortSkipHint")
      : reverting
        ? t("revert.abortSkipHint")
        : t("sequence.abortSkipHint");
  // A state bar, not a message: it stays while the operation is open and holds its actions.
  return (
    <section
      className={`operation-bar${state.conflicts ? " is-conflicted" : ""}`}
      aria-label={title}
    >
      <span className="dialog-glyph">
        <Icon name={merging ? "git-merge" : "git-branch"} size={14} />
      </span>
      <div className="operation-bar-text">
        <strong>
          {title}
          {total > 0 && (
            <span className="operation-bar-count">
              {t("conflicts.resolvedOfTotal", { resolved, count: total })}
            </span>
          )}
        </strong>
        {total > 0 && (
          <span
            className="operation-bar-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={resolved}
            aria-label={t("conflicts.resolvedOfTotal", { resolved, count: total })}
          >
            <span style={{ width: `${(resolved / total) * 100}%` }} />
          </span>
        )}
        <p>
          {state.conflicts
            ? t("conflicts.continueBlockedHint", { count: state.conflicts })
            : merging
              ? t("merge.reviewStageHint")
              : t("cherryPick.checkIndexHint")}
        </p>
        {state.detail && (
          <p className="operation-bar-detail" role="alert">
            {message(state.detail)}
          </p>
        )}
      </div>
      <div className="operation-bar-actions">
        {!changesShown && (
          <button disabled={busy} onClick={onWorktree}>
            {t("operation.showChanges")}
          </button>
        )}
        {!merging && (
          <button disabled={busy} title={abortHelp} onClick={() => onAction("skip")}>
            {t("operation.skipCommit")}
          </button>
        )}
        <button
          disabled={busy}
          title={abortHelp}
          onClick={() => (merging ? setConfirmAbort(true) : onAction("abort"))}
        >
          {merging
            ? t("merge.abort")
            : rebasing
              ? t("rebase.abort")
              : reverting
                ? t("revert.abort")
                : t("cherryPick.abort")}
        </button>
        <button
          className="primary"
          title={state.conflicts ? t("conflicts.resolveFirst") : undefined}
          disabled={busy || state.conflicts > 0}
          onClick={() => onAction("continue")}
        >
          {t("common.continue")}
        </button>
      </div>
      {confirmAbort && (
        <ConfirmDialog
          title={t("merge.abortConfirmTitle")}
          description={t("merge.abortConfirmDescription")}
          confirm={t("merge.abort")}
          busy={busy}
          onConfirm={() => {
            setConfirmAbort(false);
            onAction("abort");
          }}
          onClose={() => setConfirmAbort(false)}
        />
      )}
    </section>
  );
}

export default function useCommitOperation({
  history,
  localChanges,
  openWorktree,
  reveal,
  runTest,
  repositoryPath,
  refreshRevision,
  bare,
  operation,
  busy,
  changesShown,
  onBusyChange,
  onRefresh,
  onWorktree,
}: {
  localChanges: number | null;
  openWorktree?: (path: string) => void;
  history: History | null;
  reveal: (id: string) => void;
  runTest: (command: string) => void;
  repositoryPath: string;
  refreshRevision: number;
  bare: boolean;
  operation: { current: boolean };
  busy: boolean;
  changesShown: boolean;
  onBusyChange: (value: boolean) => void;
  onRefresh: () => void;
  onWorktree: () => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<CommitOperationState | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState<BlockedMerge | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    if (bare) {
      setChecking(false);
      return;
    }
    let active = true;
    setChecking(true);
    invoke<CommitOperationState>("repository_commit_operation", {
      path: repositoryPath,
      action: "status",
      kind: "cherry-pick",
      mainline: null,
      ids: [],
      expectedHead: "",
      expectedBranch: "",
      onto: null,
      interactive: false,
    })
      .then((value) => {
        if (active) setState(value);
      })
      .catch((cause) => {
        if (active) {
          setState(null);
          showToast({ error: true, title: t("operation.statusUnavailable"), text: String(cause) });
        }
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, refreshRevision, bare]);
  async function run(
    action: "start" | "fast-forward" | "no-ff" | "continue" | "skip" | "abort",
    mainline: number | null = null,
    commits?: Commit[],
    onto?: string,
    direct?: Request,
    actions?: RebaseAction[] | null,
  ) {
    const req = direct ?? request;
    const starting = action === "start" || action === "fast-forward" || action === "no-ff";
    if (operation.current || busy || (starting && !req)) return;
    const kind = req?.kind ?? state?.kind;
    if (!kind || kind === "bisect") return;
    operation.current = true;
    onBusyChange(true);
    setError("");
    try {
      const result = await invoke<CommitOperationState>("repository_commit_operation", {
        path: repositoryPath,
        action,
        kind,
        mainline,
        ids: (commits ?? req?.commits)?.map((commit) => commit.id) ?? [],
        expectedHead: req?.head ?? "",
        expectedBranch: req?.branch ?? "",
        onto: onto ?? req?.onto ?? null,
        interactive: req?.interactive ?? false,
        actions: actions ?? null,
      });
      setState(result);
      setRequest(null);
      if (!result.active && result.detail) fail(kind, result.detail);
      else if (!result.active)
        showToast({
          text:
            kind === "merge"
              ? action === "abort"
                ? t("merge.aborted")
                : action === "fast-forward"
                  ? t("merge.fastForwardCompleted")
                  : t("merge.completed")
              : kind === "rebase"
                ? action === "abort"
                  ? t("rebase.aborted")
                  : t("rebase.completed")
                : kind === "revert"
                  ? action === "abort"
                    ? t("revert.aborted")
                    : action === "skip"
                      ? t("revert.skipped")
                      : t("revert.completed")
                  : action === "abort"
                    ? t("cherryPick.aborted")
                    : t("cherryPick.completed"),
          action:
            action === "abort"
              ? undefined
              : { label: "undo.undo", run: () => requestUndo(repositoryPath, kind) },
        });
      onWorktree();
    } catch (cause) {
      // A dirty working directory is the common, fixable case: show the dedicated dialog instead of a bare error line.
      // Keep the source picked in the Merge dialog: it reaches run() as `onto`, not in the request.
      if (starting && kind === "merge" && req && String(cause) === dirtyMergeError) {
        setRequest(null);
        setBlocked({ request: { ...req, onto: onto ?? req.onto }, mode: action as MergeMode });
      } else if (!direct && request) setError(String(cause));
      else fail(kind, String(cause));
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  }
  const [bisectView, setBisectView] = useState<BisectView | null>(null);
  const [bisectError, setBisectError] = useState("");
  const openBisectView = (view: BisectView) => {
    setBisectError("");
    setBisectView(view);
  };
  const submitBisect: BisectSubmit = async (action, options = {}) => {
    if (operation.current || busy || checking) return;
    operation.current = true;
    onBusyChange(true);
    setBisectError("");
    let created: string | undefined;
    try {
      const token =
        state?.bisect?.token ?? history?.refs.find((r) => r.kind === "head")?.target ?? "";
      const { worktree, ...params } = options;
      if (
        typeof worktree === "string" &&
        worktree &&
        openWorktree &&
        (action === "start" || action === "replay")
      ) {
        created = await invoke<string>("repository_add_worktree", {
          path: repositoryPath,
          target: worktree,
          mode: "detach",
          kind: "commit",
          reference: token,
          newBranch: "",
        });
      }
      const result = await invoke<CommitOperationState>("repository_bisect", {
        path: created ?? repositoryPath,
        action,
        options: { ...params, token },
      });
      // The new tab reads its own operation state. Never show its bisect on the source tab.
      if (!created) setState(result);
      setBisectView(null);
      if (action === "finish" || action === "reset") {
        const ids = result.recoveryIds;
        if (ids?.length) {
          showToast({
            duration: null,
            title: t("bisect.recovery", { count: ids.length }),
            text: ids.map((oid) => oid.substring(0, 10)).join(", "),
          });
        } else showToast({ text: t("bisect.stopped") });
      }
    } catch (cause) {
      if (created) {
        setBisectView(null);
        showToast({
          error: true,
          title: t("bisect.created", { path: created }),
          text: String(cause),
        });
      } else if (bisectView) setBisectError(String(cause));
      else showToast({ error: true, text: String(cause) });
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
      if (created) openWorktree?.(created);
    }
  };
  useEffect(() => {
    if (!bisectView || !state) return;
    const starting = bisectView.page === "start" || bisectView.page === "replay";
    if (starting ? state.active : !state.bisect) {
      if (bisectError) showToast({ error: true, text: bisectError });
      setBisectView(null);
    }
  }, [state, bisectView, bisectError]);
  // Failures outside a dialog become a titled error toast that stays until closed.
  function fail(kind: CommitOperationKind, cause: string) {
    const title =
      kind === "merge"
        ? t("merge.notCompleted")
        : kind === "rebase"
          ? t("rebase.notCompleted")
          : kind === "revert"
            ? t("revert.notCompleted")
            : t("cherryPick.notCompleted");
    showToast({ error: true, title, text: cause.replace(/^[^:\n]+ non completato:\s*/, "") });
  }
  /** Local changes would stop the rebase: stash them first, like Stash and merge. */
  async function stashAndRebase(commits: Commit[], actions: RebaseAction[] | null) {
    const req = request;
    if (!req || operation.current || busy) return;
    operation.current = true;
    onBusyChange(true);
    setError("");
    try {
      await invoke("repository_stash_create", {
        path: repositoryPath,
        message: t("rebase.beforeRebasing", { branch: req.branch }),
        paths: null,
      });
    } catch (cause) {
      setError(String(cause));
      operation.current = false;
      onBusyChange(false);
      onRefresh();
      return;
    }
    operation.current = false;
    onBusyChange(false);
    showToast({ text: t("rebase.changesStashed") });
    await run("start", null, commits, undefined, req, actions);
  }
  async function stashAndMerge(req: Request, mode: MergeMode) {
    if (operation.current || busy) return;
    operation.current = true;
    onBusyChange(true);
    setError("");
    try {
      await invoke("repository_stash_create", {
        path: repositoryPath,
        message: t("merge.beforeMerging", { source: shortRef(req.onto ?? "") }),
        paths: null,
      });
    } catch (cause) {
      setError(String(cause));
      operation.current = false;
      onBusyChange(false);
      onRefresh();
      return;
    }
    operation.current = false;
    onBusyChange(false);
    setBlocked(null);
    setRequest(null);
    showToast({ text: t("merge.changesStashed") });
    await run(mode, null, [], req.onto, req);
  }
  return {
    active: !!state?.active,
    toolsLocked: Boolean(state?.active && !state.bisect),
    /** The operation in progress and its open conflicts, for the repository tab. */
    kind: state?.active ? state.kind : null,
    conflicts: state?.active ? state.conflicts : 0,
    disabled: bare || busy || checking || !state || state.active,
    open(kind: CommitOperationKind, commits: Commit[], head: string | null, branch: string | null) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch)
        return;
      setError("");
      setRequest({ kind, commits, head, branch });
    },
    openMerge(
      sources: MergeSource[],
      source: string | null,
      head: string | null,
      branch: string | null,
      dirty = false,
    ) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch)
        return;
      setError("");
      setRequest({
        kind: "merge",
        commits: [],
        head,
        branch,
        onto: source ?? undefined,
        sources,
        dirty,
      });
    },
    // Explicit choice from a menu or a drop: runs at once, without the dialog.
    merge(
      source: string,
      mode: "fast-forward" | "no-ff",
      head: string | null,
      branch: string | null,
    ) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch)
        return;
      void run(mode, null, [], source, { kind: "merge", commits: [], head, branch, onto: source });
    },
    /** `drop` opens the interactive rebase with those commits already marked to be dropped. */
    async openRebase(
      onto: string,
      interactive: boolean,
      head: string | null,
      branch: string | null,
      drop: string[] = [],
    ) {
      if (operation.current || busy || checking || !state || state.active || !head || !branch)
        return;
      setError("");
      onBusyChange(true);
      try {
        const preview = await invoke<{
          branch: string;
          head: string;
          onto: string;
          commits: { id: string; subject: string; published: boolean }[];
          publishedOn: string | null;
          dirty: boolean;
        }>("repository_rebase_preview", { path: repositoryPath, onto });
        setRequest({
          kind: "rebase",
          branch: preview.branch,
          head: preview.head,
          onto: preview.onto,
          interactive,
          commits: preview.commits.map(({ id, subject }) => ({
            id,
            subject,
            parents: [],
            author: "",
            timestamp: 0,
          })),
          actions: Object.fromEntries(drop.map((id) => [id, "drop" as const])),
          published: Object.fromEntries(
            preview.commits.map((commit) => [commit.id, commit.published]),
          ),
          publishedOn: preview.publishedOn,
          dirty: preview.dirty,
          dropping: drop.length > 0,
        });
      } catch (cause) {
        fail("rebase", String(cause));
      } finally {
        onBusyChange(false);
      }
    },
    openBisect(ids: string[] = []) {
      if (!operation.current && !busy && !checking && state && (!state.active || state.bisect)) {
        openBisectView({
          page: !state.bisect
            ? "start"
            : ids.length && !state.bisect.result.length
              ? "mark"
              : "log",
          ids,
        });
      }
    },
    progress: (
      <>
        {bisectView && (
          <BisectDialog
            localChanges={localChanges}
            canIsolate={!!openWorktree}
            showChanges={() => {
              setBisectView(null);
              onWorktree();
            }}
            view={bisectView}
            session={state?.bisect}
            path={repositoryPath}
            history={history}
            busy={busy || checking}
            error={bisectError}
            close={() => setBisectView(null)}
            reveal={reveal}
            run={runTest}
            submit={submitBisect}
          />
        )}
        {state?.active && (
          <CommitOperationProgress
            bisectControls={{ submit: submitBisect, open: openBisectView, reveal }}
            state={state}
            busy={busy || checking}
            changesShown={changesShown}
            onAction={(action) => void run(action)}
            onWorktree={onWorktree}
          />
        )}
      </>
    ),
    dialog: blocked ? (
      <MergeBlockedDialog
        blocked={blocked}
        busy={busy}
        error={error}
        onClose={() => {
          if (!operation.current) {
            setBlocked(null);
            setError("");
          }
        }}
        onShowChanges={() => {
          if (!operation.current) {
            setBlocked(null);
            setError("");
            onWorktree();
          }
        }}
        onStashAndMerge={() => {
          if (blocked) void stashAndMerge(blocked.request, blocked.mode);
        }}
      />
    ) : request?.kind === "merge" ? (
      <MergeDialog
        request={request}
        busy={busy}
        error={error}
        onClose={() => {
          if (!operation.current) {
            setRequest(null);
            setError("");
          }
        }}
        onSubmit={(source) => void run("start", null, [], source)}
        onStashAndSubmit={(source) => void stashAndMerge({ ...request, onto: source }, "start")}
        onShowChanges={() => {
          if (!operation.current) {
            setRequest(null);
            setError("");
            onWorktree();
          }
        }}
      />
    ) : (
      request && (
        <CommitOperationDialog
          request={request}
          busy={busy}
          error={error}
          onClose={() => {
            if (!operation.current) {
              setRequest(null);
              setError("");
            }
          }}
          onSubmit={(mainline, commits, actions) =>
            void run("start", mainline, commits, undefined, undefined, actions)
          }
          onStashAndSubmit={(commits, actions) => void stashAndRebase(commits, actions)}
        />
      )
    ),
  };
}
