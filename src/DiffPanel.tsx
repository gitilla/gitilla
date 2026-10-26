import { useI18n } from "./i18n";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Menu } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { toWindowPoint } from "./zoom";
import { parsePatch, splitRows, splitColumns, expandHunks, nextHunkIndex, hunkAtScroll, diffScrollPosition, type DiffMode, type FileDiff, type DiffLine } from "./diff";
import { ignoresShortcuts } from "./keyboard";
import type { FileSelection } from "./worktree";
import { highlightDiff, type HighlightedDiff } from "./syntax";
import "./DiffPanel.css";
import ConflictResolution from "./ConflictResolution";
import { fileActionErrors, runFileAction, type FileAction } from "./fileActions";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import FilePreview, { type FileContent } from "./FilePreview";
import FileHistoryPanel, { FileBlameView } from "./FileHistoryPanel";
import FileFind from "./FileFind";
import { defaultEditorPreferences, type EditorPreferences } from "./editorPreferences";

type HunkAction = "stage" | "unstage" | "discard";
const groupLabels = { staged: "changes.group.staged", unstaged: "changes.group.unstaged", conflicts: "changes.group.conflicts" };
function CodeText({ line, side, syntax }: { line: DiffLine; side: "old" | "new"; syntax: HighlightedDiff }) {
  const { t } = useI18n();
  const number = side === "old" ? line.oldLine : line.newLine;
  const html = number === null ? undefined : syntax[side].get(number);
  return <>{html === undefined ? line.text : <span dangerouslySetInnerHTML={{ __html: html }} />}{line.noNewline && <span className="diff-newline-note"> {" "}{t("diff.noNewlineAtEofMarker")}</span>}</>;
}
export function DiffNavigation({ current, count, onNavigate }: { current: number; count: number; onNavigate: (direction: -1 | 1) => void }) {
  const { t } = useI18n();
  return <div className="diff-navigation" role="group" aria-label={t("diff.navigation")}>
    <button className="icon-button diff-previous" disabled={!count || current === 0} aria-label={t("diff.previousDifference")} title={t("diff.previousDifferenceShortcut")} onClick={() => onNavigate(-1)}><Icon name="chevron-down" size={14} /></button>
    <button className="icon-button" disabled={!count || current >= count - 1} aria-label={t("diff.nextDifference")} title={t("diff.nextDifferenceShortcut")} onClick={() => onNavigate(1)}><Icon name="chevron-down" size={14} /></button>
    <span role="status" aria-live="polite" aria-label={t("hunk.position", { current: count ? current + 1 : 0, total: count })}>{count ? current + 1 : 0}/{count}</span>
  </div>;
}

// Display options that don't change the diff's layout mode, kept in one menu so the toolbar stays light.
function DiffOptions({ ignoreWhitespace, whitespaceDisabled, onIgnoreWhitespaceChange, wordWrap, wordWrapDisabled, onWordWrapChange }: { ignoreWhitespace: boolean; whitespaceDisabled: boolean; onIgnoreWhitespaceChange: (value: boolean) => void; wordWrap: boolean; wordWrapDisabled: boolean; onWordWrapChange: (value: boolean) => void }) {
  const { t } = useI18n();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => { if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false; };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  return <details ref={menu} className="diff-options" onKeyDown={(event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); menu.current!.open = false; menu.current?.querySelector<HTMLElement>("summary")?.focus(); }
  }}><summary aria-label={t("diff.options")} title={t("diff.options")}><Icon name="settings-2" />{(ignoreWhitespace || wordWrap) && <span className="diff-options-dot" aria-hidden="true" />}</summary><fieldset aria-label={t("diff.options")}>
    <label title={t("diff.ignoreWhitespaceDescription")}><input className="diff-whitespace" type="checkbox" checked={ignoreWhitespace} disabled={whitespaceDisabled} onChange={(event) => onIgnoreWhitespaceChange(event.target.checked)} />{t("diff.ignoreWhitespace")}</label>
    <label title={t("diff.wordWrapDescription")}><input className="diff-wrap" type="checkbox" checked={wordWrap} disabled={wordWrapDisabled} onChange={(event) => onWordWrapChange(event.target.checked)} />{t("diff.wordWrap")}<kbd>Alt+Z</kbd></label>
  </fieldset></details>;
}

