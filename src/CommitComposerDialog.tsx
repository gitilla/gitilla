import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import { defaultCommitMessagePrompt, gitPreferences } from "./gitPreferences";
import { StatusIcon, statusLabels } from "./WorktreePanel";
import "./RepositoryDialogs.css";
import "./CommitComposerDialog.css";

export type ComposeFile = {
  path: string;
  originalPath: string | null;
  status: string;
  additions: number | null;
  deletions: number | null;
};
export type ComposedCommit = { summary: string; description: string; files: string[] };
type ComposePlan = {
  head: string | null;
  files: ComposeFile[];
  commits: ComposedCommit[];
  unassigned: string[];
};
export type ComposeResult = { commits: { id: string; summary: string }[]; error: string | null };

/** The "Not committed" bucket, selectable in the timeline like a commit. */
const UNASSIGNED = -1;

/** Moves `path` into the commit at `target`, or out of every commit with UNASSIGNED. */
export function moveFile(
  commits: ComposedCommit[],
  path: string,
  target: number,
): ComposedCommit[] {
  return commits.map((commit, index) => {
    const files = commit.files.filter((file) => file !== path);
    return index === target
      ? { ...commit, files: [...files, path] }
      : files.length === commit.files.length
        ? commit
        : { ...commit, files };
  });
}

