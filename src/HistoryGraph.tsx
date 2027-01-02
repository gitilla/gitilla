import { useI18n } from "./i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./HistoryGraph.css";
import { Icon } from "./WorkspaceControls";
import { useLayoutValue } from "./LayoutPreferences";
import { showToast } from "./Toasts";
import Skeleton from "./Skeleton";
import { paletteEvent } from "./CommandPalette";
import { HiddenRefs, graphViewMenuItems } from "./GraphRefs";
import type { GraphVisibility } from "./graph";
import { CommitGraph, rowHeights } from "./CommitGraph";
import { useAuthorAvatars } from "./useAuthorAvatars";
import type { Commit, History, SharedGraphProps } from "./historyTypes";
export type { Commit, GitRef, History, WorkInProgress } from "./historyTypes";
export { CommitGraph, HiddenRefs, graphViewMenuItems };

export type SearchFilters = {
  author: string;
  message: string;
  path: string;
  code: string;
  since: string;
  until: string;
  branch: string;
};
const emptyFilters: SearchFilters = {
  author: "",
  message: "",
  path: "",
  code: "",
  since: "",
  until: "",
  branch: "",
};
const maxCommits = 20000;

type HistoryGraphProps = SharedGraphProps & {
  filterRequest?: { query: string; advanced: boolean; id: number } | null;
  visibility: GraphVisibility;
  onVisibilityChange: (value: GraphVisibility) => void;
  repositoryPath: string;
  refreshRevision: number;
  onRefresh: () => void;
  onHistory: (history: History) => void;
  onOpenSearch?: () => void;
  onSettings?: () => void;
  onWorktree: () => void;
  onCreateBranch: (id: string) => void;
  onCherryPick: (commits: Commit[]) => void;
  onRevert: (commit: Commit) => void;
  onRebase: (onto: string, interactive: boolean) => void;
  commitOperationDisabled: boolean;
  branchDisabled: boolean;
};

