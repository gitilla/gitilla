import { useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { graphColumns, columnWidth, readGraphColumns, type GraphColumnId } from "./graphColumns";
import { invoke } from "@tauri-apps/api/core";
import { Menu } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { graphEdgePath, layoutGraph, selectCommits, type GraphVisibility } from "./graph";
import { ignoresShortcuts, nextItemIndex } from "./keyboard";
import "./HistoryGraph.css";
import { Icon } from "./WorkspaceControls";
import CopyButton from "./CopyButton";

export type Commit = { id: string; parents: string[]; subject: string; author: string; timestamp: number };
export type GitRef = { name: string; kind: string; target: string; current: boolean };
export type WorkInProgress = { staged: number; unstaged: number; untracked: number; conflicts: number; parent: string | null };
export type History = { commits: Commit[]; refs: GitRef[]; wip: WorkInProgress | null; hasMore: boolean };

const colors = ["var(--accent)", "var(--purple)", "var(--blue)", "var(--yellow)", "var(--red)", "var(--cyan)", "var(--green)"];
const rowHeight = 34;
const x = (lane: number) => 24 + lane * 28;


function RefBadge({ reference }: { reference: GitRef }) {
  const { t } = useI18n();
  const label = reference.kind === "tag" ? "Tag" : reference.kind === "stash" ? "Stash" : reference.kind === "remote" ? t("Remoto") : reference.kind === "head" ? "HEAD" : "Branch";
  return <span className={`ref-badge ref-${reference.kind} ${reference.current ? "ref-current" : ""}`} title={`${label}: ${reference.name}${reference.current ? t(" · corrente") : ""}`}>
    <Icon name={reference.kind === "tag" ? "tag" : reference.kind === "stash" ? "archive" : reference.kind === "remote" ? "cloud" : "git-branch"} size={11} />
    <span className="sr-only">{label}: </span>{reference.name}
  </span>;
}

export function CommitGraph({ history, selected, onSelect, onWorktree, onCreateBranch, onCherryPick, onRevert, commitOperationDisabled, branchDisabled = false, showTags = true, showStashes = true, repositoryPath = "" }: { repositoryPath?: string; showTags?: boolean; showStashes?: boolean; history: History; selected: string | null; onSelect: (id: string) => void; onWorktree?: () => void; onCreateBranch?: (id: string) => void; onCherryPick?: (commits: Commit[]) => void; onRevert?: (commit: Commit) => void; commitOperationDisabled?: boolean; branchDisabled?: boolean }) {
  const { t, locale, message } = useI18n();
  const [columns, setColumns] = useState(() => {
    try { return readGraphColumns(localStorage.getItem(`gitilla.graphColumns:${repositoryPath}`)); }
    catch { return readGraphColumns(null); }
  });
  const [columnMenu, setColumnMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLTableSectionElement>(null);
  const resize = useRef<{ id: GraphColumnId; x: number; width: number } | null>(null);
  const closeColumnMenu = () => { setColumnMenu(null); headerRef.current?.querySelector<HTMLElement>("th")?.focus(); };
  useEffect(() => {
    try { localStorage.setItem(`gitilla.graphColumns:${repositoryPath}`, JSON.stringify(columns)); }
    catch { /* Column controls also work without storage. */ }
  }, [columns, repositoryPath]);
  useEffect(() => {
    if (!columnMenu) return;
    menuRef.current?.querySelector<HTMLElement>("input:not(:disabled)")?.focus();
    const close = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setColumnMenu(null); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [columnMenu]);
  const visible = graphColumns.filter((column) => columns[column.id].visible);
  const [picked, setPicked] = useState<{ ids: string[]; anchor: string } | null>(null);
  const stashIds = new Set(history.refs.filter((reference) => reference.kind === "stash").map((reference) => reference.target));
  const order = history.commits.filter((commit) => !stashIds.has(commit.id)).map((commit) => commit.id);
  const pickedIds = selected && picked?.ids.includes(selected) ? picked.ids.filter((id) => order.includes(id)) : selected ? [selected] : [];
  useEffect(() => { if (!selected || !picked?.ids.includes(selected)) setPicked(null); }, [selected]);
  function selectCommit(id: string, event?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) {
    const next = selectCommits(pickedIds.length ? { ids: pickedIds, anchor: picked?.anchor ?? selected! } : null, id, order, !!event && (event.metaKey || event.ctrlKey), !!event?.shiftKey);
    setPicked(next); onSelect(next.ids.includes(id) ? id : next.ids[next.ids.length - 1]);
  }
  const menu = useRef<Menu | null>(null);
  const menuRequest = useRef(0);
  const [menuError, setMenuError] = useState("");
  useEffect(() => () => { ++menuRequest.current; void menu.current?.close().catch(() => {}); }, []);
  async function showCommitMenu(id: string, left: number, top: number) {
    if (!onCreateBranch && !onCherryPick && !onRevert) return;
    const request = ++menuRequest.current;
    const previous = menu.current; menu.current = null;
    const ids = pickedIds.includes(id) ? pickedIds : [id];
    const commits = history.commits.filter((commit) => ids.includes(commit.id) && !stashIds.has(commit.id)).reverse();
    setPicked({ ids, anchor: picked?.anchor ?? id });
    setMenuError(""); onSelect(id);
    try {
      await previous?.close();
      const next = await Menu.new({ items: [
        ...(onCreateBranch ? [{ id: "create-branch-here", text: t("Create branch here"), enabled: !branchDisabled, action: () => onCreateBranch(id) }] : []),
        ...(onCherryPick ? [{ id: "cherry-pick", text: commits.length > 1 ? t("Cherry pick {count} commits", { count: commits.length }) : t("Cherry pick commit"), enabled: !commitOperationDisabled && commits.length > 0 && commits.every((commit) => commit.parents.length < 2), action: () => onCherryPick(commits) }] : []),
        ...(onRevert ? [{ id: "revert-commit", text: t("Revert commit"), enabled: !commitOperationDisabled && commits.length === 1, action: () => onRevert(commits[0]) }] : []),
      ] });
      if (request !== menuRequest.current) { await next.close(); return; }
      menu.current = next;
      await next.popup(new LogicalPosition(left, top));
    } catch (cause) { if (request === menuRequest.current) setMenuError(String(cause)); }
  }
  const dateFormat = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short" });
  const fullDateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" });
  const wip = history.wip;
  const dirty = !!wip && wip.staged + wip.unstaged + wip.untracked + wip.conflicts > 0;
  const nodes = [
    ...(dirty ? [{ id: "work-in-progress", parents: wip.parent ? [wip.parent] : [] }] : []),
    ...history.commits,
  ];
  const layout = layoutGraph(nodes);
  const refsByTarget = new Map<string, GitRef[]>();
  const currentBranchTarget = history.refs.find((reference) => reference.kind === "local" && reference.current)?.target;
  for (const reference of history.refs) {
    if ((reference.kind === "tag" && !showTags) || (reference.kind === "stash" && !showStashes)) continue;
    if (reference.kind === "head" && reference.target === currentBranchTarget) continue;
    const refs = refsByTarget.get(reference.target) ?? [];
    refs.push(reference);
    refsByTarget.set(reference.target, refs);
  }

  const graphWidth = Math.max(100, x(layout.lanes - 1) + 20);
  const positions = new Map(nodes.map((node, index) => [node.id, index]));
  const graphSvg = <svg aria-hidden="true" width={graphWidth} height={nodes.length * rowHeight}>
    {pickedIds.filter((id) => positions.has(id)).map((id) => <rect key={id} x="0" y={positions.get(id)! * rowHeight} width={graphWidth} height={rowHeight} fill="var(--selected)" />)}
    {dirty && <rect x="0" y="0" width={graphWidth} height={rowHeight} fill="var(--selected)" />}
    {nodes.flatMap((node, index) => layout.rows[index].parents.map((parent, parentIndex) => {
      const startX = x(layout.rows[index].lane);
      const endX = x(parent.lane);
      const startY = index * rowHeight + rowHeight / 2;
      const endRow = positions.get(node.parents[parentIndex]);
      const endY = endRow === undefined ? nodes.length * rowHeight : endRow * rowHeight + rowHeight / 2;
      const path = graphEdgePath({ x: startX, y: startY }, x(parent.via), { x: endX, y: endY }, rowHeight / 2);
      return <path key={`${node.id}:${parentIndex}`} d={path} stroke={colors[parent.color % colors.length]} strokeWidth="2" fill="none" strokeDasharray={stashIds.has(node.id) ? "1 3" : node.id === "work-in-progress" ? "4 4" : undefined} strokeLinecap={stashIds.has(node.id) ? "round" : undefined} />;
    }))}
    {nodes.map((node, index) => {
      const row = layout.rows[index];
      const isWip = node.id === "work-in-progress";
      if (stashIds.has(node.id)) return <g key={node.id} className="graph-stash-node" transform={`translate(${x(row.lane)} ${index * rowHeight + rowHeight / 2})`} style={{ cursor: "pointer" }} onClick={() => onSelect(node.id)}>
        <title>Stash</title>
        <rect x="-11" y="-11" width="22" height="22" rx="1" fill="var(--bg)" stroke={colors[row.color % colors.length]} strokeWidth="2" strokeDasharray="1 3" strokeLinecap="round" />
        <path d="M-7 0l3-4h8l3 4v5H-7Zm0 0h4l1 2h4l1-2h4" fill="none" stroke={colors[row.color % colors.length]} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      </g>;
      return <circle key={node.id} cx={x(row.lane)} cy={index * rowHeight + rowHeight / 2} r={isWip ? 7 : 5} stroke={colors[row.color % colors.length]} strokeWidth="2" fill={isWip ? "var(--bg)" : colors[row.color % colors.length]} strokeDasharray={isWip ? "3 2" : undefined} style={{ cursor: "pointer" }} onClick={(event) => isWip ? onWorktree?.() : selectCommit(node.id, event)} onContextMenu={(event) => {
        event.stopPropagation();
        if (isWip || (!onCreateBranch && !onCherryPick && !onRevert)) return;
        event.preventDefault(); void showCommitMenu(node.id, event.clientX, event.clientY);
      }} />;
    })}
  </svg>;

  return <>
    {onCherryPick && <p className="commit-selection-hint">{t("Seleziona più commit con ⌘/Ctrl o Shift, poi fai clic destro.")}{pickedIds.length > 1 && ` · ${t("{count} commit selezionati", { count: pickedIds.length })}`}</p>}
    {menuError && <div className="error" role="alert"><strong>{t("Impossibile aprire il menu commit")}</strong><p>{message(menuError)}</p></div>}
    {columnMenu && createPortal(<div ref={menuRef} className="graph-column-menu" role="dialog" aria-label={t("Colonne del grafo")} style={{ left: columnMenu.x, top: columnMenu.y }} onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); closeColumnMenu(); }
    }}><strong>{t("Colonne del grafo")}</strong>{graphColumns.map((column) => <label key={column.id}><input type="checkbox" checked={columns[column.id].visible} disabled={column.id === "commit"} onChange={(event) => setColumns((current) => ({ ...current, [column.id]: { ...current[column.id], visible: event.target.checked } }))} />{t(column.label)}</label>)}<button onClick={() => setColumns(readGraphColumns(null))}>{t("Ripristina colonne")}</button><button onClick={closeColumnMenu}>{t("Chiudi")}</button></div>, document.body)}
    {nodes.length ? <div className="graph-scroll" role="region" aria-label={t("Grafo della cronologia")} tabIndex={0} onKeyDown={(event) => {
      if (ignoresShortcuts(event.target) || event.altKey || !history.commits.length) return;
      const key = event.key.toLowerCase();
      const first = key === "home" || (event.metaKey && key === "arrowup");
      const last = key === "end" || (event.metaKey && key === "arrowdown");
      if (!["arrowup", "arrowdown", "j", "k"].includes(key) && !first && !last) return;
      if ((event.ctrlKey || event.metaKey) && !first && !last) return;
      event.preventDefault(); event.stopPropagation();
      const index = history.commits.findIndex((commit) => commit.id === selected);
      const next = first ? 0 : last ? history.commits.length - 1 : nextItemIndex(index, history.commits.length, key === "arrowup" || key === "k");
      if (stashIds.has(history.commits[next].id)) onSelect(history.commits[next].id); else selectCommit(history.commits[next].id, event);
      const button = event.currentTarget.querySelectorAll<HTMLButtonElement>(".commit-select:not(.wip-select)")[next];
      button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: "nearest" });
    }}>
      <table className="commit-table" style={{ width: `max(100%, ${visible.reduce((total, column) => total + columns[column.id].width, 0)}px)` }}>
        <colgroup>{visible.map((column) => <col key={column.id} style={{ width: columns[column.id].width }} />)}</colgroup>
        <caption className="sr-only">{t("Commit in ordine topologico, con branch, tag e collegamenti ai genitori.")}</caption>
        <thead ref={headerRef} onContextMenu={(event) => {
          event.preventDefault(); setColumnMenu({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 240)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 330)) });
        }}><tr>{visible.map((column) => <th key={column.id} scope="col" data-column={column.id} tabIndex={0} onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault(); event.stopPropagation(); const bounds = event.currentTarget.getBoundingClientRect();
            setColumnMenu({ x: Math.max(8, Math.min(bounds.left, window.innerWidth - 240)), y: Math.max(8, Math.min(bounds.bottom, window.innerHeight - 330)) });
          }
        }}>{t(column.label)}<span className="graph-column-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("Ridimensiona colonna {name}", { name: t(column.label) })} aria-valuemin={column.min} aria-valuemax={1600} aria-valuenow={Math.round(columns[column.id].width)} onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault(); event.stopPropagation();
          const widths = Array.from(headerRef.current!.querySelectorAll<HTMLTableCellElement>("th")).map((cell) => [cell.dataset.column as GraphColumnId, cell.getBoundingClientRect().width] as const);
          setColumns((current) => {
            const next = { ...current };
            for (const [id, width] of widths) next[id] = { ...next[id], width: columnWidth(id, width) };
            return next;
          });
          resize.current = { id: column.id, x: event.clientX, width: event.currentTarget.parentElement!.getBoundingClientRect().width };
          event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.focus();
        }} onPointerMove={(event) => {
          const drag = resize.current; if (!drag) return;
          const width = columnWidth(drag.id, drag.width + event.clientX - drag.x);
          setColumns((current) => ({ ...current, [drag.id]: { ...current[drag.id], width } }));
        }} onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onLostPointerCapture={() => { resize.current = null; }} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          const width = event.key === "Home" ? column.min : event.key === "End" ? 1600 : columnWidth(column.id, columns[column.id].width + (event.key === "ArrowLeft" ? -10 : 10));
          setColumns((current) => ({ ...current, [column.id]: { ...current[column.id], width } }));
        }} onDoubleClick={() => setColumns((current) => ({ ...current, [column.id]: { ...current[column.id], width: column.width } }))} /></th>)}</tr></thead>
        <tbody>{nodes.map((node, index) => {
          const isWip = node.id === "work-in-progress";
          const commit = isWip ? null : history.commits[index - (dirty ? 1 : 0)];
          return <tr key={node.id} className={`${pickedIds.includes(node.id) ? "selected-commit" : ""} ${isWip ? "wip-row" : ""}`} onContextMenu={(event) => {
            if (isWip || stashIds.has(node.id) || (!onCreateBranch && !onCherryPick && !onRevert) || (event.target instanceof Element && event.target.closest(".graph-cell"))) return;
            event.preventDefault(); event.stopPropagation(); void showCommitMenu(node.id, event.clientX, event.clientY);
          }} onClick={(event) => {
            if (event.target instanceof Element && !event.target.closest("button, .graph-cell")) {
              if (isWip) onWorktree?.(); else if (stashIds.has(node.id)) onSelect(node.id); else selectCommit(node.id, event);
            }
          }}>
            {columns.graph.visible && index === 0 && <td className="graph-cell" rowSpan={nodes.length}>{graphSvg}</td>}
            <td>{isWip ? <button className="commit-subject commit-select wip-select" onClick={onWorktree} aria-pressed={selected === null}><span>{t("Working directory")}</span><span className="wip-badge">{wip!.staged + wip!.unstaged + wip!.untracked + wip!.conflicts} {t("changes")}</span></button> : <button className="commit-subject commit-select" onClick={(event) => stashIds.has(node.id) ? onSelect(node.id) : selectCommit(node.id, event)} aria-haspopup={(onCreateBranch || onCherryPick || onRevert) && !stashIds.has(node.id) ? "menu" : undefined} onKeyDown={(event) => {
              if (stashIds.has(node.id) || (!onCreateBranch && !onCherryPick && !onRevert) || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
              event.preventDefault(); event.stopPropagation();
              const bounds = event.currentTarget.getBoundingClientRect();
              void showCommitMenu(node.id, bounds.left, bounds.bottom);
            }} aria-pressed={pickedIds.includes(node.id)} title={commit!.subject}>{(refsByTarget.get(node.id) ?? []).map((reference) => <RefBadge key={`${reference.kind}:${reference.name}`} reference={reference} />)}<span className="commit-message">{commit!.subject || t("(senza messaggio)")}</span>{node.parents.length > 1 && <span className="merge-label">Merge</span>}</button>}</td>
            {columns.author.visible && <td className="commit-author-column"><div className="commit-author" title={commit?.author}>{commit?.author ?? "—"}</div></td>}
            {columns.sha.visible && <td className="commit-sha-column">{commit ? <CopyButton value={commit.id} label={t("Copia SHA")}><code className="commit-sha">{commit.id.slice(0, 7)}</code></CopyButton> : "—"}</td>}
            {columns.date.visible && <td className="commit-date-column"><div className="commit-date" title={commit ? fullDateFormat.format(new Date(commit.timestamp * 1000)) : undefined}>{commit ? dateFormat.format(new Date(commit.timestamp * 1000)) : t("now")}</div></td>}
          </tr>;
        })}</tbody>
      </table>
    </div> : <div className="history-empty">{t("Nessun commit ancora. La cronologia comparirà qui dopo il primo commit.")}</div>}
  </>;
}

