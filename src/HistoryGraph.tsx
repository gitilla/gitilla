import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { layoutGraph } from "./graph";
import { ignoresShortcuts, nextItemIndex } from "./keyboard";
import "./HistoryGraph.css";
import { Icon, WipButton } from "./WorkspaceControls";

export type Commit = { id: string; parents: string[]; subject: string; author: string; timestamp: number };
export type GitRef = { name: string; kind: string; target: string; current: boolean };
export type WorkInProgress = { staged: number; unstaged: number; untracked: number; conflicts: number; parent: string | null };
export type History = { commits: Commit[]; refs: GitRef[]; wip: WorkInProgress | null; hasMore: boolean };

const colors = ["#56d8ba", "#b09aff", "#74adff", "#f3c178", "#ff8797", "#7ed4ed", "#b7dc87"];
const rowHeight = 34;
const x = (lane: number) => 24 + lane * 28;
const dateFormat = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "short" });
const fullDateFormat = new Intl.DateTimeFormat("it-IT", { dateStyle: "long", timeStyle: "short" });


function RefBadge({ reference }: { reference: GitRef }) {
  const label = reference.kind === "tag" ? "Tag" : reference.kind === "remote" ? "Remoto" : reference.kind === "head" ? "HEAD" : "Branch";
  return <span className={`ref-badge ref-${reference.kind} ${reference.current ? "ref-current" : ""}`} title={`${label}: ${reference.name}${reference.current ? " · corrente" : ""}`}>
    <Icon name={reference.kind === "tag" ? "tag" : reference.kind === "remote" ? "cloud" : "git-branch"} size={11} />
    <span className="sr-only">{label}: </span>{reference.name}
  </span>;
}

