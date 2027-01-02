import { useI18n } from "./i18n";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  splitRefName,
  fittingRefs,
  refBadgeWidth,
  refsFitWidth,
  aheadBehind,
  syncText,
  type RefSync,
} from "./refLabels";
import { onLaneVar } from "./themes";
import {
  graphColumns,
  columnWidth,
  fitGraphColumns,
  readGraphColumns,
  columnMenuItems,
  readGraphColumnOrder,
  reorderGraphColumns,
  type GraphColumnId,
} from "./graphColumns";
import { invoke } from "@tauri-apps/api/core";
import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { toWindowPoint } from "./zoom";
import { folderName, isWorktreeNode, worktreeNodeId, type Worktree } from "./worktrees";
import type { WorktreeSource } from "./WorktreeControls";
import {
  graphEdgePath,
  layoutGraph,
  firstParentIds,
  selectCommits,
  branchColorIndex,
  strandNames,
  remoteBranchName,
  branchVisibilityKeys,
  type GraphVisibility,
} from "./graph";
import { ignoresShortcuts, modifierKey, nextItemIndex } from "./keyboard";
import "./HistoryGraph.css";
import { Icon } from "./WorkspaceControls";
import CopyButton from "./CopyButton";
import GraphAvatar from "./GraphAvatar";
import { authorAvatar } from "./commitAvatars";
import { useLayoutValue } from "./LayoutPreferences";
import { formatRelativeTime, timePeriod } from "./relativeTime";
import { showToast } from "./Toasts";
import {
  setGraphPreferences,
  useGraphPreferences,
  type GraphPreferences,
} from "./graphPreferences";
import { branchDragHandlers } from "./branchDrag";
import Skeleton from "./Skeleton";
import { paletteEvent } from "./CommandPalette";
import type { StashAction } from "./StashControls";
import { resetModeNames, type ResetMode } from "./BranchDialog";

export type Commit = {
  id: string;
  parents: string[];
  subject: string;
  author: string;
  authorEmail?: string;
  timestamp: number;
};
export type GitRef = {
  name: string;
  kind: string;
  target: string;
  current: boolean;
  annotated?: boolean;
  upstream?: string;
};
export type WorkInProgress = {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicts: number;
  files: number;
  added?: number;
  removed?: number;
  parent: string | null;
};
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
export type History = {
  commits: Commit[];
  refs: GitRef[];
  wip: WorkInProgress | null;
  hasMore: boolean;
  githubRepository?: string | null;
};

// Commits and lines off the current branch stay in their own color, only slightly softer.
const sideOpacity = 0.8;
const colors = [
  "var(--lane-0)",
  "var(--lane-1)",
  "var(--lane-2)",
  "var(--lane-3)",
  "var(--lane-4)",
  "var(--lane-5)",
  "var(--lane-6)",
];
const rowHeights = { regular: 36, compact: 30 };
const maxCommits = 20000;
const overscanRows = 20,
  initialRows = 60;
const autoMerge = /^Merge (branch|branches|remote-tracking branch|pull request|tag) /;

const refIcons: Record<string, string> = {
  tag: "tag",
  stash: "archive",
  remote: "cloud",
  local: "laptop",
  head: "git-commit-horizontal",
};

type RefBadgeProps = {
  reference: GitRef;
  lane?: string;
  sync?: RefSync;
  drag?: HTMLAttributes<HTMLSpanElement>;
  onCheckout?: () => void;
  onMenu?: (x: number, y: number) => void;
  disabled?: boolean;
};

function RefBadge({
  reference,
  lane,
  sync,
  drag,
  onCheckout,
  onMenu,
  disabled = false,
}: RefBadgeProps) {
  const { t } = useI18n();
  const label =
    reference.kind === "tag"
      ? "Tag"
      : reference.kind === "stash"
        ? "Stash"
        : reference.kind === "remote"
          ? t("graph.ref.remote")
          : reference.kind === "head"
            ? "HEAD"
            : t("graph.ref.local");
  const syncLabel = !sync
    ? ""
    : sync.state === "synced"
      ? t("graph.ref.inSyncWith", { remote: sync.remote })
      : sync.state === "unpublished"
        ? t("graph.ref.unpublished")
        : [
            sync.ahead ? t("graph.ref.aheadOf", { count: sync.ahead, remote: sync.remote }) : "",
            sync.behind ? t("graph.ref.behind", { count: sync.behind, remote: sync.remote }) : "",
          ]
            .filter(Boolean)
            .join(" · ");
  const unavailable = disabled || reference.current;
  const checkout = () => {
    if (!unavailable) onCheckout?.();
  };
  return (
    <span
      {...drag}
      role={onCheckout ? "button" : undefined}
      tabIndex={onCheckout && !unavailable ? 0 : undefined}
      aria-disabled={onCheckout ? unavailable : undefined}
      onClick={
        onCheckout
          ? (event) => {
              if (event.detail !== 2) return;
              event.preventDefault();
              event.stopPropagation();
              checkout();
            }
          : undefined
      }
      onKeyDown={
        onCheckout
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                checkout();
              }
            }
          : undefined
      }
      onContextMenu={
        onMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              onMenu(event.clientX, event.clientY);
            }
          : undefined
      }
      className={`ref-badge${onCheckout ? " ref-checkout" : ""} ref-${reference.kind} ${reference.current ? "ref-current" : ""}${drag ? " ref-draggable" : ""}`}
      style={lane ? ({ "--lane": lane, "--on-lane": onLaneVar(lane) } as CSSProperties) : undefined}
      title={`${label}: ${reference.name}${reference.current ? t("graph.ref.currentSuffix") : ""}${drag ? t("graph.ref.dragToMergeSuffix") : ""}${onCheckout && !reference.current ? t(disabled ? "graph.ref.checkoutUnavailableSuffix" : "graph.ref.doubleClickSuffix") : ""}${syncLabel ? `\n${syncLabel}` : ""}`}
    >
      <Icon
        name={
          reference.current && reference.kind === "local"
            ? "check"
            : (refIcons[reference.kind] ?? "git-branch")
        }
        size={11}
      />
      <span className="sr-only">{label}: </span>
      <RefName name={reference.name} />
      {reference.current && reference.kind === "local" && (
        <span className="ref-current-label">{t("branch.currentLower")}</span>
      )}
      {sync && (
        <span className={`ref-sync ref-sync-${sync.state}`}>
          {sync.state === "synced" ? (
            <Icon name="cloud-check" size={12} />
          ) : sync.state === "unpublished" ? (
            <Icon name="cloud-off" size={11} />
          ) : (
            syncText(sync)
          )}
          <span className="sr-only">{syncLabel}</span>
        </span>
      )}
    </span>
  );
}

type RefNameProps = { name: string };

function RefName({ name }: RefNameProps) {
  const [head, tail] = splitRefName(name);
  return (
    <span className="ref-name">
      <span className="ref-name-head">{head}</span>
      {tail && <span className="ref-name-tail">{tail}</span>}
    </span>
  );
}

// One row of the Branch / Tag column: labels that fit, then a "+N" chip opening the full list.
type RefListProps = {
  onFit: () => void;
  refs: GitRef[];
  widths: number[];
  available: number | null;
  renderBadge: (reference: GitRef) => ReactNode;
};

function RefList({ refs, widths, available, renderBadge, onFit }: RefListProps) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const count = available === null ? refs.length : fittingRefs(widths, available);
  const hidden = refs.slice(count);
  useEffect(() => {
    if (!menu) return;
    popover.current?.focus({ preventScroll: true });
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (popover.current?.contains(target) || chip.current?.contains(target));
    const close = (event: Event) => {
      if (!inside(event.target)) setMenu(null);
    };
    const dismiss = () => setMenu(null);
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [menu]);
  const open = () => {
    const bounds = chip.current!.getBoundingClientRect();
    const left = Math.max(8, Math.min(bounds.left, window.innerWidth - 428));
    setMenu(
      bounds.bottom + 120 < window.innerHeight
        ? { left, top: bounds.bottom + 4 }
        : { left, bottom: window.innerHeight - bounds.top + 4 },
    );
  };
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  return (
    <div className="commit-refs" title={refs.map((reference) => reference.name).join(" · ")}>
      {refs.slice(0, count).map(renderBadge)}
      {hidden.length > 0 && (
        <button
          ref={chip}
          type="button"
          className="ref-more"
          aria-haspopup="dialog"
          aria-expanded={menu !== null}
          aria-label={`${t("graph.ref.moreRefs", { count: hidden.length })} · ${hidden.map((ref) => ref.name).join(", ")}`}
          title={hidden.map((reference) => reference.name).join("\n")}
          onClick={(event) => {
            event.stopPropagation();
            if (menu) {
              setMenu(null);
            } else {
              open();
            }
          }}
        >
          +{hidden.length}
        </button>
      )}
      {menu &&
        hidden.length > 0 &&
        createPortal(
          <div
            ref={popover}
            className="ref-overflow"
            role="dialog"
            aria-label={t("graph.ref.refsOnCommit")}
            tabIndex={-1}
            style={menu}
            onClick={stop}
            onDoubleClick={stop}
            onContextMenu={stop}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                setMenu(null);
                chip.current?.focus();
              }
            }}
          >
            <p>{t("graph.ref.refsOnCommit")}</p>
            {refs.map(renderBadge)}
            <button
              type="button"
              onClick={() => {
                setMenu(null);
                onFit();
              }}
            >
              {t("graph.column.fitRefs")}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

// Fits refresh, the hidden count and the gear, so the end column never changes width.
const headerCapWidth = 112;

// The multi-select hint teaches once: after the first multi-selection it lives in the keyboard guide.
const multiSelectKey = "gitilla.multiSelectLearned";
function readMultiSelectLearned() {
  try {
    return localStorage.getItem(multiSelectKey) === "1";
  } catch {
    return false;
  }
}
const emptyHiddenBranches: string[] = [];
const emptyWorktrees: Worktree[] = [];
const emptyLitIds = new Set<string>();
const fullDateFormats = new Map<string, Intl.DateTimeFormat>();
function fullDateFormatFor(locale: string) {
  let format = fullDateFormats.get(locale);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" });
    fullDateFormats.set(locale, format);
  }
  return format;
}

