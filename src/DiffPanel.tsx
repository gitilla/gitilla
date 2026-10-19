import { useI18n } from "./i18n";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { parsePatch, splitRows, nextHunkIndex, hunkAtScroll, diffScrollPosition, type DiffMode, type FileDiff, type DiffLine } from "./diff";
import { ignoresShortcuts } from "./keyboard";
import type { FileSelection } from "./worktree";
import { highlightDiff, type HighlightedDiff } from "./syntax";
import "./DiffPanel.css";
import ConflictResolution from "./ConflictResolution";
import { runFileAction } from "./fileActions";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import FilePreview, { type FileContent } from "./FilePreview";
import FileHistoryPanel, { FileBlameView } from "./FileHistoryPanel";
import type { EditorPreferences } from "./editorPreferences";

type HunkAction = "stage" | "unstage" | "discard";
const groupLabels = { staged: "In stage", unstaged: "Non in stage", conflicts: "In conflitto" };
function CodeText({ line, side, syntax }: { line: DiffLine; side: "old" | "new"; syntax: HighlightedDiff }) {
  const { t } = useI18n();
  const number = side === "old" ? line.oldLine : line.newLine;
  const html = number === null ? undefined : syntax[side].get(number);
  return <>{html === undefined ? line.text : <span dangerouslySetInnerHTML={{ __html: html }} />}{line.noNewline && <span className="diff-newline-note"> {" "}{t("⟵ Nessun newline finale")}</span>}</>;
}
export function DiffNavigation({ current, count, onNavigate }: { current: number; count: number; onNavigate: (direction: -1 | 1) => void }) {
  const { t } = useI18n();
  return <div className="diff-navigation" role="group" aria-label={t("Navigazione differenze")}>
    <button className="icon-button diff-previous" disabled={!count || current === 0} aria-label={t("Differenza precedente")} title={t("Differenza precedente (Alt+↑)")} onClick={() => onNavigate(-1)}><Icon name="chevron-down" size={14} /></button>
    <button className="icon-button" disabled={!count || current >= count - 1} aria-label={t("Differenza successiva")} title={t("Differenza successiva (Alt+↓)")} onClick={() => onNavigate(1)}><Icon name="chevron-down" size={14} /></button>
    <span role="status" aria-live="polite" aria-label={t("Blocco {current} di {total}", { current: count ? current + 1 : 0, total: count })}>{count ? current + 1 : 0}/{count}</span>
  </div>;
}

export function HunkActions({ staged, disabled, disabledReason, onAction }: { staged: boolean; disabled: boolean; disabledReason?: string; onAction: (action: HunkAction) => void }) {
  const { t } = useI18n();
  return <span className="hunk-actions" role="group" aria-label={t("Azioni sul blocco")}>
    {!staged && <button className="discard-hunk" disabled={disabled} title={disabledReason ?? t("Elimina le modifiche di questo blocco dalla directory di lavoro")} onClick={() => onAction("discard")}>{t("Discard Hunk")}</button>}
    <button className="stage-hunk" disabled={disabled} title={disabledReason ?? (staged ? t("Rimuovi questo blocco dallo stage, mantenendo le modifiche nel file") : t("Aggiungi solo questo blocco al prossimo commit"))} onClick={() => onAction(staged ? "unstage" : "stage")}>{staged ? t("Unstage Hunk") : t("Stage Hunk")}</button>
  </span>;
}

function CodeCell({ line, side, syntax, lineNumbers }: { line: DiffLine | null; side: "old" | "new"; syntax: HighlightedDiff; lineNumbers: boolean }) {
  return <>{lineNumbers && <td className="diff-number">{side === "old" ? line?.oldLine : line?.newLine}</td>}<td className={`diff-code ${line?.kind ?? "gap"}`}><span className="diff-sign" aria-hidden="true">{line?.kind === "added" ? "+" : line?.kind === "removed" ? "−" : " "}</span>{line && <CodeText line={line} side={side} syntax={syntax} />}</td></>;
}