export function GraphOptions({ visibility, onChange }: { visibility: GraphVisibility; onChange: (value: GraphVisibility) => void }) {
  const { t } = useI18n();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => { if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false; };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  return <details ref={menu} className="graph-options" onKeyDown={(event) => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); menu.current!.open = false; menu.current?.querySelector<HTMLElement>("summary")?.focus(); }
  }}><summary aria-label={t("History options")} title={t("History options")}><Icon name="ellipsis" /></summary><fieldset aria-label={t("Visibilità nel grafo")}>
    <legend>{t("Visibilità nel grafo")}</legend>
    <label><input type="checkbox" checked={visibility.tags} onChange={(event) => onChange({ ...visibility, tags: event.target.checked })} />{t("Mostra tutti i tag")}</label>
    <label><input type="checkbox" checked={visibility.stashes} onChange={(event) => onChange({ ...visibility, stashes: event.target.checked })} />{t("Mostra tutti gli stash")}</label>
  </fieldset></details>;
}

export default function HistoryGraph({ repositoryPath, refreshRevision, onRefresh, onHistory, selected, onSelect, onWorktree, onCreateBranch, onCherryPick, onRevert, commitOperationDisabled, branchDisabled, visibility, onVisibilityChange }: { visibility: GraphVisibility; onVisibilityChange: (value: GraphVisibility) => void; repositoryPath: string; refreshRevision: number; onRefresh: () => void; onHistory: (history: History) => void; selected: string | null; onSelect: (id: string) => void; onWorktree: () => void; onCreateBranch: (id: string) => void; onCherryPick: (commits: Commit[]) => void; onRevert: (commit: Commit) => void; commitOperationDisabled: boolean; branchDisabled: boolean }) {
  const { t, message } = useI18n();
  const [snapshot, setSnapshot] = useState<{ path: string; history: History } | null>(null);
  const [limit, setLimit] = useState(200);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Commit[]>([]);
  const [searchError, setSearchError] = useState("");
  const [searching, setSearching] = useState(false);
  const request = useRef(0);
  const history = snapshot?.path === repositoryPath ? snapshot.history : null;

  useEffect(() => {
    if (!searchOpen || !query.trim()) { setResults([]); setSearching(false); setSearchError(""); return; }
    let active = true; setSearching(true); setResults([]); setSearchError("");
    const timer = window.setTimeout(() => {
      invoke<Commit[]>("repository_search_commits", { path: repositoryPath, query }).then((result) => { if (active) setResults(result); }).catch((cause) => { if (active) setSearchError(String(cause)); }).finally(() => { if (active) setSearching(false); });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [repositoryPath, query, searchOpen, refreshRevision]);

  useEffect(() => {
    const id = ++request.current;
    setBusy(true);
    setError("");
    invoke<History>("repository_history", { path: repositoryPath, limit, showTags: visibility.tags, showStashes: visibility.stashes })
      .then((result) => {
        if (id === request.current) {
          setSnapshot({ path: repositoryPath, history: result });
          onHistory(result);
        }
      })
      .catch((cause) => { if (id === request.current) setError(String(cause)); })
      .finally(() => { if (id === request.current) setBusy(false); });
    return () => { ++request.current; };
  }, [repositoryPath, limit, refreshRevision, onHistory, visibility.tags, visibility.stashes]);

  return <section className="history-panel" aria-labelledby="history-title" aria-busy={busy}>
    <div className="history-toolbar"><h2 id="history-title">{t("Commit graph")}</h2><span className="all-branches-badge">{t("All branches")}</span><div className="toolbar-spacer" /><button className="icon-button" aria-label={t("Cerca commit")} title={t("Cerca commit")} aria-expanded={searchOpen} onClick={() => setSearchOpen((value) => !value)}><Icon name="search" /></button><button className="icon-button" disabled={busy} onClick={onRefresh} aria-label={t("Aggiorna cronologia")} title={t("Aggiorna cronologia")}><Icon name="refresh-cw" /></button><GraphOptions visibility={visibility} onChange={onVisibilityChange} /></div>
    {searchOpen && <div className="commit-search" onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") setSearchOpen(false); }}><label className="sr-only" htmlFor="commit-query">{t("Cerca per messaggio, autore o SHA")}</label><input autoFocus id="commit-query" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Cerca per messaggio, autore o SHA")} maxLength={1000} />{query.trim() && <div className="search-results" aria-busy={searching}>{searchError ? <p className="error" role="alert">{message(searchError)}</p> : searching ? <p role="status">{t("Ricerca…")}</p> : <><p role="status">{t("{count} risultati · massimo 100", { count: results.length })}</p>{results.map((commit) => <div className="search-result" key={commit.id}><button aria-pressed={selected === commit.id} onClick={() => onSelect(commit.id)}><code>{commit.id.slice(0, 7)}</code><span>{commit.subject}</span><small>{commit.author}</small></button><CopyButton value={commit.id} label={t("Copia SHA")} /></div>)}</>}</div>}</div>}
    {error && <div className="error" role="alert"><strong>{history ? t("Cronologia non aggiornata") : t("Impossibile caricare la cronologia")}</strong><p>{message(error)}</p></div>}
    {history ? <CommitGraph key={repositoryPath} repositoryPath={repositoryPath} showTags={visibility.tags} showStashes={visibility.stashes} history={history} selected={selected} onSelect={onSelect} onWorktree={onWorktree} onCreateBranch={onCreateBranch} onCherryPick={onCherryPick} onRevert={onRevert} commitOperationDisabled={commitOperationDisabled} branchDisabled={branchDisabled} /> : <p className="history-empty" role="status">{busy ? t("Lettura dei commit e dei riferimenti…") : t("Riprova con Aggiorna.")}</p>}
    {history && <div className="history-footer"><span>{history.commits.length} {" "}{t("commits ·")}{" "}{history.refs.filter((reference) => reference.kind === "local").length} {" "}{t("local branches")}</span><span>{t("Date order · children first")}</span></div>}
    {history?.hasMore && <div className="graph-pagination"><span>{t("La cronologia continua oltre i commit caricati.")}</span>{limit < 2000 ? <button disabled={busy} onClick={() => setLimit((value) => Math.min(value + 200, 2000))}>{t("Carica altri commit")}</button> : <span>{t("Mostrati i primi 2000 commit.")}</span>}</div>}
  </section>;
}
