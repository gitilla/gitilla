import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { ignorePatterns, type IgnoreScope } from "./worktree";
import "./RepositoryDialogs.css";

const scopes: IgnoreScope[] = ["file", "extension", "folder"];

export default function IgnoreDialog({
  paths,
  busy,
  onClose,
  onIgnore,
}: {
  paths: string[];
  busy: boolean;
  onClose: () => void;
  onIgnore: (patterns: string[], untrack: boolean) => Promise<void>;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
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
  const options = scopes
    .map((scope) => [scope, ignorePatterns(paths, scope)] as const)
    .filter(([, patterns]) => patterns.length > 0);
  const [scope, setScope] = useState<IgnoreScope>("file");
  const [error, setError] = useState("");
  const patterns = options.find(([value]) => value === scope)?.[1] ?? [];
  const labels: Record<IgnoreScope, string> = {
    file: paths.length === 1 ? "ignore.scope.file" : "ignore.scope.files",
    extension: "ignore.scope.extension",
    folder: "ignore.scope.folder",
  };
  const submit = async (untrack: boolean) => {
    setError("");
    try {
      await onIgnore(patterns, untrack);
      onClose();
    } catch (cause) {
      setError(String(cause));
    }
  };
  return (
    <dialog
      ref={dialog}
      className="git-dialog ignore-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(false);
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="eye-off" size={14} />
          </span>
          <div>
            <h2 id={titleId}>{t("ignore.title")}</h2>
            <p>{t("ignore.description")}</p>
          </div>
        </header>
        <fieldset disabled={busy}>
          <div className="reset-modes" role="radiogroup" aria-label={t("ignore.scope")}>
            {options.map(([value, list]) => (
              <label key={value} className="reset-mode">
                <input
                  type="radio"
                  name={`${titleId}-scope`}
                  checked={scope === value}
                  onChange={() => setScope(value)}
                />
                <span>
                  <strong>{t(labels[value], { count: paths.length })}</strong>
                  <small className="ignore-patterns">
                    {list.map((pattern) => (
                      <code key={pattern}>{pattern}</code>
                    ))}
                  </small>
                </span>
              </label>
            ))}
          </div>
          <p className="dialog-note">
            <Icon name="info" size={14} />
            {t("ignore.untrackHint")}
          </p>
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
            <button type="button" onClick={() => void submit(true)}>
              {t("ignore.ignoreAndUntrack")}
            </button>
            <button className="primary" autoFocus>
              {busy ? t("common.pleaseWait") : t("ignore.ignore")}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
