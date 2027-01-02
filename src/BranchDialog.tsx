import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GitRef } from "./HistoryGraph";
import type { BranchWorktree } from "./BranchWorktreeDialog";
import { blockedByLocalChanges, type BlockedCheckout } from "./CheckoutStashDialog";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { branchColorIndex, remoteBranchName } from "./graph";
import { fuzzyMatch } from "./fuzzy";
import { modifierKey } from "./keyboard";
import "./RepositoryDialogs.css";

export const resetModeNames = ["soft", "mixed", "hard"] as const;
export type ResetMode = (typeof resetModeNames)[number];
export type BranchRequest = {
  action: "create" | "checkout" | "rename" | "tag" | "reset";
  kind: string;
  name: string;
  mode?: ResetMode;
  initialName?: string;
};
type Action = BranchRequest["action"];
type Choice = { kind: string; name: string; current?: boolean };

const labels: Record<Action, string> = {
  create: "branch.create",
  checkout: "branch.checkoutTitle",
  rename: "branch.rename",
  tag: "tag.create",
  reset: "reset.toCommit",
};
const icons: Record<Action, string> = {
  create: "plus",
  checkout: "git-branch",
  rename: "square-pen",
  tag: "tag",
  reset: "undo-2",
};
const resetModes = {
  soft: ["Soft", "reset.softHint"],
  mixed: ["Mixed", "reset.mixedHint"],
  hard: ["Hard", "reset.hardHint"],
} as const;
type ResetPreview = { from: string | null; to: string; leaving: number; arriving: number };
const keyOf = (choice: Choice) => `${choice.kind}:${choice.name}`;
const laneOf = (choice: Choice) =>
  choice.kind === "local"
    ? `var(--lane-${branchColorIndex(choice.name)})`
    : choice.kind === "remote"
      ? `var(--lane-${branchColorIndex(remoteBranchName(choice.name))})`
      : "var(--lane-muted)";

