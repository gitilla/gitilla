import { useState, type CSSProperties, type KeyboardEvent } from "react";
import { TabStatusMark, type TabStatus } from "./RepositoryTabs";
import "./StartPage.css";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { fuzzyMatch } from "./fuzzy";
import { branchColorIndex } from "./graph";
import { formatRelativeTime } from "./relativeTime";
import type { RecentRepository, RepositoryTab } from "./repositorySession";

/** Without a query the list stays short; the rest is one search away. */
const recentLimit = 8;

/** A clone URL: a scheme with "://" or the scp-like "user@host:path". */
export function looksLikeCloneUrl(text: string) {
  return /^(https?|ssh|git):\/\/\S+$/i.test(text) || /^[\w.-]+@[\w.-]+:\S+$/.test(text);
}
/** An absolute local path on macOS, Linux or Windows (drive letter or UNC share). */
export function looksLikePath(text: string) {
  return /^(\/|[a-z]:[\\/]|\\\\)/i.test(text);
}
/** The folder that holds a repository, with the home folder shortened to "~". */
export function parentFolder(path: string) {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parent = trimmed.slice(0, Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")));
  return (parent || trimmed.slice(0, 1)).replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[a-z]:\\Users\\[^\\]+)(?=$|[\\/])/i, "~");
}

/** Letters may be scattered in the name, but the folder only matches as written, so short queries don't hit every long path. */
function matchScore(entry: RecentRepository, query: string) {
  const name = fuzzyMatch(entry.name, query);
  if (name) return name.score + 100;
  return entry.path.toLowerCase().includes(query.toLowerCase()) ? 0 : null;
}

function RepositoryInitial({ name }: { name: string }) {
  return <span className="start-initial" aria-hidden="true" style={{ "--lane": `var(--lane-${branchColorIndex(name)})`, "--on-lane": `var(--on-lane-${branchColorIndex(name)})` } as CSSProperties}>{name.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "#"}</span>;
}

type Item = { kind: "path"; text: string } | { kind: "clone"; text: string } | { kind: "repository"; entry: RecentRepository; open: boolean };

/** The start screen: one search field for recent repositories, paths and clone URLs, the open tabs, then the recent list. */
export default function StartPage({ recent, tabs, status = {}, busy, desktop, onOpen, onActivate, onClone, onRemove }: {
  recent: RecentRepository[]; tabs: RepositoryTab[]; status?: Record<string, TabStatus>; busy: boolean; desktop: boolean;
  onOpen: (path: string) => void; onActivate: (path: string) => void; onClone: (url: string) => void; onRemove: (path: string) => void;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const text = query.trim();
  const openPaths = new Set(tabs.map((tab) => tab.repository.path));
  const closed = recent.filter((entry) => !openPaths.has(entry.path));
  let items: Item[];
  if (!text) items = closed.slice(0, recentLimit).map((entry) => ({ kind: "repository", entry, open: false }));
  else {
    const direct: Item[] = looksLikeCloneUrl(text) ? [{ kind: "clone", text }] : looksLikePath(text) ? [{ kind: "path", text }] : [];
    const matches = recent.flatMap((entry) => { const score = matchScore(entry, text); return score === null ? [] : [{ entry, score }]; })
      .sort((a, b) => b.score - a.score)
      .map(({ entry }): Item => ({ kind: "repository", entry, open: openPaths.has(entry.path) }));
    items = [...direct, ...matches];
  }
  const active = Math.min(selected, items.length - 1);
  const hidden = text ? 0 : closed.length - items.length;

  function run(item: Item | undefined) {
    if (!item || busy) return;
    if (item.kind === "clone") onClone(item.text);
    else if (!desktop) return;
    else if (item.kind === "path") onOpen(item.text);
    else if (item.open) onActivate(item.entry.path);
    else onOpen(item.entry.path);
  }
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length) setSelected((active + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    } else if (event.key === "Enter") { event.preventDefault(); run(items[active]); }
    else if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); setSelected(0); }
  }

  return <>
    <div className="start-search">
      <Icon name="search" size={15} />
      <input id="start-search" type="text" value={query} autoFocus autoComplete="off" spellCheck={false} disabled={busy}
        aria-label={t("start.searchLabel")} aria-controls="start-results"
        placeholder={t("start.searchPlaceholder")} onKeyDown={keys} onChange={(event) => { setQuery(event.target.value); setSelected(0); }} />
    </div>
    {!text && tabs.length > 0 && <section className="start-open-tabs" aria-labelledby="start-open-tabs-title">
      <h2 id="start-open-tabs-title">{t("start.openInTabs")} <span>{tabs.length}</span></h2>
      <div>{tabs.map(({ repository }) => <button key={repository.path} className="start-chip" disabled={busy} title={repository.path} aria-label={t("start.goToTab", { name: repository.name })} onClick={() => onActivate(repository.path)}>
        <RepositoryInitial name={repository.name} /><span>{repository.name}</span>{repository.branch && <small>{repository.branch}</small>}<TabStatusMark status={status[repository.path]} />
      </button>)}</div>
    </section>}
    {(text || closed.length > 0) && <section className="recent-repositories" aria-labelledby="recent-repositories-title">
      <h2 id="recent-repositories-title">{text ? t("start.results") : t("repository.recent")} <span>{text ? items.length : closed.length}</span></h2>
      {items.length ? <ul id="start-results" className="start-list">
        {items.map((item, index) => <li key={item.kind === "repository" ? item.entry.path : item.kind} data-selected={index === active || undefined} onMouseMove={() => { if (index !== active) setSelected(index); }}>
          {item.kind === "repository" ? <>
            <button className="recent-repository" disabled={busy || !desktop} title={item.entry.path} onClick={() => run(item)}>
              <RepositoryInitial name={item.entry.name} />
              <strong>{item.entry.name}</strong>
              {item.open && <span className="start-open-tag">{t("start.openTag")}</span>}
              <span className="recent-repository-meta">{item.entry.branch && <em>{item.entry.branch}</em>}<small>{parentFolder(item.entry.path)}</small></span>
              {item.entry.openedAt ? <time>{formatRelativeTime(item.entry.openedAt, locale)}</time> : <time />}
            </button>
            <button className="icon-button" disabled={busy} aria-label={t("repository.removeFromRecent", { name: item.entry.name })} title={t("repository.removeFromRecent", { name: item.entry.name })} onClick={() => onRemove(item.entry.path)}><Icon name="x" size={12} /></button>
          </> : <button className="recent-repository start-direct" disabled={busy || (item.kind === "path" && !desktop)} onClick={() => run(item)}>
            <Icon name={item.kind === "clone" ? "arrow-down-to-line" : "folder-open"} size={15} />
            <strong>{item.kind === "clone" ? t("start.clone") : t("common.open")}</strong>
            <span className="recent-repository-meta"><small>{item.text}</small></span>
            <time />
          </button>}
        </li>)}
      </ul> : <p className="start-empty">{t("start.noMatches")}</p>}
      {hidden > 0 && <p className="start-more">{t("start.moreRecent", { count: hidden })}</p>}
    </section>}
    {desktop && <p className="hint start-drop">{t("start.dropHint")}</p>}
  </>;
}
