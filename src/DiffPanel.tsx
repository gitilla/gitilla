import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { parsePatch, splitRows, type FileDiff, type DiffLine } from "./diff";
import type { FileSelection } from "./worktree";
import { highlightDiff, type HighlightedDiff } from "./syntax";
import "./DiffPanel.css";
import { Icon, WipButton } from "./WorkspaceControls";

const groupLabels = { staged: "In stage", unstaged: "Non in stage", conflicts: "In conflitto" };
function CodeText({ line, side, syntax }: { line: DiffLine; side: "old" | "new"; syntax: HighlightedDiff }) {
  const number = side === "old" ? line.oldLine : line.newLine;
  const html = number === null ? undefined : syntax[side].get(number);
  return <>{html === undefined ? line.text : <span dangerouslySetInnerHTML={{ __html: html }} />}{line.noNewline && <span className="diff-newline-note"> ⟵ Nessun newline finale</span>}</>;
}
function CodeCell({ line, side, syntax }: { line: DiffLine | null; side: "old" | "new"; syntax: HighlightedDiff }) {
  return <><td className="diff-number">{side === "old" ? line?.oldLine : line?.newLine}</td><td className={`diff-code ${line?.kind ?? "gap"}`}><span className="diff-sign" aria-hidden="true">{line?.kind === "added" ? "+" : line?.kind === "removed" ? "−" : " "}</span>{line && <CodeText line={line} side={side} syntax={syntax} />}</td></>;
}

export default function DiffPanel({ repositoryPath, selection, commitId, refreshRevision, mode, onModeChange, onClose }: {
  repositoryPath: string; selection: FileSelection | null; commitId?: string; refreshRevision: number; mode: "inline" | "split"; onModeChange: (mode: "inline" | "split") => void; onClose: () => void;
}) {
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError(""); setDiff(null);
    if (!selection) { setBusy(false); return; }
    setBusy(true);
    invoke<FileDiff>(commitId ? "repository_commit_diff" : "repository_diff", commitId ? { path: repositoryPath, filePath: selection.path, commitId } : { path: repositoryPath, filePath: selection.path, group: selection.group })
      .then((result) => { if (active) setDiff(result); })
      .catch((cause) => { if (active) setError(String(cause)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision]);
  const hunks = useMemo(() => parsePatch(diff?.patch ?? ""), [diff]);
  const syntax = useMemo(() => highlightDiff(hunks, selection?.path ?? "", diff?.originalPath), [hunks, selection?.path, diff?.originalPath]);
  const additions = hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line.kind === "added").length, 0);
  const removals = hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line.kind === "removed").length, 0);
  const blocked = busy || !!error || !!diff?.binary || !!diff?.truncated;
  return <section className="diff-panel" aria-labelledby="diff-title" aria-busy={busy}>
    <div className="diff-toolbar"><span className="diff-active-tab">Diff</span><WipButton label="File history" /><WipButton label="Blame" /><div className="diff-mode" role="group" aria-label="Visualizzazione diff"><button aria-pressed={mode === "split"} onClick={() => onModeChange("split")} title="Vista affiancata">Split</button><button aria-pressed={mode === "inline"} onClick={() => onModeChange("inline")} title="Vista inline">Unified</button></div><WipButton label="Maximize diff" icon="maximize-2" className="icon-only" /></div>
    <header className="diff-header"><Icon name="file" size={14} /><h2 id="diff-title" title={selection?.path}>{selection?.path ?? "File diff preview"}</h2>{selection && <><span className="diff-group">{commitId ? `Commit ${commitId.slice(0, 7)}` : groupLabels[selection.group]}</span><span className="diff-counts"><b>+{additions}</b><i>−{removals}</i></span><button className="close-diff icon-button" aria-label="Chiudi diff" title="Chiudi diff" onClick={onClose}><Icon name="x" size={14} /></button></>}</header>
    {diff?.originalPath && <div className="diff-notice">Rinominato: <code>{diff.originalPath}</code> → <code>{diff.path}</code></div>}
    {diff?.conflict && <div className="diff-notice conflict-notice">Conflitto non risolto: confronto tra la nostra versione e la directory di lavoro, inclusi gli eventuali marcatori di conflitto.</div>}
    {selection && !blocked && hunks.length > 0 && <div className="diff-side-labels">{mode === "split" ? <><span>{commitId ? "Primo genitore / base vuota" : selection.group === "staged" ? "HEAD" : selection.group === "conflicts" ? "La nostra versione" : "Indice"}</span><span>{commitId ? `Commit ${commitId.slice(0, 7)}` : selection.group === "staged" ? "Indice" : "Directory di lavoro"}</span></> : <span>Versione precedente → {commitId ? `Commit ${commitId.slice(0, 7)}` : selection.group === "staged" ? "Indice" : "Directory di lavoro"}</span>}<span className="diff-counts"><b>+{additions}</b><i>−{removals}</i></span></div>}
    <div className="diff-scroll" tabIndex={0} role="region" aria-label={mode === "split" ? "Diff affiancato" : "Diff inline"} key={`${mode}:${refreshRevision}`}>
      {!selection ? <div className="diff-empty"><Icon name="file" size={28} /><p>Seleziona un file per visualizzare le differenze.</p><span>Split and unified diff · Syntax highlighting</span></div> : busy ? <p className="diff-message" role="status">Lettura differenze…</p> : error ? <div className="error diff-error" role="alert"><strong>Impossibile leggere il diff</strong><p>{error}</p></div> : diff?.binary ? <p className="diff-message">File binario: anteprima testuale non disponibile.</p> : diff?.truncated ? <p className="diff-message">Diff troppo grande per l’anteprima. Apri il file nel tuo editor per esaminarlo.</p> : hunks.length === 0 ? <p className="diff-message">{diff?.message || (diff?.status === "renamed" ? "Il file è stato rinominato senza modifiche al contenuto." : "Nessuna differenza testuale da mostrare.")}</p> : <table className={`diff-table ${mode}`} aria-label="Righe modificate"><colgroup>{mode === "split" ? <><col className="number-column" /><col /><col className="number-column" /><col /></> : <><col className="number-column" /><col className="number-column" /><col /></>}</colgroup>{hunks.map((hunk, index) => <tbody key={index}>
        <tr className="diff-hunk"><td colSpan={mode === "split" ? 4 : 3}>{hunk.header}</td></tr>
        {mode === "split" ? splitRows(hunk.lines).map((row, rowIndex) => <tr key={rowIndex}><CodeCell line={row.left} side="old" syntax={syntax} /><CodeCell line={row.right} side="new" syntax={syntax} /></tr>) : hunk.lines.map((line, lineIndex) => <tr key={lineIndex} className={line.kind}><td className="diff-number">{line.oldLine}</td><td className="diff-number">{line.newLine}</td><td className={`diff-code ${line.kind}`}><span className="diff-sign" aria-hidden="true">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</span>{line.kind === "note" ? "Nessun newline finale" : <CodeText line={line} side={line.kind === "removed" ? "old" : "new"} syntax={syntax} />}</td></tr>)}
      </tbody>)}</table>}
    </div>
  </section>;
}