export function HunkActions({ staged, disabled, disabledReason, onAction }: { staged: boolean; disabled: boolean; disabledReason?: string; onAction: (action: HunkAction) => void }) {
  const { t } = useI18n();
  return <span className="hunk-actions" role="group" aria-label={t("hunk.actions")}>
    {!staged && <button className="discard-hunk" disabled={disabled} title={disabledReason ?? t("hunk.discardDescription")} onClick={() => onAction("discard")}>{t("hunk.discard")}</button>}
    <button className="stage-hunk" disabled={disabled} title={disabledReason ?? (staged ? t("hunk.unstageDescription") : t("hunk.stageDescription"))} onClick={() => onAction(staged ? "unstage" : "stage")}>{staged ? t("hunk.unstage") : t("hunk.stage")}</button>
  </span>;
}

function CodeCell({ line, side, syntax, lineNumbers }: { line: DiffLine | null; side: "old" | "new"; syntax: HighlightedDiff; lineNumbers: boolean }) {
  return <>{lineNumbers && <td className="diff-number">{side === "old" ? line?.oldLine : line?.newLine}</td>}<td className={`diff-code ${line?.kind ?? "gap"}`}><span className="diff-sign" aria-hidden="true">{line?.kind === "added" ? "+" : line?.kind === "removed" ? "−" : " "}</span>{line && <CodeText line={line} side={side} syntax={syntax} />}</td></>;
}