type CommitGraphProps = {
  branchMenuItems?: (kind: "local" | "remote", name: string) => MenuOptions["items"];
  worktrees?: Worktree[];
  onOpenWorktree?: (path: string) => void;
  onCreateWorktree?: (source: WorktreeSource) => void;
  matches?: Set<string> | null;
  tools?: ReactNode;
  onStashAction?: (id: string, action: StashAction) => void;
  stashDisabled?: boolean;
  onCheckoutRef?: (reference: GitRef) => void;
  onMerge?: (reference: GitRef, x: number, y: number) => void;
  mergeItems?: (reference: GitRef) => NonNullable<MenuOptions["items"]>;
  mergeDisabled?: boolean;
  compact?: boolean;
  onCheckoutCommit?: (id: string) => void;
  onTag?: (id: string) => void;
  onTagMenu?: (name: string, x: number, y: number) => void;
  onReset?: (id: string, mode: ResetMode) => void;
  onLoadMore?: () => void;
  avatars?: boolean;
  authorAvatars?: Record<string, string>;
  onToggleAvatars?: () => void;
  active?: boolean;
  repositoryPath?: string;
  showTags?: boolean;
  showStashes?: boolean;
  hiddenBranches?: string[];
  columnMenuExtras?: NonNullable<MenuOptions["items"]>;
  history: History;
  selected: string | null;
  worktreeSelected?: boolean;
  onSelect: (id: string) => void;
  onWorktree?: () => void;
  onCreateBranch?: (id: string) => void;
  onBisect?: (ids: string[]) => void;
  onCherryPick?: (commits: Commit[]) => void;
  onRevert?: (commit: Commit) => void;
  onRebase?: (onto: string, interactive: boolean) => void;
  onReword?: (id: string) => void;
  onSquash?: (ids: string[]) => void;
  onDrop?: (ids: string[], onto: string) => void;
  onExplain?: (ids: string[]) => void;
  commitOperationDisabled?: boolean;
  branchDisabled?: boolean;
  tagDisabled?: boolean;
};

