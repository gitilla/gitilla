import { useEffect, useId, useRef } from "react";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import "./RepositoryDialogs.css";
import "./ConfirmDialog.css";

export type BranchWorktree = { path: string; head: string; prunable: boolean; locked: boolean };

/** Git keeps a branch in one worktree at a time, so checking it out here offers the ways around that instead of Git's raw error. */
export default function BranchWorktreeDialog({
  name,
  worktree,
  busy,
  onOpen,
  onDetach,
  onPrune,
  onClose,
}: {
  name: string;
  worktree: BranchWorktree;
  busy: boolean;
  onOpen: () => void;
  onDetach: () => void;
  onPrune: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => {
      dialog.current?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const stale = worktree.prunable;
  return (
    <dialog
      className="git-dialog confirm-dialog"
      ref={dialog}
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="dialog-header">
        <span className="dialog-glyph">
          <Icon name="layers" size={14} />
        </span>
        <h2 id={id}>{t("branch.worktree.title", { name })}</h2>
      </header>
      <p id={`${id}-description`}>
        {t(stale ? "branch.worktree.staleDescription" : "branch.worktree.description", {
          name,
          path: worktree.path,
        })}
      </p>
      {stale && worktree.locked && (
        <p className="dialog-note is-warning">
          <Icon name="info" size={14} />
          {t("branch.worktree.locked")}
        </p>
      )}
      {!stale && (
        <p className="dialog-note">
          <Icon name="info" size={14} />
          {t("branch.worktree.detachHint")}
        </p>
      )}
      <footer>
        <button type="button" disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </button>
        <span className="dialog-spacer" />
        <button type="button" disabled={busy || !worktree.head} onClick={onDetach}>
          {t("branch.worktree.detach")}
        </button>
        {stale ? (
          <button
            type="button"
            className="primary"
            autoFocus
            disabled={busy || worktree.locked}
            onClick={onPrune}
          >
            {t("branch.worktree.prune")}
          </button>
        ) : (
          <button type="button" className="primary" autoFocus disabled={busy} onClick={onOpen}>
            {t("branch.worktree.open")}
          </button>
        )}
      </footer>
    </dialog>
  );
}
