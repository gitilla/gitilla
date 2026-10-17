import { useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { layoutGraph } from "./graph";
import { ignoresShortcuts, nextItemIndex } from "./keyboard";
import "./HistoryGraph.css";
import { Icon, WipButton } from "./WorkspaceControls";
import CopyButton from "./CopyButton";

export type Commit = { id: string; parents: string[]; subject: string; author: string; timestamp: number };
export type GitRef = { name: string; kind: string; target: string; current: boolean };
export type WorkInProgress = { staged: number; unstaged: number; untracked: number; conflicts: number; parent: string | null };
export type History = { commits: Commit[]; refs: GitRef[]; wip: WorkInProgress | null; hasMore: boolean };

const colors = ["#56d8ba", "#b09aff", "#74adff", "#f3c178", "#ff8797", "#7ed4ed", "#b7dc87"];
const rowHeight = 34;
const x = (lane: number) => 24 + lane * 28;


function RefBadge({ reference }: { reference: GitRef }) {
  const { t } = useI18n();
  const label = reference.kind === "tag" ? "Tag" : reference.kind === "remote" ? t("Remoto") : reference.kind === "head" ? "HEAD" : "Branch";
  return <span className={`ref-badge ref-${reference.kind} ${reference.current ? "ref-current" : ""}`} title={`${label}: ${reference.name}${reference.current ? t(" · corrente") : ""}`}>
    <Icon name={reference.kind === "tag" ? "tag" : reference.kind === "remote" ? "cloud" : "git-branch"} size={11} />
    <span className="sr-only">{label}: </span>{reference.name}
  </span>;
}

export function CommitGraph({ history, selected, onSelect, onWorktree }: { history: History; selected: string | null; onSelect: (id: string) => void; onWorktree?: () => void }) {
  const { t, locale } = useI18n();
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
    if (reference.kind === "head" && reference.target === currentBranchTarget) continue;
    const refs = refsByTarget.get(reference.target) ?? [];
    refs.push(reference);
    refsByTarget.set(reference.target, refs);
  }
  const graphWidth = Math.max(100, x(layout.lanes - 1) + 20);
  const positions = new Map(nodes.map((node, index) => [node.id, index]));
  const graphSvg = <svg aria-hidden="true" width={graphWidth} height={nodes.length * rowHeight}>
    {selected && positions.has(selected) && <rect x="0" y={positions.get(selected)! * rowHeight} width={graphWidth} height={rowHeight} fill="#203d3c" />}
    {dirty && <rect x="0" y="0" width={graphWidth} height={rowHeight} fill="#1c3434" />}
    {nodes.flatMap((node, index) => layout.rows[index].parents.map((parent, parentIndex) => {
      const startX = x(layout.rows[index].lane);
      const endX = x(parent.lane);
      const startY = index * rowHeight + rowHeight / 2;
      const endRow = positions.get(node.parents[parentIndex]);
      const endY = endRow === undefined ? nodes.length * rowHeight : endRow * rowHeight + rowHeight / 2;
      const bendY = startY + rowHeight / 4;
      const path = startX === endX ? `M ${startX} ${startY} V ${endY}` : `M ${startX} ${startY} C ${startX} ${bendY}, ${endX} ${bendY}, ${endX} ${startY + rowHeight / 2} V ${endY}`;
      return <path key={`${node.id}:${parentIndex}`} d={path} stroke={colors[parent.color % colors.length]} strokeWidth="2" fill="none" strokeDasharray={node.id === "work-in-progress" ? "4 4" : undefined} />;
    }))}
    {nodes.map((node, index) => {
      const row = layout.rows[index];
      const isWip = node.id === "work-in-progress";
      return <circle key={node.id} cx={x(row.lane)} cy={index * rowHeight + rowHeight / 2} r={isWip ? 7 : 5} stroke={colors[row.color % colors.length]} strokeWidth="2" fill={isWip ? "#10131b" : colors[row.color % colors.length]} strokeDasharray={isWip ? "3 2" : undefined} style={{ cursor: "pointer" }} onClick={() => isWip ? onWorktree?.() : onSelect(node.id)} />;
    })}
  </svg>;

  return <>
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
      onSelect(history.commits[next].id);
      const button = event.currentTarget.querySelectorAll<HTMLButtonElement>(".commit-select:not(.wip-select)")[next];
      button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: "nearest" });
    }}>
      <table className="commit-table">
        <caption className="sr-only">{t("Commit in ordine topologico, con branch, tag e collegamenti ai genitori.")}</caption>
        <thead><tr><th scope="col" className="graph-column" style={{ width: graphWidth + 16 }}>{t("Graph")}</th><th scope="col">Commit</th><th scope="col" className="commit-author-column">{t("Author")}</th><th scope="col" className="commit-sha-column">SHA</th><th scope="col" className="commit-date-column">{t("When")}</th></tr></thead>
        <tbody>{nodes.map((node, index) => {
          const isWip = node.id === "work-in-progress";
          const commit = isWip ? null : history.commits[index - (dirty ? 1 : 0)];
          return <tr key={node.id} className={`${selected === node.id ? "selected-commit" : ""} ${isWip ? "wip-row" : ""}`} onClick={(event) => {
            if (event.target instanceof Element && !event.target.closest("button, .graph-cell")) {
              if (isWip) onWorktree?.(); else onSelect(node.id);
            }
          }}>
            {index === 0 && <td className="graph-cell" rowSpan={nodes.length}>{graphSvg}</td>}
            <td>{isWip ? <button className="commit-subject commit-select wip-select" onClick={onWorktree} aria-pressed={selected === null}><span>{t("Working directory")}</span><span className="wip-badge">{wip!.staged + wip!.unstaged + wip!.untracked + wip!.conflicts} {t("changes")}</span></button> : <button className="commit-subject commit-select" onClick={() => onSelect(node.id)} aria-pressed={selected === node.id} title={commit!.subject}>{(refsByTarget.get(node.id) ?? []).map((reference) => <RefBadge key={`${reference.kind}:${reference.name}`} reference={reference} />)}<span className="commit-message">{commit!.subject || t("(senza messaggio)")}</span>{node.parents.length > 1 && <span className="merge-label">Merge</span>}</button>}</td>
            <td className="commit-author-column"><div className="commit-author" title={commit?.author}>{commit?.author ?? "—"}</div></td>
            <td className="commit-sha-column">{commit ? <CopyButton value={commit.id} label={t("Copia SHA")}><code className="commit-sha">{commit.id.slice(0, 7)}</code></CopyButton> : "—"}</td>
            <td className="commit-date-column"><div className="commit-date" title={commit ? fullDateFormat.format(new Date(commit.timestamp * 1000)) : undefined}>{commit ? dateFormat.format(new Date(commit.timestamp * 1000)) : t("now")}</div></td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <div className="history-empty">{t("Nessun commit ancora. La cronologia comparirà qui dopo il primo commit.")}</div>}
  </>;
}

export default function HistoryGraph({ repositoryPath, refreshRevision, onRefresh, onHistory, selected, onSelect, onWorktree }: { repositoryPath: string; refreshRevision: number; onRefresh: () => void; onHistory: (history: History) => void; selected: string | null; onSelect: (id: string) => void; onWorktree: () => void }) {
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
    invoke<History>("repository_history", { path: repositoryPath, limit })
      .then((result) => {
        if (id === request.current) {
          setSnapshot({ path: repositoryPath, history: result });
          onHistory(result);
        }
      })
      .catch((cause) => { if (id === request.current) setError(String(cause)); })
      .finally(() => { if (id === request.current) setBusy(false); });
    return () => { ++request.current; };
  }, [repositoryPath, limit, refreshRevision, onHistory]);

  return <section className="history-panel" aria-labelledby="history-title" aria-busy={busy}>
    <div className="history-toolbar"><h2 id="history-title">{t("Commit graph")}</h2><span className="all-branches-badge">{t("All branches")}</span><div className="toolbar-spacer" /><button className="icon-button" aria-label={t("Cerca commit")} title={t("Cerca commit")} aria-expanded={searchOpen} onClick={() => setSearchOpen((value) => !value)}><Icon name="search" /></button><button className="icon-button" disabled={busy} onClick={onRefresh} aria-label={t("Aggiorna cronologia")} title={t("Aggiorna cronologia")}><Icon name="refresh-cw" /></button><WipButton label={t("History options")} icon="ellipsis" className="icon-only" /></div>
    {searchOpen && <div className="commit-search" onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") setSearchOpen(false); }}><label className="sr-only" htmlFor="commit-query">{t("Cerca per messaggio, autore o SHA")}</label><input autoFocus id="commit-query" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Cerca per messaggio, autore o SHA")} maxLength={1000} />{query.trim() && <div className="search-results" aria-busy={searching}>{searchError ? <p className="error" role="alert">{message(searchError)}</p> : searching ? <p role="status">{t("Ricerca…")}</p> : <><p role="status">{t("{count} risultati · massimo 100", { count: results.length })}</p>{results.map((commit) => <div className="search-result" key={commit.id}><button aria-pressed={selected === commit.id} onClick={() => onSelect(commit.id)}><code>{commit.id.slice(0, 7)}</code><span>{commit.subject}</span><small>{commit.author}</small></button><CopyButton value={commit.id} label={t("Copia SHA")} /></div>)}</>}</div>}</div>}
    {error && <div className="error" role="alert"><strong>{history ? t("Cronologia non aggiornata") : t("Impossibile caricare la cronologia")}</strong><p>{message(error)}</p></div>}
    {history ? <CommitGraph history={history} selected={selected} onSelect={onSelect} onWorktree={onWorktree} /> : <p className="history-empty" role="status">{busy ? t("Lettura dei commit e dei riferimenti…") : t("Riprova con Aggiorna.")}</p>}
    {history && <div className="history-footer"><span>{history.commits.length} {" "}{t("commits ·")}{" "}{history.refs.filter((reference) => reference.kind === "local").length} {" "}{t("local branches")}</span><span>{t("Topological order")}</span></div>}
    {history?.hasMore && <div className="graph-pagination"><span>{t("La cronologia continua oltre i commit caricati.")}</span>{limit < 2000 ? <button disabled={busy} onClick={() => setLimit((value) => Math.min(value + 200, 2000))}>{t("Carica altri commit")}</button> : <span>{t("Mostrati i primi 2000 commit.")}</span>}</div>}
  </section>;
}
