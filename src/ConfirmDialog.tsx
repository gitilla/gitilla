import { useEffect, useId, useRef } from "react";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import "./RepositoryDialogs.css";
import "./ConfirmDialog.css";

export default function ConfirmDialog({
  title,
  description,
  confirm,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  confirm: string;
  busy: boolean;
  onConfirm: () => void;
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
    >
      <header className="dialog-header">
        <span className="dialog-glyph">
          <Icon name="info" size={14} />
        </span>
        <h2 id={id}>{title}</h2>
      </header>
      <p id={`${id}-description`}>{description}</p>
      <footer>
        <button type="button" autoFocus disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button type="button" className="terminal-danger" disabled={busy} onClick={onConfirm}>
          {confirm}
        </button>
      </footer>
    </dialog>
  );
}
