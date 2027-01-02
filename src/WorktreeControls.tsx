import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu } from "@tauri-apps/api/menu";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { LayoutDetails } from "./LayoutPreferences";
import Skeleton from "./Skeleton";
import { branchColorIndex, remoteBranchName } from "./graph";
import { fuzzyMatch } from "./fuzzy";
import { toWindowPoint } from "./zoom";
import {
  folderName,
  parseCopyPatterns,
  readWorktreePreferences,
  saveWorktreePreferences,
  staleWorktrees,
  WORKTREE_PREFS_KEY,
  worktreeWips,
  type Worktree,
  type WorktreePathPreset,
  type WorktreePreferences,
} from "./worktrees";
import type { GitRef } from "./HistoryGraph";
import { sortTagNames } from "./tagOrder";
import "./RepositoryDialogs.css";
import "./WorktreeControls.css";

export type WorktreeSource = { kind: "local" | "remote" | "tag" | "commit"; name: string };
type Mode = "checkout" | "create" | "detach";
type Prompt =
  | { kind: "create"; source: WorktreeSource | null; initialBranch?: string }
  | { kind: "remove"; worktree: Worktree }
  | { kind: "lock"; worktree: Worktree }
  | { kind: "prune" };

const lane = (name: string) => `var(--lane-${branchColorIndex(name)})`;

const pathPresets: { id: WorktreePathPreset; label: string }[] = [
  { id: "sibling-dir", label: "../<repo>.worktrees/<name>" },
  { id: "inside", label: ".worktrees/<name>" },
  { id: "flat", label: "../<repo>-<name>" },
];

function useModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    // showModal moves focus itself; destructive dialogs mark Cancel so it reliably gets it.
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return dialog;
}

type DialogProps = {
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  onClose: () => void;
};

async function perform(
  props: DialogProps,
  setError: (error: string) => void,
  action: () => Promise<void>,
) {
  if (props.operation.current || props.busy) return false;
  props.operation.current = true;
  props.onBusyChange(true);
  setError("");
  try {
    await action();
    return true;
  } catch (cause) {
    setError(String(cause));
    return false;
  } finally {
    props.operation.current = false;
    props.onBusyChange(false);
    props.onRefresh();
  }
}

