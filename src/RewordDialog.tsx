import { useEffect, useId, useRef, useState } from "react";
import { requestUndo } from "./UndoControls";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import "./RepositoryDialogs.css";

type RewordPreview = {
  id: string;
  summary: string;
  description: string;
  head: string;
  branch: string | null;
  rewritten: number;
  pushed: string[];
};

export default function RewordDialog({
  commitId,
  repositoryPath,
  busy,
  operation,
  onBusyChange,
  onClose,
  onRefresh,
  onReworded,
}: {
  commitId: string;
  repositoryPath: string;
  busy: boolean;
  operation: { current: boolean };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onRefresh: () => void;
  onReworded: (id: string) => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const summaryInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<RewordPreview | null>(null);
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
    invoke<RewordPreview>("repository_reword_preview", { path: repositoryPath, commitId })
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
  }, [repositoryPath, commitId]);
  const pushed = preview?.pushed ?? [];
  const unchanged =
    !!preview && summary.trim() === preview.summary && description.trim() === preview.description;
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
          let reworded: string | null = null;
          try {
            const result = await invoke<{ id: string; head: string }>("repository_reword", {
              path: repositoryPath,
              commitId: preview.id,
              summary,
              description,
              expectedHead: preview.head,
              confirmed: pushed.length > 0,
            });
            reworded = result.id;
          } catch (cause) {
            setError(String(cause));
          } finally {
            operation.current = false;
            onBusyChange(false);
            onRefresh();
          }
          if (reworded) {
            showToast({
              text: t("reword.done"),
              action: { label: "undo.undo", run: () => requestUndo(repositoryPath, "reword") },
            });
            onReworded(reworded);
          }
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="square-pen" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("reword.title")}</h2>
            <p>
              {t("reword.commitOnBranch", { branch: preview?.branch ?? "HEAD" })}{" "}
              <code>{commitId.slice(0, 8)}</code>
            </p>
          </div>
        </header>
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
          {preview && preview.rewritten > 1 && (
            <p className="dialog-note">
              <Icon name="info" size={14} />
              {preview.rewritten === 2
                ? t("reword.rewritesDescendant")
                : t("reword.rewritesDescendants", { count: preview.rewritten - 1 })}
            </p>
          )}
          {pushed.length > 0 && (
            <p className="dialog-note is-warning">
              <Icon name="info" size={14} />
              {t("reword.pushedWarning", { remotes: pushed.join(", ") })}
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
              disabled={!summary.trim() || unchanged}
            >
              {busy
                ? t("common.pleaseWait")
                : pushed.length
                  ? t("reword.saveAnyway")
                  : t("reword.save")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