export default function CommitComposerDialog({
  repositoryPath,
  skipHooks,
  onCreate,
  onClose,
}: {
  repositoryPath: string;
  skipHooks: boolean;
  onCreate: (
    commits: ComposedCommit[],
    expectedHead: string | null,
    skipHooks: boolean,
  ) => Promise<ComposeResult>;
  onClose: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const summaryField = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<ComposePlan | null>(null);
  const [commits, setCommits] = useState<ComposedCommit[]>([]);
  const [selected, setSelected] = useState(0);
  const [moving, setMoving] = useState<string | null>(null);
  const [head, setHead] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const run = useRef(0);

  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    const id = ++run.current;
    setGenerating(true);
    setError("");
    setPlan(null);
    setCommits([]);
    setSelected(0);
    setCreated(0);
    const preferences = gitPreferences();
    const instructions = preferences.commitMessagePrompt.trim() || defaultCommitMessagePrompt;
    const ai = {
      provider: preferences.aiProvider,
      model: preferences.aiModel,
      reasoning: preferences.aiReasoning,
    };
    invoke<ComposePlan>("repository_compose_commits", { path: repositoryPath, instructions, ai })
      .then((result) => {
        if (id === run.current) {
          setPlan(result);
          setCommits(result.commits);
          setHead(result.head);
        }
      })
      .catch((cause) => {
        if (id === run.current) setError(String(cause));
      })
      .finally(() => {
        if (id === run.current) setGenerating(false);
      });
    return () => {
      ++run.current;
    };
  }, [repositoryPath, attempt]);

  // The "Sposta" menu closes on any click outside it.
  useEffect(() => {
    if (!moving) return;
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".composer-move")))
        setMoving(null);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [moving]);

  // Unlike an explanation, an unfinished plan is worth nothing once the dialog closes.
  const close = () => {
    if (creating) return;
    if (generating) {
      ++run.current;
      void invoke("repository_cancel_compose_commits", { path: repositoryPath }).catch(() => {});
    }
    onClose();
  };

  const files = new Map(plan?.files.map((file) => [file.path, file]) ?? []);
  const assigned = new Set(commits.flatMap((commit) => commit.files));
  const unassigned =
    plan?.files.filter((file) => !assigned.has(file.path)).map((file) => file.path) ?? [];
  // The bucket disappears from the timeline once its last file moves into a commit.
  useEffect(() => {
    if (selected === UNASSIGNED && plan && !unassigned.length) setSelected(0);
  }, [selected, plan, unassigned.length]);
  const invalid = commits.findIndex((commit) => !commit.summary.trim() || !commit.files.length);
  const blocked = generating || creating || !commits.length || invalid >= 0;
  const current = selected === UNASSIGNED ? null : (commits[selected] ?? null);
  const update = (change: Partial<ComposedCommit>) =>
    setCommits((list) =>
      list.map((commit, index) => (index === selected ? { ...commit, ...change } : commit)),
    );
  const reorder = (offset: number) => {
    const other = selected + offset;
    setCommits((list) => {
      const next = [...list];
      [next[selected], next[other]] = [next[other], next[selected]];
      return next;
    });
    setSelected(other);
  };
  const remove = () => {
    setCommits((list) => list.filter((_, index) => index !== selected));
    setSelected((index) => Math.max(0, Math.min(index, commits.length - 2)));
  };
  const add = () => {
    setCommits((list) => [...list, { summary: "", description: "", files: [] }]);
    setSelected(commits.length);
    requestAnimationFrame(() => summaryField.current?.focus());
  };

  async function create() {
    if (blocked) return;
    setCreating(true);
    setError("");
    try {
      const result = await onCreate(commits, head, skipHooks);
      if (!result.error) {
        onClose();
        return;
      }
      // The commits already made are gone from the plan; the rest can be fixed and tried again.
      setCreated((count) => count + result.commits.length);
      setCommits((list) => list.slice(result.commits.length));
      setSelected(0);
      if (result.commits.length) setHead(result.commits[result.commits.length - 1].id);
      setError(result.error);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setCreating(false);
    }
  }

  const fileCount = (count: number) => t("commitComposer.fileCount", { count });
  const fileRow = (path: string) => {
    const file = files.get(path);
    const status = file?.status ?? "modified";
    const slash = path.lastIndexOf("/");
    return (
      <li key={path} className={`composer-file${moving === path ? " is-moving" : ""}`}>
        <span className="composer-file-status" title={t(statusLabels[status] ?? status)}>
          <StatusIcon status={status} />
        </span>
        <span
          className="composer-file-path"
          title={file?.originalPath ? `${file.originalPath} → ${path}` : path}
        >
          <span className="composer-file-name">{path.slice(slash + 1)}</span>
          {slash > 0 && <span className="composer-file-directory">{path.slice(0, slash)}</span>}
        </span>
        {file?.additions != null && (
          <span
            className="composer-file-lines"
            aria-label={t("commitComposer.lines", {
              added: file.additions,
              removed: file.deletions ?? 0,
            })}
          >
            <b>+{file.additions}</b>
            <i>−{file.deletions ?? 0}</i>
          </span>
        )}
        <span className="composer-move">
          <button
            type="button"
            className="composer-move-button"
            disabled={creating}
            aria-haspopup="menu"
            aria-expanded={moving === path}
            aria-label={t("commitComposer.moveFile", { path })}
            onClick={() => setMoving(moving === path ? null : path)}
          >
            <Icon name="arrow-right" size={12} />
            {t("commitComposer.move")}
          </button>
          {moving === path && (
            <ul
              className="composer-move-menu"
              role="menu"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setMoving(null);
                }
              }}
            >
              {commits.map(
                (commit, index) =>
                  index !== selected && (
                    <li key={index} role="none">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setCommits((list) => moveFile(list, path, index));
                          setMoving(null);
                        }}
                      >
                        <span className="composer-dot">{index + 1}</span>
                        <span>{commit.summary.trim() || t("commitComposer.untitled")}</span>
                      </button>
                    </li>
                  ),
              )}
              {selected !== UNASSIGNED && (
                <li role="none">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setCommits((list) => moveFile(list, path, UNASSIGNED));
                      setMoving(null);
                    }}
                  >
                    <span className="composer-dot is-out" />
                    <span>{t("commitComposer.notCommitted")}</span>
                  </button>
                </li>
              )}
            </ul>
          )}
        </span>
      </li>
    );
  };

  return (
    <dialog
      ref={dialog}
      className="git-dialog commit-composer-dialog"
      aria-labelledby={titleId}
      aria-busy={generating || creating}
      onCancel={(event) => {
        event.preventDefault();
        if (moving) setMoving(null);
        else close();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="dialog-header">
        <span className="dialog-glyph">
          <Icon name="layers" size={14} />
        </span>
        <div>
          <h2 id={titleId}>{t("commitComposer.title")}</h2>
          <p>
            {plan
              ? `${fileCount(plan.files.length)} · ${t("commitComposer.commitCount", { count: commits.length })}`
              : t("commitComposer.subtitle")}
          </p>
        </div>
      </header>
      <div className="composer-body">
        <nav className="composer-timeline" aria-label={t("commitComposer.sequence")}>
          {generating && (
            <Skeleton
              rows={4}
              label={t("commitComposer.generating")}
              className="composer-skeleton"
            />
          )}
          {plan && (
            <ol>
              {commits.map((commit, index) => (
                <li key={index}>
                  <button
                    type="button"
                    className={`composer-step${index === selected ? " is-selected" : ""}${!commit.summary.trim() || !commit.files.length ? " is-invalid" : ""}`}
                    aria-current={index === selected ? "step" : undefined}
                    onClick={() => setSelected(index)}
                  >
                    <span className="composer-dot">{index + 1}</span>
                    <span className="composer-step-text">
                      <span className="composer-step-summary">
                        {commit.summary.trim() || t("commitComposer.untitled")}
                      </span>
                      <span className="composer-step-meta">
                        {fileCount(commit.files.length)}
                        {commit.description.trim() && ` · ${t("commitComposer.withDescription")}`}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
              {unassigned.length > 0 && (
                <li className="composer-step-out">
                  <button
                    type="button"
                    className={`composer-step${selected === UNASSIGNED ? " is-selected" : ""}`}
                    aria-current={selected === UNASSIGNED ? "step" : undefined}
                    onClick={() => setSelected(UNASSIGNED)}
                  >
                    <span className="composer-dot is-out" />
                    <span className="composer-step-text">
                      <span className="composer-step-summary">
                        {t("commitComposer.notCommitted")}
                      </span>
                      <span className="composer-step-meta">
                        {t("commitComposer.stayInWorkingCopy", { count: unassigned.length })}
                      </span>
                    </span>
                  </button>
                </li>
              )}
            </ol>
          )}
          {plan && (
            <button type="button" className="composer-add" disabled={creating} onClick={add}>
              <Icon name="plus" size={12} />
              {t("commitComposer.addCommit")}
            </button>
          )}
        </nav>
        <section className="composer-editor">
          {generating && (
            <p className="composer-status" role="status">
              <Icon name="sparkles" size={14} />
              {t("commitComposer.generating")}
            </p>
          )}
          {created > 0 && (
            <p className="dialog-note" role="status">
              <Icon name="circle-check" size={12} />
              {t("commitComposer.createdSoFar", { count: created })}
            </p>
          )}
          {error && (
            <div className="error" role="alert">
              <strong>
                {plan ? t("commitComposer.error.notCreated") : t("commitComposer.error.failed")}
              </strong>
              <p>{message(error)}</p>
            </div>
          )}
          {current && (
            <>
              <div className="composer-editor-header">
                <span>
                  {t("commitComposer.position", { number: selected + 1, count: commits.length })}
                </span>
                <span className="dialog-spacer" />
                <button
                  type="button"
                  className="icon-button composer-earlier"
                  disabled={creating || selected === 0}
                  aria-label={t("commitComposer.moveUp")}
                  title={t("commitComposer.moveUp")}
                  onClick={() => reorder(-1)}
                >
                  <Icon name="chevron-down" size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  disabled={creating || selected === commits.length - 1}
                  aria-label={t("commitComposer.moveDown")}
                  title={t("commitComposer.moveDown")}
                  onClick={() => reorder(1)}
                >
                  <Icon name="chevron-down" size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  disabled={creating}
                  aria-label={t("commitComposer.removeCommit")}
                  title={t("commitComposer.removeCommitHint")}
                  onClick={remove}
                >
                  <Icon name="trash-2" size={13} />
                </button>
              </div>
              <div className="composer-summary">
                <input
                  ref={summaryField}
                  value={current.summary}
                  placeholder={t("commitForm.summary")}
                  aria-label={t("commitComposer.summaryOf", { number: selected + 1 })}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={creating}
                  aria-invalid={!current.summary.trim()}
                  onChange={(event) =>
                    update({ summary: event.target.value.replace(/[\r\n]/g, " ") })
                  }
                />
                <span className={Array.from(current.summary).length > 72 ? "is-long" : ""}>
                  {72 - Array.from(current.summary).length}
                </span>
              </div>
              <textarea
                value={current.description}
                placeholder={t("commitForm.descriptionPlaceholder")}
                aria-label={t("commitComposer.descriptionOf", { number: selected + 1 })}
                rows={3}
                spellCheck={false}
                disabled={creating}
                onChange={(event) => update({ description: event.target.value })}
              />
              <h3>
                {t("commitComposer.files")} <span>{current.files.length}</span>
              </h3>
              {current.files.length ? (
                <ul className="composer-files">{current.files.map(fileRow)}</ul>
              ) : (
                <p className="composer-empty">{t("commitComposer.emptyCommit")}</p>
              )}
            </>
          )}
          {plan && selected === UNASSIGNED && (
            <>
              <div className="composer-editor-header">
                <span>{t("commitComposer.notCommitted")}</span>
              </div>
              <p className="composer-empty">{t("commitComposer.notCommittedHint")}</p>
              <ul className="composer-files">{unassigned.map(fileRow)}</ul>
            </>
          )}
          {plan && !commits.length && selected !== UNASSIGNED && (
            <p className="composer-empty">{t("commitComposer.noCommitsLeft")}</p>
          )}
          {plan && (
            <p className="composer-footnote">
              <Icon name="info" size={12} />
              {t("commitComposer.wholeFilesNote")}
            </p>
          )}
        </section>
      </div>
      <footer>
        {!generating && !creating && (
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            <Icon name="refresh-cw" size={12} />
            {plan ? t("commitExplanation.regenerate") : t("common.retry")}
          </button>
        )}
        <span className="dialog-spacer" />
        <button type="button" disabled={creating} onClick={close}>
          {t("common.cancel")}
        </button>
        {plan && (
          <button
            type="button"
            className="primary"
            disabled={blocked}
            title={
              invalid >= 0 ? t("commitComposer.fixCommit", { number: invalid + 1 }) : undefined
            }
            onClick={() => void create()}
          >
            <Icon name="check" size={12} />
            {creating
              ? t("commitForm.creating")
              : t("commitComposer.create", { count: commits.length })}
          </button>
        )}
      </footer>
    </dialog>
  );
}
