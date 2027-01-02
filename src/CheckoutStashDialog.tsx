import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./WorkspaceControls";
import { decodeMessage, useI18n } from "./i18n";
import "./RepositoryDialogs.css";
import "./ConfirmDialog.css";

export type CheckoutRequest = {
  action: "checkout" | "create";
  kind: string;
  name: string;
  newName: string;
};
export type BlockedCheckout = { label: string; request: CheckoutRequest };

// The backend recognises Git's refusal in the C locale and reports it with this message.
export const blockedByLocalChanges = (error: unknown) =>
  decodeMessage(error)?.key === "branch.error.localChanges";

/** Local changes that the checkout would overwrite can be stashed first, and optionally reapplied on the target. */
export default function CheckoutStashDialog({
  label,
  changes,
  busy,
  onStash,
  onClose,
}: {
  label: string;
  changes: number;
  busy: boolean;
  onStash: (reapply: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  // Bringing the changes along is what switching branch usually means, so it is the default.
  const [reapply, setReapply] = useState(true);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => {
      dialog.current?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const choices = [
    [true, t("branch.stash.reapply", { name: label }), t("branch.stash.reapplyHint")],
    [false, t("branch.stash.keep"), t("branch.stash.keepHint")],
  ] as const;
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
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onStash(reapply);
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="archive" size={14} />
          </span>
          <h2 id={id}>{t("branch.stash.title")}</h2>
        </header>
        <p id={`${id}-description`}>
          {changes > 0
            ? t("branch.stash.descriptionCount", { name: label, count: changes })
            : t("branch.stash.description", { name: label })}
        </p>
        <div
          className="reset-modes checkout-stash-choices"
          role="radiogroup"
          aria-label={t("branch.stash.choice")}
        >
          {choices.map(([value, title, hint]) => (
            <label key={String(value)} className="reset-mode">
              <input
                type="radio"
                name="checkout-stash"
                checked={reapply === value}
                onChange={() => setReapply(value)}
                autoFocus={value === reapply}
              />
              <span>
                <strong>{title}</strong>
                <small>{hint}</small>
              </span>
            </label>
          ))}
        </div>
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <span className="dialog-spacer" />
          <button type="submit" className="primary" disabled={busy}>
            {t("branch.checkoutTitle")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