function CreateWorktreeDialog({
  source,
  initialBranch,
  refs,
  worktrees,
  onCreated,
  ...props
}: DialogProps & {
  source: WorktreeSource | null;
  initialBranch?: string;
  refs: GitRef[];
  worktrees: Worktree[];
  onCreated: (path: string, newTab: boolean | null) => void;
}) {
  const { t, message } = useI18n();
  const id = useId();
  const dialog = useModal();
  const [prefs, setPrefs] = useState<WorktreePreferences>(() => {
    try {
      return readWorktreePreferences(localStorage.getItem(WORKTREE_PREFS_KEY));
    } catch {
      return readWorktreePreferences(null);
    }
  });
  const updatePrefs = (next: WorktreePreferences) => {
    setPrefs(next);
    saveWorktreePreferences(next);
  };
  const [patternsDraft, setPatternsDraft] = useState(() => prefs.copyPatterns.join(", "));
  const [editingPatterns, setEditingPatterns] = useState(false);
  const [copyCandidates, setCopyCandidates] = useState<string[]>([]);
  const inUse = useMemo(
    () =>
      new Set(
        worktrees.map((worktree) => worktree.branch).filter((branch): branch is string => !!branch),
      ),
    [worktrees],
  );
  const options = useMemo(() => {
    const list: WorktreeSource[] = [
      ...refs
        .filter((reference) => reference.kind === "local")
        .map((reference) => ({ kind: "local" as const, name: reference.name })),
      ...refs
        .filter((reference) => reference.kind === "remote" && !reference.name.endsWith("/HEAD"))
        .map((reference) => ({ kind: "remote" as const, name: reference.name })),
      ...sortTagNames(
        refs.filter((reference) => reference.kind === "tag"),
        (reference) => reference.name,
      ).map((reference) => ({ kind: "tag" as const, name: reference.name })),
    ];
    if (source?.kind === "commit") list.unshift(source);
    return list;
  }, [refs, source]);
  const initial =
    source ??
    options.find((option) => option.kind === "local" && !inUse.has(option.name)) ??
    options[0] ??
    null;
  const [selected, setSelected] = useState<WorktreeSource | null>(initial);
  const [filter, setFilter] = useState("");
  const defaultMode = (choice: WorktreeSource | null): Mode =>
    choice?.kind === "local" && !inUse.has(choice.name)
      ? "checkout"
      : choice?.kind === "tag"
        ? "detach"
        : "create";
  const [mode, setMode] = useState<Mode>(initialBranch ? "create" : defaultMode(initial));
  const [branch, setBranch] = useState(
    initialBranch ?? (initial?.kind === "remote" ? remoteBranchName(initial.name) : ""),
  );
  const [target, setTarget] = useState("");
  const [targetEdited, setTargetEdited] = useState(false);
  const [open, setOpen] = useState(true);
  // Unified workspace default: switch to the new worktree in this tab.
  const [newTab, setNewTab] = useState(false);
  const [error, setError] = useState("");
  const short = (choice: WorktreeSource) =>
    choice.kind === "commit" ? choice.name.slice(0, 7) : choice.name;
  const folderSource = !selected
    ? ""
    : mode === "checkout"
      ? selected.name
      : mode === "create"
        ? branch.trim() ||
          (selected.kind === "remote" ? remoteBranchName(selected.name) : short(selected))
        : short(selected);
  useEffect(() => {
    if (targetEdited || !folderSource) return;
    let active = true;
    const timer = setTimeout(
      () =>
        void invoke<string>("repository_worktree_suggestion", {
          path: props.repositoryPath,
          name: folderSource,
          preset: prefs.preset,
        })
          .then((value) => {
            if (active) setTarget(value);
          })
          .catch(() => {}),
      150,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [folderSource, targetEdited, props.repositoryPath, prefs.preset]);
  const patternsKey = JSON.stringify(prefs.copyPatterns);
  useEffect(() => {
    let active = true;
    const patterns: string[] = JSON.parse(patternsKey);
    if (!patterns.length) {
      setCopyCandidates([]);
      return;
    }
    void invoke<string[]>("repository_worktree_copy_candidates", {
      path: props.repositoryPath,
      patterns,
    })
      .then((found) => {
        if (active) setCopyCandidates(found);
      })
      .catch(() => {
        if (active) setCopyCandidates([]);
      });
    return () => {
      active = false;
    };
  }, [props.repositoryPath, patternsKey]);
  const pick = (choice: WorktreeSource) => {
    setSelected(choice);
    if (!initialBranch) {
      setMode(defaultMode(choice));
      setBranch(choice.kind === "remote" ? remoteBranchName(choice.name) : "");
    }
  };
  const visible = options
    .map((choice) => ({ choice, match: fuzzyMatch(choice.name, filter) }))
    .filter(({ match }) => !!match) as { choice: WorktreeSource; match: { marks: number[] } }[];
  const groups: [WorktreeSource["kind"], string][] = [
    ["commit", t("worktrees.create.commit")],
    ["local", t("worktrees.create.localBranches")],
    ["remote", t("worktrees.create.remoteBranches")],
    ["tag", t("worktrees.create.tags")],
  ];
  const checkoutBlocked = selected?.kind !== "local" || inUse.has(selected.name);
  const valid =
    !!selected &&
    !!target.trim() &&
    (mode !== "create" || !!branch.trim()) &&
    !(mode === "checkout" && checkoutBlocked);
  const commitPatterns = () => {
    const parsed = parseCopyPatterns(patternsDraft);
    updatePrefs({ ...prefs, copyPatterns: parsed });
    setPatternsDraft(parsed.join(", "));
    setEditingPatterns(false);
  };
  return (
    <dialog
      ref={dialog}
      className="git-dialog worktree-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.operation.current) props.onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={props.busy}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!valid || !selected) return;
          let created = "";
          const copyFiles = prefs.copyIgnored ? copyCandidates : [];
          const done = await perform(props, setError, async () => {
            created = await invoke<string>("repository_add_worktree", {
              path: props.repositoryPath,
              target: target.trim(),
              mode,
              kind: selected.kind,
              reference: selected.name,
              newBranch: mode === "create" ? branch.trim() : "",
              copyFiles,
            });
          });
          if (!done) return;
          showToast({
            text: copyFiles.length
              ? t("worktrees.createdWithCopy", {
                  name: folderName(created),
                  count: copyFiles.length,
                })
              : t("worktrees.created", { name: folderName(created) }),
          });
          props.onClose();
          onCreated(created, open ? newTab : null);
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="folder-git-2" size={14} />
          </span>
          <div>
            <h2 id={id}>{t("worktrees.create.title")}</h2>
            <p>
              {source ? (
                <>
                  {t(
                    source.kind === "commit"
                      ? "worktrees.create.fromCommit"
                      : "worktrees.create.from",
                  )}{" "}
                  <code
                    style={
                      {
                        "--lane":
                          source.kind === "commit"
                            ? undefined
                            : lane(
                                source.kind === "remote"
                                  ? remoteBranchName(source.name)
                                  : source.name,
                              ),
                      } as CSSProperties
                    }
                  >
                    {short(source)}
                  </code>
                </>
              ) : (
                t("worktrees.create.description")
              )}
            </p>
          </div>
        </header>
        <fieldset disabled={props.busy}>
          {!source && (
            <div className="ref-picker">
              <span className="ref-picker-label">{t("worktrees.create.reference")}</span>
              <label className="ref-filter">
                <Icon name="search" size={14} />
                <span className="sr-only">{t("worktrees.create.reference")}</span>
                <input
                  value={filter}
                  autoFocus
                  placeholder={t("worktrees.create.filterPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setFilter(event.target.value)}
                />
              </label>
              <div
                className="ref-list worktree-ref-list"
                role="listbox"
                aria-label={t("worktrees.create.reference")}
              >
                {groups.map(([group, title]) => {
                  const items = visible.filter(({ choice }) => choice.kind === group);
                  return (
                    items.length > 0 && (
                      <div role="group" aria-label={title} key={group}>
                        <div className="ref-group" aria-hidden="true">
                          {title}
                        </div>
                        {items.map(({ choice, match }) => (
                          <div
                            key={`${choice.kind}:${choice.name}`}
                            role="option"
                            aria-selected={
                              selected?.kind === choice.kind && selected.name === choice.name
                            }
                            className="ref-option"
                            onClick={() => pick(choice)}
                          >
                            <span
                              className="ref-dot"
                              style={
                                {
                                  "--lane":
                                    choice.kind === "commit" || choice.kind === "tag"
                                      ? "var(--muted)"
                                      : lane(
                                          choice.kind === "remote"
                                            ? remoteBranchName(choice.name)
                                            : choice.name,
                                        ),
                                } as CSSProperties
                              }
                            />
                            <span className="ref-name">
                              {[...short(choice)].map((char, index) =>
                                match.marks.includes(index) ? (
                                  <mark key={index}>{char}</mark>
                                ) : (
                                  char
                                ),
                              )}
                            </span>
                            {choice.kind === "local" && inUse.has(choice.name) && (
                              <small>{t("worktrees.create.inUse")}</small>
                            )}
                          </div>
                        ))}
                      </div>
                    )
                  );
                })}
                {!visible.length && (
                  <p className="ref-empty">{t("common.noResultsFor", { query: filter })}</p>
                )}
              </div>
            </div>
          )}
          <div className="ref-picker">
            <span className="ref-picker-label">{t("worktrees.create.branch")}</span>
            <div className="dialog-segments" role="group" aria-label={t("worktrees.create.branch")}>
              <button
                type="button"
                aria-pressed={mode === "checkout"}
                disabled={checkoutBlocked}
                title={
                  checkoutBlocked && selected?.kind === "local"
                    ? t("worktrees.create.inUseHint", { name: selected.name })
                    : undefined
                }
                onClick={() => setMode("checkout")}
              >
                {selected?.kind === "local"
                  ? t("worktrees.create.useBranch", { name: selected.name })
                  : t("worktrees.create.useExisting")}
              </button>
              <button
                type="button"
                aria-pressed={mode === "create"}
                onClick={() => setMode("create")}
              >
                {t("worktrees.create.newBranch")}
              </button>
              <button
                type="button"
                aria-pressed={mode === "detach"}
                onClick={() => setMode("detach")}
              >
                {t("worktrees.create.detached")}
              </button>
            </div>
          </div>
          {mode === "create" && (
            <label>
              {t("worktrees.create.branchName")}
              <input
                className="worktree-mono"
                value={branch}
                autoFocus={!!source}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setBranch(event.target.value)}
              />
            </label>
          )}
          {mode === "detach" && (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              <span>{t("worktrees.create.detachedHint")}</span>
            </p>
          )}
          <label>
            {t("worktrees.create.folder")}
            <span className="worktree-folder-row">
              <input
                className="worktree-mono"
                value={target}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setTarget(event.target.value);
                  setTargetEdited(true);
                }}
              />
              <button
                type="button"
                onClick={() =>
                  void invoke<string | null>("select_clone_directory", {
                    defaultPath: target || null,
                  })
                    .then((value) => {
                      if (value) {
                        setTarget(value);
                        setTargetEdited(true);
                      }
                    })
                    .catch((cause) => setError(String(cause)))
                }
              >
                {t("worktrees.create.browse")}
              </button>
            </span>
            <span
              className="worktree-preset-row"
              role="group"
              aria-label={t("worktrees.create.pathPreset")}
            >
              {pathPresets.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="worktree-preset"
                  aria-pressed={!targetEdited && prefs.preset === entry.id}
                  onClick={() => {
                    setTargetEdited(false);
                    updatePrefs({ ...prefs, preset: entry.id });
                  }}
                >
                  {entry.label}
                </button>
              ))}
            </span>
          </label>
          <div className="worktree-copy-box">
            <div className="worktree-copy-header">
              <label className="worktree-check">
                <input
                  type="checkbox"
                  checked={prefs.copyIgnored}
                  onChange={(event) => updatePrefs({ ...prefs, copyIgnored: event.target.checked })}
                />
                {t("worktrees.create.copyIgnored")}
              </label>
              <button
                type="button"
                className="worktree-copy-edit"
                onClick={() => setEditingPatterns((value) => !value)}
              >
                {t(editingPatterns ? "common.done" : "worktrees.create.editPatterns")}
              </button>
            </div>
            {editingPatterns ? (
              <input
                className="worktree-mono"
                value={patternsDraft}
                placeholder=".env, .env.local, .vscode/settings.json"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setPatternsDraft(event.target.value)}
                onBlur={commitPatterns}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitPatterns();
                  }
                }}
              />
            ) : (
              <div className="worktree-copy-chips">
                {copyCandidates.length > 0 ? (
                  copyCandidates.map((file) => (
                    <span
                      key={file}
                      className={`worktree-copy-chip${prefs.copyIgnored ? " is-active" : ""}`}
                    >
                      <Icon name="check" size={11} />
                      <code>{file}</code>
                    </span>
                  ))
                ) : (
                  <span className="worktree-copy-empty">{t("worktrees.create.noCopyFiles")}</span>
                )}
              </div>
            )}
          </div>
          <div className="worktree-open-row">
            <label className="worktree-check">
              <input
                type="checkbox"
                checked={open}
                onChange={(event) => setOpen(event.target.checked)}
              />
              {t("worktrees.create.openAfter")}
            </label>
            <select
              aria-label={t("worktrees.create.openWhere")}
              value={newTab ? "tab" : "here"}
              disabled={!open}
              onChange={(event) => setNewTab(event.target.value === "tab")}
            >
              <option value="here">{t("worktrees.create.inThisTab")}</option>
              <option value="tab">{t("worktrees.create.inNewTab")}</option>
            </select>
          </div>
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <button type="button" onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <span className="dialog-spacer" />
            <button className="primary" disabled={!valid}>
              <Icon name="plus" size={13} />
              {props.busy ? t("common.pleaseWait") : t("worktrees.create.submit")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function RemoveWorktreeDialog({
  worktree,
  fallbackPath,
  hasTerminals,
  onBeforeRemove,
  onRemoved,
  ...props
}: DialogProps & {
  worktree: Worktree;
  fallbackPath: string | null;
  hasTerminals: boolean;
  onBeforeRemove?: (path: string) => Promise<void>;
  onRemoved: (removedPath: string, switchToPath: string | null) => void;
}) {
  const { t, message } = useI18n();
  const id = useId();
  const dialog = useModal();
  const [branch, setBranch] = useState<"none" | "local" | "remote">("none");
  const [error, setError] = useState("");
  const changes = worktree.changes ?? 0;
  const name = folderName(worktree.path);
  return (
    <dialog
      ref={dialog}
      className="git-dialog worktree-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.operation.current) props.onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={props.busy}
        onSubmit={async (event) => {
          event.preventDefault();
          const done = await perform(props, setError, async () => {
            if (onBeforeRemove) await onBeforeRemove(worktree.path);
            const invokeRoot =
              worktree.current && fallbackPath ? fallbackPath : props.repositoryPath;
            await invoke("repository_remove_worktree", {
              path: invokeRoot,
              worktree: worktree.path,
              force: changes > 0,
              branch,
            });
          });
          if (done) {
            showToast({ text: t("worktrees.removed", { name }) });
            props.onClose();
            onRemoved(worktree.path, worktree.current ? fallbackPath : null);
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph worktree-danger-glyph">
            <Icon name="trash-2" size={14} />
          </span>
          <div>
            <h2 id={id}>{t("worktrees.remove.title", { name })}</h2>
            <p>
              <code>{worktree.path}</code>
            </p>
          </div>
        </header>
        <fieldset disabled={props.busy}>
          {worktree.current && fallbackPath && (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              <span>{t("worktrees.remove.currentReturnHint")}</span>
            </p>
          )}
          {hasTerminals && (
            <p className="dialog-note is-warning">
              <Icon name="triangle-alert" size={14} />
              <span>{t("worktrees.remove.terminalsWarning")}</span>
            </p>
          )}
          {changes > 0 && (
            <p className="dialog-note is-warning">
              <Icon name="triangle-alert" size={14} />
              <span>{t("worktrees.remove.dirty", { count: changes })}</span>
            </p>
          )}
          <div className="reset-modes" role="radiogroup" aria-label={t("worktrees.remove.what")}>
            <label className="reset-mode">
              <input
                type="radio"
                name="branch"
                checked={branch === "none"}
                onChange={() => setBranch("none")}
              />
              <span>
                <strong>{t("worktrees.remove.onlyWorktree")}</strong>
                <small>
                  {worktree.branch
                    ? t("worktrees.remove.onlyWorktreeHint", { branch: worktree.branch })
                    : t("worktrees.remove.onlyWorktreeDetached")}
                </small>
              </span>
            </label>
            {worktree.branch && (
              <label className="reset-mode is-danger">
                <input
                  type="radio"
                  name="branch"
                  checked={branch === "local"}
                  onChange={() => setBranch("local")}
                />
                <span>
                  <strong>{t("worktrees.remove.withLocal")}</strong>
                  <small>{t("worktrees.remove.withLocalHint", { branch: worktree.branch })}</small>
                </span>
              </label>
            )}
            {worktree.branch && (
              <label className="reset-mode is-danger">
                <input
                  type="radio"
                  name="branch"
                  checked={branch === "remote"}
                  onChange={() => setBranch("remote")}
                />
                <span>
                  <strong>{t("worktrees.remove.withRemote")}</strong>
                  <small>{t("worktrees.remove.withRemoteHint", { branch: worktree.branch })}</small>
                </span>
              </label>
            )}
          </div>
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" data-autofocus onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <button className="dialog-danger">
              <Icon name="trash-2" size={13} />
              {props.busy
                ? t("common.pleaseWait")
                : changes > 0
                  ? t("worktrees.remove.submitDirty", { count: changes })
                  : t("worktrees.remove.submit")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function LockWorktreeDialog({ worktree, ...props }: DialogProps & { worktree: Worktree }) {
  const { t, message } = useI18n();
  const id = useId();
  const dialog = useModal();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const name = folderName(worktree.path);
  return (
    <dialog
      ref={dialog}
      className="git-dialog worktree-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.operation.current) props.onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={props.busy}
        onSubmit={async (event) => {
          event.preventDefault();
          const done = await perform(props, setError, () =>
            invoke("repository_lock_worktree", {
              path: props.repositoryPath,
              worktree: worktree.path,
              lock: true,
              reason,
            }),
          );
          if (done) {
            showToast({ text: t("worktrees.locked", { name }) });
            props.onClose();
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="lock" size={14} />
          </span>
          <div>
            <h2 id={id}>{t("worktrees.lock.title", { name })}</h2>
            <p>
              <code>{worktree.path}</code>
            </p>
          </div>
        </header>
        <fieldset disabled={props.busy}>
          <p className="worktree-muted">{t("worktrees.lock.description")}</p>
          <label>
            {t("worktrees.lock.reason")}
            <input
              value={reason}
              autoFocus
              placeholder={t("worktrees.lock.reasonPlaceholder")}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <button type="button" onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <span className="dialog-spacer" />
            <button className="primary">
              <Icon name="lock" size={13} />
              {props.busy ? t("common.pleaseWait") : t("worktrees.lock.submit")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

function PruneWorktreesDialog({ worktrees, ...props }: DialogProps & { worktrees: Worktree[] }) {
  const { t, message } = useI18n();
  const id = useId();
  const dialog = useModal();
  const [error, setError] = useState("");
  const missing = worktrees.filter((worktree) => worktree.prunable);
  const stale = staleWorktrees(worktrees);
  return (
    <dialog
      ref={dialog}
      className="git-dialog worktree-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.operation.current) props.onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={props.busy}
        onSubmit={async (event) => {
          event.preventDefault();
          const done = await perform(props, setError, () =>
            invoke("repository_prune_worktrees", { path: props.repositoryPath }),
          );
          if (done) {
            showToast({ text: t("worktrees.pruned", { count: stale.length }) });
            props.onClose();
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="eraser" size={14} />
          </span>
          <div>
            <h2 id={id}>{t("worktrees.prune.title")}</h2>
            <p>git worktree prune</p>
          </div>
        </header>
        <fieldset disabled={props.busy}>
          <p>{t("worktrees.prune.description")}</p>
          <ul className="worktree-stale-list">
            {missing.map((worktree) => (
              <li
                key={worktree.path}
                className={worktree.locked !== null ? "is-locked" : undefined}
              >
                <Icon name={worktree.locked !== null ? "lock" : "triangle-alert"} size={13} />
                <code title={worktree.path}>{worktree.path}</code>
                <small>
                  {worktree.locked !== null
                    ? t("worktrees.prune.lockedExcluded")
                    : (worktree.branch ?? worktree.head.slice(0, 7))}
                </small>
              </li>
            ))}
          </ul>
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" data-autofocus onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <button className="primary" autoFocus disabled={!stale.length}>
              <Icon name="eraser" size={13} />
              {props.busy
                ? t("common.pleaseWait")
                : t("worktrees.prune.submit", { count: stale.length })}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}

/** The contextual worktree sub-bar, sidebar WORKTREE section, and dialogs. */
export default function useWorktrees({
  repositoryPath,
  refreshRevision,
  refs,
  bare,
  operation,
  busy,
  onBusyChange,
  onRefresh,
  onOpen,
  onBeforeRemove,
  onRemoved,
  hasWorktreeTerminals,
}: {
  repositoryPath: string;
  refreshRevision: number;
  refs: GitRef[];
  bare: boolean;
  operation: { current: boolean };
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  /** Switches to a worktree in the current tab (`newTab = false`) or opens it in a separate tab (`newTab = true`). */
  onOpen: (path: string, newTab: boolean) => void;
  onBeforeRemove?: (path: string) => Promise<void>;
  onRemoved?: (removedPath: string, switchToPath: string | null) => void;
  hasWorktreeTerminals?: (path: string) => boolean;
}) {
  const { t, message } = useI18n();
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setError("");
    invoke<Worktree[]>("repository_worktrees", { path: repositoryPath })
      .then((result) => {
        if (active) setWorktrees(result);
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, refreshRevision]);

  const missing = worktrees.filter((worktree) => worktree.prunable);
  const stale = staleWorktrees(worktrees);
  const usableWorktrees = worktrees.filter((worktree) => !worktree.prunable && !worktree.bare);
  const mainWorktree =
    worktrees.find((worktree) => worktree.main && !worktree.bare) ??
    usableWorktrees.find((worktree) => !worktree.current) ??
    null;
  const currentWorktree = worktrees.find((worktree) => worktree.current) ?? null;
  const canRemoveCurrent =
    !!currentWorktree &&
    !currentWorktree.main &&
    currentWorktree.locked === null &&
    !currentWorktree.prunable &&
    !!mainWorktree;
  const blocked = busy || bare;
  const open = (prompt: Prompt) => {
    if (!operation.current) setPrompt(prompt);
  };
  const copyPath = (path: string) =>
    void navigator.clipboard.writeText(path).then(
      () => showToast({ text: t("worktrees.pathCopied") }),
      () => showToast({ text: t("worktrees.error.copyPath"), error: true }),
    );
  const unlock = async (worktree: Worktree) => {
    if (operation.current) return;
    operation.current = true;
    onBusyChange(true);
    try {
      await invoke("repository_lock_worktree", {
        path: repositoryPath,
        worktree: worktree.path,
        lock: false,
        reason: "",
      });
      showToast({ text: t("worktrees.unlocked", { name: folderName(worktree.path) }) });
    } catch (cause) {
      showToast({ text: String(cause), error: true });
    } finally {
      operation.current = false;
      onBusyChange(false);
      onRefresh();
    }
  };
  const showMenu = (event: MouseEvent, worktree: Worktree) => {
    event.preventDefault();
    setMenuFor(worktree.path);
    const usable = !worktree.prunable && !worktree.bare;
    const removable =
      !blocked &&
      !worktree.main &&
      worktree.locked === null &&
      !worktree.prunable &&
      (!worktree.current || !!mainWorktree);
    void Menu.new({
      items: [
        {
          id: "worktree-open",
          text: t("worktrees.switchHere"),
          enabled: usable && !worktree.current,
          action: () => onOpen(worktree.path, false),
        },
        {
          id: "worktree-open-tab",
          text: t("worktrees.openInNewTab"),
          enabled: usable && !worktree.current,
          action: () => onOpen(worktree.path, true),
        },
        { item: "Separator" as const },
        {
          id: "worktree-reveal",
          text: t("file.revealInFinder"),
          enabled: !worktree.prunable,
          action: () =>
            void revealItemInDir(worktree.path).catch((cause) =>
              showToast({ text: String(cause), error: true }),
            ),
        },
        {
          id: "worktree-copy-path",
          text: t("worktrees.copyPath"),
          action: () => copyPath(worktree.path),
        },
        { item: "Separator" as const },
        ...(worktree.prunable && worktree.locked === null
          ? [
              {
                id: "worktree-prune",
                text: t("worktrees.pruneMenu"),
                enabled: !blocked,
                action: () => open({ kind: "prune" }),
              },
            ]
          : []),
        worktree.locked !== null
          ? {
              id: "worktree-unlock",
              text: t("worktrees.unlock"),
              enabled: !busy,
              action: () => void unlock(worktree),
            }
          : {
              id: "worktree-lock",
              text: t("worktrees.lockMenu"),
              enabled: !busy && !worktree.main,
              action: () => open({ kind: "lock", worktree }),
            },
        {
          id: "worktree-remove",
          text: worktree.main
            ? t("worktrees.cannotRemoveMain")
            : worktree.locked !== null
              ? t("worktrees.unlockToRemove")
              : worktree.current
                ? t("worktrees.removeCurrentMenu")
                : t("worktrees.removeMenu"),
          enabled: removable,
          action: () => open({ kind: "remove", worktree }),
        },
      ],
    })
      .then((menu) =>
        menu.popup(new LogicalPosition(...toWindowPoint(event.clientX, event.clientY))),
      )
      .catch((cause) => showToast({ text: String(cause), error: true }))
      .finally(() => setMenuFor(null));
  };

  const row = (worktree: Worktree) => {
    const name = folderName(worktree.path);
    const state = [
      worktree.current ? t("worktrees.state.current") : "",
      worktree.changes ? t("worktrees.state.changes", { count: worktree.changes }) : "",
      worktree.locked !== null
        ? worktree.locked
          ? t("worktrees.state.lockedReason", { reason: worktree.locked })
          : t("worktrees.state.locked")
        : "",
      worktree.prunable ? t("worktrees.state.missing") : "",
    ].filter(Boolean);
    const title = [worktree.path, ...state].join("\n");
    const openable = !worktree.current && !worktree.prunable && !worktree.bare;
    const removable =
      !blocked &&
      !worktree.main &&
      worktree.locked === null &&
      !worktree.prunable &&
      (!worktree.current || !!mainWorktree);
    return (
      <div
        key={worktree.path}
        className={`reference-row worktree-row${worktree.current ? " sidebar-selected" : ""}${worktree.prunable ? " is-stale" : ""}${menuFor === worktree.path ? " is-menu" : ""}`}
        style={
          { "--lane": worktree.branch ? lane(worktree.branch) : "var(--muted)" } as CSSProperties
        }
        onContextMenu={(event) => showMenu(event, worktree)}
      >
        <button
          className="sidebar-row"
          title={title}
          onDoubleClick={() => {
            if (openable) onOpen(worktree.path, false);
          }}
          onClick={(event) => {
            if (worktree.prunable && worktree.locked === null && !blocked) open({ kind: "prune" });
            else if (openable && (event.metaKey || event.ctrlKey)) onOpen(worktree.path, true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && openable) {
              event.preventDefault();
              onOpen(worktree.path, event.metaKey || event.ctrlKey);
            }
            if ((event.key === "Delete" || event.key === "Backspace") && removable) {
              event.preventDefault();
              open({ kind: "remove", worktree });
            }
          }}
        >
          <Icon name="folder-git-2" size={14} />
          {worktree.branch ? (
            <span className="worktree-name">{worktree.branch}</span>
          ) : (
            <span className="worktree-name is-detached">
              HEAD <code>{worktree.head.slice(0, 7)}</code>
            </span>
          )}
          <span className="worktree-folder">{worktree.main ? t("worktrees.main") : name}</span>
          <span className="worktree-meta">
            {!!worktree.changes && (
              <span
                className="worktree-changes"
                aria-label={t("worktrees.state.changes", { count: worktree.changes })}
              >
                {worktree.changes}
              </span>
            )}
            {worktree.locked !== null && (
              <span aria-label={t("worktrees.state.locked")}>
                <Icon name="lock" size={12} />
              </span>
            )}
            {worktree.prunable && (
              <span className="worktree-warning" aria-label={t("worktrees.state.missing")}>
                <Icon name="triangle-alert" size={12} />
              </span>
            )}
            {worktree.current && <Icon name="check" size={12} />}
          </span>
        </button>
        {openable && (
          <span className="worktree-actions">
            <button
              className="icon-button"
              aria-label={t("worktrees.openNamed", { name })}
              title={t("worktrees.switchHere")}
              onClick={() => onOpen(worktree.path, false)}
            >
              <Icon name="arrow-right" size={13} />
            </button>
            <button
              className="icon-button"
              aria-label={t("worktrees.openInNewTabNamed", { name })}
              title={t("worktrees.openInNewTab")}
              onClick={() => onOpen(worktree.path, true)}
            >
              <Icon name="square-arrow-out-up-right" size={12} />
            </button>
            <button
              className="icon-button"
              aria-label={t("worktrees.copyPath")}
              title={t("worktrees.copyPath")}
              onClick={() => copyPath(worktree.path)}
            >
              <Icon name="copy" size={12} />
            </button>
          </span>
        )}
      </div>
    );
  };

  /** Contextual sub-bar shown only when the repository has more than one worktree. */
  const bar: ReactNode =
    worktrees.length > 1 ? (
      <div className="worktree-bar" role="region" aria-label={t("sidebar.worktreesHeading")}>
        <span className="worktree-bar-label">{t("sidebar.worktreesHeading")}</span>
        <div
          className="worktree-bar-list"
          role="tablist"
          aria-label={t("sidebar.worktreesHeading")}
        >
          {usableWorktrees.map((worktree) => {
            const name = folderName(worktree.path);
            const label = worktree.branch ?? `HEAD ${worktree.head.slice(0, 7)}`;
            const state = [
              worktree.path,
              worktree.changes ? t("worktrees.state.changes", { count: worktree.changes }) : "",
              worktree.locked !== null
                ? worktree.locked
                  ? t("worktrees.state.lockedReason", { reason: worktree.locked })
                  : t("worktrees.state.locked")
                : "",
            ]
              .filter(Boolean)
              .join("\n");
            return (
              <button
                key={worktree.path}
                type="button"
                role="tab"
                aria-selected={worktree.current}
                className={`worktree-pill${worktree.current ? " is-active" : ""}`}
                style={
                  {
                    "--lane": worktree.branch ? lane(worktree.branch) : "var(--muted)",
                  } as CSSProperties
                }
                title={state}
                disabled={busy}
                onClick={(event) => {
                  if (worktree.current) return;
                  onOpen(worktree.path, event.metaKey || event.ctrlKey);
                }}
                onContextMenu={(event) => showMenu(event, worktree)}
              >
                <span className="worktree-pill-dot" aria-hidden="true" />
                <span className="worktree-pill-name">{label}</span>
                {worktree.main && <span className="worktree-pill-tag">{t("worktrees.main")}</span>}
                {!worktree.main && !worktree.branch && (
                  <span className="worktree-pill-tag">{name}</span>
                )}
                {!!worktree.changes && (
                  <span
                    className="worktree-pill-dirty"
                    aria-label={t("worktrees.state.changes", { count: worktree.changes })}
                  >
                    {worktree.changes}
                  </span>
                )}
                {worktree.locked !== null && <Icon name="lock" size={11} />}
              </button>
            );
          })}
          {missing.length > 0 && (
            <button
              type="button"
              className="worktree-pill is-warning"
              disabled={blocked || !stale.length}
              title={t("worktrees.prune.button", { count: missing.length })}
              onClick={() => open({ kind: "prune" })}
            >
              <Icon name="triangle-alert" size={11} />
              <span>{t("worktrees.bar.pruneShort", { count: missing.length })}</span>
            </button>
          )}
          <button
            type="button"
            className="worktree-bar-add"
            disabled={blocked}
            aria-label={t("worktrees.create.title")}
            title={t("worktrees.create.title")}
            onClick={() => open({ kind: "create", source: null })}
          >
            <Icon name="plus" size={12} />
          </button>
        </div>
        {canRemoveCurrent && currentWorktree && (
          <button
            type="button"
            className="worktree-bar-remove"
            disabled={blocked}
            title={t("worktrees.bar.removeCurrentHint")}
            onClick={() => open({ kind: "remove", worktree: currentWorktree })}
          >
            <Icon name="trash-2" size={12} />
            <span>{t("worktrees.bar.removeCurrent")}</span>
          </button>
        )}
      </div>
    ) : null;

  const sidebar: ReactNode = (
    <LayoutDetails section="refs:worktrees" className="reference-section worktree-section">
      <summary>
        <Icon name="chevron-down" size={12} />
        {t("sidebar.worktreesHeading")}{" "}
        <span className="worktree-count">{worktrees.length || ""}</span>
        <span className="worktree-heading-actions">
          {missing.length > 0 && (
            <button
              type="button"
              className="icon-button"
              disabled={blocked || !stale.length}
              aria-label={t("worktrees.prune.button", { count: missing.length })}
              title={t("worktrees.prune.button", { count: missing.length })}
              onClick={(event) => {
                event.preventDefault();
                open({ kind: "prune" });
              }}
            >
              <Icon name="eraser" size={13} />
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            disabled={blocked}
            aria-label={t("worktrees.create.title")}
            title={t("worktrees.create.title")}
            onClick={(event) => {
              event.preventDefault();
              open({ kind: "create", source: null });
            }}
          >
            <Icon name="plus" size={14} />
          </button>
        </span>
      </summary>
      {loading && <Skeleton rows={1} label={t("worktrees.loading")} />}
      {error ? (
        <p className="sidebar-empty" role="alert">
          {message(error)}
        </p>
      ) : (
        worktrees.map(row)
      )}
    </LayoutDetails>
  );

  const props = {
    repositoryPath,
    busy,
    operation,
    onBusyChange,
    onRefresh,
    onClose: () => setPrompt(null),
  };
  const dialogs: ReactNode =
    prompt?.kind === "create" ? (
      <CreateWorktreeDialog
        {...props}
        source={prompt.source}
        initialBranch={prompt.initialBranch}
        refs={refs}
        worktrees={worktrees}
        onCreated={(path, newTab) => {
          if (newTab !== null) onOpen(path, newTab);
        }}
      />
    ) : prompt?.kind === "remove" ? (
      <RemoveWorktreeDialog
        {...props}
        worktree={prompt.worktree}
        fallbackPath={mainWorktree?.path ?? null}
        hasTerminals={hasWorktreeTerminals?.(prompt.worktree.path) ?? false}
        onBeforeRemove={onBeforeRemove}
        onRemoved={(removedPath, switchToPath) => onRemoved?.(removedPath, switchToPath)}
      />
    ) : prompt?.kind === "lock" ? (
      <LockWorktreeDialog {...props} worktree={prompt.worktree} />
    ) : prompt?.kind === "prune" ? (
      <PruneWorktreesDialog {...props} worktrees={worktrees} />
    ) : null;

  const cycleWorktree = (direction: 1 | -1 = 1) => {
    if (usableWorktrees.length < 2 || busy) return;
    const index = usableWorktrees.findIndex((worktree) => worktree.current);
    const next =
      usableWorktrees[(index + direction + usableWorktrees.length) % usableWorktrees.length];
    if (next && !next.current) onOpen(next.path, false);
  };

  return {
    worktrees,
    usableWorktrees,
    currentWorktree,
    bar,
    sidebar,
    dialogs,
    wips: worktreeWips(worktrees),
    create: (source: WorktreeSource | null, initialBranch?: string) => {
      if (!blocked) open({ kind: "create", source, initialBranch });
    },
    removeCurrent: () => {
      if (!blocked && canRemoveCurrent && currentWorktree)
        open({ kind: "remove", worktree: currentWorktree });
    },
    cycleWorktree,
    disabled: blocked,
  };
}
