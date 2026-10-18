import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { useLayoutValue } from "./LayoutPreferences";
import ResizeHandle from "./ResizeHandle";
import { nextItemIndex } from "./keyboard";
import "./FileHistoryPanel.css";

export type FileRevision = { id: string; author: string; authorEmail: string; timestamp: number; subject: string; path: string; originalPath: string | null; deleted: boolean };
type FileHistory = { anchor: string | null; revisions: FileRevision[]; hasMore: boolean };
export type BlameLine = { commitId: string; author: string; timestamp: number; subject: string; line: number; content: string };
export type FileBlame = { lines: BlameLine[]; message: string | null };

export function BlameContent({ blame, onCommit }: { blame: FileBlame; onCommit?: (id: string) => void }) {
  const { t, message, locale } = useI18n();
  if (blame.message) return <p className="diff-message" role="status">{message(blame.message)}</p>;
  return <table className="file-view-table blame-table" aria-label={t("Blame del file")}><thead><tr><th>{t("Commit / autore")}</th><th>{t("Riga")}</th><th>{t("Contenuto del file")}</th></tr></thead><tbody>{blame.lines.map((line) => <tr key={line.line}>
    <td className="blame-attribution"><button disabled={!onCommit} title={`${line.commitId}\n${line.author}\n${new Date(line.timestamp * 1000).toLocaleString(locale)}\n${line.subject}`} aria-label={t("Apri commit {commit}: {subject}", { commit: line.commitId.slice(0, 7), subject: line.subject })} onClick={() => onCommit?.(line.commitId)}><code>{line.commitId.slice(0, 7)}</code><span>{line.author}</span></button></td>
    <td className="file-line-number">{line.line}</td><td className="file-code-line"><code>{line.content || " "}</code></td>
  </tr>)}</tbody></table>;
}

export function FileBlameView({ repositoryPath, filePath, commitId, onCommit }: { repositoryPath: string; filePath: string; commitId: string; onCommit?: (id: string) => void }) {
  const { t, message } = useI18n();
  const [blame, setBlame] = useState<FileBlame | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setBlame(null); setError("");
    invoke<FileBlame>("repository_file_blame", { path: repositoryPath, filePath, commitId }).then((result) => { if (active) setBlame(result); }).catch((cause) => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [repositoryPath, filePath, commitId, retry]);
  return error ? <div className="error diff-error" role="alert"><p>{message(error)}</p><button onClick={() => setRetry((value) => value + 1)}>{t("Riprova")}</button></div> : blame ? <BlameContent blame={blame} onCommit={onCommit} /> : <p className="diff-message" role="status">{t("Lettura blame…")}</p>;
}

export default function FileHistoryPanel({ repositoryPath, filePath, commitId, onClose, onCommit, renderRevision, onToggleMaximize, maximized }: { repositoryPath: string; filePath: string; commitId?: string; onClose: () => void; onCommit?: (id: string) => void; renderRevision: (revision: FileRevision) => ReactNode; onToggleMaximize: () => void; maximized: boolean }) {
  const { t, message, locale } = useI18n();
  const [history, setHistory] = useState<FileHistory | null>(null);
  const [selected, setSelected] = useState(0);
  const [listSize, setListSize] = useLayoutValue("fileHistorySize");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { const frame = requestAnimationFrame(() => close.current?.focus()); return () => cancelAnimationFrame(frame); }, []);
  useEffect(() => {
    let active = true;
    setHistory(null); setError(""); setSelected(0);
    invoke<FileHistory>("repository_file_history", { path: repositoryPath, filePath, commitId: commitId ?? null }).then((result) => { if (active) setHistory(result); }).catch((cause) => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [repositoryPath, filePath, commitId, retry]);
  const revision = history?.revisions[selected];
  return <section className="file-history-panel" aria-label={t("Cronologia file")} aria-busy={!history && !error} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } else if (!event.metaKey && !event.ctrlKey && !event.altKey && ["ArrowUp", "ArrowDown", "j", "k"].includes(event.key)) event.stopPropagation(); }}>
    <header className="file-history-heading"><Icon name="file" size={14} /><strong title={filePath}>{t("Cronologia file")} · {filePath}</strong><button className="icon-button" aria-label={maximized ? t("Restore diff") : t("Maximize diff")} title={maximized ? t("Restore diff") : t("Maximize diff")} onClick={onToggleMaximize}><Icon name={maximized ? "minimize-2" : "maximize-2"} size={14} /></button><button ref={close} className="icon-button" aria-label={t("Chiudi cronologia")} title={t("Chiudi cronologia")} onClick={onClose}><Icon name="x" size={14} /></button></header>
    <p className="file-history-context">{history?.anchor ? t("Cronologia fino a {commit}", { commit: history.anchor }) : t("Cronologia delle revisioni salvate nei commit.")}{!commitId && <> · {t("Le modifiche locali non sono incluse.")}</>}</p>
    {error ? <div className="error diff-error" role="alert"><p>{message(error)}</p><button onClick={() => setRetry((value) => value + 1)}>{t("Riprova")}</button></div> : !history ? <p className="diff-message" role="status">{t("Lettura cronologia file…")}</p> : !revision ? <p className="diff-message" role="status">{t("Nessuna cronologia: il file non è ancora presente nei commit di questo riferimento.")}</p> : <div className="file-history-body">
      <nav style={{ width: `${listSize}%` }} className="file-history-revisions" aria-label={t("Revisioni del file")} onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !["ArrowUp", "ArrowDown", "Home", "End", "j", "k"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
        const focused = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const index = event.key === "Home" ? 0 : event.key === "End" ? history.revisions.length - 1 : nextItemIndex(focused < 0 ? selected : focused, history.revisions.length, event.key === "ArrowUp" || event.key === "k");
        setSelected(index); buttons[index]?.focus();
      }}><ol>{history.revisions.map((item, index) => <li key={item.id}><button aria-current={selected === index ? "true" : undefined} onClick={() => setSelected(index)} title={`${item.id}\n${item.path}\n${item.authorEmail}`}><strong>{item.subject || t("(senza messaggio)")}</strong><span>{item.author} · <time dateTime={new Date(item.timestamp * 1000).toISOString()}>{new Date(item.timestamp * 1000).toLocaleString(locale)}</time></span><code>{item.id.slice(0, 7)}</code>{item.originalPath && <small>{item.originalPath} → {item.path}</small>}{item.deleted && <small>{t("Eliminato")}</small>}</button></li>)}</ol>{history.hasMore && <p role="status">{t("Mostrate le prime 500 revisioni. Apri una revisione precedente dal grafo per continuare.")}</p>}</nav>
      <ResizeHandle className="file-history-resizer" label={t("Ridimensiona elenco revisioni")} orientation="vertical" value={listSize} min={20} max={45} onChange={setListSize} />
      <div className="file-history-viewer"><div className="file-history-revision"><span title={revision.id}>{t("Revisione {commit}", { commit: revision.id.slice(0, 7) })} · <code>{revision.path}</code></span><button disabled={!onCommit} onClick={() => onCommit?.(revision.id)}>{t("Mostra commit nel grafo")}</button></div>{renderRevision(revision)}</div>
    </div>}
  </section>;
}