export const CommitGraph = memo(function CommitGraph({
  branchMenuItems,
  onStashAction,
  stashDisabled = false,
  onCheckoutRef,
  onMerge,
  mergeItems,
  mergeDisabled = false,
  active = true,
  history,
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
  branchDisabled = false,
  tagDisabled,
  showTags = true,
  showStashes = true,
  hiddenBranches = emptyHiddenBranches,
  columnMenuExtras = [],
  repositoryPath = "",
  avatars = false,
  authorAvatars = {},
  onToggleAvatars,
  compact = false,
  onCheckoutCommit,
  onTag,
  onTagMenu,
  onReset,
  onLoadMore,
  matches = null,
  tools,
  worktrees = emptyWorktrees,
  onOpenWorktree,
  onCreateWorktree,
}: CommitGraphProps) {
  const { t, locale, message } = useI18n();
  const rowHeight = compact ? rowHeights.compact : rowHeights.regular;
  // Author photos need room; plain nodes sit on narrow lanes so lines stay easy to follow.
  const laneWidth = avatars ? 34 : 20,
    laneStart = avatars ? 20 : 12,
    nodeRadius = avatars ? 4 : 3.5;
  const x = (lane: number) => laneStart + lane * laneWidth;
  const [hoverStrand, setHoverStrand] = useState<number | null>(null);
  const [hoverRow, setHoverRow] = useState<number | null>(null);
  // Graph aids someone may not want; each one can be switched off from the header menu or Settings › Graph.
  const aids = useGraphPreferences(),
    timeSeparators = aids.timeSeparators;
  const toggleAid = (key: keyof GraphPreferences) => setGraphPreferences({ [key]: !aids[key] });
  // Only the rows near the viewport are rendered; spacer rows keep the scroll height.
  const [viewport, setViewport] = useState({ top: 0, height: 0, width: 0 });
  const [columns, setColumns] = useState(() => {
    try {
      return readGraphColumns(localStorage.getItem(`gitilla.graphColumns:${repositoryPath}`));
    } catch {
      return readGraphColumns(null);
    }
  });
  const [columnOrder, setColumnOrder] = useState(() => {
    try {
      return readGraphColumnOrder(
        localStorage.getItem(`gitilla.graphColumnOrder:${repositoryPath}`),
      );
    } catch {
      return readGraphColumnOrder(null);
    }
  });
  const [columnDrag, setColumnDrag] = useState<{
    id: GraphColumnId;
    target: GraphColumnId | null;
    after: boolean;
  } | null>(null);
  const dragging = useRef<{
    id: GraphColumnId;
    pointer: number;
    x: number;
    active: boolean;
    target: GraphColumnId | null;
    after: boolean;
  } | null>(null);
  const [columnAnnouncement, setColumnAnnouncement] = useState("");
  const headerRef = useRef<HTMLTableSectionElement>(null);
  const resize = useRef<{ id: GraphColumnId; x: number; width: number } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(`gitilla.graphColumns:${repositoryPath}`, JSON.stringify(columns));
    } catch {
      /* Column controls also work without storage. */
    }
  }, [columns, repositoryPath]);
  useEffect(() => {
    try {
      localStorage.setItem(
        `gitilla.graphColumnOrder:${repositoryPath}`,
        JSON.stringify(columnOrder),
      );
    } catch {
      /* Reordering also works without storage. */
    }
  }, [columnOrder, repositoryPath]);
  const visible = columnOrder
    .map((id) => graphColumns.find((column) => column.id === id)!)
    .filter((column) => columns[column.id].visible);
  function moveColumn(source: GraphColumnId, target: GraphColumnId, after: boolean) {
    const next = reorderGraphColumns(columnOrder, source, target, after);
    setColumnOrder(next);
    setColumnAnnouncement(
      t("graph.column.moved", {
        name: t(graphColumns.find((column) => column.id === source)!.label),
        position: next.filter((id) => columns[id].visible).indexOf(source) + 1,
      }),
    );
    requestAnimationFrame(() =>
      headerRef.current
        ?.querySelector<HTMLElement>(`th[data-column="${source}"]`)
        ?.focus({ preventScroll: true }),
    );
  }
  const [picked, setPicked] = useState<{ ids: string[]; anchor: string } | null>(null);
  const stashIds = useMemo(
    () =>
      new Set(
        history.refs
          .filter((reference) => reference.kind === "stash")
          .map((reference) => reference.target),
      ),
    [history.refs],
  );
  const { order, orderSet } = useMemo(() => {
    const list = history.commits
      .filter((commit) => !stashIds.has(commit.id))
      .map((commit) => commit.id);
    return { order: list, orderSet: new Set(list) };
  }, [history.commits, stashIds]);
  const pickedIds = useMemo(
    () =>
      selected && picked?.ids.includes(selected)
        ? picked.ids.filter((id) => orderSet.has(id))
        : selected
          ? [selected]
          : [],
    [selected, picked, orderSet],
  );
  const pickedSet = useMemo(() => new Set(pickedIds), [pickedIds]);
  const [multiSelectLearned, setMultiSelectLearned] = useState(readMultiSelectLearned);
  useEffect(() => {
    if (multiSelectLearned || pickedIds.length < 2) return;
    setMultiSelectLearned(true);
    try {
      localStorage.setItem(multiSelectKey, "1");
    } catch {
      /* The hint comes back next session. */
    }
  }, [multiSelectLearned, pickedIds.length]);
  useEffect(() => {
    if (!selected || !picked?.ids.includes(selected)) setPicked(null);
  }, [selected]);
  function selectCommit(
    id: string,
    event?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
  ) {
    const next = selectCommits(
      pickedIds.length ? { ids: pickedIds, anchor: picked?.anchor ?? selected! } : null,
      id,
      order,
      !!event && (event.metaKey || event.ctrlKey),
      !!event?.shiftKey,
    );
    setPicked(next);
    onSelect(next.ids.includes(id) ? id : next.ids[next.ids.length - 1]);
  }
  const menu = useRef<Menu | null>(null);
  const menuRequest = useRef(0);
  const [menuError, setMenuError] = useState<{ title: string; detail: string } | null>(null);
  useEffect(
    () => () => {
      ++menuRequest.current;
      void menu.current?.close().catch(() => {});
    },
    [],
  );
  useEffect(() => {
    if (active) return;
    ++menuRequest.current;
    void menu.current?.close().catch(() => {});
    menu.current = null;
    dragging.current = null;
    setColumnDrag(null);
  }, [active]);
  async function showMenu(items: MenuOptions["items"], left: number, top: number, title: string) {
    if (!active) return;
    const request = ++menuRequest.current;
    const previous = menu.current;
    menu.current = null;
    setMenuError(null);
    try {
      await previous?.close();
      const next = await Menu.new({ items });
      if (request !== menuRequest.current) {
        await next.close();
        return;
      }
      menu.current = next;
      await next.popup(new LogicalPosition(...toWindowPoint(left, top)));
    } catch (cause) {
      if (request === menuRequest.current) setMenuError({ title, detail: String(cause) });
    }
  }
  const currentRef = history.refs.find(
    (reference) => reference.kind === "local" && reference.current,
  );
  const mergeable = (reference: GitRef) =>
    !!currentRef &&
    ((reference.kind === "local" && !reference.current) ||
      (reference.kind === "remote" && !reference.name.endsWith("/HEAD")));
  const refDragHandlers = (reference: GitRef): HTMLAttributes<HTMLSpanElement> | undefined =>
    onMerge && !mergeDisabled && mergeable(reference)
      ? branchDragHandlers(
          t("merge.sourceIntoBranch", { source: reference.name, branch: currentRef!.name }),
          (x, y) => onMerge(reference, x, y),
        )
      : undefined;
  // Rewording rewrites the checked-out branch, so it is offered only for commits in its history.
  function onCurrentBranch(id: string) {
    const parents = new Map(history.commits.map((commit) => [commit.id, commit.parents]));
    const head = history.refs.find((reference) => reference.kind === "head")?.target;
    const pending = head ? [head] : [];
    const seen = new Set<string>();
    while (pending.length) {
      const next = pending.pop()!;
      if (next === id) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(...(parents.get(next) ?? []));
    }
    return false;
  }
  /** Selects the commit (or keeps the multi-selection) and returns its menu, or null when there is none. */
  function commitMenuItems(id: string): MenuOptions["items"] | null {
    if (!onCreateBranch && !onCherryPick && !onRevert && !onRebase && !onExplain) {
      return null;
    }
    const ids = pickedIds.includes(id) ? pickedIds : [id];
    const commits = history.commits
      .filter((commit) => ids.includes(commit.id) && !stashIds.has(commit.id))
      .reverse();
    setPicked({ ids, anchor: picked?.anchor ?? id });
    onSelect(id);
    const commit = history.commits.find((item) => item.id === id);
    const github = history.githubRepository;
    // Squash and drop rewrite the checked-out branch and don't handle merge commits.
    const rewritable =
      commits.length > 0 &&
      commits.every((item) => item.parents.length < 2 && onCurrentBranch(item.id));
    const parentOfFirst =
      commits.length === 1
        ? history.commits.find((item) => item.id === commits[0].parents[0])
        : undefined;
    const squashable =
      rewritable &&
      (commits.length === 1
        ? commits[0].parents.length === 1 && (parentOfFirst?.parents.length ?? 1) < 2
        : commits.every((item, index) => index === 0 || item.parents[0] === commits[index - 1].id));
    const rewriteItems: MenuOptions["items"] = [
      ...(onDrop
        ? [
            {
              id: "drop-commits",
              text:
                commits.length > 1
                  ? t("graph.menu.dropCount", { count: commits.length })
                  : t("graph.menu.dropCommit"),
              enabled: !commitOperationDisabled && rewritable && commits[0].parents.length === 1,
              action: () =>
                onDrop(
                  commits.map((item) => item.id),
                  commits[0].parents[0],
                ),
            },
          ]
        : []),
      ...(onRebase
        ? [
            {
              id: "rebase",
              text: t("graph.menu.rebaseOnto"),
              enabled:
                !commitOperationDisabled && commits.length === 1 && commits[0].parents.length < 2,
              action: () => onRebase(id, false),
            },
            {
              id: "interactive-rebase",
              text: t("graph.menu.interactiveRebase"),
              enabled:
                !commitOperationDisabled && commits.length === 1 && commits[0].parents.length < 2,
              action: () => onRebase(id, true),
            },
          ]
        : []),
      ...(onReset && (onDrop || onRebase) ? [{ item: "Separator" as const }] : []),
      ...(onReset
        ? [
            {
              id: "reset-here",
              text: t("graph.menu.resetTo"),
              enabled: !commitOperationDisabled && commits.length === 1,
              items: resetModeNames.map((mode) => ({
                id: `reset-${mode}`,
                text: t(`reset.${mode}Description`),
                action: () => onReset(id, mode),
              })),
            },
          ]
        : []),
    ];
    return [
      ...(onCheckoutCommit
        ? [
            {
              id: "checkout-commit",
              text: t("graph.menu.checkoutCommit"),
              enabled: !branchDisabled && commits.length === 1,
              action: () => onCheckoutCommit(id),
            },
          ]
        : []),
      ...(onCreateBranch
        ? [
            {
              id: "create-branch-here",
              text: t("graph.menu.createBranchHere"),
              enabled: !branchDisabled,
              action: () => onCreateBranch(id),
            },
          ]
        : []),
      ...(onTag
        ? [
            {
              id: "create-tag-here",
              text: t("graph.menu.createTagHere"),
              enabled: commits.length === 1 && (tagDisabled ?? branchDisabled) !== true,
              action: () => onTag(id),
            },
          ]
        : []),
      ...(onCreateWorktree
        ? [
            {
              id: "create-worktree",
              text: t("graph.menu.createWorktree"),
              items: [
                ...history.refs
                  .filter(
                    (reference) =>
                      reference.target === id &&
                      (reference.kind === "local" ||
                        (reference.kind === "remote" && !reference.name.endsWith("/HEAD"))),
                  )
                  .map((reference) => ({
                    id: `create-worktree:${reference.kind}:${reference.name}`,
                    text: t("worktrees.createFrom", { name: reference.name }),
                    action: () =>
                      onCreateWorktree({
                        kind: reference.kind as "local" | "remote",
                        name: reference.name,
                      }),
                  })),
                {
                  id: "create-worktree-here",
                  text: t("graph.menu.createWorktreeHere"),
                  enabled: commits.length === 1,
                  action: () => onCreateWorktree({ kind: "commit", name: id }),
                },
              ],
            },
          ]
        : []),
      { item: "Separator" as const },
      ...(onBisect
        ? [
            {
              id: "bisect",
              text: t("bisect.menu"),
              enabled: commits.length > 0,
              action: () => onBisect(commits.map((item) => item.id)),
            },
          ]
        : []),
      ...(onCherryPick
        ? [
            {
              id: "cherry-pick",
              text:
                commits.length > 1
                  ? t("graph.menu.cherryPickCount", { count: commits.length })
                  : t("graph.menu.cherryPickCommit"),
              enabled:
                !commitOperationDisabled &&
                commits.length > 0 &&
                commits.every((commit) => commit.parents.length < 2),
              action: () => onCherryPick(commits),
            },
          ]
        : []),
      ...(onRevert
        ? [
            {
              id: "revert-commit",
              text: t("revert.commit"),
              enabled: !commitOperationDisabled && commits.length === 1,
              action: () => onRevert(commits[0]),
            },
          ]
        : []),
      ...(mergeItems
        ? history.refs
            .filter((reference) => reference.target === id && mergeable(reference))
            .flatMap(mergeItems)
        : []),
      { item: "Separator" as const },
      ...(onReword
        ? [
            {
              id: "reword-commit",
              text: t("graph.menu.editMessage"),
              enabled: !commitOperationDisabled && commits.length === 1 && onCurrentBranch(id),
              action: () => onReword(id),
            },
          ]
        : []),
      ...(onSquash
        ? [
            {
              id: "squash-commits",
              text:
                commits.length > 1
                  ? t("graph.menu.squashCount", { count: commits.length })
                  : t("graph.menu.squashIntoParent"),
              enabled: !commitOperationDisabled && squashable,
              action: () => onSquash(commits.map((item) => item.id)),
            },
          ]
        : []),
      // Drop, rebase and reset sit one step deeper, under the branch they rewrite.
      ...(rewriteItems.length
        ? [
            {
              id: "rewrite-branch",
              text: t("graph.menu.rewriteBranch", { branch: currentRef?.name ?? "HEAD" }),
              items: rewriteItems,
            },
          ]
        : []),
      { item: "Separator" as const },
      ...(onExplain
        ? [
            {
              id: "explain-commits",
              text:
                commits.length > 1
                  ? t("graph.menu.explainCount", { count: commits.length })
                  : t("graph.menu.explainCommit"),
              enabled: commits.length > 0,
              action: () => onExplain(commits.map((commit) => commit.id)),
            },
          ]
        : []),
      {
        id: "copy-sha",
        text: t("commit.copySha"),
        action: () =>
          void navigator.clipboard.writeText(id).then(
            () => showToast({ text: t("graph.shaCopied") }),
            () => showToast({ text: t("graph.error.copySha"), error: true }),
          ),
      },
      ...(commit
        ? [
            {
              id: "copy-message",
              text: t("graph.menu.copyMessage"),
              action: () =>
                void navigator.clipboard.writeText(commit.subject).then(
                  () => showToast({ text: t("graph.messageCopied") }),
                  () => showToast({ text: t("graph.error.copyMessage"), error: true }),
                ),
            },
          ]
        : []),
      {
        id: "open-github",
        text: t("graph.openOnGithub"),
        enabled: !!github,
        action: () =>
          void openUrl(`https://github.com/${github}/commit/${id}`).catch((cause) =>
            showToast({ text: String(cause), error: true }),
          ),
      },
    ];
  }
  function showCommitMenu(id: string, left: number, top: number) {
    const items = commitMenuItems(id);
    if (items) return showMenu(items, left, top, t("graph.error.commitMenu"));
  }
  // A branch label opens the branch's own menu; the commit it points at stays one step away.
  function showRefMenu(reference: GitRef, id: string, left: number, top: number) {
    if (!branchMenuItems || (reference.kind !== "local" && reference.kind !== "remote")) {
      return showCommitMenu(id, left, top);
    }
    const commit = commitMenuItems(id);
    return showMenu(
      [
        ...(branchMenuItems(reference.kind, reference.name) ?? []),
        ...(commit
          ? [
              { item: "Separator" as const },
              {
                id: "commit-actions",
                text: t("graph.menu.commitActions", { id: id.slice(0, 7) }),
                items: commit,
              },
            ]
          : []),
      ],
      left,
      top,
      t("graph.error.commitMenu"),
    );
  }
  function showStashMenu(id: string, left: number, top: number) {
    if (!onStashAction) return;
    onSelect(id);
    return showMenu(
      [
        {
          id: "apply-stash",
          text: t("stash.apply"),
          enabled: !stashDisabled,
          action: () => onStashAction(id, "apply"),
        },
        {
          id: "pop-stash",
          text: t("stash.pop"),
          enabled: !stashDisabled,
          action: () => onStashAction(id, "pop"),
        },
        { item: "Separator" as const },
        {
          id: "delete-stash",
          text: t("stash.delete"),
          enabled: !stashDisabled,
          action: () => onStashAction(id, "drop"),
        },
      ],
      left,
      top,
      t("graph.error.stashMenu"),
    );
  }
  function fitRefsColumn() {
    const width = columnWidth("refs", refsFitWidth([...refsByTarget.keys()].map(refWidths)));
    setColumns((current) => ({ ...current, refs: { visible: true, width, manual: true } }));
  }
  function showColumnMenu(left: number, top: number) {
    return showMenu(
      [
        { id: "fit-refs", text: t("graph.column.fitRefs"), action: fitRefsColumn },
        ...columnMenuItems(
          columns,
          t,
          (id) =>
            setColumns((current) => ({
              ...current,
              [id]: { ...current[id], visible: !current[id].visible },
            })),
          () => {
            setColumns(readGraphColumns(null));
            setColumnOrder(readGraphColumnOrder(null));
          },
          fit.squeezed,
        ),
        { item: "Separator" as const },
        ...(onToggleAvatars
          ? [
              {
                id: "author-photos",
                text: t("settings.graph.authorAvatars"),
                checked: avatars,
                action: onToggleAvatars,
              },
            ]
          : []),
        {
          id: "time-separators",
          text: t("settings.graph.timeSeparators"),
          checked: timeSeparators,
          action: () => toggleAid("timeSeparators"),
        },
        {
          id: "aid-hover",
          text: t("settings.graph.hoverHighlight"),
          checked: aids.hover,
          action: () => toggleAid("hover"),
        },
        {
          id: "aid-ref-links",
          text: t("settings.graph.refLinks"),
          checked: aids.refLinks,
          action: () => toggleAid("refLinks"),
        },
        {
          id: "aid-fuse-remotes",
          text: t("settings.graph.fuseRemotes"),
          checked: aids.fuseRemotes,
          action: () => toggleAid("fuseRemotes"),
        },
        ...columnMenuExtras,
      ],
      left,
      top,
      t("graph.error.columnMenu"),
    );
  }
  const fullDateFormat = fullDateFormatFor(locale);
  const wip = history.wip;
  const dirty = !!wip && wip.files > 0;
  const wipSelected = worktreeSelected && selected === null;
  const graphModel = useMemo(() => {
    const commitIds = new Set(history.commits.map((commit) => commit.id));
    const nodes = [
      ...(dirty
        ? [
            {
              id: "work-in-progress",
              parents: wip.parent && commitIds.has(wip.parent) ? [wip.parent] : [],
            },
          ]
        : []),
      // Other worktrees with changes get their own WIP row, linked to the commit they have checked out.
      ...worktrees
        .filter((worktree) => commitIds.has(worktree.head))
        .map((worktree) => ({ id: worktreeNodeId(worktree.path), parents: [worktree.head] })),
      ...history.commits,
    ];
    // Rows above the first commit: the working directory and the other worktrees' WIP rows.
    const lead = nodes.length - history.commits.length;
    const worktreeByNode = new Map(
      worktrees.map((worktree) => [worktreeNodeId(worktree.path), worktree]),
    );
    const currentBranch = history.refs.find(
      (reference) => reference.kind === "local" && reference.current,
    );
    const currentBranchTarget = currentBranch?.target;
    const head =
      currentBranchTarget ??
      history.refs.find((reference) => reference.kind === "head")?.target ??
      history.wip?.parent ??
      null;
    const focusedIds = firstParentIds(history.commits, head);
    const layout = layoutGraph(
      nodes,
      dirty && wip.parent === head ? new Set([...focusedIds, "work-in-progress"]) : focusedIds,
    );
    const positions = new Map(nodes.map((node, index) => [node.id, index]));
    const strandTips = new Map<number, number>();
    for (let index = 0; index < layout.rows.length; index++) {
      const color = layout.rows[index].color;
      if (!strandTips.has(color)) strandTips.set(color, index);
    }
    const hiddenSet = new Set(hiddenBranches);
    const allRefs = new Map<string, GitRef[]>();
    // Hidden branches do not name lines either, so main's merged history stays grey instead of taking their color.
    for (const reference of history.refs) {
      if (hiddenSet.has(`${reference.kind}:${reference.name}`)) continue;
      let list = allRefs.get(reference.target);
      if (!list) allRefs.set(reference.target, (list = []));
      list.push(reference);
    }
    const remotes = [
      ...new Set(
        history.refs
          .filter((reference) => reference.kind === "remote")
          .map((reference) => reference.name.split("/")[0]),
      ),
    ];
    const names = strandNames(nodes, layout.rows, allRefs, remotes);
    const headPos = head ? positions.get(head) : undefined;
    const headStrand = headPos !== undefined ? layout.rows[headPos].color : null;
    if (headStrand !== null && !names.has(headStrand)) {
      names.set(headStrand, currentBranch?.name ?? "HEAD");
    }
    const subjects = new Map(history.commits.map((commit) => [commit.id, commit.subject]));
    const refsByTarget = new Map<string, GitRef[]>();
    for (const reference of history.refs) {
      if (hiddenSet.has(`${reference.kind}:${reference.name}`)) continue;
      if ((reference.kind === "tag" && !showTags) || (reference.kind === "stash" && !showStashes)) {
        continue;
      }
      if (reference.kind === "head" && reference.target === currentBranchTarget) continue;
      let refs = refsByTarget.get(reference.target);
      if (!refs) refsByTarget.set(reference.target, (refs = []));
      const subject = reference.kind === "stash" ? subjects.get(reference.target) : undefined;
      const displayReference = subject
        ? { ...reference, name: subject.replace(/^On [^:]+: /, "") || subject }
        : reference;
      if (reference.current) {
        refs.unshift(displayReference);
      } else {
        refs.push(displayReference);
      }
    }
    // Each local branch against the remote branch it tracks, or else its copy on a remote (origin first): same commit, commits apart, or never pushed.
    const copies = new Map<string, GitRef[]>();
    const remotesByName = new Map<string, GitRef>();
    for (const reference of history.refs)
      if (reference.kind === "remote" && !reference.name.endsWith("/HEAD")) {
        remotesByName.set(reference.name, reference);
        const name = remoteBranchName(reference.name, remotes);
        let list = copies.get(name);
        if (!list) copies.set(name, (list = []));
        list.push(reference);
      }
    const syncs = new Map<string, RefSync>();
    if (remotes.length) {
      for (const local of history.refs) {
        if (local.kind !== "local") continue;
        const tracked = local.upstream ? remotesByName.get(local.upstream) : undefined;
        const localCopies = copies.get(local.name);
        const copy =
          tracked ??
          localCopies?.find((reference) => reference.name.startsWith("origin/")) ??
          localCopies?.[0];
        if (!copy) {
          syncs.set(local.name, { state: "unpublished" });
          continue;
        }
        if (copy.target === local.target) {
          syncs.set(local.name, { state: "synced", remote: copy.name });
          continue;
        }
        const counts = aheadBehind(history.commits, local.target, copy.target);
        if (counts && (counts[0] || counts[1])) {
          syncs.set(local.name, {
            state: "diverged",
            remote: copy.name,
            ahead: counts[0],
            behind: counts[1],
          });
        }
      }
    }
    // A local branch and its remote on the same commit read as one label.
    if (aids.fuseRemotes) {
      const syncedRemotes = new Set<string>();
      for (const [target, refs] of refsByTarget) {
        const locals = new Set(
          refs.filter((reference) => reference.kind === "local").map((reference) => reference.name),
        );
        if (!locals.size) continue;
        const kept = refs.filter((reference) => {
          if (reference.kind !== "remote" || reference.name.endsWith("/HEAD")) return true;
          const name = remoteBranchName(reference.name, remotes);
          if (!locals.has(name) || syncedRemotes.has(`${target}:${name}`)) return true;
          syncedRemotes.add(`${target}:${name}`);
          return false;
        });
        refsByTarget.set(target, kept);
      }
    }
    return {
      nodes,
      lead,
      worktreeByNode,
      head,
      focusedIds,
      layout,
      positions,
      strandTips,
      allRefs,
      names,
      refsByTarget,
      syncs,
    };
  }, [history, dirty, wip, worktrees, hiddenBranches, showTags, showStashes, aids.fuseRemotes]);
  const {
    nodes,
    lead,
    worktreeByNode,
    head,
    focusedIds,
    layout,
    positions,
    strandTips,
    allRefs,
    names,
    refsByTarget,
    syncs,
  } = graphModel;
  // The saved widths are preferences: the columns are fitted to the panel so Author and When stay on screen.
  const fit = fitGraphColumns(
    visible.map((column) => column.id),
    columns,
    viewport.width,
    tools ? headerCapWidth : 0,
    x(layout.lanes - 1) + 16,
  );
  const shown = visible.filter((column) => fit.widths[column.id] !== undefined);
  // Period labels sit in the When column, whose short text leaves room; the Commit column takes them only when When is hidden.
  const periodInDate = shown.some((column) => column.id === "date");
  const widthOf = (id: GraphColumnId) => fit.widths[id] ?? columns[id].width;
  // Unnamed strands (merged branches, detached work) stay grey so color only marks what has a name.
  const paint = (strand: number) => {
    const name = names.get(strand);
    return name === undefined ? "var(--lane-muted)" : colors[branchColorIndex(name, colors.length)];
  };
  const refWidths = (target: string) =>
    (refsByTarget.get(target) ?? []).map((reference) =>
      refBadgeWidth(
        reference.name,
        reference.kind === "local" ? syncs.get(reference.name) : undefined,
      ),
    );
  // Hovering a row lights its branch: the strand itself plus the commits where it forks off and merges back.
  const litIds = useMemo(() => {
    if (hoverStrand === null) return emptyLitIds;
    const ids = new Set<string>();
    for (let index = 0; index < layout.rows.length; index++) {
      const row = layout.rows[index];
      if (row.color === hoverStrand) ids.add(nodes[index].id);
      for (let parentIndex = 0; parentIndex < row.parents.length; parentIndex++) {
        if (row.parents[parentIndex].color === hoverStrand) {
          ids.add(nodes[index].id);
          ids.add(nodes[index].parents[parentIndex]);
        }
      }
    }
    return ids;
  }, [hoverStrand, layout, nodes]);
  function nodeOpacity(id: string) {
    if (hoverStrand !== null) return litIds.has(id) ? 1 : 0.25;
    if (
      !focusedIds.size ||
      focusedIds.has(id) ||
      pickedSet.has(id) ||
      (id === "work-in-progress" && wip?.parent === head)
    ) {
      return 1;
    }
    return sideOpacity;
  }
  const refsBesideGraph =
    aids.refLinks &&
    visible[visible.findIndex((column) => column.id === "graph") + 1]?.id === "refs";
  const graphWidth = Math.max(x(layout.lanes - 1) + 12, refsBesideGraph ? widthOf("graph") - 6 : 0);
  const start = Math.max(
    0,
    Math.min(Math.floor(viewport.top / rowHeight), nodes.length) - overscanRows,
  );
  const end = Math.min(
    nodes.length,
    (viewport.height ? Math.ceil((viewport.top + viewport.height) / rowHeight) : initialRows) +
      overscanRows,
  );
  const inView = (from: number, to: number) =>
    Math.max(from, to) >= start && Math.min(from, to) < end;
  // The graph cell spans every rendered row, so selected rows are painted here across its full width, padding included, to join the other cells.
  const highlightedRows = [
    ...pickedIds.filter((id) => positions.has(id)).map((id) => positions.get(id)!),
    ...(dirty && wipSelected ? [0] : []),
  ].filter((row) => inView(row, row));
  const graphHighlights = [
    ...[...new Set(highlightedRows)].map((row) => (
      <span
        key={row}
        className="graph-row-highlight"
        style={{ top: (row - start) * rowHeight, height: rowHeight }}
      />
    )),
    ...(hoverRow !== null && inView(hoverRow, hoverRow) && !highlightedRows.includes(hoverRow)
      ? [
          <span
            key="hover"
            className="graph-row-highlight graph-row-hover"
            style={{ top: (hoverRow - start) * rowHeight, height: rowHeight }}
          />,
        ]
      : []),
  ];
  function activateRow(
    index: number,
    event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
  ) {
    const id = nodes[index].id;
    if (id === "work-in-progress") {
      onWorktree?.();
    } else if (isWorktreeNode(id)) {
      return;
    } else if (stashIds.has(id)) {
      onSelect(id);
    } else {
      selectCommit(id, event);
    }
  }
  const edgeElements: ReactNode[] = [];
  for (let index = 0; index < end; index++) {
    const node = nodes[index];
    const row = layout.rows[index];
    const parents = row.parents;
    for (let parentIndex = 0; parentIndex < parents.length; parentIndex++) {
      const endRow = positions.get(node.parents[parentIndex]);
      if ((endRow ?? nodes.length) < start) continue;
      const parent = parents[parentIndex];
      const startX = x(row.lane);
      const endX = x(parent.lane);
      const startY = index * rowHeight + rowHeight / 2;
      const endY =
        endRow === undefined ? nodes.length * rowHeight : endRow * rowHeight + rowHeight / 2;
      const path = graphEdgePath(
        { x: startX, y: startY },
        x(parent.via),
        { x: endX, y: endY },
        rowHeight / 2,
      );
      edgeElements.push(
        <path
          key={`${node.id}:${parentIndex}`}
          d={path}
          stroke={paint(parent.color)}
          strokeWidth="2"
          fill="none"
          opacity={
            hoverStrand !== null
              ? parent.color === hoverStrand
                ? 1
                : 0.2
              : !focusedIds.size ||
                  ((focusedIds.has(node.id) ||
                    (node.id === "work-in-progress" && node.parents[0] === head)) &&
                    parentIndex === 0)
                ? 1
                : sideOpacity
          }
          strokeDasharray={
            stashIds.has(node.id)
              ? "1 3"
              : node.id === "work-in-progress" || isWorktreeNode(node.id)
                ? "4 4"
                : undefined
          }
          strokeLinecap={stashIds.has(node.id) ? "round" : undefined}
        />,
      );
    }
  }
  const refLinkElements: ReactNode[] = [];
  if (refsBesideGraph) {
    for (let index = start; index < end; index++) {
      const node = nodes[index];
      if (!refsByTarget.get(node.id)?.some((reference) => reference.kind !== "tag")) {
        continue;
      }
      const cy = index * rowHeight + rowHeight / 2;
      refLinkElements.push(
        <line
          key={`link:${node.id}`}
          className="graph-ref-link"
          x1={x(layout.rows[index].lane) + (node.id === head ? 8 : nodeRadius + 2)}
          y1={cy}
          x2={graphWidth}
          y2={cy}
          stroke={paint(layout.rows[index].color)}
          strokeWidth="1.5"
          opacity={nodeOpacity(node.id)}
        />,
      );
    }
  }
  const nodeElements: ReactNode[] = [];
  for (let index = start; index < end; index++) {
    const node = nodes[index];
    const row = layout.rows[index];
    const isWip = node.id === "work-in-progress" || isWorktreeNode(node.id);
    // Hovering a node names its author and the branch its strand belongs to.
    const branch = names.get(row.color);
    const tooltip = [
      history.commits[index - lead]?.author,
      branch !== undefined ? `${t("graph.ref.branch")}: ${branch}` : undefined,
    ]
      .filter(Boolean)
      .join("\n");
    const onContextMenu = (event: MouseEvent<SVGElement>) => {
      event.stopPropagation();
      if (isWip || (!onCreateBranch && !onCherryPick && !onRevert && !onRebase && !onExplain)) {
        return;
      }
      event.preventDefault();
      void showCommitMenu(node.id, event.clientX, event.clientY);
    };
    if (stashIds.has(node.id)) {
      nodeElements.push(
        <g
          key={node.id}
          className="graph-stash-node"
          opacity={nodeOpacity(node.id)}
          transform={`translate(${x(row.lane)} ${index * rowHeight + rowHeight / 2})`}
          style={{ cursor: "pointer" }}
          onContextMenu={
            onStashAction
              ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void showStashMenu(node.id, event.clientX, event.clientY);
                }
              : undefined
          }
        >
          <title>Stash</title>
          <rect
            x="-11"
            y="-11"
            width="22"
            height="22"
            rx="1"
            fill="var(--bg)"
            stroke={paint(row.color)}
            strokeWidth="2"
            strokeDasharray="1 3"
            strokeLinecap="round"
          />
          <path
            d="M-7 0l3-4h8l3 4v5H-7Zm0 0h4l1 2h4l1-2h4"
            fill="none"
            stroke={paint(row.color)}
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>,
      );
    } else if (!isWip && node.parents.length > 1) {
      // Merges carry their own glyph so they stand out from ordinary commits (automatic merges a bit smaller).
      const auto = autoMerge.test(history.commits[index - lead]?.subject ?? "");
      const radius = (avatars ? 11 : 7) - (auto ? 1 : 0),
        glyph = Math.round(radius * 1.3);
      nodeElements.push(
        <g
          key={node.id}
          className="graph-merge-node"
          opacity={nodeOpacity(node.id)}
          transform={`translate(${x(row.lane)} ${index * rowHeight + rowHeight / 2})`}
          style={{ cursor: "pointer", color: paint(row.color) }}
          onContextMenu={onContextMenu}
        >
          <title>{`Merge\n${tooltip}`}</title>
          <circle r={radius} fill="currentColor" stroke="var(--bg)" strokeWidth="1.5" />
          <g transform={`translate(${-glyph / 2} ${-glyph / 2})`} style={{ color: "var(--bg)" }}>
            <Icon name="git-merge" size={glyph} />
          </g>
        </g>,
      );
    } else if (avatars && !isWip) {
      const commit = history.commits[index - lead];
      nodeElements.push(
        <g
          key={node.id}
          className="graph-avatar-node"
          opacity={nodeOpacity(node.id)}
          transform={`translate(${x(row.lane)} ${index * rowHeight + rowHeight / 2})`}
          style={{ cursor: "pointer", color: paint(row.color) }}
          onContextMenu={onContextMenu}
        >
          <title>{tooltip}</title>
          <GraphAvatar
            author={commit.author}
            url={authorAvatars[commit.authorEmail?.trim().toLowerCase() ?? ""]}
          />
        </g>,
      );
    } else {
      nodeElements.push(
        <circle
          key={node.id}
          opacity={nodeOpacity(node.id)}
          cx={x(row.lane)}
          cy={index * rowHeight + rowHeight / 2}
          r={isWip ? 6 : nodeRadius}
          stroke={paint(row.color)}
          strokeWidth={isWip ? 1.5 : 2}
          fill={isWip ? "var(--bg)" : paint(row.color)}
          strokeDasharray={isWip ? "3 2" : undefined}
          style={{ cursor: "pointer" }}
          onContextMenu={onContextMenu}
        >
          {!isWip && <title>{tooltip}</title>}
        </circle>,
      );
    }
  }
  const headRow = head ? positions.get(head) : undefined;
  const graphSvg = (
    <svg
      aria-hidden="true"
      width={graphWidth}
      height={(end - start) * rowHeight}
      viewBox={`0 ${start * rowHeight} ${graphWidth} ${(end - start) * rowHeight}`}
    >
      {edgeElements}
      {head && headRow !== undefined && inView(headRow, headRow) && (
        <circle
          className="graph-head-ring"
          cx={x(layout.rows[headRow].lane)}
          cy={headRow * rowHeight + rowHeight / 2}
          r={avatars ? Math.min(9, rowHeight / 2 - 4) : 6.5}
          fill="none"
          stroke={paint(layout.rows[headRow].color)}
          strokeWidth="1.5"
          opacity={nodeOpacity(head)}
        >
          <title>{t("graph.youAreHere")}</title>
        </circle>
      )}
      {refLinkElements}
      {nodeElements}
    </svg>
  );

  const graphScroll = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const measure = () => {
    const scroll = graphScroll.current;
    if (!scroll) return;
    const top = scroll.scrollTop,
      height = scroll.clientHeight,
      width = scroll.clientWidth;
    setViewport((current) =>
      current.top === top && current.height === height && current.width === width
        ? current
        : { top, height, width },
    );
  };
  useLayoutEffect(() => {
    const scroll = graphScroll.current;
    if (!scroll) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [nodes.length > 0]);
  // The refs column decides how many labels each row shows, so its width is watched like the viewport.
  const [refsWidth, setRefsWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const cell = headerRef.current?.querySelector<HTMLElement>('th[data-column="refs"]');
    if (!cell) {
      setRefsWidth(null);
      return;
    }
    const update = () => setRefsWidth(cell.offsetWidth - 6);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(cell);
    return () => observer.disconnect();
  }, [visible.map((column) => column.id).join(), nodes.length > 0]);
  function revealRow(index: number) {
    const scroll = graphScroll.current;
    if (!scroll || index < 0) return;
    const header = headerRef.current?.getBoundingClientRect().height ?? 0;
    const top = index * rowHeight;
    if (top < scroll.scrollTop) {
      scroll.scrollTop = top;
    } else if (top + rowHeight + header > scroll.scrollTop + scroll.clientHeight) {
      scroll.scrollTop = top + rowHeight + header - scroll.clientHeight;
    }
    measure();
  }
  useEffect(() => {
    const index = nodes.findIndex(
      (node) => node.id === (selected ?? (wipSelected ? "work-in-progress" : null)),
    );
    if (index >= 0 && (index < start + overscanRows || index >= end - overscanRows)) {
      revealRow(index);
    }
  }, [selected, wipSelected, nodes.length]);
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const button = graphScroll.current?.querySelector<HTMLButtonElement>(
      `tr[data-node="${CSS.escape(pendingFocus.current)}"] .commit-select`,
    );
    if (button) {
      pendingFocus.current = null;
      button.focus({ preventScroll: true });
    }
  });
  // Branches whose tip scrolled above the viewport keep their name in a band under the header.
  const firstVisible = Math.floor(viewport.top / rowHeight);
  const offscreen = useMemo(() => {
    const items: { strand: number; name: string; tip: number; lane: number }[] = [];
    if (firstVisible <= 0) return items;
    const seen = new Set<number>();
    const limit = Math.min(firstVisible, nodes.length);
    for (let index = 0; index < limit; index++) {
      const parents = layout.rows[index].parents;
      for (let parentIndex = 0; parentIndex < parents.length; parentIndex++) {
        const parent = parents[parentIndex];
        const target = positions.get(nodes[index].parents[parentIndex]) ?? nodes.length;
        if (target < firstVisible || seen.has(parent.color)) continue;
        seen.add(parent.color);
        // A line with no branch at its tip still gets a handle: its tag, or the tip's short SHA.
        const tip = strandTips.get(parent.color) ?? -1;
        const name =
          names.get(parent.color) ??
          (tip < 0
            ? undefined
            : (allRefs.get(nodes[tip].id)?.find((reference) => reference.kind === "tag")?.name ??
              (nodes[tip].id === "work-in-progress" ? undefined : nodes[tip].id.slice(0, 7))));
        if (name !== undefined) {
          items.push({ strand: parent.color, name, tip, lane: parent.via });
        }
      }
    }
    items.sort((a, b) => a.lane - b.lane);
    return items;
  }, [firstVisible, nodes, layout, positions, strandTips, names, allRefs]);

  return (
    <>
      {(((onCherryPick || onExplain) && (!multiSelectLearned || pickedIds.length > 1)) ||
        (tools && !nodes.length)) && (
        <div className="commit-graph-bar">
          {(onCherryPick || onExplain) && (!multiSelectLearned || pickedIds.length > 1) && (
            <p className="commit-selection-hint">
              {multiSelectLearned
                ? t("graph.selectedCount", { count: pickedIds.length })
                : t("graph.multiSelectHint", { modifier: modifierKey })}
              {!multiSelectLearned &&
                pickedIds.length > 1 &&
                ` · ${t("graph.selectedCount", { count: pickedIds.length })}`}
            </p>
          )}
          {!nodes.length && tools}
        </div>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {columnAnnouncement}
      </span>
      {menuError && (
        <div className="error" role="alert">
          <strong>{menuError.title}</strong>
          <p>{message(menuError.detail)}</p>
          <button
            type="button"
            className="icon-button error-dismiss"
            aria-label={t("common.dismissError")}
            title={t("common.dismissError")}
            onClick={() => setMenuError(null)}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {nodes.length ? (
        <div className="graph-frame">
          <div
            ref={graphScroll}
            className="graph-scroll"
            style={{ "--graph-row": `${rowHeight}px` } as CSSProperties}
            onScroll={(event) => {
              const element = event.currentTarget;
              measure();
              if (
                onLoadMore &&
                element.scrollHeight - element.scrollTop - element.clientHeight < rowHeight * 20
              ) {
                onLoadMore();
              }
            }}
            role="region"
            aria-label={t("graph.historyGraph")}
            tabIndex={0}
            onKeyDown={(event) => {
              if (ignoresShortcuts(event.target) || event.altKey || !nodes.length) return;
              const key = event.key.toLowerCase();
              const first = key === "home" || (event.metaKey && key === "arrowup");
              const last = key === "end" || (event.metaKey && key === "arrowdown");
              if (!["arrowup", "arrowdown", "j", "k"].includes(key) && !first && !last) return;
              if ((event.ctrlKey || event.metaKey) && !first && !last) return;
              event.preventDefault();
              event.stopPropagation();
              const index = nodes.findIndex(
                (node) => node.id === (wipSelected ? "work-in-progress" : selected),
              );
              let next = first
                ? 0
                : last
                  ? nodes.length - 1
                  : nextItemIndex(index, nodes.length, key === "arrowup" || key === "k");
              // Other worktrees' WIP rows are not selectable: the keys move past them.
              const step = first || (!last && (key === "arrowdown" || key === "j")) ? 1 : -1;
              while (
                isWorktreeNode(nodes[next].id) &&
                next + step >= 0 &&
                next + step < nodes.length
              )
                next += step;
              if (isWorktreeNode(nodes[next].id)) return;
              if (nodes[next].id === "work-in-progress") {
                onWorktree?.();
              } else {
                onSelect(nodes[next].id);
              }
              pendingFocus.current = nodes[next].id;
              revealRow(next);
            }}
          >
            {offscreen.length > 0 && (
              <div
                className="graph-offscreen"
                style={{ top: headerRef.current?.getBoundingClientRect().height ?? 30 }}
              >
                <div style={{ paddingLeft: 6 }}>
                  {offscreen.map((item) => (
                    <button
                      type="button"
                      key={item.strand}
                      data-merge-target={
                        onMerge &&
                        currentRef &&
                        (item.name === currentRef.name || nodes[item.tip]?.id === currentRef.target)
                          ? ""
                          : undefined
                      }
                      style={{ "--lane": paint(item.strand) } as CSSProperties}
                      title={t("graph.backToTip", { name: item.name })}
                      onClick={() => {
                        const scroll = graphScroll.current;
                        if (scroll) {
                          scroll.scrollTop = item.tip * rowHeight;
                          measure();
                        }
                      }}
                    >
                      <Icon name="arrow-up-from-line" size={11} /> {item.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <table
              className="commit-table quiet-merges"
              onMouseLeave={() => {
                setHoverStrand(null);
                setHoverRow(null);
              }}
              style={{
                width: shown.reduce(
                  (total, column) => total + widthOf(column.id),
                  tools ? headerCapWidth : 0,
                ),
              }}
            >
              <colgroup>
                {shown.map((column) => (
                  <col key={column.id} style={{ width: widthOf(column.id) }} />
                ))}
                {tools && <col style={{ width: headerCapWidth }} />}
              </colgroup>
              <caption className="sr-only">{t("graph.description")}</caption>
              <thead
                ref={headerRef}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void showColumnMenu(event.clientX, event.clientY);
                }}
              >
                <tr>
                  {shown.map((column) => (
                    <th
                      key={column.id}
                      scope="col"
                      data-column={column.id}
                      tabIndex={0}
                      aria-haspopup="menu"
                      aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                      title={`${t("graph.column.reorderHint")} · ${t("graph.column.headerHint")}`}
                      className={
                        columnDrag?.id === column.id
                          ? "column-dragging"
                          : columnDrag?.target === column.id
                            ? columnDrag.after
                              ? "column-drop-after"
                              : "column-drop-before"
                            : undefined
                      }
                      onPointerDown={(event) => {
                        if (
                          event.button !== 0 ||
                          (event.target instanceof Element &&
                            event.target.closest(".graph-column-resizer"))
                        ) {
                          return;
                        }
                        event.currentTarget.focus({ preventScroll: true });
                        dragging.current = {
                          id: column.id,
                          pointer: event.pointerId,
                          x: event.clientX,
                          active: false,
                          target: null,
                          after: false,
                        };
                        event.currentTarget.setPointerCapture(event.pointerId);
                      }}
                      onPointerMove={(event) => {
                        const drag = dragging.current;
                        if (!drag) return;
                        if (!drag.active && Math.abs(event.clientX - drag.x) < 6) return;
                        drag.active = true;
                        const scroll = event.currentTarget.closest<HTMLElement>(".graph-scroll")!;
                        const viewport = scroll.getBoundingClientRect();
                        if (event.clientX < viewport.left + 28) {
                          scroll.scrollLeft -= 16;
                        } else if (event.clientX > viewport.right - 28) scroll.scrollLeft += 16;
                        const headers = Array.from(
                          headerRef.current!.querySelectorAll<HTMLTableCellElement>(
                            "th[data-column]",
                          ),
                        );
                        const target = headers.find((cell) => {
                          const bounds = cell.getBoundingClientRect();
                          return (
                            event.clientX >= bounds.left &&
                            event.clientX < bounds.right &&
                            event.clientY >= bounds.top - 24 &&
                            event.clientY <= bounds.bottom + 24
                          );
                        });
                        drag.target = (target?.dataset.column as GraphColumnId | undefined) ?? null;
                        const bounds = target?.getBoundingClientRect();
                        drag.after = !!bounds && event.clientX > bounds.left + bounds.width / 2;
                        setColumnDrag({ id: drag.id, target: drag.target, after: drag.after });
                      }}
                      onPointerUp={(event) => {
                        const drag = dragging.current;
                        if (drag?.active && drag.target && drag.target !== drag.id) {
                          moveColumn(drag.id, drag.target, drag.after);
                        }
                        dragging.current = null;
                        setColumnDrag(null);
                        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                          event.currentTarget.releasePointerCapture(event.pointerId);
                        }
                      }}
                      onPointerCancel={() => {
                        dragging.current = null;
                        setColumnDrag(null);
                      }}
                      onLostPointerCapture={() => {
                        dragging.current = null;
                        setColumnDrag(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && dragging.current) {
                          event.preventDefault();
                          event.stopPropagation();
                          const pointer = dragging.current.pointer;
                          dragging.current = null;
                          setColumnDrag(null);
                          if (event.currentTarget.hasPointerCapture(pointer)) {
                            event.currentTarget.releasePointerCapture(pointer);
                          }
                          return;
                        }
                        if (
                          event.altKey &&
                          !event.ctrlKey &&
                          !event.metaKey &&
                          !event.shiftKey &&
                          ["ArrowLeft", "ArrowRight"].includes(event.key) &&
                          event.target === event.currentTarget
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          const next =
                            visible[
                              visible.findIndex((item) => item.id === column.id) +
                                (event.key === "ArrowLeft" ? -1 : 1)
                            ];
                          if (next) moveColumn(column.id, next.id, event.key === "ArrowRight");
                          return;
                        }
                        if (
                          event.key === "ContextMenu" ||
                          (event.shiftKey && event.key === "F10")
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          const bounds = event.currentTarget.getBoundingClientRect();
                          void showColumnMenu(bounds.left, bounds.bottom);
                        }
                      }}
                    >
                      {fit.compactAuthor && column.id === "author" ? (
                        <span className="sr-only">{t(column.label)}</span>
                      ) : (
                        t(column.label)
                      )}
                      <span
                        className="graph-column-resizer"
                        role="separator"
                        tabIndex={0}
                        aria-orientation="vertical"
                        aria-label={t("graph.column.resize", { name: t(column.label) })}
                        aria-valuemin={column.min}
                        aria-valuemax={1600}
                        aria-valuenow={Math.round(widthOf(column.id))}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return;
                          event.preventDefault();
                          event.stopPropagation();
                          resize.current = {
                            id: column.id,
                            x: event.clientX,
                            width: event.currentTarget.parentElement!.getBoundingClientRect().width,
                          };
                          event.currentTarget.setPointerCapture(event.pointerId);
                          event.currentTarget.focus();
                        }}
                        onPointerMove={(event) => {
                          const drag = resize.current;
                          if (!drag) return;
                          const width = columnWidth(drag.id, drag.width + event.clientX - drag.x);
                          setColumns((current) => ({
                            ...current,
                            [drag.id]: { ...current[drag.id], width, manual: true },
                          }));
                        }}
                        onPointerUp={(event) => {
                          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                            event.currentTarget.releasePointerCapture(event.pointerId);
                          }
                        }}
                        onLostPointerCapture={() => {
                          resize.current = null;
                        }}
                        onKeyDown={(event) => {
                          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
                            return;
                          }
                          event.preventDefault();
                          event.stopPropagation();
                          const width =
                            event.key === "Home"
                              ? column.min
                              : event.key === "End"
                                ? 1600
                                : columnWidth(
                                    column.id,
                                    widthOf(column.id) + (event.key === "ArrowLeft" ? -10 : 10),
                                  );
                          setColumns((current) => ({
                            ...current,
                            [column.id]: { ...current[column.id], width, manual: true },
                          }));
                        }}
                        title={column.id === "refs" ? t("graph.column.fitHint") : undefined}
                        onDoubleClick={
                          column.id === "refs"
                            ? fitRefsColumn
                            : () =>
                                setColumns((current) => ({
                                  ...current,
                                  [column.id]: {
                                    ...current[column.id],
                                    width: column.width,
                                    manual: false,
                                  },
                                }))
                        }
                      />
                    </th>
                  ))}
                  {/* A header-only end column: it closes the row of headings and keeps the tools in a fixed slot; sticky within the table, so it never widens the scroll area. */}
                  {tools && (
                    <th className="graph-header-cap" scope="col" aria-label={t("graph.options")}>
                      <div>
                        {tools}
                        <button
                          type="button"
                          className="icon-button graph-column-menu"
                          aria-haspopup="menu"
                          aria-label={t("graph.options")}
                          title={t("graph.options")}
                          onClick={(event) => {
                            const bounds = event.currentTarget.getBoundingClientRect();
                            void showColumnMenu(bounds.left, bounds.bottom);
                          }}
                        >
                          <Icon name="settings" size={14} />
                        </button>
                      </div>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody
                onMouseMove={(event) => {
                  const row = Math.floor(
                    (event.clientY - event.currentTarget.getBoundingClientRect().top) / rowHeight,
                  );
                  const hovered = row >= start && row < end ? row : null;
                  if (hovered !== hoverRow) setHoverRow(hovered);
                  if (
                    aids.hover &&
                    hovered !== null &&
                    layout.rows[hovered].color !== hoverStrand
                  ) {
                    setHoverStrand(layout.rows[hovered].color);
                  }
                }}
              >
                {start > 0 && (
                  <tr className="graph-spacer" aria-hidden="true">
                    <td colSpan={shown.length} style={{ height: start * rowHeight }} />
                  </tr>
                )}
                {nodes.slice(start, end).map((node, offset) => {
                  const index = start + offset;
                  const linked = worktreeByNode.get(node.id);
                  const isWip = node.id === "work-in-progress" || !!linked;
                  const commit = isWip ? null : history.commits[index - lead];
                  const previous = index - lead > 0 ? history.commits[index - lead - 1] : null;
                  const period =
                    timeSeparators && commit ? timePeriod(commit.timestamp * 1000, locale) : null;
                  const periodStart =
                    period &&
                    (!previous || timePeriod(previous.timestamp * 1000, locale).key !== period.key)
                      ? period
                      : null;
                  const periodLabel =
                    periodStart &&
                    (periodStart.label ??
                      t(
                        periodStart.unit === "today"
                          ? "graph.period.today"
                          : periodStart.unit === "yesterday"
                            ? "graph.period.yesterday"
                            : "graph.period.last7Days",
                      ));
                  return (
                    <tr
                      key={node.id}
                      data-node={node.id}
                      className={`${pickedSet.has(node.id) || (isWip && wipSelected) ? "selected-commit" : index === hoverRow ? "hovered-row" : ""} ${isWip ? "wip-row" : ""}${linked ? " worktree-wip-row" : ""}${periodStart ? (index === 0 ? " period-start period-first" : " period-start") : ""}${hoverStrand !== null && !litIds.has(node.id) ? " graph-dimmed" : ""}${matches && !isWip && !matches.has(node.id) ? " graph-filtered-out" : ""}`}
                      data-merge-target={onMerge && node.id === currentRef?.target ? "" : undefined}
                      onContextMenu={(event) => {
                        if (
                          stashIds.has(node.id) &&
                          onStashAction &&
                          !(event.target instanceof Element && event.target.closest(".graph-cell"))
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          void showStashMenu(node.id, event.clientX, event.clientY);
                          return;
                        }
                        if (
                          isWip ||
                          stashIds.has(node.id) ||
                          (!onCreateBranch &&
                            !onCherryPick &&
                            !onRevert &&
                            !onRebase &&
                            !onExplain) ||
                          (event.target instanceof Element && event.target.closest(".graph-cell"))
                        ) {
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        void showCommitMenu(node.id, event.clientX, event.clientY);
                      }}
                      onClick={(event) => {
                        if (
                          event.target instanceof Element &&
                          !event.target.closest("button, .graph-cell")
                        ) {
                          activateRow(index, event);
                        }
                      }}
                    >
                      {shown.map((column) => {
                        switch (column.id) {
                          case "graph":
                            return index === start ? (
                              <td
                                key="graph"
                                data-column="graph"
                                className="graph-cell"
                                rowSpan={end - start}
                                onClick={(event) => {
                                  // The graph cell spans every rendered row, so the clicked row comes from the pointer height.
                                  const row =
                                    start +
                                    Math.floor(
                                      (event.clientY -
                                        event.currentTarget.getBoundingClientRect().top) /
                                        rowHeight,
                                    );
                                  if (row >= start && row < end) activateRow(row, event);
                                }}
                              >
                                {graphHighlights}
                                {graphSvg}
                              </td>
                            ) : null;
                          case "refs":
                            return (
                              <td key="refs" data-column="refs" className="commit-refs-column">
                                {linked ? (
                                  <div className="commit-refs">
                                    <span
                                      className="worktree-wip-label"
                                      style={
                                        {
                                          "--lane": paint(layout.rows[index].color),
                                        } as CSSProperties
                                      }
                                      title={linked.path}
                                    >
                                      <Icon name="folder-git-2" size={12} />
                                      {folderName(linked.path)}
                                    </span>
                                  </div>
                                ) : isWip ? (
                                  <div className="commit-refs">
                                    <span className="wip-ref-chip">WIP</span>
                                  </div>
                                ) : (
                                  <RefList
                                    onFit={fitRefsColumn}
                                    refs={refsByTarget.get(node.id) ?? []}
                                    widths={refWidths(node.id)}
                                    available={refsWidth}
                                    renderBadge={(reference) => (
                                      <RefBadge
                                        key={`${reference.kind}:${reference.name}`}
                                        reference={reference}
                                        onCheckout={
                                          onCheckoutRef &&
                                          (reference.kind === "local" ||
                                            (reference.kind === "remote" &&
                                              !reference.name.endsWith("/HEAD")))
                                            ? () => onCheckoutRef(reference)
                                            : undefined
                                        }
                                        disabled={branchDisabled}
                                        drag={refDragHandlers(reference)}
                                        onMenu={
                                          onTagMenu && reference.kind === "tag"
                                            ? (x, y) => onTagMenu(reference.name, x, y)
                                            : reference.kind === "local" ||
                                                reference.kind === "remote"
                                              ? (x, y) => void showRefMenu(reference, node.id, x, y)
                                              : undefined
                                        }
                                        lane={paint(layout.rows[index].color)}
                                        sync={
                                          reference.kind === "local"
                                            ? syncs.get(reference.name)
                                            : undefined
                                        }
                                      />
                                    )}
                                  />
                                )}
                              </td>
                            );
                          case "commit":
                            return (
                              <td key="commit" data-column="commit">
                                {linked ? (
                                  <button
                                    className="commit-subject commit-select wip-select worktree-wip-select"
                                    disabled={!onOpenWorktree}
                                    title={t("graph.worktreeWipHint", { path: linked.path })}
                                    onClick={() => onOpenWorktree?.(linked.path)}
                                  >
                                    <span>
                                      {t("graph.worktreeWip", {
                                        branch: linked.branch ?? linked.head.slice(0, 7),
                                      })}
                                    </span>
                                    <span className="wip-badge">
                                      {linked.changes} {t("graph.changesLower")}
                                    </span>
                                  </button>
                                ) : isWip ? (
                                  <button
                                    className="commit-subject commit-select wip-select"
                                    onClick={onWorktree}
                                    aria-pressed={wipSelected}
                                  >
                                    <span className="wip-title">
                                      {t("common.workingDirectory")}
                                    </span>
                                    <span className="wip-counters">
                                      {wip!.conflicts > 0 && (
                                        <span className="wip-stat wip-stat-conflicts">
                                          {t("graph.wipConflicts", { count: wip!.conflicts })}
                                        </span>
                                      )}
                                      {wip!.staged > 0 && (
                                        <span className="wip-stat wip-stat-staged">
                                          {t("graph.wipStaged", { count: wip!.staged })}
                                        </span>
                                      )}
                                      {wip!.unstaged + wip!.untracked > 0 && (
                                        <span className="wip-stat wip-stat-unstaged">
                                          {t("graph.wipUnstaged", {
                                            count: wip!.unstaged + wip!.untracked,
                                          })}
                                        </span>
                                      )}
                                      {wip!.conflicts === 0 &&
                                        wip!.staged === 0 &&
                                        wip!.unstaged + wip!.untracked === 0 && (
                                          <span className="wip-badge">
                                            {wip!.files} {t("graph.changesLower")}
                                          </span>
                                        )}
                                    </span>
                                    {((wip!.added ?? 0) > 0 || (wip!.removed ?? 0) > 0) && (
                                      <span
                                        className="wip-diffstat"
                                        title={t("graph.wipDiffStat", {
                                          added: wip!.added ?? 0,
                                          removed: wip!.removed ?? 0,
                                        })}
                                      >
                                        <b>+{wip!.added ?? 0}</b>
                                        <i>−{wip!.removed ?? 0}</i>
                                      </span>
                                    )}
                                  </button>
                                ) : (
                                  <button
                                    className="commit-subject commit-select"
                                    onClick={(event) =>
                                      stashIds.has(node.id)
                                        ? onSelect(node.id)
                                        : selectCommit(node.id, event)
                                    }
                                    aria-haspopup={
                                      (onCreateBranch ||
                                        onCherryPick ||
                                        onRevert ||
                                        onRebase ||
                                        onExplain) &&
                                      !stashIds.has(node.id)
                                        ? "menu"
                                        : undefined
                                    }
                                    onKeyDown={(event) => {
                                      if (
                                        stashIds.has(node.id) ||
                                        (!onCreateBranch &&
                                          !onCherryPick &&
                                          !onRevert &&
                                          !onRebase &&
                                          !onExplain) ||
                                        !(
                                          event.key === "ContextMenu" ||
                                          (event.shiftKey && event.key === "F10")
                                        )
                                      ) {
                                        return;
                                      }
                                      event.preventDefault();
                                      event.stopPropagation();
                                      const bounds = event.currentTarget.getBoundingClientRect();
                                      void showCommitMenu(node.id, bounds.left, bounds.bottom);
                                    }}
                                    aria-pressed={pickedSet.has(node.id)}
                                    title={commit!.subject}
                                  >
                                    {periodLabel && !periodInDate && (
                                      <span className="period-label">{periodLabel}</span>
                                    )}
                                    <span
                                      className={`commit-message${autoMerge.test(commit!.subject) ? " auto-merge" : ""}`}
                                    >
                                      {commit!.subject || t("commit.noMessage")}
                                    </span>
                                    {node.parents.length > 1 && (
                                      <span className="merge-label">Merge</span>
                                    )}
                                  </button>
                                )}
                              </td>
                            );
                          case "author":
                            return (
                              <td
                                key="author"
                                data-column="author"
                                className="commit-author-column"
                              >
                                {fit.compactAuthor && commit ? (
                                  <svg
                                    className="commit-author-avatar"
                                    width="24"
                                    height="24"
                                    viewBox="-12 -12 24 24"
                                    role="img"
                                    aria-label={commit.author}
                                  >
                                    <title>{commit.author}</title>
                                    <GraphAvatar
                                      author={commit.author}
                                      url={
                                        authorAvatars[
                                          commit.authorEmail?.trim().toLowerCase() ?? ""
                                        ]
                                      }
                                    />
                                  </svg>
                                ) : (
                                  <div className="commit-author" title={commit?.author}>
                                    {commit?.author ?? "—"}
                                  </div>
                                )}
                              </td>
                            );
                          case "sha":
                            return (
                              <td key="sha" data-column="sha" className="commit-sha-column">
                                {commit ? (
                                  <CopyButton value={commit.id} label={t("commit.copySha")}>
                                    <code className="commit-sha">{commit.id.slice(0, 7)}</code>
                                  </CopyButton>
                                ) : (
                                  "—"
                                )}
                              </td>
                            );
                          case "date":
                            return (
                              <td key="date" data-column="date" className="commit-date-column">
                                {periodLabel && <span className="period-label">{periodLabel}</span>}
                                <div
                                  className="commit-date"
                                  title={
                                    commit
                                      ? fullDateFormat.format(new Date(commit.timestamp * 1000))
                                      : undefined
                                  }
                                >
                                  {commit
                                    ? formatRelativeTime(
                                        commit.timestamp * 1000,
                                        locale,
                                        Date.now(),
                                        fit.compactDate ? "narrow" : "long",
                                      )
                                    : t("time.now")}
                                </div>
                              </td>
                            );
                        }
                      })}
                      {tools && <td className="graph-row-cap" aria-hidden="true" />}
                    </tr>
                  );
                })}
                {end < nodes.length && (
                  <tr className="graph-spacer" aria-hidden="true">
                    <td
                      colSpan={shown.length}
                      style={{ height: (nodes.length - end) * rowHeight }}
                    />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="history-empty">
          {t(history.refs.length ? "graph.emptyFiltered" : "graph.emptyRepository")}
        </div>
      )}
    </>
  );
});

// Tag and stash visibility join the column menu, so the gear and a right-click on the headings offer the same choices.
export function graphViewMenuItems(
  visibility: GraphVisibility,
  onChange: (value: GraphVisibility) => void,
  t: (key: string) => string,
  onSettings?: () => void,
): NonNullable<MenuOptions["items"]> {
  return [
    { item: "Separator" as const },
    {
      id: "show-tags",
      text: t("graph.showAllTags"),
      checked: visibility.tags,
      action: () => onChange({ ...visibility, tags: !visibility.tags }),
    },
    {
      id: "show-stashes",
      text: t("graph.showAllStashes"),
      checked: visibility.stashes,
      action: () => onChange({ ...visibility, stashes: !visibility.stashes }),
    },
    ...(onSettings
      ? [
          { item: "Separator" as const },
          { id: "graph-settings", text: t("graph.openGraphSettings"), action: onSettings },
        ]
      : []),
  ];
}

// Lists what is hidden from the graph so it can be shown again without hunting for it in the sidebar.
type HiddenRefsProps = {
  visibility: GraphVisibility;
  refs: readonly GitRef[];
  onChange: (value: GraphVisibility) => void;
};

export function HiddenRefs({ visibility, refs, onChange }: HiddenRefsProps) {
  const { t } = useI18n();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (menu.current && !menu.current.contains(event.target as Node)) {
        menu.current.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const hidden = visibility.hiddenBranches ?? [];
  const branches = refs.filter(
    (reference) =>
      (reference.kind === "local" || reference.kind === "remote") &&
      hidden.includes(`${reference.kind}:${reference.name}`),
  );
  const count = branches.length + (visibility.tags ? 0 : 1) + (visibility.stashes ? 0 : 1);
  if (!count) return null;
  const show = (kind: "local" | "remote", name: string) => {
    const keys = branchVisibilityKeys(kind, [name], refs);
    onChange({ ...visibility, hiddenBranches: hidden.filter((key) => !keys.includes(key)) });
  };
  const label = t("graph.hiddenRefsCount", { count });
  return (
    <details
      ref={menu}
      className="graph-options hidden-refs"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          menu.current!.open = false;
          menu.current?.querySelector<HTMLElement>("summary")?.focus();
        }
      }}
    >
      <summary aria-label={label} title={label}>
        <Icon name="eye-off" size={14} />
        <span>{count}</span>
      </summary>
      <fieldset aria-label={t("graph.hiddenRefs")}>
        <legend>{t("graph.hiddenRefs")}</legend>
        <ul>
          {!visibility.tags && (
            <li>
              <Icon name="tag" size={14} />
              <span>{t("graph.hiddenTags")}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={t("graph.showAllTags")}
                title={t("graph.showAllTags")}
                onClick={() => onChange({ ...visibility, tags: true })}
              >
                <Icon name="eye" size={14} />
              </button>
            </li>
          )}
          {!visibility.stashes && (
            <li>
              <Icon name="archive" size={14} />
              <span>{t("graph.hiddenStashes")}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={t("graph.showAllStashes")}
                title={t("graph.showAllStashes")}
                onClick={() => onChange({ ...visibility, stashes: true })}
              >
                <Icon name="eye" size={14} />
              </button>
            </li>
          )}
          {branches.map((reference) => (
            <li key={`${reference.kind}:${reference.name}`}>
              <Icon name={reference.kind === "local" ? "git-branch" : "cloud"} size={14} />
              <span title={reference.name}>{reference.name}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={t("sidebar.showBranch", { name: reference.name })}
                title={t("sidebar.showBranch", { name: reference.name })}
                onClick={() => show(reference.kind as "local" | "remote", reference.name)}
              >
                <Icon name="eye" size={14} />
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="hidden-refs-show-all"
          onClick={() => {
            onChange({ ...visibility, tags: true, stashes: true, hiddenBranches: [] });
            menu.current!.open = false;
          }}
        >
          {t("graph.showAllHidden")}
        </button>
      </fieldset>
    </details>
  );
}

type HistoryGraphProps = {
  branchMenuItems?: (kind: "local" | "remote", name: string) => MenuOptions["items"];
  worktrees?: Worktree[];
  onOpenWorktree?: (path: string) => void;
  onCreateWorktree?: (source: WorktreeSource) => void;
  filterRequest?: { query: string; advanced: boolean; id: number } | null;
  onStashAction?: (id: string, action: StashAction) => void;
  stashDisabled?: boolean;
  onCheckoutRef?: (reference: GitRef) => void;
  onMerge?: (reference: GitRef, x: number, y: number) => void;
  mergeItems?: (reference: GitRef) => NonNullable<MenuOptions["items"]>;
  mergeDisabled?: boolean;
  compact?: boolean;
  onCheckoutCommit?: (id: string) => void;
  onTag?: (id: string) => void;
  onTagMenu?: (name: string, x: number, y: number) => void;
  onReset?: (id: string, mode: ResetMode) => void;
  active?: boolean;
  visibility: GraphVisibility;
  onVisibilityChange: (value: GraphVisibility) => void;
  repositoryPath: string;
  refreshRevision: number;
  onRefresh: () => void;
  onHistory: (history: History) => void;
  onOpenSearch?: () => void;
  onSettings?: () => void;
  selected: string | null;
  worktreeSelected?: boolean;
  onSelect: (id: string) => void;
  onWorktree: () => void;
  onCreateBranch: (id: string) => void;
  onBisect?: (ids: string[]) => void;
  onCherryPick: (commits: Commit[]) => void;
  onRevert: (commit: Commit) => void;
  onRebase: (onto: string, interactive: boolean) => void;
  onReword?: (id: string) => void;
  onSquash?: (ids: string[]) => void;
  onDrop?: (ids: string[], onto: string) => void;
  onExplain?: (ids: string[]) => void;
  commitOperationDisabled: boolean;
  branchDisabled: boolean;
  tagDisabled?: boolean;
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
  const [authorAvatars, setAuthorAvatars] = useState<Record<string, string>>({});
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

  const emails = useMemo(() => {
    const stashes = new Set(
      history?.refs.filter((ref) => ref.kind === "stash").map((ref) => ref.target),
    );
    return JSON.stringify(
      [
        ...new Set(
          avatars
            ? history?.commits
                .filter((commit) => !stashes.has(commit.id))
                .map((commit) => commit.authorEmail?.trim().toLowerCase())
                .filter(Boolean)
            : [],
        ),
      ].sort(),
    );
  }, [avatars, history]);
  const githubRepository = history?.githubRepository;
  useEffect(() => {
    setAuthorAvatars({});
    if (!avatars) return;
    let current = true;
    const pending = JSON.parse(emails) as string[];
    void Promise.all(
      pending.map(
        async (email) =>
          [email, await authorAvatar(email, !!githubRepository).catch(() => null)] as const,
      ),
    ).then((entries) => {
      if (current) {
        setAuthorAvatars(
          Object.fromEntries(
            entries.filter((entry): entry is readonly [string, string] => entry[1] !== null),
          ),
        );
      }
    });
    return () => {
      current = false;
    };
  }, [avatars, emails, githubRepository, repositoryPath]);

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
            {history.commits.length} {t("graph.commitsSeparatorLower")}{" "}
            {history.refs.filter((reference) => reference.kind === "local").length}{" "}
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