export default function BranchDialog({
  request,
  references,
  repositoryPath,
  busy,
  operation,
  localChanges = 0,
  onBusyChange,
  onClose,
  onRefresh,
  onCheckout,
  onBranchInWorktree,
  onLocalChanges,
}: {
  request: BranchRequest;
  references: GitRef[];
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  localChanges?: number;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
  onCheckout: () => void;
  onBranchInWorktree?: (name: string, worktree: BranchWorktree) => void;
  onLocalChanges?: (blocked: BlockedCheckout) => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const listId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const currentBranch = references.find((ref) => ref.kind === "local" && ref.current);
  const choices: Choice[] = references.filter(
    (ref) =>
      ["local", "remote", "tag"].includes(ref.kind) &&
      !(ref.kind === "remote" && ref.name.endsWith("/HEAD")),
  );
  if (request.kind === "commit") choices.push({ kind: "commit", name: request.name });
  const [action, setAction] = useState<Action>(request.action);
  // Opening checkout on the current branch preselects the next one, so Enter does something useful.
  const [source, setSource] = useState(() =>
    request.action === "checkout" &&
    request.kind === "local" &&
    request.name === currentBranch?.name
      ? keyOf(choices.find((ref) => !(ref.kind === "local" && ref.current)) ?? request)
      : `${request.kind}:${request.name}`,
  );
  const [name, setName] = useState<string>(
    request.action === "reset" ? (request.mode ?? "mixed") : (request.initialName ?? ""),
  );
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const commitOnly = action === "tag" || action === "reset";
  const [kind, ...parts] = source.split(":");
  const reference = parts.join(":");
  const options: Choice[] = [
    ...(action === "create" ? [{ kind: "head", name: "HEAD" }] : []),
    ...choices.filter((ref) => action !== "rename" || ref.kind === "local"),
  ];
  const visible = options
    .flatMap((choice) => {
      const match = fuzzyMatch(choice.name, filter);
      return match ? [{ choice, match }] : [];
    })
    .sort((a, b) => (filter ? b.match.score - a.match.score : 0));
  const groups = [
    ["local", t("branch.local")],
    ["remote", t("branch.remote")],
    ["tag", t("tag.plural")],
    ["head", "HEAD"],
    ["commit", t("common.commit")],
  ] as const;
  // A reset opens on the chosen mode, so focus and selection point at the same option.
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    const input = element.querySelector<HTMLInputElement>(
      request.action === "reset" ? "input[name=reset-mode]:checked" : "input",
    );
    input?.focus();
    if (request.initialName && input && input.type !== "radio") input.select();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);
  const [resetPreview, setResetPreview] = useState<ResetPreview | null>(null);
  useEffect(() => {
    if (request.action !== "reset") return;
    let current = true;
    invoke<ResetPreview>("repository_reset_preview", { path: repositoryPath, target: request.name })
      .then((value) => {
        if (current) setResetPreview(value);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [repositoryPath, request]);
  useEffect(() => {
    document.getElementById(`${listId}-${source}`)?.scrollIntoView({ block: "nearest" });
  }, [listId, source]);
  const switchAction = (next: Action) => {
    setAction(next);
    setError("");
    if ((next === "rename" && kind !== "local") || (next === "checkout" && kind === "head")) {
      const target =
        currentBranch ??
        references.find((r) => r.kind === "local") ??
        (next === "checkout" ? choices[0] : undefined);
      setSource(target ? keyOf(target) : "local:");
    }
  };
  const move = (step: number) => {
    if (!visible.length) return;
    const index = visible.findIndex(({ choice }) => keyOf(choice) === source);
    setSource(keyOf(visible[(index + step + visible.length) % visible.length].choice));
  };
  const detail = (choice: Choice) =>
    choice.current
      ? t("branch.currentLower")
      : action !== "checkout"
        ? null
        : choice.kind === "remote"
          ? t("branch.createLocalLower")
          : choice.kind === "tag" || choice.kind === "commit"
            ? t("branch.detachedHead")
            : null;
  const subject =
    action === "create" && reference === "HEAD"
      ? (currentBranch?.name ?? "HEAD")
      : kind === "commit"
        ? reference.slice(0, 8)
        : reference;
  const danger = action === "reset" && name === "hard";
  const nameField = (
    <label className="dialog-field">
      {t(action === "rename" ? "branch.newName" : "branch.name")}
      <input
        required
        value={name}
        onChange={(event) => setName(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder="feature/…"
      />
    </label>
  );
  return (
    <dialog
      ref={dialog}
      className="git-dialog branch-dialog"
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
          if (operation.current || busy) return;
          operation.current = true;
          onBusyChange(true);
          setError("");
          try {
            // Choosing Hard and pressing the danger button is the confirmation the backend asks for.
            await invoke("repository_branch", {
              path: repositoryPath,
              action,
              kind,
              name: reference,
              newName: name,
              confirmed: danger,
            });
            if (action !== "rename" && action !== "tag") onCheckout();
            onClose();
          } catch (cause) {
            if (
              (action === "checkout" || action === "create") &&
              onLocalChanges &&
              blockedByLocalChanges(cause)
            ) {
              onClose();
              onLocalChanges({
                label: action === "create" ? name : subject,
                request: { action, kind, name: reference, newName: name },
              });
              return;
            }
            const worktree =
              action === "checkout" && kind === "local" && onBranchInWorktree
                ? await invoke<BranchWorktree | null>("repository_branch_worktree", {
                    path: repositoryPath,
                    name: reference,
                  }).catch(() => null)
                : null;
            if (worktree) {
              onClose();
              onBranchInWorktree!(reference, worktree);
            } else setError(String(cause));
          } finally {
            operation.current = false;
            onBusyChange(false);
            onRefresh();
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name={icons[action]} size={14} />
          </span>
          <div>
            <h2 id={titleId}>
              {action === "reset" && currentBranch
                ? t("reset.branchTitle", { name: currentBranch.name })
                : t(labels[action])}
            </h2>
            <p>
              {commitOnly ? (
                <>
                  {t("branch.toCommit")} <code>{request.name.slice(0, 8)}</code>
                </>
              ) : action === "create" ? (
                <>
                  {t("branch.from")}{" "}
                  <code style={{ "--lane": laneOf({ kind, name: subject }) } as CSSProperties}>
                    {subject}
                  </code>
                </>
              ) : currentBranch ? (
                <>
                  {t("branch.youAreOn")}{" "}
                  <code style={{ "--lane": laneOf(currentBranch) } as CSSProperties}>
                    {currentBranch.name}
                  </code>
                </>
              ) : (
                t("branch.detachedHead")
              )}
            </p>
          </div>
        </header>
        <fieldset disabled={busy}>
          {!commitOnly && (
            <div className="dialog-segments" role="group" aria-label={t("branch.operation")}>
              {(["checkout", "create", "rename"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={action === value}
                  onClick={() => switchAction(value)}
                >
                  {t(value === "rename" ? "common.rename" : labels[value])}
                </button>
              ))}
            </div>
          )}
          {action === "create" && nameField}
          {!commitOnly && (
            <div className="ref-picker">
              {action === "create" && (
                <span className="ref-picker-label">{t("branch.startFrom")}</span>
              )}
              <label className="ref-filter">
                <Icon name="search" size={14} />
                <span className="sr-only">
                  {t(action === "create" ? "branch.startFrom" : "branch.reference")}
                </span>
                <input
                  ref={filterInput}
                  value={filter}
                  placeholder={t(
                    action === "create" ? "branch.filterPlaceholder" : "branch.searchPlaceholder",
                  )}
                  autoComplete="off"
                  spellCheck={false}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-activedescendant={`${listId}-${source}`}
                  onChange={(event) => {
                    setFilter(event.target.value);
                    const first = options.find((choice) =>
                      fuzzyMatch(choice.name, event.target.value),
                    );
                    if (first) setSource(keyOf(first));
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      move(event.key === "ArrowUp" ? -1 : 1);
                    }
                  }}
                />
              </label>
              <div
                className="ref-list"
                id={listId}
                role="listbox"
                aria-label={t(action === "create" ? "branch.startFrom" : "branch.reference")}
              >
                {groups.map(([group, title]) => {
                  const items = visible.filter(({ choice }) => choice.kind === group);
                  return (
                    items.length > 0 && (
                      <div role="group" aria-label={title} key={group}>
                        {group !== "head" && group !== "commit" && (
                          <div className="ref-group" aria-hidden="true">
                            {title}
                          </div>
                        )}
                        {items.map(({ choice, match }) => (
                          <div
                            id={`${listId}-${keyOf(choice)}`}
                            key={keyOf(choice)}
                            role="option"
                            aria-selected={keyOf(choice) === source}
                            className={`ref-option${choice.current ? " is-current" : ""}`}
                            onClick={() => setSource(keyOf(choice))}
                            onDoubleClick={(event) => {
                              setSource(keyOf(choice));
                              event.currentTarget.closest("form")?.requestSubmit();
                            }}
                          >
                            <span
                              className="ref-dot"
                              style={{ "--lane": laneOf(choice) } as CSSProperties}
                            />
                            <span className="ref-name">
                              {[...choice.name].map((char, index) =>
                                match.marks.includes(index) ? (
                                  <mark key={index}>{char}</mark>
                                ) : (
                                  char
                                ),
                              )}
                            </span>
                            {detail(choice) && <small>{detail(choice)}</small>}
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
          {action === "reset" && (
            <div className="reset-modes" role="radiogroup" aria-label={t("reset.mode")}>
              {Object.entries(resetModes).map(([value, [label, hint]]) => (
                <label key={value} className={`reset-mode${value === "hard" ? " is-danger" : ""}`}>
                  <input
                    type="radio"
                    name="reset-mode"
                    value={value}
                    checked={name === value}
                    onChange={() => setName(value)}
                  />
                  <span>
                    <strong>{label}</strong>
                    <small>{t(hint)}</small>
                  </span>
                </label>
              ))}
            </div>
          )}
          {action === "reset" && resetPreview && (
            <p className="reset-summary">
              {[
                t("reset.summary", {
                  branch: currentBranch?.name ?? "HEAD",
                  from: resetPreview.from ?? "—",
                  to: resetPreview.to,
                }),
                resetPreview.leaving > 0 &&
                  t("reset.commitsLeave", { count: resetPreview.leaving }),
                resetPreview.arriving > 0 &&
                  t("reset.commitsArrive", { count: resetPreview.arriving }),
                danger && localChanges > 0 && t("reset.filesLoseChanges", { count: localChanges }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {danger && (
            <p className="dialog-note is-danger">
              <Icon name="info" size={14} />
              <span>
                {t("reset.hardWarning", { shortcut: modifierKey === "⌘" ? "⌘Z" : "Ctrl+Z" })}
              </span>
            </p>
          )}
          {action === "tag" && (
            <label className="dialog-field">
              {t("tag.name")}
              <input
                autoFocus
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="v1.0.0"
              />
            </label>
          )}
          {action === "rename" && nameField}
          {action === "checkout" && (kind === "tag" || kind === "commit") && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("branch.detachedHeadWarning")}
            </p>
          )}
          {action === "checkout" && kind === "remote" && (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              {t("branch.trackingWillBeCreated")}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            {!commitOnly && (
              <span className="dialog-hint">
                <kbd>↑</kbd>
                <kbd>↓</kbd>
                {t("common.chooseLower")}
              </span>
            )}
            <span className="dialog-spacer" />
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button
              className={danger ? "dialog-danger" : "primary"}
              disabled={(action !== "checkout" && action !== "reset" && !name.trim()) || !reference}
            >
              {busy ? t("common.pleaseWait") : danger ? t("reset.hardTitle") : t(labels[action])}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
