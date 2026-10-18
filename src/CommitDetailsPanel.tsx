import CopyButton from "./CopyButton";
import AccountAvatar from "./AccountAvatar";
import { useI18n } from "./i18n";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChangedFile } from "./worktree";
import { StatusIcon } from "./WorktreePanel";
import { Icon } from "./WorkspaceControls";
import { ignoresShortcuts, nextItemIndex } from "./keyboard";
import "./CommitDetailsPanel.css";

export type CommitDetails = {
  id: string; parents: string[]; subject: string; message: string;
  author: string; authorEmail: string; timestamp: number;
  committer: string; committerEmail: string; committerTimestamp: number;
  files: ChangedFile[];
};
const statuses: Record<string, string> = { added: "Aggiunto", modified: "Modificato", deleted: "Eliminato", renamed: "Rinominato", copied: "Copiato", typechanged: "Tipo modificato" };

export function CommitDetailsContent({ details, selectedPath, onFile, githubRepository }: { details: CommitDetails; selectedPath: string | null; onFile: (path: string) => void; githubRepository?: string | null }) {
  const { t, locale } = useI18n();
  const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" });
  const description = details.message.split("\n").slice(1).join("\n").trim();
  return <>
    <div className="commit-metadata">
      <div className="commit-identity"><AccountAvatar name={details.author} email={details.authorEmail} github={!!githubRepository} /><div><strong>{details.author || t("Autore sconosciuto")}</strong><span>{details.authorEmail}</span><time dateTime={new Date(details.timestamp * 1000).toISOString()}>{fullDate.format(new Date(details.timestamp * 1000))}</time></div></div>
      <h3>{details.subject || t("(senza messaggio)")}</h3>
      {description && <pre className="commit-full-message">{description}</pre>}
      <dl><div><dt>SHA</dt><dd><code>{details.id}</code><CopyButton value={details.id} label={t("Copia SHA")} /></dd></div><div><dt>{details.parents.length > 1 ? t("Genitori") : t("Genitore")}</dt><dd>{details.parents.length ? details.parents.map((id) => <code key={id}>{id}</code>) : t("Commit iniziale")}</dd></div></dl>
      {details.parents.length > 1 && <p className="commit-comparison">{t("Merge · modifiche rispetto al primo genitore.")}</p>}
    </div>
    <div className="commit-files-heading"><Icon name="file" size={14} /><h3>{t("Files changed")}{" "}<span>({details.files.length})</span></h3></div>
    <div className="commit-files-scroll" role="region" aria-label={t("File modificati nel commit")} tabIndex={0} onKeyDown={(event) => {
      if (ignoresShortcuts(event.target) || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (!["arrowup", "arrowdown", "j", "k", "home", "end"].includes(key) || !details.files.length) return;
      event.preventDefault(); event.stopPropagation();
      const index = details.files.findIndex((file) => file.path === selectedPath);
      const next = key === "home" ? 0 : key === "end" ? details.files.length - 1 : nextItemIndex(index, details.files.length, key === "arrowup" || key === "k");
      onFile(details.files[next].path);
      const row = event.currentTarget.querySelectorAll<HTMLButtonElement>(".changed-file")[next];
      row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: "nearest" });
    }}>
      {details.files.length ? <ul className="changed-files">{details.files.map((file) => <li className="file-row" key={file.path}><button className={`changed-file ${selectedPath === file.path ? "file-selected" : ""}`} data-file-path={file.path} data-file-group="commit" aria-pressed={selectedPath === file.path} onClick={() => onFile(file.path)} aria-label={`${t(statuses[file.status] ?? file.status)}: ${file.path}${file.originalPath ? t(", da {path}", { path: file.originalPath }) : ""}`} title={`${file.originalPath ? `${file.originalPath} → ` : ""}${file.path} · ${t(statuses[file.status] ?? file.status)}`}><StatusIcon status={file.status} /><span className="file-path">{file.path}</span>{file.originalPath && <span className="rename-indicator" aria-hidden="true">↳</span>}</button></li>)}</ul> : <p className="files-empty">{t("Questo commit non modifica file rispetto alla base di confronto.")}</p>}
    </div>
  </>;
}

export default function CommitDetailsPanel({ repositoryPath, commitId, selectedPath, onFile, onWorktree, onCheckout, githubRepository }: { repositoryPath: string; commitId: string; selectedPath: string | null; onFile: (path: string) => void; onWorktree: () => void; onCheckout?: () => void; githubRepository?: string | null }) {
  const { t, message } = useI18n();
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setDetails(null); setError("");
    invoke<CommitDetails>("repository_commit_details", { path: repositoryPath, commitId })
      .then((result) => { if (active) setDetails(result); })
      .catch((cause) => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [repositoryPath, commitId, retry]);
  return <aside className="commit-details-panel changes-panel" aria-label={t("Dettagli commit selezionato")} aria-busy={!details && !error}>
    <header className="commit-details-heading"><Icon name="git-commit-horizontal" /><h2>{t("Commit details")}</h2><button className="icon-button" onClick={onWorktree} title={t("Torna alle modifiche locali")} aria-label={t("Torna alle modifiche locali")}><Icon name="x" /></button></header>
    {onCheckout && <button className="return-worktree" onClick={onCheckout}>{t("Checkout commit")}</button>}
    <button className="return-worktree" onClick={onWorktree}><Icon name="square-pen" size={14} />{t("Working directory")}</button>
    {error ? <div className="error changes-error" role="alert"><strong>{t("Impossibile leggere il commit")}</strong><p>{message(error)}</p><button onClick={() => setRetry((value) => value + 1)}>{t("Riprova")}</button></div> : details ? <CommitDetailsContent details={details} selectedPath={selectedPath} onFile={onFile} githubRepository={githubRepository} /> : <p className="files-empty" role="status">{t("Lettura dettagli e file del commit…")}</p>}
  </aside>;
}