export default function HistoryGraph({
  branchMenuItems,
  onStashAction,
  stashDisabled,
  onCheckoutRef,
  onMerge,
  mergeItems,
  mergeDisabled,
  compact = false,
  onCheckoutCommit,
  onTag,
  onTagMenu,
  onReset,
  active = true,
  repositoryPath,
  refreshRevision,
  onRefresh,
  onHistory,
  onOpenSearch,
  onSettings,
  selected,
  worktreeSelected = false,
  onSelect,
  onWorktree,
  onCreateBranch,
  onBisect,
  onCherryPick,
  onRevert,
  onRebase,
  onReword,
  onSquash,
  onDrop,
  onExplain,
  commitOperationDisabled,
  branchDisabled,
  tagDisabled,
  visibility,
  onVisibilityChange,
  filterRequest,
  worktrees,
  onOpenWorktree,
  onCreateWorktree,
}: HistoryGraphProps) {
  const { t, message } = useI18n();
  const historyId = useId();
  const [avatars, setAvatars] = useLayoutValue("authorPhotos");
  const [snapshot, setSnapshot] = useState<{ path: string; history: History } | null>(null);
  const [limit, setLimit] = useState(200);
  const [reveal, setReveal] = useState<string | null>(null);
  const revealTried = useRef<string | null>(null);
  const revealedKey = useRef<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [filters, setFilters] = useState(emptyFilters);
  const [results, setResults] = useState<Commit[]>([]);
  const [searchError, setSearchError] = useState("");
  const [searching, setSearching] = useState(false);
  const request = useRef(0);
  const history = snapshot?.path === repositoryPath ? snapshot.history : null;

  const authorAvatars = useAuthorAvatars(repositoryPath, history, avatars);
  useEffect(() => {
    if (!searchOpen) setFilters(emptyFilters);
  }, [searchOpen]);
  // The palette hands its query over when the person asks to filter the graph.
  useEffect(() => {
    if (!filterRequest) return;
    setSearchOpen(true);
    setQuery(filterRequest.query);
    setAdvanced(filterRequest.advanced);
    setResults([]);
    // After the palette has closed and handed focus back.
    const timer = window.setTimeout(() => searchInput.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [filterRequest]);
  const filtering = advanced && Object.values(filters).some((value) => value.trim());
  const hasSearch = !!query.trim() || filtering;
  useEffect(() => {
    if (!searchOpen || !hasSearch) {
      setResults([]);
      setSearching(false);
      setSearchError("");
      return;
    }
    let active = true;
    setSearching(true);
    setSearchError("");
    const timer = window.setTimeout(() => {
      invoke<Commit[]>("repository_search_commits", {
        path: repositoryPath,
        query,
        filters: advanced ? filters : null,
      })
        .then((result) => {
          if (active) setResults(result);
        })
        .catch((cause) => {
          if (active) setSearchError(String(cause));
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [repositoryPath, query, searchOpen, refreshRevision, hasSearch, advanced, filters]);

  useEffect(() => {
    const key = JSON.stringify([
      repositoryPath,
      limit,
      refreshRevision,
      visibility.tags,
      visibility.stashes,
      visibility.hiddenBranches,
    ]);
    // The reveal already loaded this page: adopting its size must not read it again.
    if (!reveal && revealedKey.current === key) {
      revealedKey.current = null;
      return;
    }
    revealedKey.current = null;
    const id = ++request.current;
    setBusy(true);
    setError("");
    invoke<History>("repository_history", {
      path: repositoryPath,
      limit,
      showTags: visibility.tags,
      showStashes: visibility.stashes,
      hiddenBranches: visibility.hiddenBranches ?? [],
      reveal,
    })
      .then((result) => {
        if (id !== request.current) return;
        setSnapshot({ path: repositoryPath, history: result });
        onHistory(result);
        setBusy(false);
        if (!reveal) return;
        if (!result.commits.some((commit) => commit.id === reveal)) {
          showToast({ text: t("graph.commitNotInGraph", { count: maxCommits }) });
        }
        const loaded = Math.max(limit, result.commits.length);
        revealedKey.current = JSON.stringify([
          repositoryPath,
          loaded,
          refreshRevision,
          visibility.tags,
          visibility.stashes,
          visibility.hiddenBranches,
        ]);
        setLimit(loaded);
        setReveal(null);
      })
      .catch((cause) => {
        if (id === request.current) {
          setError(String(cause));
          setBusy(false);
          setReveal(null);
        }
      });
    return () => {
      ++request.current;
    };
  }, [
    repositoryPath,
    limit,
    reveal,
    refreshRevision,
    onHistory,
    visibility.tags,
    visibility.stashes,
    visibility.hiddenBranches,
  ]);

  // A commit selected outside the loaded page (a tag, a search result) is loaded in one read, not page by page.
  useEffect(() => {
    if (
      !selected ||
      !history ||
      busy ||
      reveal ||
      revealTried.current === selected ||
      history.commits.some((commit) => commit.id === selected) ||
      !history.hasMore
    ) {
      return;
    }
    revealTried.current = selected;
    if (limit < maxCommits) {
      setReveal(selected);
    } else {
      showToast({ text: t("graph.commitNotInGraph", { count: maxCommits }) });
    }
  }, [selected, history, busy, reveal, limit]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        !active ||
        event.defaultPrevented ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "f" ||
        document.querySelector("dialog[open]")
      ) {
        return;
      }
      // An open file view keeps ⌘F for its own find bar.
      if (
        Array.from(document.querySelectorAll<HTMLElement>("[data-file-find]")).some(
          (element) => element.offsetParent,
        )
      ) {
        return;
      }
      event.preventDefault();
      onOpenSearch?.();
      // With a filter on, ⌘F goes back to it; otherwise it opens the palette on commits.
      if (searchInput.current) {
        searchInput.current.focus();
        searchInput.current.select();
      } else {
        window.dispatchEvent(new CustomEvent(paletteEvent, { detail: "#" }));
      }
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [active, onOpenSearch]);
  const matches = useMemo(
    () =>
      searchOpen && hasSearch && !searching && !searchError
        ? new Set(results.map((commit) => commit.id))
        : null,
    [searchOpen, hasSearch, searching, searchError, results],
  );
  // Refresh and graph options share the row above the column headings with the selection hint.
  const tools = (
    <div className="graph-tools">
      <button
        className="icon-button"
        disabled={busy}
        onClick={onRefresh}
        aria-label={t("graph.refresh")}
        title={t("graph.refresh")}
      >
        <Icon name="refresh-cw" size={14} />
      </button>
      {history && (
        <HiddenRefs visibility={visibility} refs={history.refs} onChange={onVisibilityChange} />
      )}
    </div>
  );
  const hit = results.findIndex((commit) => commit.id === selected);
  const jump = (step: number) => {
    if (!results.length) return;
    const next =
      results[
        hit < 0
          ? step > 0
            ? 0
            : results.length - 1
          : (hit + step + results.length) % results.length
      ];
    onSelect(next.id);
    requestAnimationFrame(() => {
      const row = panel.current?.querySelector<HTMLElement>(`tr[data-node="${next.id}"]`);
      if (row) {
        row.scrollIntoView({ block: "nearest" });
        return;
      }
      const scroller = panel.current?.querySelector<HTMLElement>(".graph-scroll");
      const commitIndex = history?.commits.findIndex((commit) => commit.id === next.id) ?? -1;
      if (!scroller || commitIndex < 0) return;
      const rowHeight = compact ? rowHeights.compact : rowHeights.regular;
      const lead = history?.wip && history.wip.files > 0 ? 1 : 0;
      scroller.scrollTop = Math.max(
        0,
        (commitIndex + lead) * rowHeight - scroller.clientHeight / 2,
      );
    });
  };

  return (
    <section
      ref={panel}
      className="history-panel"
      aria-labelledby={`${historyId}-title`}
      aria-busy={busy}
    >
      <h2 id={`${historyId}-title`} className="sr-only">
        {t("graph.commitGraph")}
      </h2>
      {searchOpen && (
        <div
          className="commit-search"
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") setSearchOpen(false);
          }}
        >
          <div className="commit-search-bar">
            <Icon name="list-filter" size={14} />
            <label className="sr-only" htmlFor={`${historyId}-query`}>
              {t("graph.search.filterPlaceholder")}
            </label>
            <input
              ref={searchInput}
              id={`${historyId}-query`}
              type="text"
              autoCorrect="off"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setResults([]);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  jump(event.shiftKey ? -1 : 1);
                }
              }}
              placeholder={t("graph.search.filterPlaceholder")}
              maxLength={1000}
            />
            <span className="commit-search-count" role="status" aria-busy={searching}>
              {!hasSearch || searchError
                ? ""
                : searching
                  ? t("graph.search.searching")
                  : results.length
                    ? t("graph.search.position", {
                        current: hit < 0 ? "–" : hit + 1,
                        count: results.length === 100 ? "100+" : results.length,
                      })
                    : t("common.noResults")}
            </span>
            <button
              type="button"
              className="icon-button commit-search-prev"
              disabled={!results.length}
              aria-label={t("graph.search.previousResult")}
              title={t("graph.search.previousResultShortcut")}
              onClick={() => jump(-1)}
            >
              <Icon name="chevron-down" size={14} />
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={!results.length}
              aria-label={t("graph.search.nextResult")}
              title={t("graph.search.nextResultShortcut")}
              onClick={() => jump(1)}
            >
              <Icon name="chevron-down" size={14} />
            </button>
            <button
              type="button"
              className="commit-search-advanced"
              aria-pressed={advanced}
              onClick={() => {
                setAdvanced(!advanced);
                setResults([]);
              }}
            >
              {t("graph.search.advancedShort")}
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={t("graph.search.close")}
              title={t("graph.search.closeEsc")}
              onClick={() => setSearchOpen(false)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          {advanced && (
            <div className="search-filters" role="group" aria-label={t("graph.search.advanced")}>
              {(
                [
                  ["author", "graph.column.author"],
                  ["message", "graph.search.message"],
                  ["path", "graph.search.fileOrFolder"],
                  ["code", "diff.view.code"],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  <span>{t(label)}</span>
                  <input
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={1000}
                    placeholder={key === "code" ? t("graph.search.textAddedOrRemoved") : undefined}
                    data-tour-field={key}
                    value={filters[key]}
                    onChange={(event) => {
                      setFilters({ ...filters, [key]: event.target.value });
                      setResults([]);
                    }}
                  />
                </label>
              ))}
              <div className="search-filter-dates">
                <label>
                  <span>{t("graph.from")}</span>
                  <input
                    type="date"
                    value={filters.since}
                    onChange={(event) => {
                      setFilters({ ...filters, since: event.target.value });
                      setResults([]);
                    }}
                  />
                </label>
                <label>
                  <span>{t("graph.to")}</span>
                  <input
                    type="date"
                    value={filters.until}
                    onChange={(event) => {
                      setFilters({ ...filters, until: event.target.value });
                      setResults([]);
                    }}
                  />
                </label>
              </div>
              <label>
                <span>{t("graph.ref.branch")}</span>
                <select
                  value={filters.branch}
                  onChange={(event) => {
                    setFilters({ ...filters, branch: event.target.value });
                    setResults([]);
                  }}
                >
                  <option value="">{t("graph.allBranches")}</option>
                  {history?.refs
                    .filter(
                      (ref) =>
                        (ref.kind === "local" || ref.kind === "remote") &&
                        !ref.name.endsWith("/HEAD"),
                    )
                    .map((ref) => (
                      <option
                        key={`${ref.kind}:${ref.name}`}
                        value={
                          ref.kind === "remote"
                            ? `refs/remotes/${ref.name}`
                            : `refs/heads/${ref.name}`
                        }
                      >
                        {ref.name}
                      </option>
                    ))}
                </select>
              </label>
              {filtering && (
                <button
                  type="button"
                  className="search-filters-reset"
                  onClick={() => {
                    setFilters(emptyFilters);
                    setResults([]);
                  }}
                >
                  {t("graph.search.clearFilters")}
                </button>
              )}
            </div>
          )}
          {searchError && (
            <p className="error" role="alert">
              {message(searchError)}
            </p>
          )}
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          <strong>{history ? t("graph.outOfDate") : t("graph.error.loadFailed")}</strong>
          <p>{message(error)}</p>
          <button
            type="button"
            className="icon-button error-dismiss"
            aria-label={t("common.dismissError")}
            title={t("common.dismissError")}
            onClick={() => setError("")}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {history ? (
        <CommitGraph
          branchMenuItems={branchMenuItems}
          matches={matches}
          tools={tools}
          onStashAction={onStashAction}
          stashDisabled={stashDisabled}
          onCheckoutRef={onCheckoutRef}
          avatars={avatars}
          authorAvatars={authorAvatars}
          onToggleAvatars={() => setAvatars((value) => !value)}
          active={active}
          key={repositoryPath}
          repositoryPath={repositoryPath}
          showTags={visibility.tags}
          showStashes={visibility.stashes}
          hiddenBranches={visibility.hiddenBranches}
          columnMenuExtras={graphViewMenuItems(visibility, onVisibilityChange, t, onSettings)}
          history={history}
          selected={selected}
          worktreeSelected={worktreeSelected}
          onSelect={onSelect}
          onWorktree={onWorktree}
          onCreateBranch={onCreateBranch}
          onBisect={onBisect}
          onCherryPick={onCherryPick}
          onRevert={onRevert}
          onRebase={onRebase}
          onReword={onReword}
          onSquash={onSquash}
          onDrop={onDrop}
          onExplain={onExplain}
          compact={compact}
          onCheckoutCommit={onCheckoutCommit}
          onTag={onTag}
          onTagMenu={onTagMenu}
          onReset={onReset}
          onLoadMore={
            history.hasMore && !busy && limit < maxCommits
              ? () => setLimit((value) => Math.min(value + 500, maxCommits))
              : undefined
          }
          commitOperationDisabled={commitOperationDisabled}
          branchDisabled={branchDisabled}
          tagDisabled={tagDisabled}
          onMerge={onMerge}
          mergeItems={mergeItems}
          mergeDisabled={mergeDisabled}
          worktrees={worktrees}
          onOpenWorktree={onOpenWorktree}
          onCreateWorktree={onCreateWorktree}
        />
      ) : busy ? (
        <>
          {tools}
          <Skeleton rows={12} className="graph-skeleton" label={t("graph.loading")} />
        </>
      ) : (
        <>
          {tools}
          <p className="history-empty" role="status">
            {t("graph.tryRefreshing")}
          </p>
        </>
      )}
      {history && (
        <div className="history-footer">
          <span>
            {history.commits.length}
            {"  "}
            {t("graph.commitsSeparatorLower")}{" "}
            {history.refs.filter((reference) => reference.kind === "local").length}
            {"  "}
            {t("graph.localBranchesLower")}
          </span>
          <span>{t("graph.dateOrder")}</span>
        </div>
      )}
      {history?.hasMore && (
        <div className="graph-pagination">
          <span>{t("graph.moreCommitsAvailable")}</span>
          {limit < maxCommits ? (
            <button
              disabled={busy}
              onClick={() => setLimit((value) => Math.min(value + 500, maxCommits))}
            >
              {busy ? t("common.loading") : t("graph.loadMore")}
            </button>
          ) : (
            <span>{t("graph.showingFirstCount", { count: maxCommits })}</span>
          )}
        </div>
      )}
    </section>
  );
}