export default function DiffPanel({ active = true, repositoryPath, selection, commitId, refreshRevision, mode, onModeChange, onClose, maximized, onToggleMaximize, operation, externalBusy, onBusyChange, onRefresh, historyRequest, onHistoryRequestHandled, onSelectCommit, historyEnabled = true, initialView = "diff", head, embedded = false, ignoreWhitespace = false, onIgnoreWhitespaceChange, editorPreferences = defaultEditorPreferences, onWordWrapChange, onConflictResolved, diffEnabled = true }: {
  onConflictResolved?: (path: string) => void;
  ignoreWhitespace?: boolean; onIgnoreWhitespaceChange: (value: boolean) => void;
  onHistoryRequestHandled?: () => void;
  historyRequest?: { path: string; view: "history" | "blame" };
  onSelectCommit?: (id: string) => void; historyEnabled?: boolean; initialView?: "diff" | "history" | "blame"; head?: string | null;
  /** A file opened at a revision from the palette is not part of that commit's changes, so it has no diff. */
  diffEnabled?: boolean;
  /** A revision inside the History tab: the outer panel already has the file header, maximize and close. */
  embedded?: boolean;
  active?: boolean; operation: { current: boolean }; externalBusy: boolean; onBusyChange: (busy: boolean) => void; onRefresh: () => void;
  repositoryPath: string; selection: FileSelection | null; commitId?: string; refreshRevision: number; mode: DiffMode; onModeChange: (mode: DiffMode) => void; onClose: () => void; maximized: boolean; onToggleMaximize: () => void; editorPreferences?: EditorPreferences; onWordWrapChange?: (wordWrap: boolean) => void;
}) {
  const { t, message } = useI18n();
  const diffId = useId();
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const sideLabels = useRef<HTMLDivElement>(null);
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
      setNotice(action === "discard" ? t("hunk.discarded") : action === "stage" ? t("hunk.staged") : t("hunk.unstaged"));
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
  useEffect(() => { setView(diffEnabled ? initialView : initialView === "diff" ? "code" : initialView); }, [identity, initialView, diffEnabled]);
  useEffect(() => { if (historyRequest && historyRequest.path === selection?.path) { setView(historyRequest.view); onHistoryRequestHandled?.(); } }, [historyRequest]);
  // A file opened at a revision has no diff to show: fall back to its contents.
  useEffect(() => { if (!diffEnabled && view === "diff") setView("code"); }, [diffEnabled, view]);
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
  // The unified view reads the new side of the file to show the unchanged lines between hunks.
  const [unifiedSnapshot, setUnifiedSnapshot] = useState<{ identity: string; content: string | null } | null>(null);
  useEffect(() => {
    if (!selection || view !== "diff" || mode !== "inline") return;
    let active = true;
    invoke<FileContent>("repository_file_content", { path: repositoryPath, filePath: selection.path, group: selection.group, commitId: commitId ?? null })
      .then((file) => { if (active) setUnifiedSnapshot({ identity, content: file.content }); })
      .catch(() => { if (active) setUnifiedSnapshot({ identity, content: null }); });
    return () => { active = false; };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision, view, mode]);
  const hunks = useMemo(() => parsePatch(diff?.patch ?? ""), [diff]);
  // A binary image has no text diff: the Diff tab shows the file's image instead (the new side; a deleted file has none).
  const imageDiff = view === "diff" && !!diff?.binary && diff.image && diff.status !== "deleted";
  const [imageSnapshot, setImageSnapshot] = useState<{ identity: string; dataUrl: string | null } | null>(null);
  useEffect(() => {
    if (!selection || !imageDiff) return;
    let active = true;
    invoke<FileContent>("repository_file_content", { path: repositoryPath, filePath: selection.path, group: selection.group, commitId: commitId ?? null })
      .then((file) => { if (active) setImageSnapshot({ identity: fileIdentity, dataUrl: file.image ? file.dataUrl : null }); })
      .catch(() => { if (active) setImageSnapshot({ identity: fileIdentity, dataUrl: null }); });
    return () => { active = false; };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision, imageDiff]);
  const diffImage = imageDiff && imageSnapshot?.identity === fileIdentity ? imageSnapshot.dataUrl : null;
  const unifiedContent = mode === "inline" && unifiedSnapshot?.identity === identity ? unifiedSnapshot.content : null;
  const shownHunks = useMemo(() => (unifiedContent === null ? null : expandHunks(hunks, unifiedContent)) ?? hunks.map((hunk) => ({ ...hunk, before: [], after: [] })), [hunks, unifiedContent]);
  const syntax = useMemo(() => editorPreferences.syntaxHighlighting ? highlightDiff(shownHunks.map((hunk) => ({ ...hunk, lines: [...hunk.before, ...hunk.lines, ...hunk.after] })), selection?.path ?? "", diff?.originalPath) : { old: new Map(), new: new Map() }, [shownHunks, selection?.path, diff?.originalPath, editorPreferences.syntaxHighlighting]);
  const additions = hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line.kind === "added").length, 0);
  const removals = hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line.kind === "removed").length, 0);
  const blocked = busy || !!error || !!diff?.binary || !!diff?.truncated;
  // Both split halves get the width of the widest line on either side, so they stay equal and the side labels line up.
  const splitWidth = useMemo(() => {
    if (mode !== "split") return undefined;
    if (editorPreferences.wordWrap) return "100%";
    const columns = Math.max(1, ...shownHunks.map((hunk) => splitColumns(hunk.lines, editorPreferences.tabWidth)));
    return `max(560px, 100%, calc(2 * (${editorPreferences.lineNumbers ? 48 : 0}px + 33px + ${columns}ch)))`;
  }, [mode, shownHunks, editorPreferences.wordWrap, editorPreferences.tabWidth, editorPreferences.lineNumbers]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const previous = viewport.current;
    if (!diff && previous.identity === viewportIdentity) return;
    const header = element.querySelectorAll<HTMLElement>(".diff-hunk")[activeHunk];
    const hunkTop = header ? header.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop : 0;
    const position = diffScrollPosition(previous, viewportIdentity, mode, hunkTop);
    element.scrollTop = position.top; element.scrollLeft = position.left;
    if (sideLabels.current) sideLabels.current.scrollLeft = element.scrollLeft;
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
      if (!panel.current?.offsetParent || event.defaultPrevented || ignoresShortcuts(event.target) || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // Alt+Z toggles word wrap, matching common editors; the physical key works whatever Option types on macOS.
      if (event.code === "KeyZ" && view === "diff" && selection && onWordWrapChange) { event.preventDefault(); onWordWrapChange(!editorPreferences.wordWrap); return; }
      if (!["ArrowUp", "ArrowDown"].includes(event.key) || blocked || !hunks.length) return;
      event.preventDefault(); navigate(event.key === "ArrowUp" ? -1 : 1);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [activeHunk, hunks, blocked, mode, view, selection, editorPreferences.wordWrap, onWordWrapChange]);
  // ⌘F / Ctrl+F searches the open file; the History tab leaves it to the revision shown inside it.
  const [findOpen, setFindOpen] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const closeFind = () => { setFindOpen(false); scroll.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!active || !panel.current?.offsetParent || event.defaultPrevented || view === "history" || !selection) return;
      if (event.key === "Escape" && findOpen && panel.current.contains(document.activeElement)) { event.preventDefault(); closeFind(); return; }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f" || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      setFindOpen(true); setFindRequest((value) => value + 1);
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [active, view, selection, findOpen]);
  async function fileAction(action: FileAction) {
    if (!selection) return;
    setActionError("");
    try {
      await runFileAction(repositoryPath, [selection.path], action);
      if (action === "copy") setNotice(t("file.pathCopied"));
    } catch (cause) { setActionError(`${t(fileActionErrors[action])}: ${String(cause)}`); }
  }
  // Right-clicking the file name offers the same file actions as the change list (GK-029).
  const showFileMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    const missing = diff?.status === "deleted";
    void Menu.new({ items: [
      { id: "open-editor", text: t("file.openInExternalEditor"), enabled: !missing, action: () => void fileAction("editor") },
      { id: "open-default", text: t("file.openWithDefaultApp"), enabled: !missing, action: () => void fileAction("default") },
      { id: "reveal", text: t("file.revealInFinder"), action: () => void fileAction("reveal") },
      { id: "copy-path", text: t("file.copyFullPath"), action: () => void fileAction("copy") },
    ] }).then((menu) => menu.popup(new LogicalPosition(...toWindowPoint(event.clientX, event.clientY)))).catch((cause) => setActionError(String(cause)));
  };
  // A conflicted text file opens the merge editor in place of the diff, like the graph gives way to the diff.
  // Binary conflicts open it too, in whole-file mode.
  if (!commitId && selection?.group === "conflicts" && !diff?.image) return <ConflictResolution key={selection.path} repositoryPath={repositoryPath} filePath={selection.path} operation={operation} onBusyChange={onBusyChange} onClose={() => { onClose(); onRefresh(); }} onResolved={() => { if (onConflictResolved) onConflictResolved(selection.path); else onClose(); onRefresh(); }} />;
  const lineRow = (line: DiffLine, key: string | number) => <tr key={key} className={line.kind}>{editorPreferences.lineNumbers && <><td className="diff-number">{line.oldLine}</td><td className="diff-number">{line.newLine}</td></>}<td className={`diff-code ${line.kind}`}><span className="diff-sign" aria-hidden="true">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</span>{line.kind === "note" ? t("diff.noNewlineAtEof") : <CodeText line={line} side={line.kind === "removed" ? "old" : "new"} syntax={syntax} />}</td></tr>;
  return <section ref={panel} className="diff-panel" data-file-find={view === "history" ? undefined : "true"} aria-labelledby={`${diffId}-title`} aria-busy={busy || pending}>
    <div className="diff-toolbar" data-tauri-drag-region={maximized && !embedded ? true : undefined}><div className="file-view-tabs" role="group" aria-label={t("diff.fileView")}>{([['diff', 'diff.view.diff'], ['code', 'diff.view.code'], ['preview', 'diff.view.preview']] as const).map(([id, label]) => <button key={id} aria-pressed={view === id} disabled={!selection || (id === "diff" && !diffEnabled)} title={id === "diff" && !diffEnabled ? t("diff.noDiffAtRevision") : undefined} onClick={() => setView(id)}>{t(label)}</button>)}{historyEnabled && <button data-file-history-trigger disabled={!selection} aria-pressed={view === "history"} onClick={() => setView("history")}>{t("file.history")}</button>}{(historyEnabled || commitId) && <button disabled={!selection} aria-pressed={view === "blame"} onClick={() => setView("blame")}>{t("file.blame")}</button>}</div>{view === "diff" && <><DiffNavigation current={activeHunk} count={blocked ? 0 : hunks.length} onNavigate={navigate} /><DiffOptions ignoreWhitespace={ignoreWhitespace} whitespaceDisabled={!selection || pending || externalBusy} onIgnoreWhitespaceChange={onIgnoreWhitespaceChange} wordWrap={editorPreferences.wordWrap} wordWrapDisabled={!selection || !onWordWrapChange} onWordWrapChange={(value) => onWordWrapChange?.(value)} /><div className="diff-mode" role="group" aria-label={t("diff.display")}><button disabled={blocked || !selection} aria-pressed={mode === "hunk"} onClick={() => onModeChange("hunk")} title={t("diff.hunkView")}>Hunk</button><button disabled={blocked || !selection} aria-pressed={mode === "split"} onClick={() => onModeChange("split")} title={t("diff.sideBySideView")}>{t("diff.split")}</button><button disabled={blocked || !selection} aria-pressed={mode === "inline"} onClick={() => onModeChange("inline")} title={t("diff.inlineView")}>{t("diff.unified")}</button></div></>}{embedded ? <button className="icon-button" aria-label={t("diff.showCommitInGraph")} title={t("diff.showCommitInGraph")} disabled={!onSelectCommit || !commitId} onClick={() => { if (commitId) onSelectCommit?.(commitId); }}><Icon name="git-commit-horizontal" /></button> : <button className="diff-maximize icon-button" aria-label={maximized ? t("diff.restore") : t("diff.maximize")} title={maximized ? t("diff.restore") : t("diff.maximize")} aria-pressed={maximized} onClick={onToggleMaximize}><Icon name={maximized ? "minimize-2" : "maximize-2"} /></button>}</div>
    {!embedded && <header className="diff-header" onContextMenu={selection ? showFileMenu : undefined}><Icon name="file" size={14} /><h2 id={`${diffId}-title`} title={selection?.path}>{selection?.path ?? t("diff.placeholderTitle")}</h2>{selection && <><span className="diff-group">{commitId ? `Commit ${commitId.slice(0, 7)}` : t(groupLabels[selection.group])}</span>{view === "diff" && !diff?.binary && <span className="diff-counts"><b>+{additions}</b><i>−{removals}</i></span>}<button className="icon-button" aria-label={t("file.openInExternalEditor")} title={t("file.openInExternalEditor")} disabled={diff?.status === "deleted"} onClick={() => void fileAction("editor")}><Icon name="square-arrow-out-up-right" size={14} /></button><button className="icon-button" aria-label={t("file.revealInFinder")} title={t("file.revealInFinder")} onClick={() => void fileAction("reveal")}><Icon name="folders" size={14} /></button><button className="icon-button" aria-label={t("file.copyFullPath")} title={t("file.copyFullPath")} onClick={() => void fileAction("copy")}><Icon name="copy" size={14} /></button><button className="close-diff icon-button" aria-label={t("diff.close")} title={t("diff.close")} onClick={onClose}><Icon name="x" size={14} /></button></>}</header>}
    {busy && selection && view === "diff" && <div className="diff-loading" role="status">{t("diff.readingDifferences")}</div>}
    {actionError && <div className="error diff-error" role="alert">{message(actionError)}</div>}
    <dialog ref={discardDialog} className="discard-hunk-dialog" aria-labelledby={`${diffId}-discard-title`} onCancel={(event) => { event.preventDefault(); if (!pending) closeDiscard(); }}>
      <header className="dialog-header"><span className="dialog-glyph"><Icon name="trash-2" size={14} /></span><h2 id={`${diffId}-discard-title`}>{t("hunk.discardConfirmTitle")}</h2></header><p>{diff?.status === "untracked" ? t("hunk.discardNewFileDescription") : t("hunk.discardConfirmDescription")}</p><code>{selection?.path}</code>
      {actionError && <p role="alert">{message(actionError)}</p>}
      <footer><button autoFocus={!!discard} disabled={pending} onClick={closeDiscard}>{t("common.cancel")}</button><button className="discard-hunk" disabled={pending || externalBusy} onClick={() => { if (discard) void actHunk("discard", discard.index, discard.patch); }}>{pending ? t("operation.inProgress") : t("hunk.discard")}</button></footer>
    </dialog>
    {view === "diff" && selection && ignoreWhitespace && <div className="diff-notice" role="status">{t("diff.whitespaceIgnoredNotice")}{!commitId && selection.group !== "conflicts" && <> {t("hunk.filterActiveHint")}</>}</div>}
    {diff?.originalPath && <div className="diff-notice">{t("diff.renamedLabel")}{" "}<code>{diff.originalPath}</code> → <code>{diff.path}</code></div>}
    {!commitId && selection?.group === "conflicts" && (diff?.binary || diff?.image) && <div className="diff-notice conflict-notice" role="status"><strong>{t(diff.binary ? "diff.conflict.binary" : "diff.conflict.image")}</strong><span>{t("diff.conflict.externalToolHint")}</span></div>}
    {diff?.conflict && <div className="diff-notice conflict-notice">{t("diff.conflict.unresolvedDescription")}</div>}
    {view === "diff" && selection && !error && hunks.length > 0 && <div className={`diff-side-labels${mode === "split" ? " split" : ""}`} ref={sideLabels}>{mode === "split" ? <div className="diff-side-track" style={{ width: splitWidth }}><span>{commitId ? t("diff.firstParentOrEmptyBase") : selection.group === "staged" ? "HEAD" : selection.group === "conflicts" ? t("diff.ourVersion") : t("diff.index")}</span><span>{commitId ? `Commit ${commitId.slice(0, 7)}` : selection.group === "staged" ? t("diff.index") : t("diff.workingDirectory")}</span></div> : <span>{t("diff.previousVersion")}{" "}{commitId ? `Commit ${commitId.slice(0, 7)}` : selection.group === "staged" ? t("diff.index") : t("diff.workingDirectory")}</span>}<span className="diff-counts"><b>+{additions}</b><i>−{removals}</i></span></div>}
    {view === "blame" && !commitId && selection && <div className="diff-notice" role="status">{t("diff.localChangesNotIncluded")}</div>}
    {view !== "history" && selection && <FileFind open={findOpen} scope={scroll} focusRequest={findRequest} onClose={closeFind} />}
    {view === "history" && selection ? <FileHistoryPanel key={identity} repositoryPath={repositoryPath} filePath={historyPath} commitId={commitId} onClose={() => { setView("diff"); requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>("[data-file-history-trigger]")?.focus()); }} renderRevision={(revision) => <DiffPanel key={`${revision.id}:${revision.path}`} active={active} ignoreWhitespace={ignoreWhitespace} onIgnoreWhitespaceChange={onIgnoreWhitespaceChange} repositoryPath={repositoryPath} selection={{ group: "staged", path: revision.path }} commitId={revision.id} refreshRevision={0} mode={mode} onModeChange={onModeChange} onClose={onClose} maximized={maximized} onToggleMaximize={onToggleMaximize} operation={operation} externalBusy={externalBusy} onBusyChange={onBusyChange} onRefresh={onRefresh} editorPreferences={editorPreferences} onWordWrapChange={onWordWrapChange} onSelectCommit={onSelectCommit} historyEnabled={false} embedded />} /> : <div ref={scroll} className="diff-scroll" data-refreshing={busy && !!diff ? "true" : undefined} onScroll={(event) => {
      const element = event.currentTarget;
      if (diff) viewport.current = { identity: viewportIdentity, mode, top: element.scrollTop, left: element.scrollLeft };
      if (sideLabels.current) sideLabels.current.scrollLeft = element.scrollLeft;
      const positions = Array.from(element.querySelectorAll<HTMLElement>(".diff-hunk")).map((header) => header.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop);
      setActiveHunk(hunkAtScroll(positions, element.scrollTop, element.scrollHeight - element.clientHeight - element.scrollTop <= 2));
    }} tabIndex={0} role="region" aria-label={view === "diff" ? mode === "split" ? t("diff.sideBySide") : mode === "hunk" ? t("diff.hunkDiff") : t("diff.inline") : view === "blame" ? t("diff.fileBlame") : view === "code" ? t("diff.fileContents") : t("diff.filePreview")}>
      {view === "blame" ? blameRevision ? <FileBlameView key={`${blameRevision}:${historyPath}`} repositoryPath={repositoryPath} filePath={historyPath} commitId={blameRevision} onCommit={onSelectCommit} /> : <p className="diff-message" role="status">{t("diff.noHistoryInReference")}</p> : view !== "diff" ? (busy && !fileContent ? <p className="diff-message" role="status">{t(view === "code" ? "diff.readingFileContents" : "diff.preparingPreview")}</p> : error ? <p className="diff-message error" role="alert">{message(error)}</p> : fileContent && selection ? <FilePreview path={selection.path} file={fileContent} syntaxHighlighting={editorPreferences.syntaxHighlighting} lineNumbers={editorPreferences.lineNumbers} codeOnly={view === "code"} /> : null) : !selection ? <div className="diff-empty"><Icon name="file" size={28} /><p>{t("diff.selectFile")}</p><span>{t("settings.editor.keywords")}</span></div> : error ? <div className="error diff-error" role="alert"><strong>{t("diff.error.readFailed")}</strong><p>{message(error)}</p></div> : diff?.binary ? diffImage ? <div className="image-preview diff-image"><img src={diffImage} alt={t("filePreview.label", { path: selection.path })} /></div> : <p className="diff-message">{t("diff.binaryFile")}</p> : diff?.truncated ? <p className="diff-message">{t("diff.tooLarge")}</p> : busy && !diff ? null : hunks.length === 0 ? <p className="diff-message">{(diff?.message ? message(diff.message) : "") || (ignoreWhitespace ? t("diff.noDifferencesWithWhitespaceFilter") : diff?.status === "renamed" ? t("diff.renamedWithoutChanges") : t("diff.noTextDifferences"))}</p> : <table className={`diff-table ${mode}${editorPreferences.lineNumbers ? " has-line-numbers" : ""}${editorPreferences.wordWrap ? " wrap" : ""}`} style={splitWidth ? { width: splitWidth } : undefined} aria-label={t("diff.changedLines")}><colgroup>{mode === "split" ? editorPreferences.lineNumbers ? <><col className="number-column" /><col /><col className="number-column" /><col /></> : <><col /><col /></> : editorPreferences.lineNumbers ? <><col className="number-column" /><col className="number-column" /><col /></> : <col />}</colgroup>{shownHunks.map((hunk, index) => <tbody key={index}>
        {hunk.before.map((line, lineIndex) => lineRow(line, `before-${lineIndex}`))}
        <tr className="diff-hunk" tabIndex={-1} aria-current={index === activeHunk ? "true" : undefined}><td colSpan={mode === "split" ? editorPreferences.lineNumbers ? 4 : 2 : editorPreferences.lineNumbers ? 3 : 1}><span className="hunk-header-content"><span>{hunk.header}</span>{!commitId && selection?.group !== "conflicts" && <HunkActions staged={selection?.group === "staged"} disabledReason={ignoreWhitespace ? t("hunk.ignoreWhitespaceActiveHint") : undefined} disabled={ignoreWhitespace || blocked || pending || externalBusy || ["renamed", "copied", "typechanged"].includes(diff?.status ?? "")} onAction={(action) => {
          if (action === "discard") { discardTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setActionError(""); setDiscard({ index, patch: diff!.patch }); }
          else void actHunk(action, index, diff!.patch);
        }} />}</span></td></tr>
        {mode === "split" ? splitRows(hunk.lines).map((row, rowIndex) => <tr key={rowIndex}><CodeCell line={row.left} side="old" syntax={syntax} lineNumbers={editorPreferences.lineNumbers} /><CodeCell line={row.right} side="new" syntax={syntax} lineNumbers={editorPreferences.lineNumbers} /></tr>) : hunk.lines.map((line, lineIndex) => lineRow(line, lineIndex))}{hunk.after.map((line, lineIndex) => lineRow(line, `after-${lineIndex}`))}
      </tbody>)}</table>}
    </div>}
  </section>;
}
