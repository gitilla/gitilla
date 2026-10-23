import { useEffect, useId, useRef } from "react";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import "./RepositoryDialogs.css";
import "./ConfirmDialog.css";

export type CheckoutRequest = { action: "checkout" | "create"; kind: string; name: string; newName: string };
export type BlockedCheckout = { label: string; request: CheckoutRequest };

// The backend recognises Git's refusal in the C locale and reports it with this prefix.
const localChangesError = "Le modifiche locali bloccano il checkout.\n";
export const blockedByLocalChanges = (error: unknown) => String(error).startsWith(localChangesError);

/** Local changes that the checkout would overwrite can be stashed first, and optionally reapplied on the target. */
export default function CheckoutStashDialog({ label, changes, busy, onStash, onClose }: { label: string; changes: number; busy: boolean; onStash: (reapply: boolean) => void; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => { dialog.current?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  return <dialog className="git-dialog confirm-dialog checkout-stash-dialog" ref={dialog} aria-labelledby={id} aria-describedby={`${id}-description`} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
    <header className="dialog-header"><span className="dialog-glyph"><Icon name="archive" size={14} /></span><h2 id={id}>{t("branch.stash.title")}</h2></header>
    <p id={`${id}-description`}>{changes > 0 ? t("branch.stash.descriptionCount", { name: label, count: changes }) : t("branch.stash.description", { name: label })}</p>
    <p className="dialog-note"><Icon name="info" size={14} />{t("branch.stash.reapplyHint")}</p>
    <footer>
      <button type="button" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
      <span className="dialog-spacer" />
      <button type="button" disabled={busy} onClick={() => onStash(false)}>{t("branch.stash.keep")}</button>
      <button type="button" className="primary" autoFocus disabled={busy} onClick={() => onStash(true)}>{t("branch.stash.reapply")}</button>
    </footer>
  </dialog>;
}