export default function DiffPanel({ active = true, repositoryPath, selection, commitId, refreshRevision, mode, onModeChange, onClose, maximized, onToggleMaximize, operation, externalBusy, onBusyChange, onRefresh, historyRequest, onHistoryRequestHandled, onSelectCommit, historyEnabled = true, initialView = "diff", head, embedded = false, ignoreWhitespace = false, onIgnoreWhitespaceChange, editorPreferences = { syntaxHighlighting: true, lineNumbers: true } }: {
  ignoreWhitespace?: boolean; onIgnoreWhitespaceChange: (value: boolean) => void;
  onHistoryRequestHandled?: () => void;
  historyRequest?: { path: string; view: "history" | "blame" };
  onSelectCommit?: (id: string) => void; historyEnabled?: boolean; initialView?: "diff" | "history" | "blame"; head?: string | null;
  /** A revision inside the History tab: the outer panel already has the file header, maximize and close. */
  embedded?: boolean;
  active?: boolean; operation: { current: boolean }; externalBusy: boolean; onBusyChange: (busy: boolean) => void; onRefresh: () => void;
  repositoryPath: string; selection: FileSelection | null; commitId?: string; refreshRevision: number; mode: DiffMode; onModeChange: (mode: DiffMode) => void; onClose: () => void; maximized: boolean; onToggleMaximize: () => void; editorPreferences?: EditorPreferences;
}) {
  const { t, message } = useI18n();
  const diffId = useId();
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [discard, setDiscard] = useState<{ index: number; patch: string } | null>(null);
  const [view, setView] = useState<"diff" | "code" | "preview" | "history" | "blame">(initialView);
  const [fileSnapshot, setFileSnapshot] = useState<{ identity: string; file: FileContent } | null>(null);
  const discardDialog = useRef<HTMLDialogElement>(null);
  const discardTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => { if (discard && active) discardDialog.current?.showModal(); else discardDialog.current?.close(); }, [discard, active]);
  function closeDiscard() {
    setDiscard(null);
    requestAnimationFrame(() => { if (discardTrigger.current?.isConnected) discardTrigger.current.focus(); });
  }
  async function actHunk(action: HunkAction, index: number, patch: string) {
    if (!selection || commitId || ignoreWhitespace || operation.current || externalBusy || pending) return;
    operation.current = true; onBusyChange(true); setPending(true); setActionError(""); setNotice("");
    try {
      await invoke("repository_hunk", { path: repositoryPath, filePath: selection.path, group: selection.group, index, expectedPatch: patch, action });
      if (currentIdentity.current !== identity) return;
      closeDiscard();
      setNotice(action === "discard" ? t("Blocco scartato.") : action === "stage" ? t("Blocco aggiunto allo stage.") : t("Blocco rimosso dallo stage."));
    } catch (cause) { if (currentIdentity.current === identity) setActionError(String(cause)); }
    finally { operation.current = false; onBusyChange(false); setPending(false); onRefresh(); }
  }
  const [activeHunk, setActiveHunk] = useState(0);
  const identity = JSON.stringify([repositoryPath, commitId, selection?.group, selection?.path]);
  const viewportIdentity = JSON.stringify([repositoryPath, commitId, selection?.path, ignoreWhitespace]);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const [snapshot, setSnapshot] = useState<{ identity: string; ignoreWhitespace: boolean; diff: FileDiff } | null>(null);
  const fileDiff = snapshot?.identity === identity ? snapshot.diff : null;
  const diff = snapshot?.ignoreWhitespace === ignoreWhitespace ? fileDiff : null;
  const fileIdentity = JSON.stringify([identity, refreshRevision]);
  const fileContent = fileSnapshot?.identity === fileIdentity ? fileSnapshot.file : null;
  // History and blame read commits only: a local rename uses the path Git knows, and a local file is blamed at HEAD.
  const historyPath = !commitId && fileDiff?.status === "renamed" ? fileDiff.originalPath ?? selection?.path ?? "" : selection?.path ?? "";
  const blameRevision = commitId ?? head ?? null;
  const viewport = useRef({ identity: viewportIdentity, mode, top: 0, left: 0 });
  useEffect(() => { setNotice(""); setActionError(""); setDiscard(null); }, [identity]);
  useEffect(() => { setView(initialView); }, [identity, initialView]);
  useEffect(() => { if (historyRequest && historyRequest.path === selection?.path) { setView(historyRequest.view); onHistoryRequestHandled?.(); } }, [historyRequest]);
  useEffect(() => {
    if (!notice) return;
    if (active) showToast({ text: notice });
    setNotice("");
  }, [notice]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    if (!selection) { setBusy(false); return; }
    setBusy(true);
    invoke<FileDiff>(commitId ? "repository_commit_diff" : "repository_diff", commitId ? { path: repositoryPath, filePath: selection.path, commitId, ignoreWhitespace } : { path: repositoryPath, filePath: selection.path, group: selection.group, ignoreWhitespace })
      .then((result) => { if (active) setSnapshot({ identity, ignoreWhitespace, diff: result }); })
      .catch((cause) => { if (active) setError(String(cause)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision, ignoreWhitespace]);
  useEffect(() => {
    if (!selection || !["code", "preview"].includes(view)) return;
    let active = true;
    setError(""); setBusy(true);
    invoke<FileContent>("repository_file_content", { path: repositoryPath, filePath: selection.path, group: selection.group, commitId: commitId ?? null })
      .then((file) => { if (active) setFileSnapshot({ identity: fileIdentity, file }); })
      .catch((cause) => { if (active) setError(String(cause)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision, view]);
  const hunks = useMemo(() => parsePatch(diff?.patch ?? ""), [diff]);
  const syntax = useMemo(() => editorPreferences.syntaxHighlighting ? highlightDiff(hunks, selection?.path ?? "", diff?.originalPath) : { old: new Map(), new: new Map() }, [hunks, selection?.path, diff?.originalPath, editorPreferences.syntaxHighlighting]);
  const additions = hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line.kind === "added").length, 0);
  const removals = hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line.kind === "removed").length, 0);
  const blocked = busy || !!error || !!diff?.binary || !!diff?.truncated;
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const previous = viewport.current;
    if (!diff && previous.identity === viewportIdentity) return;
    const header = element.querySelectorAll<HTMLElement>(".diff-hunk")[activeHunk];
    const hunkTop = header ? header.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop : 0;
    const position = diffScrollPosition(previous, viewportIdentity, mode, hunkTop);
    element.scrollTop = position.top; element.scrollLeft = position.left;
    const positions = Array.from(element.querySelectorAll<HTMLElement>(".diff-hunk")).map((item) => item.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop);
    setActiveHunk(hunkAtScroll(positions, element.scrollTop, element.scrollHeight - element.clientHeight - element.scrollTop <= 2));
    viewport.current = { identity: viewportIdentity, mode, top: element.scrollTop, left: element.scrollLeft };
  }, [viewportIdentity, diff, mode]);
  function navigate(direction: -1 | 1) {
    if (blocked || !hunks.length || !scroll.current) return;
    const next = nextHunkIndex(activeHunk, hunks.length, direction);
    const header = scroll.current.querySelectorAll<HTMLElement>(".diff-hunk")[next];
    if (!header) return;
    setActiveHunk(next);
    const top = header.getBoundingClientRect().top - scroll.current.getBoundingClientRect().top + scroll.current.scrollTop;
    scroll.current.scrollTo({ top: Math.max(0, top), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    header.focus({ preventScroll: true });
  }
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!panel.current?.offsetParent || event.defaultPrevented || ignoresShortcuts(event.target) || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key) || blocked || !hunks.length) return;
      event.preventDefault(); navigate(event.key === "ArrowUp" ? -1 : 1);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [activeHunk, hunks, blocked, mode]);
  async function fileAction(action: "reveal" | "copy") {
    if (!selection) return;
    setActionError("");
    try {
      await runFileAction(repositoryPath, [selection.path], action);
      if (action === "copy") setNotice(t("Percorso copiato"));
    } catch (cause) { setActionError(`${t(action === "copy" ? "Impossibile copiare il percorso" : "Impossibile mostrare il file nel Finder")}: ${String(cause)}`); }
  }
  // A conflicted text file opens the merge editor in place of the diff, like the graph gives way to the diff.
  if (!commitId && selection?.group === "conflicts" && !(diff?.binary || diff?.image)) return <ConflictResolution key={selection.path} repositoryPath={repositoryPath} filePath={selection.path} operation={operation} onBusyChange={onBusyChange} onClose={() => { onClose(); onRefresh(); }} onResolved={() => { onClose(); onRefresh(); }} />;
  return <section ref={panel} className="diff-panel" aria-labelledby={`${diffId}-title`} aria-busy={busy || pending}>
    <div className="diff-toolbar"><div className="file-view-tabs" role="group" aria-label={t("Visualizzazione file")}>{([['diff', 'Diff'], ['code', 'Codice'], ['preview', 'Anteprima']] as const).map(([id, label]) => <button key={id} aria-pressed={view === id} disabled={!selection} onClick={() => setView(id)}>{t(label)}</button>)}{historyEnabled && <button data-file-history-trigger disabled={!selection} aria-pressed={view === "history"} onClick={() => setView("history")}>{t("Cronologia")}</button>}{(historyEnabled || commitId) && <button disabled={!selection} aria-pressed={view === "blame"} onClick={() => setView("blame")}>{t("Blame")}</button>}</div>{view === "diff" && <><button className="diff-whitespace" aria-label={t("Ignora whitespace")} aria-pressed={ignoreWhitespace} title={t("Ignora differenze di spazi e tabulazioni nel confronto")} disabled={!selection || pending || externalBusy} onClick={() => onIgnoreWhitespaceChange(!ignoreWhitespace)}>{t("Ignora spazi")}</button><DiffNavigation current={activeHunk} count={blocked ? 0 : hunks.length} onNavigate={navigate} /><div className="diff-mode" role="group" aria-label={t("Visualizzazione diff")}><button disabled={blocked || !selection} aria-pressed={mode === "hunk"} onClick={() => onModeChange("hunk")} title={t("Vista per hunk")}>Hunk</button><button disabled={blocked || !selection} aria-pressed={mode === "split"} onClick={() => onModeChange("split")} title={t("Vista affiancata")}>{t("Split")}</button><button disabled={blocked || !selection} aria-pressed={mode === "inline"} onClick={() => onModeChange("inline")} title={t("Vista inline")}>{t("Unified")}</button></div></>}{embedded ? <button className="icon-button" aria-label={t("Mostra commit nel grafo")} title={t("Mostra commit nel grafo")} disabled={!onSelectCommit || !commitId} onClick={() => { if (commitId) onSelectCommit?.(commitId); }}><Icon name="git-commit-horizontal" /></button> : <button className="diff-maximize icon-button" aria-label={maximized ? t("Restore diff") : t("Maximize diff")} title={maximized ? t("Restore diff") : t("Maximize diff")} aria-pressed={maximized} onClick={onToggleMaximize}><Icon name={maximized ? "minimize-2" : "maximize-2"} /></button>}</div>
    {!embedded && <header className="diff-header"><Icon name="file" size={14} /><h2 id={`${diffId}-title`} title={selection?.path}>{selection?.path ?? t("File diff preview")}</h2>{selection && <><span className="diff-group">{commitId ? `Commit ${commitId.slice(0, 7)}` : t(groupLabels[selection.group])}</span>{view === "diff" && <span className="diff-counts"><b>+{additions}</b><i>−{removals}</i></span>}<button className="icon-button" aria-label={t("Mostra nel Finder")} title={t("Mostra nel Finder")} onClick={() => void fileAction("reveal")}><Icon name="folders" size={14} /></button><button className="icon-button" aria-label={t("Copia percorso completo")} title={t("Copia percorso completo")} onClick={() => void fileAction("copy")}><Icon name="copy" size={14} /></button><button className="close-diff icon-button" aria-label={t("Chiudi diff")} title={t("Chiudi diff")} onClick={onClose}><Icon name="x" size={14} /></button></>}</header>}
    {busy && selection && view === "diff" && <div className="diff-loading" role="status">{t("Lettura differenze…")}</div>}
    {actionError && <div className="error diff-error" role="alert">{message(actionError)}</div>}
    <dialog ref={discardDialog} className="discard-hunk-dialog" aria-labelledby={`${diffId}-discard-title`} onCancel={(event) => { event.preventDefault(); if (!pending) closeDiscard(); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="trash-2" size={14} /></span><h2 id={`${diffId}-discard-title`}>{t("Scartare questo blocco?")}</h2></header><p>{diff?.status === "untracked" ? t("Questo blocco contiene tutto il nuovo file: scartandolo, il file verrà eliminato. Lo stage resta invariato.") : t("Le modifiche del blocco saranno eliminate dalla directory di lavoro. Lo stage resta invariato.")}</p><code>{selection?.path}</code>
      {actionError && <p role="alert">{message(actionError)}</p>}
      <footer><button autoFocus={!!discard} disabled={pending} onClick={closeDiscard}>{t("Annulla")}</button><button className="discard-hunk" disabled={pending || externalBusy} onClick={() => { if (discard) void actHunk("discard", discard.index, discard.patch); }}>{pending ? t("Operazione in corso…") : t("Discard Hunk")}</button></footer>
    </dialog>
    {view === "diff" && selection && ignoreWhitespace && <div className="diff-notice" role="status">{t("Spazi e tabulazioni ignorati nel confronto.")}{!commitId && selection.group !== "conflicts" && <> {t("Disattiva il filtro per aggiungere, rimuovere o scartare singoli blocchi.")}</>}</div>}
    {diff?.originalPath && <div className="diff-notice">{t("Rinominato:")}{" "}<code>{diff.originalPath}</code> → <code>{diff.path}</code></div>}
    {!commitId && selection?.group === "conflicts" && (diff?.binary || diff?.image) && <div className="diff-notice conflict-notice" role="status"><strong>{t(diff.binary ? "Conflitto con file binario" : "Conflitto con immagine")}</strong><span>{t("L’editor di conflitti non può confrontare questo file. Risolvilo con uno strumento esterno e poi aggiorna lo stage.")}</span></div>}
    {diff?.conflict && <div className="diff-notice conflict-notice">{t("Conflitto non risolto: confronto tra la nostra versione e la directory di lavoro, inclusi gli eventuali marcatori di conflitto.")}</div>}
    {view === "diff" && selection && !error && hunks.length > 0 && <div className="diff-side-labels">{mode === "split" ? <><span>{commitId ? t("Primo genitore / base vuota") : selection.group === "staged" ? "HEAD" : selection.group === "conflicts" ? t("La nostra versione") : t("Indice")}</span><span>{commitId ? `Commit ${commitId.slice(0, 7)}` : selection.group === "staged" ? t("Indice") : t("Directory di lavoro")}</span></> : <span>{t("Versione precedente →")}{" "}{commitId ? `Commit ${commitId.slice(0, 7)}` : selection.group === "staged" ? t("Indice") : t("Directory di lavoro")}</span>}<span className="diff-counts"><b>+{additions}</b><i>−{removals}</i></span></div>}
    {view === "blame" && !commitId && selection && <div className="diff-notice" role="status">{t("Le modifiche locali non sono incluse.")}</div>}
    {view === "history" && selection ? <FileHistoryPanel key={identity} repositoryPath={repositoryPath} filePath={historyPath} commitId={commitId} onClose={() => { setView("diff"); requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>("[data-file-history-trigger]")?.focus()); }} renderRevision={(revision) => <DiffPanel key={`${revision.id}:${revision.path}`} active={active} ignoreWhitespace={ignoreWhitespace} onIgnoreWhitespaceChange={onIgnoreWhitespaceChange} repositoryPath={repositoryPath} selection={{ group: "staged", path: revision.path }} commitId={revision.id} refreshRevision={0} mode={mode} onModeChange={onModeChange} onClose={onClose} maximized={maximized} onToggleMaximize={onToggleMaximize} operation={operation} externalBusy={externalBusy} onBusyChange={onBusyChange} onRefresh={onRefresh} editorPreferences={editorPreferences} onSelectCommit={onSelectCommit} historyEnabled={false} embedded />} /> : <div ref={scroll} className="diff-scroll" data-refreshing={busy && !!diff ? "true" : undefined} onScroll={(event) => {
      const element = event.currentTarget;
      if (diff) viewport.current = { identity: viewportIdentity, mode, top: element.scrollTop, left: element.scrollLeft };
      const positions = Array.from(element.querySelectorAll<HTMLElement>(".diff-hunk")).map((header) => header.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop);
      setActiveHunk(hunkAtScroll(positions, element.scrollTop, element.scrollHeight - element.clientHeight - element.scrollTop <= 2));
    }} tabIndex={0} role="region" aria-label={view === "diff" ? mode === "split" ? t("Diff affiancato") : mode === "hunk" ? t("Diff per hunk") : t("Diff inline") : view === "blame" ? t("Blame del file") : view === "code" ? t("Contenuto del file") : t("Anteprima file")}>
      {view === "blame" ? blameRevision ? <FileBlameView key={`${blameRevision}:${historyPath}`} repositoryPath={repositoryPath} filePath={historyPath} commitId={blameRevision} onCommit={onSelectCommit} /> : <p className="diff-message" role="status">{t("Nessuna cronologia: il file non è ancora presente nei commit di questo riferimento.")}</p> : view !== "diff" ? (busy && !fileContent ? <p className="diff-message" role="status">{t(view === "code" ? "Lettura contenuto file…" : "Preparazione anteprima…")}</p> : error ? <p className="diff-message error" role="alert">{message(error)}</p> : fileContent && selection ? <FilePreview path={selection.path} file={fileContent} syntaxHighlighting={editorPreferences.syntaxHighlighting} lineNumbers={editorPreferences.lineNumbers} codeOnly={view === "code"} /> : null) : !selection ? <div className="diff-empty"><Icon name="file" size={28} /><p>{t("Seleziona un file per visualizzare le differenze.")}</p><span>{t("Split and unified diff · Syntax highlighting")}</span></div> : error ? <div className="error diff-error" role="alert"><strong>{t("Impossibile leggere il diff")}</strong><p>{message(error)}</p></div> : diff?.binary ? <p className="diff-message">{t("File binario: anteprima testuale non disponibile.")}</p> : diff?.truncated ? <p className="diff-message">{t("Diff troppo grande per l’anteprima. Apri il file nel tuo editor per esaminarlo.")}</p> : busy && !diff ? null : hunks.length === 0 ? <p className="diff-message">{(diff?.message ? message(diff.message) : "") || (ignoreWhitespace ? t("Nessuna differenza testuale con il filtro whitespace attivo.") : diff?.status === "renamed" ? t("Il file è stato rinominato senza modifiche al contenuto.") : t("Nessuna differenza testuale da mostrare."))}</p> : <table className={`diff-table ${mode}${editorPreferences.lineNumbers ? " has-line-numbers" : ""}`} aria-label={t("Righe modificate")}><colgroup>{mode === "split" ? editorPreferences.lineNumbers ? <><col className="number-column" /><col /><col className="number-column" /><col /></> : <><col /><col /></> : editorPreferences.lineNumbers ? <><col className="number-column" /><col className="number-column" /><col /></> : <col />}</colgroup>{hunks.map((hunk, index) => <tbody key={index}>
        <tr className="diff-hunk" tabIndex={-1} aria-current={index === activeHunk ? "true" : undefined}><td colSpan={mode === "split" ? editorPreferences.lineNumbers ? 4 : 2 : editorPreferences.lineNumbers ? 3 : 1}><span className="hunk-header-content"><span>{hunk.header}</span>{!commitId && selection?.group !== "conflicts" && <HunkActions staged={selection?.group === "staged"} disabledReason={ignoreWhitespace ? t("Disattiva «Ignora spazi» per agire sui singoli blocchi") : undefined} disabled={ignoreWhitespace || blocked || pending || externalBusy || ["renamed", "copied", "typechanged"].includes(diff?.status ?? "")} onAction={(action) => {
          if (action === "discard") { discardTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setActionError(""); setDiscard({ index, patch: diff!.patch }); }
          else void actHunk(action, index, diff!.patch);
        }} />}</span></td></tr>
        {mode === "split" ? splitRows(hunk.lines).map((row, rowIndex) => <tr key={rowIndex}><CodeCell line={row.left} side="old" syntax={syntax} lineNumbers={editorPreferences.lineNumbers} /><CodeCell line={row.right} side="new" syntax={syntax} lineNumbers={editorPreferences.lineNumbers} /></tr>) : hunk.lines.map((line, lineIndex) => <tr key={lineIndex} className={line.kind}>{editorPreferences.lineNumbers && <><td className="diff-number">{line.oldLine}</td><td className="diff-number">{line.newLine}</td></>}<td className={`diff-code ${line.kind}`}><span className="diff-sign" aria-hidden="true">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</span>{line.kind === "note" ? t("Nessun newline finale") : <CodeText line={line} side={line.kind === "removed" ? "old" : "new"} syntax={syntax} />}</td></tr>)}
      </tbody>)}</table>}
    </div>}
  </section>;
}
