import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import "./RepositoryDialogs.css";

// Mirrors the refname rules Git checks for `refs/remotes/<name>/…`; the backend runs the real check.
const invalidRemoteName = (name: string) => !name || name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock") || name.includes("..") || name.includes("//") || name.includes("@{") || name === "@" || /[\s~^:?*[\\\x00-\x1f\x7f]/.test(name) || name.split("/").some((part) => part.startsWith("."));

export default function RenameRemoteDialog({ remote, remotes, repositoryPath, busy, operation, onBusyChange, onClose, onRefresh }: {
  remote: string; remotes: string[]; repositoryPath: string; busy: boolean; operation: { current: boolean };
  onBusyChange: (busy: boolean) => void; onClose: () => void; onRefresh: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(remote);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLInputElement>("input")?.select();
    return () => { element.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  const newName = name.trim();
  const problem = newName === remote ? "" : invalidRemoteName(newName) ? t("remote.error.invalidName") : remotes.includes(newName) ? t("remote.error.nameTaken", { name: newName }) : "";
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!operation.current) onClose(); }} onKeyDown={(event) => event.stopPropagation()}>
    <form aria-busy={busy} onSubmit={async (event) => {
      event.preventDefault(); if (operation.current || busy || problem || newName === remote) return;
      operation.current = true; onBusyChange(true); setError("");
      try { await invoke("repository_rename_remote", { path: repositoryPath, name: remote, newName }); onClose(); }
      catch (cause) { setError(String(cause)); }
      finally { operation.current = false; onBusyChange(false); onRefresh(); }
    }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="square-pen" size={14} /></span><div>
        <h2 id={titleId}>{t("remote.renameTitle")}</h2>
        <p><code>{remote}</code></p>
      </div></header>
      <fieldset disabled={busy}>
        <label className="dialog-field">{t("remote.newName")}<input required value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!problem} /></label>
        <p className="dialog-note"><Icon name="info" size={14} />{t("remote.renameHint")}</p>
        {(problem || error) && <p className="error" role="alert">{problem || message(error)}</p>}
        <footer><span className="dialog-spacer" /><button type="button" onClick={onClose}>{t("common.cancel")}</button><button className="primary" disabled={!!problem || newName === remote}>{busy ? t("common.pleaseWait") : t("common.rename")}</button></footer>
      </fieldset>
    </form>
  </dialog>;
}
