import { useEffect, useRef, useState, type CSSProperties } from "react";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu } from "@tauri-apps/api/menu";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { branchColorIndex } from "./graph";
import { groupWorktreeTabs } from "./worktrees";
import { toWindowPoint } from "./zoom";
import type { RepositoryTab } from "./repositorySession";

/** What a repository tab needs to show without being opened: local changes and an unfinished operation. */
export type TabStatus = { changes: number; operation: string | null; conflicts: number };

// A merge or rebase left half-way outranks plain local changes, so one mark says the more urgent thing.
export function TabStatusMark({ status }: { status?: TabStatus }) {
  const { t } = useI18n();
  if (!status) return null;
  if (status.operation) {
    const label = [
      t("tabs.operationInProgress", { operation: status.operation }),
      status.conflicts ? t("tabs.conflictsCount", { count: status.conflicts }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <span
        className={`tab-status tab-status-operation${status.conflicts ? " has-conflicts" : ""}`}
        title={label}
        aria-label={label}
        role="img"
      >
        <Icon name={status.operation === "merge" ? "git-merge" : "git-branch"} size={11} />
      </span>
    );
  }
  if (!status.changes) return null;
  const label = t("tabs.changesCount", { count: status.changes });
  return (
    <span className="tab-status tab-status-changes" title={label} aria-label={label} role="img" />
  );
}

/** Maps vertical mouse-wheel scrolling over the horizontal tab strip to horizontal scroll, leaving native trackpad horizontal gestures intact. */
export function tabWheelDelta(
  event: { deltaX: number; deltaY: number; deltaMode: number },
  clientWidth: number,
): number {
  if (event.deltaY === 0 || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return 0;
  const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? clientWidth : 1;
  return event.deltaY * unit;
}

/** Reports whether the horizontal tab strip has hidden tabs off its left or right edge. */
export function tabScrollOverflow(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
): { left: boolean; right: boolean } {
  return {
    left: scrollLeft > 1,
    right: scrollLeft + clientWidth < scrollWidth - 1,
  };
}

export default function RepositoryTabs({
  tabs,
  activePath,
  showOpen,
  busy,
  busyPaths,
  status = {},
  onSelect,
  onClose,
  onFetch,
  groupWorktrees = false,
  onGroupWorktreesChange,
}: {
  tabs: RepositoryTab[];
  activePath: string | null;
  showOpen: boolean;
  busy: boolean;
  busyPaths: Set<string>;
  status?: Record<string, TabStatus>;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  /** Fetches the given open repositories: one tab, or all of them. */
  onFetch?: (paths: string[]) => void;
  /** Draws each linked worktree's tab right after its repository's tab. */
  groupWorktrees?: boolean;
  onGroupWorktreesChange?: (value: boolean) => void;
}) {
  const { t } = useI18n();
  const entries = groupWorktrees
    ? groupWorktreeTabs(tabs, (tab) => tab.repository.gitDir)
    : tabs.map((tab) => ({ tab, attached: false }));
  const ordered = entries.map(({ tab }) => tab);
  const showMenu = (left: number, top: number, repository?: RepositoryTab["repository"]) => {
    const fetchable = tabs.filter((tab) => !tab.repository.bare).map((tab) => tab.repository.path);
    const items = [
      ...(onFetch && repository && !repository.bare
        ? [
            {
              id: "fetch-repository",
              text: t("tabs.fetchNamed", { name: repository.name }),
              enabled: !busyPaths.has(repository.path),
              action: () => onFetch([repository.path]),
            },
          ]
        : []),
      ...(onFetch && fetchable.length > 1
        ? [
            {
              id: "fetch-all-repositories",
              text: t("tabs.fetchAll", { count: fetchable.length }),
              action: () => onFetch(fetchable),
            },
          ]
        : []),
      ...(onFetch && fetchable.length && onGroupWorktreesChange
        ? [{ item: "Separator" as const }]
        : []),
      ...(onGroupWorktreesChange
        ? [
            {
              id: "group-worktree-tabs",
              text: t("settings.layout.groupWorktreeTabs"),
              checked: groupWorktrees,
              action: () => onGroupWorktreesChange(!groupWorktrees),
            },
          ]
        : []),
    ];
    if (!items.length) return;
    void Menu.new({ items })
      .then((menu) => menu.popup(new LogicalPosition(...toWindowPoint(left, top))))
      .catch(() => {});
  };
  const navRef = useRef<HTMLElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [overflow, setOverflow] = useState({ left: false, right: false });
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const sync = () => {
      const next = tabScrollOverflow(el.scrollLeft, el.clientWidth, el.scrollWidth);
      setOverflow((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
    };
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = tabWheelDelta(event, el.clientWidth);
      if (!delta) return;
      event.preventDefault();
      el.scrollLeft += delta;
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    resize?.observe(el);
    const mutation = typeof MutationObserver !== "undefined" ? new MutationObserver(sync) : null;
    mutation?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener("scroll", sync);
      el.removeEventListener("wheel", onWheel);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, []);
  useEffect(() => {
    if (!activePath || showOpen) return;
    const reveal = () => {
      const item = buttons.current.get(activePath)?.closest<HTMLElement>(".repository-tab-item");
      item?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    };
    reveal();
    if (typeof requestAnimationFrame === "undefined") return;
    const frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [activePath, showOpen, entries.length]);
  return (
    <nav
      ref={navRef}
      className="repository-tabs"
      role="tablist"
      aria-orientation="horizontal"
      aria-label={t("tabs.openRepositories")}
      data-overflow-left={overflow.left ? "true" : undefined}
      data-overflow-right={overflow.right ? "true" : undefined}
    >
      {entries.map(({ tab: { repository, rootName }, attached }) => {
        const index = tabs.findIndex((tab) => tab.repository.path === repository.path);
        const position = ordered.findIndex((tab) => tab.repository.path === repository.path);
        const displayName = rootName ?? repository.name;
        return (
          <div
            className={`repository-tab-item${attached ? " is-worktree-tab" : ""}`}
            role="presentation"
            data-active={repository.path === activePath && !showOpen}
            key={repository.path}
            style={
              attached && repository.branch
                ? ({
                    "--lane": `var(--lane-${branchColorIndex(repository.branch)})`,
                  } as CSSProperties)
                : undefined
            }
            onContextMenu={(event) => {
              event.preventDefault();
              showMenu(event.clientX, event.clientY, repository);
            }}
          >
            <button
              ref={(node) => {
                if (node) buttons.current.set(repository.path, node);
                else buttons.current.delete(repository.path);
              }}
              id={`repository-tab-${index}`}
              className="repository-tab"
              role="tab"
              aria-selected={repository.path === activePath && !showOpen}
              aria-controls={`repository-panel-${index}`}
              tabIndex={repository.path === activePath ? 0 : -1}
              title={repository.path}
              disabled={busy}
              onClick={() => onSelect(repository.path)}
              onKeyDown={(event) => {
                if (
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey ||
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                const target =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? ordered.length - 1
                      : (position + (event.key === "ArrowLeft" ? -1 : 1) + ordered.length) %
                        ordered.length;
                const path = ordered[target].repository.path;
                onSelect(path);
                buttons.current.get(path)?.focus({ preventScroll: true });
              }}
            >
              <Icon name="folder-git-2" />
              {attached ? (
                <span
                  className="worktree-tab-label"
                  title={t("tabs.worktreeOf", { path: repository.path })}
                >
                  {repository.branch ?? displayName}
                </span>
              ) : (
                <span>{displayName}</span>
              )}
              <TabStatusMark status={status[repository.path]} />
            </button>
            {repository.path === activePath && !showOpen && (
              <span id="workspace-branch-slot" className="tab-branch-slot" />
            )}
            <button
              className="icon-button close-repository-tab"
              tabIndex={repository.path === activePath ? 0 : -1}
              disabled={busy || busyPaths.has(repository.path)}
              aria-label={t("tabs.closeRepository", { name: repository.name })}
              title={
                busyPaths.has(repository.path)
                  ? t("tabs.waitForOperation")
                  : t("tabs.closeRepository", { name: repository.name })
              }
              onClick={() => {
                const next =
                  repository.path === activePath
                    ? (ordered[position + 1]?.repository.path ??
                      ordered[position - 1]?.repository.path)
                    : activePath;
                onClose(repository.path);
                requestAnimationFrame(() => {
                  if (next) buttons.current.get(next)?.focus({ preventScroll: true });
                });
              }}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        );
      })}
    </nav>
  );
}
