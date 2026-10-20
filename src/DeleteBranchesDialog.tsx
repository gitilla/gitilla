import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { branchColorIndex, remoteBranchName } from "./graph";
import "./RepositoryDialogs.css";

export type BranchKey = `${"local" | "remote"}:${string}`;
const unmergedPrefix = "Branch non uniti nel branch corrente: ";

export default function DeleteBranchesDialog({ branches, repositoryPath, busy, operation, onBusyChange, onClose, onRefresh }: {
  branches: BranchKey[]; repositoryPath: string; busy: boolean; operation: { current: boolean };
  onBusyChange: (busy: boolean) => void; onClose: (deleted: boolean) => void; onRefresh: () => void;
}) {
  const { t, message } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [unmerged, setUnmerged] = useState<string[]>([]);
  const [force, setForce] = useState(false);
  const [error, setError] = useState("");
  const remote = branches.some((key) => key.startsWith("remote:"));
  useEffect(() => { const element = dialog.current!; const previous = document.activeElement as HTMLElement | null; element.showModal(); return () => { element.close(); previous?.focus(); }; }, []);
  return <dialog ref={dialog} className="git-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!operation.current) onClose(false); }} onKeyDown={(event) => event.stopPropagation()}>
    <form aria-busy={busy} onSubmit={async (event) => {
      event.preventDefault(); if (operation.current || busy) return;
      operation.current = true; onBusyChange(true); setError("");
      let deleted = false;
      try {
        await invoke("repository_delete_branches", { path: repositoryPath, branches, force, confirmed: true });
        deleted = true;
      } catch (cause) {
        const text = String(cause);
        if (text.startsWith(unmergedPrefix)) setUnmerged(text.slice(unmergedPrefix.length).split(", "));
        else setError(text);
      } finally { operation.current = false; onBusyChange(false); onRefresh(); }
      if (deleted) { showToast({ text: t("branchDelete.deletedCount", { count: branches.length }) }); onClose(true); }
    }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="trash-2" size={14} /></span><div>
        <h2 id={titleId}>{branches.length === 1 ? t("branchDelete.title") : t("branchDelete.titleMany", { count: branches.length })}</h2>
        <p>{t("common.cannotBeUndone")}</p>
      </div></header>
      <fieldset disabled={busy}>
        <ul className="branch-delete-list">{branches.map((key) => { const [kind, ...parts] = key.split(":"); const name = parts.join(":"); return <li key={key}><span className="ref-dot" style={{ "--lane": `var(--lane-${branchColorIndex(kind === "remote" ? remoteBranchName(name) : name)})` } as CSSProperties} /><span className="ref-name">{name}</span>{kind === "remote" && <small>{t("common.remoteLower")}</small>}</li>; })}</ul>
        {remote && <p className="dialog-note is-warning"><Icon name="info" size={14} />{t("branchDelete.remoteWarning")}</p>}
        {unmerged.length > 0 && <p className="dialog-note is-danger" role="alert"><Icon name="info" size={14} />{unmerged.length === 1 ? t("branchDelete.unmergedOne", { name: unmerged[0] }) : t("branchDelete.unmergedMany", { names: unmerged.join(", ") })}</p>}
        {unmerged.length > 0 && <label className="reset-mode is-danger"><input type="checkbox" checked={force} onChange={(event) => setForce(event.target.checked)} /><span>{t(unmerged.length === 1 ? "branchDelete.deleteAnyway" : "branchDelete.deleteUnmergedAnyway")}</span></label>}
        {error && <p className="error" role="alert">{message(error)}</p>}
        <footer><span className="dialog-spacer" /><button type="button" onClick={() => onClose(false)}>{t("common.cancel")}</button><button className="dialog-danger" autoFocus disabled={unmerged.length > 0 && !force}>{busy ? t("common.pleaseWait") : t("common.delete")}</button></footer>
      </fieldset>
    </form>
  </dialog>;
}
