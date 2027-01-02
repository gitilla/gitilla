import { useEffect, useId, useRef, useState } from "react";
import { requestUndo } from "./UndoControls";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import "./RepositoryDialogs.css";

type SquashPreview = {
  commits: { id: string; subject: string }[];
  summary: string;
  description: string;
  head: string;
  branch: string | null;
  descendants: number;
  pushed: string[];
};

/** Squash: one commit into its parent, or consecutive commits into one, with an editable message. */
export default function SquashDialog({
  commitIds,
  repositoryPath,
  busy,
  operation,
  onBusyChange,
  onClose,
  onRefresh,
  onSquashed,
}: {
  commitIds: string[];
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
  onSquashed: (id: string) => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const summaryInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<SquashPreview | null>(null);
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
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
    let current = true;
    invoke<SquashPreview>("repository_squash_preview", { path: repositoryPath, commitIds })
      .then((value) => {
        if (!current) return;
        setPreview(value);
        setSummary(value.summary);
        setDescription(value.description);
        requestAnimationFrame(() => summaryInput.current?.select());
      })
      .catch((cause) => {
        if (current) setError(String(cause));
      });
    return () => {
      current = false;
    };
  }, [repositoryPath, commitIds]);
  const pushed = preview?.pushed ?? [];
  return (
    <dialog
      ref={dialog}
      className="git-dialog reword-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!operation.current) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={busy || !preview}
        onSubmit={async (event) => {
          event.preventDefault();
          if (operation.current || busy || !preview) return;
          operation.current = true;
          onBusyChange(true);
          setError("");
          let squashed: string | null = null;
          try {
            const result = await invoke<{ id: string; head: string }>("repository_squash", {
              path: repositoryPath,
              commitIds: preview.commits.map((commit) => commit.id),
              summary,
              description,
              expectedHead: preview.head,
              confirmed: pushed.length > 0,
            });
            squashed = result.id;
          } catch (cause) {
            setError(String(cause));
          } finally {
            operation.current = false;
            onBusyChange(false);
            onRefresh();
          }
          if (squashed) {
            showToast({
              text: t("squash.done", { count: preview.commits.length }),
              action: { label: "undo.undo", run: () => requestUndo(repositoryPath, "squash") },
            });
            onSquashed(squashed);
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="git-merge" size={14} />
          </span>
          <div>
            <h2 id={titleId}>
              {commitIds.length > 1
                ? t("squash.titleCount", { count: commitIds.length })
                : t("squash.intoParentTitle")}
            </h2>
            <p>{t("squash.commitsOnBranch", { branch: preview?.branch ?? "HEAD" })}</p>
          </div>
        </header>
        {preview && (
          <ol className="cherry-pick-commits">
            {preview.commits.map((commit) => (
              <li key={commit.id}>
                <code>{commit.id.slice(0, 7)}</code> {commit.subject}
              </li>
            ))}
          </ol>
        )}
        <fieldset disabled={busy || !preview}>
          <label className="dialog-field">
            {t("reword.summary")}
            <input
              ref={summaryInput}
              required
              value={summary}
              onChange={(event) => setSummary(event.target.value.replace(/[\r\n]+/g, " "))}
              autoComplete="off"
            />
          </label>
          <label className="dialog-field">
            {t("reword.description")}
            <textarea
              rows={6}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
          </label>
          <p className="dialog-note">
            <Icon name="info" size={14} />
            {!preview?.descendants
              ? t("squash.keepsFiles")
              : preview.descendants === 1
                ? t("squash.rewritesDescendant")
                : t("squash.rewritesDescendants", { count: preview.descendants })}
          </p>
          {pushed.length > 0 && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("squash.pushedWarning", { remotes: pushed.join(", ") })}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {message(error)}
            </p>
          )}
          <footer>
            <span className="dialog-spacer" />
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button
              className={pushed.length ? "dialog-danger" : "primary"}
              disabled={!summary.trim() || !preview}
            >
              {busy
                ? t("common.pleaseWait")
                : pushed.length
                  ? t("reword.saveAnyway")
                  : t("squash.submit")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