export function CommitGraph({ history, selected, onSelect }: { history: History; selected: string | null; onSelect: (id: string) => void }) {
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
      return <circle key={node.id} cx={x(row.lane)} cy={index * rowHeight + rowHeight / 2} r={isWip ? 7 : 5} stroke={colors[row.color % colors.length]} strokeWidth="2" fill={isWip ? "#10131b" : colors[row.color % colors.length]} strokeDasharray={isWip ? "3 2" : undefined} />;
    })}
  </svg>;
  const selectedCommit = history.commits.find((commit) => commit.id === selected);

  return <>
    {nodes.length ? <div className="graph-scroll" role="region" aria-label="Grafo della cronologia" tabIndex={0} onKeyDown={(event) => {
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
      const button = event.currentTarget.querySelectorAll<HTMLButtonElement>(".commit-select")[next];
      button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: "nearest" });
    }}>
      <table className="commit-table">
        <caption className="sr-only">Commit in ordine topologico, con branch, tag e collegamenti ai genitori.</caption>
        <thead><tr><th scope="col" className="graph-column" style={{ width: graphWidth + 16 }}>Graph</th><th scope="col">Commit</th><th scope="col" className="commit-author-column">Author</th><th scope="col" className="commit-sha-column">SHA</th><th scope="col" className="commit-date-column">When</th></tr></thead>
        <tbody>{nodes.map((node, index) => {
          const isWip = node.id === "work-in-progress";
          const commit = isWip ? null : history.commits[index - (dirty ? 1 : 0)];
          return <tr key={node.id} className={`${selected === node.id ? "selected-commit" : ""} ${isWip ? "wip-row" : ""}`}>
            {index === 0 && <td className="graph-cell" rowSpan={nodes.length}>{graphSvg}</td>}
            <td>{isWip ? <div className="commit-subject"><span>Working directory</span><span className="wip-badge">{wip!.staged + wip!.unstaged + wip!.untracked + wip!.conflicts} changes</span></div> : <button className="commit-subject commit-select" onClick={() => onSelect(node.id)} aria-pressed={selected === node.id} title={commit!.subject}>{(refsByTarget.get(node.id) ?? []).map((reference) => <RefBadge key={`${reference.kind}:${reference.name}`} reference={reference} />)}<span className="commit-message">{commit!.subject || "(senza messaggio)"}</span>{node.parents.length > 1 && <span className="merge-label">Merge</span>}</button>}</td>
            <td className="commit-author-column"><div className="commit-author" title={commit?.author}>{commit?.author ?? "—"}</div></td>
            <td className="commit-sha-column"><code className="commit-sha" title={commit?.id}>{commit?.id.slice(0, 7) ?? "—"}</code></td>
            <td className="commit-date-column"><div className="commit-date" title={commit ? fullDateFormat.format(new Date(commit.timestamp * 1000)) : undefined}>{commit ? dateFormat.format(new Date(commit.timestamp * 1000)) : "now"}</div></td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <div className="history-empty">Nessun commit ancora. La cronologia comparirà qui dopo il primo commit.</div>}
    {selectedCommit && <aside className="commit-detail" aria-label="Commit selezionato" aria-live="polite">
      <strong>{selectedCommit.subject || "(senza messaggio)"}</strong>
      <p>{selectedCommit.author} · {fullDateFormat.format(new Date(selectedCommit.timestamp * 1000))}</p>
      <dl><div><dt>Commit</dt><dd><code>{selectedCommit.id}</code></dd></div><div><dt>Genitori</dt><dd>{selectedCommit.parents.length ? selectedCommit.parents.map((id) => <code key={id}>{id}</code>) : "Commit iniziale"}</dd></div></dl>
    </aside>}
  </>;
}

export default function HistoryGraph({ repositoryPath, refreshRevision, onRefresh, onHistory }: { repositoryPath: string; refreshRevision: number; onRefresh: () => void; onHistory: (history: History) => void }) {
  const [snapshot, setSnapshot] = useState<{ path: string; history: History } | null>(null);
  const [limit, setLimit] = useState(200);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const request = useRef(0);
  const history = snapshot?.path === repositoryPath ? snapshot.history : null;

  useEffect(() => {
    const id = ++request.current;
    setBusy(true);
    setError("");
    invoke<History>("repository_history", { path: repositoryPath, limit })
      .then((result) => {
        if (id === request.current) {
          setSnapshot({ path: repositoryPath, history: result });
          onHistory(result);
          setSelected((value) => result.commits.some((commit) => commit.id === value) ? value : null);
        }
      })
      .catch((cause) => { if (id === request.current) setError(String(cause)); })
      .finally(() => { if (id === request.current) setBusy(false); });
    return () => { ++request.current; };
  }, [repositoryPath, limit, refreshRevision, onHistory]);

  return <section className="history-panel" aria-labelledby="history-title" aria-busy={busy}>
    <div className="history-toolbar"><h2 id="history-title">Commit graph</h2><span className="all-branches-badge">All branches</span><div className="toolbar-spacer" /><WipButton label="Filter commits" icon="list-filter" className="filter-commits" /><button className="icon-button" disabled={busy} onClick={onRefresh} aria-label="Aggiorna cronologia" title="Aggiorna cronologia"><Icon name="refresh-cw" /></button><WipButton label="History options" icon="ellipsis" className="icon-only" /></div>
    {error && <div className="error" role="alert"><strong>{history ? "Cronologia non aggiornata" : "Impossibile caricare la cronologia"}</strong><p>{error}</p></div>}
    {history ? <CommitGraph history={history} selected={selected} onSelect={setSelected} /> : <p className="history-empty" role="status">{busy ? "Lettura dei commit e dei riferimenti…" : "Riprova con Aggiorna."}</p>}
    {history && <div className="history-footer"><span>{history.commits.length} commits · {history.refs.filter((reference) => reference.kind === "local").length} local branches</span><span>Topological order</span></div>}
    {history?.hasMore && <div className="graph-pagination"><span>La cronologia continua oltre i commit caricati.</span>{limit < 2000 ? <button disabled={busy} onClick={() => setLimit((value) => Math.min(value + 200, 2000))}>Carica altri commit</button> : <span>Mostrati i primi 2000 commit.</span>}</div>}
  </section>;
}
