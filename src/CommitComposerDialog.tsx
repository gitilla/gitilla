import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { defaultCommitMessagePrompt, gitPreferences } from "./gitPreferences";
import { StatusIcon, statusLabels } from "./WorktreePanel";
import "./RepositoryDialogs.css";
import "./CommitComposerDialog.css";

export type ComposeFile = { path: string; originalPath: string | null; status: string };
export type ComposedCommit = { summary: string; description: string; files: string[] };
type ComposePlan = { head: string | null; files: ComposeFile[]; commits: ComposedCommit[]; unassigned: string[] };
export type ComposeResult = { commits: { id: string; summary: string }[]; error: string | null };

const UNASSIGNED = -1;

/** Moves `path` into the commit at `target`, or out of every commit with UNASSIGNED. */
export function moveFile(commits: ComposedCommit[], path: string, target: number): ComposedCommit[] {
  return commits.map((commit, index) => {
    const files = commit.files.filter((file) => file !== path);
    return index === target ? { ...commit, files: [...files, path] } : files.length === commit.files.length ? commit : { ...commit, files };
  });
}

export default function CommitComposerDialog({ repositoryPath, skipHooks, onCreate, onClose }: {
  repositoryPath: string; skipHooks: boolean;
  onCreate: (commits: ComposedCommit[], expectedHead: string | null, skipHooks: boolean) => Promise<ComposeResult>;
  onClose: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<ComposePlan | null>(null);
  const [commits, setCommits] = useState<ComposedCommit[]>([]);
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
    return () => { element.close(); previous?.focus(); };
  }, []);

  useEffect(() => {
    const id = ++run.current;
    setGenerating(true); setError(""); setPlan(null); setCommits([]); setCreated(0);
    const preferences = gitPreferences();
    const instructions = preferences.commitMessagePrompt.trim() || defaultCommitMessagePrompt;
    const ai = { provider: preferences.aiProvider, model: preferences.aiModel, reasoning: preferences.aiReasoning };
    invoke<ComposePlan>("repository_compose_commits", { path: repositoryPath, instructions, ai })
      .then((result) => { if (id === run.current) { setPlan(result); setCommits(result.commits); setHead(result.head); } })
      .catch((cause) => { if (id === run.current) setError(String(cause)); })
      .finally(() => { if (id === run.current) setGenerating(false); });
    return () => { ++run.current; };
  }, [repositoryPath, attempt]);

  // Unlike an explanation, an unfinished plan is worth nothing once the dialog closes.
  const close = () => {
    if (creating) return;
    if (generating) { ++run.current; void invoke("repository_cancel_compose_commits", { path: repositoryPath }).catch(() => {}); }
    onClose();
  };

  const files = new Map(plan?.files.map((file) => [file.path, file]) ?? []);
  const assigned = new Set(commits.flatMap((commit) => commit.files));
  const unassigned = plan?.files.filter((file) => !assigned.has(file.path)).map((file) => file.path) ?? [];
  const invalid = commits.findIndex((commit) => !commit.summary.trim() || !commit.files.length);
  const blocked = generating || creating || !commits.length || invalid >= 0;
  const update = (index: number, change: Partial<ComposedCommit>) => setCommits((current) => current.map((commit, position) => position === index ? { ...commit, ...change } : commit));
  const swap = (index: number, other: number) => setCommits((current) => {
    const next = [...current];
    [next[index], next[other]] = [next[other], next[index]];
    return next;
  });

  async function create() {
    if (blocked) return;
    setCreating(true); setError("");
    try {
      const result = await onCreate(commits, head, skipHooks);
      if (!result.error) { onClose(); return; }
      // The commits already made are gone from the plan; the rest can be fixed and tried again.
      setCreated((count) => count + result.commits.length);
      setCommits((current) => current.slice(result.commits.length));
      if (result.commits.length) setHead(result.commits[result.commits.length - 1].id);
      setError(result.error);
    } catch (cause) { setError(String(cause)); }
    finally { setCreating(false); }
  }

  const fileRow = (path: string, owner: number) => {
    const file = files.get(path);
    const status = file?.status ?? "modified";
    return <li key={path} className="composer-file">
      <span className="composer-file-status" title={t(statusLabels[status] ?? status)}><StatusIcon status={status} /></span>
      <span className="composer-file-path" title={file?.originalPath ? `${file.originalPath} → ${path}` : path}>{path}</span>
      <select aria-label={t("commitComposer.moveFile", { path })} value={owner} disabled={creating} onChange={(event) => setCommits((current) => moveFile(current, path, Number(event.target.value)))}>
        {commits.map((_, index) => <option key={index} value={index}>{t("commitComposer.commitNumber", { number: index + 1 })}</option>)}
        <option value={UNASSIGNED}>{t("commitComposer.notCommitted")}</option>
      </select>
    </li>;
  };

  return <dialog ref={dialog} className="git-dialog commit-composer-dialog" aria-labelledby={titleId} aria-busy={generating || creating} onCancel={(event) => { event.preventDefault(); close(); }} onKeyDown={(event) => event.stopPropagation()}>
    <header className="dialog-header"><span className="dialog-glyph"><Icon name="layers" size={14} /></span><div>
      <h2 id={titleId}>{t("commitComposer.title")}</h2>
      <p>{plan ? t("commitComposer.fileCount", { count: plan.files.length }) : t("commitComposer.subtitle")}</p>
    </div></header>
    <div className="commit-composer-body">
      {generating && <p className="commit-composer-status" role="status"><Icon name="sparkles" size={14} />{t("commitComposer.generating")}</p>}
      {created > 0 && <p className="dialog-note" role="status"><Icon name="circle-check" size={12} />{t("commitComposer.createdSoFar", { count: created })}</p>}
      {error && <div className="error" role="alert"><strong>{plan ? t("commitComposer.error.notCreated") : t("commitComposer.error.failed")}</strong><p>{message(error)}</p></div>}
      {plan && <>
        {unassigned.length > 0 && <section className="composer-unassigned" aria-label={t("commitComposer.notCommitted")}>
          <h3>{t("commitComposer.notCommitted")}</h3>
          <p>{t("commitComposer.notCommittedHint")}</p>
          <ul className="composer-files">{unassigned.map((path) => fileRow(path, UNASSIGNED))}</ul>
        </section>}
        <ol className="composer-commits">
          {commits.map((commit, index) => <li key={index} className="composer-commit">
            <div className="composer-commit-header">
              <span className="composer-commit-number">{t("commitComposer.commitNumber", { number: index + 1 })}</span>
              <span className="dialog-spacer" />
              <button type="button" className="icon-button composer-move-up" disabled={creating || index === 0} aria-label={t("commitComposer.moveUp")} title={t("commitComposer.moveUp")} onClick={() => swap(index, index - 1)}><Icon name="chevron-down" size={14} /></button>
              <button type="button" className="icon-button" disabled={creating || index === commits.length - 1} aria-label={t("commitComposer.moveDown")} title={t("commitComposer.moveDown")} onClick={() => swap(index, index + 1)}><Icon name="chevron-down" size={14} /></button>
              <button type="button" className="icon-button" disabled={creating} aria-label={t("commitComposer.removeCommit")} title={t("commitComposer.removeCommitHint")} onClick={() => setCommits((current) => current.filter((_, position) => position !== index))}><Icon name="trash-2" size={13} /></button>
            </div>
            <input value={commit.summary} placeholder={t("commitForm.summary")} aria-label={t("commitComposer.summaryOf", { number: index + 1 })} spellCheck={false} autoComplete="off" disabled={creating} aria-invalid={!commit.summary.trim()} onChange={(event) => update(index, { summary: event.target.value.replace(/[\r\n]/g, " ") })} />
            <textarea value={commit.description} placeholder={t("commitForm.descriptionPlaceholder")} aria-label={t("commitComposer.descriptionOf", { number: index + 1 })} rows={commit.description ? 3 : 1} spellCheck={false} disabled={creating} onChange={(event) => update(index, { description: event.target.value })} />
            {commit.files.length
              ? <ul className="composer-files">{commit.files.map((path) => fileRow(path, index))}</ul>
              : <p className="composer-empty">{t("commitComposer.emptyCommit")}</p>}
          </li>)}
        </ol>
        <button type="button" className="composer-add" disabled={creating} onClick={() => setCommits((current) => [...current, { summary: "", description: "", files: [] }])}><Icon name="plus" size={12} />{t("commitComposer.addCommit")}</button>
        <p className="dialog-note"><Icon name="info" size={12} />{t("commitComposer.wholeFilesNote")}</p>
      </>}
    </div>
    <footer>
      {!generating && !creating && <button type="button" onClick={() => setAttempt((value) => value + 1)}><Icon name="refresh-cw" size={12} />{plan ? t("commitExplanation.regenerate") : t("common.retry")}</button>}
      <span className="dialog-spacer" />
      <button type="button" disabled={creating} onClick={close}>{t("common.cancel")}</button>
      {plan && <button type="button" className="primary" disabled={blocked} title={invalid >= 0 ? t("commitComposer.fixCommit", { number: invalid + 1 }) : undefined} onClick={() => void create()}><Icon name="check" size={12} />{creating ? t("commitForm.creating") : t("commitComposer.create", { count: commits.length })}</button>}
    </footer>
  </dialog>;
}
