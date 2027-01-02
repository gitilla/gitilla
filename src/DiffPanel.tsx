import { useI18n } from "./i18n";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { Menu } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { toWindowPoint } from "./zoom";
import {
  parsePatch,
  splitColumns,
  expandHunks,
  nextHunkIndex,
  hunkAtScroll,
  diffScrollPosition,
  isSelectableDiffLine,
  selectableLineIndices,
  toggleSelectedLine,
  type DiffMode,
  type FileDiff,
  type DiffLine,
  type LineSelection,
  type DiffHunk,
} from "./diff";
import { ignoresShortcuts } from "./keyboard";
import type { FileSelection } from "./worktree";
import type { HighlightedDiff } from "./syntax";
import "./DiffPanel.css";
import SplitReview, { ChangeRuler } from "./SplitReview";
import { reviewBlocks } from "./diffWords";
import {
  buildDiffItems,
  buildOffsets,
  buildRulerBuckets,
  computeVirtualWindow,
  expandGapState,
  EXPAND_GAP_STEP,
  formatByteSize,
  searchDiffItems,
  sliceGapLines,
  summarizeDiffSize,
  type GapExpansionMap,
  type GapPosition,
  type ModelSearchMatch,
} from "./diffVirtual";
import {
  computeDiffHighlighting,
  requestDiffHighlighting,
  SYNC_HIGHLIGHT_LINE_LIMIT,
} from "./diffHighlightClient";
import ConflictResolution from "./ConflictResolution";
import { fileActionErrors, runFileAction, type FileAction } from "./fileActions";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import FilePreview, { type FileContent } from "./FilePreview";
import FileHistoryPanel, { FileBlameView } from "./FileHistoryPanel";
import FileFind, { type ModelSearchAdapter } from "./FileFind";
import { defaultEditorPreferences, type EditorPreferences } from "./editorPreferences";

type HunkAction = "stage" | "unstage" | "discard";
const emptySyntax: HighlightedDiff = { old: new Map(), new: new Map() };
const emptyLineSelection: number[] = [];
const groupLabels = {
  staged: "changes.group.staged",
  unstaged: "changes.group.unstaged",
  conflicts: "changes.group.conflicts",
};

type CodeTextProps = { line: DiffLine; html?: string };

const CodeText = memo(function CodeText({ line, html }: CodeTextProps) {
  const { t } = useI18n();
  return (
    <>
      {html === undefined ? line.text : <span dangerouslySetInnerHTML={{ __html: html }} />}
      {line.noNewline && (
        <span className="diff-newline-note">
          {"  "}
          {t("diff.noNewlineAtEofMarker")}
        </span>
      )}
    </>
  );
});

type DiffNavigationProps = {
  changes?: boolean;
  current: number;
  count: number;
  onNavigate: (direction: -1 | 1) => void;
};

export function DiffNavigation({ current, count, onNavigate, changes }: DiffNavigationProps) {
  const { t } = useI18n();
  return (
    <div className="diff-navigation" role="group" aria-label={t("diff.navigation")}>
      <button
        className="icon-button diff-previous"
        disabled={!count || current === 0}
        aria-label={t("diff.previousDifference")}
        title={t("diff.previousDifferenceShortcut")}
        onClick={() => onNavigate(-1)}
      >
        <Icon name="chevron-down" size={14} />
      </button>
      <button
        className="icon-button"
        disabled={!count || current >= count - 1}
        aria-label={t("diff.nextDifference")}
        title={t("diff.nextDifferenceShortcut")}
        onClick={() => onNavigate(1)}
      >
        <Icon name="chevron-down" size={14} />
      </button>
      <span
        role="status"
        aria-live="polite"
        aria-label={t(changes ? "diff.changePosition" : "hunk.position", {
          current: count ? current + 1 : 0,
          total: count,
        })}
      >
        {count ? current + 1 : 0}/{count}
      </span>
    </div>
  );
}

// Display options that don't change the diff's layout mode, shown as visible toggles so they are found without a menu.
type DiffOptionsProps = {
  ignoreWhitespace: boolean;
  whitespaceDisabled: boolean;
  onIgnoreWhitespaceChange: (value: boolean) => void;
  wordWrap: boolean;
  wordWrapDisabled: boolean;
  onWordWrapChange: (value: boolean) => void;
  splitConnectors: boolean;
  splitConnectorsDisabled: boolean;
  splitConnectorsTitle: string;
  onSplitConnectorsChange: (value: boolean) => void;
};

function DiffOptions({
  ignoreWhitespace,
  whitespaceDisabled,
  onIgnoreWhitespaceChange,
  wordWrap,
  wordWrapDisabled,
  onWordWrapChange,
  splitConnectors,
  splitConnectorsDisabled,
  splitConnectorsTitle,
  onSplitConnectorsChange,
}: DiffOptionsProps) {
  const { t } = useI18n();
  return (
    <div className="diff-options" role="group" aria-label={t("diff.options")}>
      <button
        className="diff-wrap"
        aria-pressed={wordWrap}
        disabled={wordWrapDisabled}
        aria-label={t("diff.wordWrap")}
        title={t("diff.wordWrapDescription")}
        onClick={() => onWordWrapChange(!wordWrap)}
      >
        <Icon name="wrap-text" size={14} />
        <span className="control-label">{t("diff.wordWrapShort")}</span>
      </button>
      <button
        className="diff-whitespace"
        aria-pressed={ignoreWhitespace}
        disabled={whitespaceDisabled}
        aria-label={t("diff.ignoreWhitespace")}
        title={t("diff.ignoreWhitespaceDescription")}
        onClick={() => onIgnoreWhitespaceChange(!ignoreWhitespace)}
      >
        <Icon name="space" size={14} />
        <span className="control-label">{t("diff.ignoreWhitespaceShort")}</span>
      </button>
      <button
        className="diff-connectors"
        aria-pressed={splitConnectors}
        disabled={splitConnectorsDisabled}
        aria-label={t("diff.showConnectors")}
        title={splitConnectorsTitle}
        onClick={() => onSplitConnectorsChange(!splitConnectors)}
      >
        <Icon name="split-connectors" size={14} />
        <span className="control-label">{t("diff.connectorsShort")}</span>
      </button>
    </div>
  );
}

type HunkActionsProps = {
  staged: boolean;
  disabled: boolean;
  disabledReason?: string;
  selectedCount?: number;
  onClearSelection?: () => void;
  onAction: (action: HunkAction) => void;
};

export function HunkActions({
  staged,
  disabled,
  disabledReason,
  selectedCount = 0,
  onClearSelection,
  onAction,
}: HunkActionsProps) {
  const { t } = useI18n();
  const hasSelection = selectedCount > 0;
  return (
    <span className="hunk-actions" role="group" aria-label={t("hunk.actions")}>
      {hasSelection && onClearSelection && (
        <button
          type="button"
          className="clear-line-selection"
          disabled={disabled}
          title={t("hunk.clearLineSelection")}
          onClick={onClearSelection}
        >
          {t("hunk.clearSelection")}
        </button>
      )}
      {!staged && (
        <button
          type="button"
          className="discard-hunk"
          disabled={disabled}
          title={
            disabledReason ??
            (hasSelection
              ? t("hunk.discardLinesDescription", { count: selectedCount })
              : t("hunk.discardDescription"))
          }
          onClick={() => onAction("discard")}
        >
          {hasSelection ? t("hunk.discardLines", { count: selectedCount }) : t("hunk.discard")}
        </button>
      )}
      <button
        type="button"
        className="stage-hunk"
        disabled={disabled}
        title={
          disabledReason ??
          (hasSelection
            ? t(staged ? "hunk.unstageLinesDescription" : "hunk.stageLinesDescription", {
                count: selectedCount,
              })
            : staged
              ? t("hunk.unstageDescription")
              : t("hunk.stageDescription"))
        }
        onClick={() => onAction(staged ? "unstage" : "stage")}
      >
        {hasSelection
          ? t(staged ? "hunk.unstageLines" : "hunk.stageLines", { count: selectedCount })
          : staged
            ? t("hunk.unstage")
            : t("hunk.stage")}
      </button>
    </span>
  );
}

type LineSignProps = {
  line: DiffLine | null;
  selectable: boolean;
  selected: boolean;
  onToggle?: (shiftKey: boolean) => void;
};

function LineSign({ line, selectable, selected, onToggle }: LineSignProps) {
  const { t } = useI18n();
  const sign = line?.kind === "added" ? "+" : line?.kind === "removed" ? "−" : " ";
  if (!selectable || !onToggle) {
    return (
      <span className="diff-sign" aria-hidden="true">
        {sign}
      </span>
    );
  }
  const lineNumber = line?.kind === "removed" ? line.oldLine : line?.newLine;
  const label =
    lineNumber === null || lineNumber === undefined
      ? t("hunk.toggleLineGeneric")
      : t("hunk.toggleLine", { line: lineNumber });
  return (
    <button
      type="button"
      className={`diff-sign diff-line-toggle${selected ? " is-selected" : ""}`}
      aria-pressed={selected}
      aria-label={label}
      title={t("hunk.toggleLineHint")}
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(event.shiftKey);
      }}
    >
      {sign}
    </button>
  );
}

type CodeCellProps = {
  line: DiffLine | null;
  side: "old" | "new";
  html?: string;
  lineNumbers: boolean;
  searchCellId?: string;
  selectable?: boolean;
  selected?: boolean;
  onToggle?: (shiftKey: boolean) => void;
  onContextMenu?: (event: ReactMouseEvent) => void;
};

const CodeCell = memo(function CodeCell({
  line,
  side,
  html,
  lineNumbers,
  searchCellId,
  selectable,
  selected,
  onToggle,
  onContextMenu,
}: CodeCellProps) {
  const active = !!selectable && isSelectableDiffLine(line);
  const selectedClass = selected ? " is-selected" : "";
  return (
    <>
      {lineNumbers && (
        <td
          className={`diff-number${active ? " is-selectable" : ""}${selectedClass}`}
          data-selected={selected ? "true" : undefined}
          onMouseDown={
            active
              ? (event) => {
                  if (event.shiftKey) event.preventDefault();
                }
              : undefined
          }
          onClick={active && onToggle ? (event) => onToggle(event.shiftKey) : undefined}
          onContextMenu={active ? onContextMenu : undefined}
        >
          {side === "old" ? line?.oldLine : line?.newLine}
        </td>
      )}
      <td
        className={`diff-code ${line?.kind ?? "gap"}${selectedClass}`}
        data-selected={selected ? "true" : undefined}
        data-search-cell={searchCellId}
        onContextMenu={active ? onContextMenu : undefined}
      >
        <LineSign line={line} selectable={active} selected={!!selected} onToggle={onToggle} />
        {line && <CodeText line={line} html={html} />}
      </td>
    </>
  );
});

type SplitBlockLineProps = {
  line: DiffLine;
  side: "old" | "new";
  html?: string;
  lineNumbers: boolean;
  searchCellId?: string;
  selectable?: boolean;
  selected?: boolean;
  onToggle?: (shiftKey: boolean) => void;
  onContextMenu?: (event: ReactMouseEvent) => void;
};

const SplitBlockLine = memo(function SplitBlockLine({
  line,
  side,
  html,
  lineNumbers,
  searchCellId,
  selectable,
  selected,
  onToggle,
  onContextMenu,
}: SplitBlockLineProps) {
  const active = !!selectable && isSelectableDiffLine(line);
  const selectedClass = selected ? " is-selected" : "";
  return (
    <div
      className={`diff-split-line${selectedClass}`}
      data-selected={selected ? "true" : undefined}
    >
      {lineNumbers && (
        <div
          className={`diff-number${active ? " is-selectable" : ""}${selectedClass}`}
          data-selected={selected ? "true" : undefined}
          onMouseDown={
            active
              ? (event) => {
                  if (event.shiftKey) event.preventDefault();
                }
              : undefined
          }
          onClick={active && onToggle ? (event) => onToggle(event.shiftKey) : undefined}
          onContextMenu={active ? onContextMenu : undefined}
        >
          {selected && (line.oldLine ?? line.newLine ?? 0) < 1000 && (
            <Icon name="check" size={12} />
          )}
          {side === "old" ? line.oldLine : line.newLine}
        </div>
      )}
      <div
        className={`diff-code ${line.kind}${selectedClass}`}
        data-selected={selected ? "true" : undefined}
        data-search-cell={searchCellId}
        onContextMenu={active ? onContextMenu : undefined}
      >
        <LineSign line={line} selectable={active} selected={!!selected} onToggle={onToggle} />
        <CodeText line={line} html={html} />
      </div>
    </div>
  );
});

type DiffLineRowProps = {
  itemId: string;
  line: DiffLine;
  hunkIndex?: number;
  html?: string;
  lineNumbers: boolean;
  canSelectLines: boolean;
  selected: boolean;
  onToggleLine: (hunkIndex: number, lineIndex: number, range: boolean) => void;
  onLineContextMenu: (event: ReactMouseEvent, hunkIndex: number, lineIndex: number) => void;
};

const DiffLineRow = memo(function DiffLineRow({
  itemId,
  line,
  hunkIndex,
  html,
  lineNumbers,
  canSelectLines,
  selected,
  onToggleLine,
  onLineContextMenu,
}: DiffLineRowProps) {
  const { t } = useI18n();
  const selectable = hunkIndex !== undefined && canSelectLines && isSelectableDiffLine(line);
  const lineIndex = selectable ? line.index : -1;
  const onToggle = selectable
    ? (shiftKey: boolean) => onToggleLine(hunkIndex, lineIndex, shiftKey)
    : undefined;
  const onContextMenu = selectable
    ? (event: ReactMouseEvent) => onLineContextMenu(event, hunkIndex, lineIndex)
    : undefined;
  const onNumberMouseDown = selectable
    ? (event: ReactMouseEvent) => {
        if (event.shiftKey) event.preventDefault();
      }
    : undefined;
  const onNumberClick = selectable
    ? (event: ReactMouseEvent) => onToggleLine(hunkIndex, lineIndex, event.shiftKey)
    : undefined;
  const numberClass = `diff-number${selectable ? " is-selectable" : ""}${selected ? " is-selected" : ""}`;
  return (
    <tr
      data-vkey={itemId}
      className={`${line.kind}${selected ? " is-selected" : ""}`}
      data-selected={selected ? "true" : undefined}
    >
      {lineNumbers && (
        <>
          <td
            className={numberClass}
            onMouseDown={onNumberMouseDown}
            onClick={onNumberClick}
            onContextMenu={onContextMenu}
          >
            {line.oldLine}
          </td>
          <td
            className={numberClass}
            onMouseDown={onNumberMouseDown}
            onClick={onNumberClick}
            onContextMenu={onContextMenu}
          >
            {line.newLine}
          </td>
        </>
      )}
      <td
        className={`diff-code ${line.kind}${selected ? " is-selected" : ""}`}
        data-search-cell={line.kind !== "note" ? itemId : undefined}
        onContextMenu={onContextMenu}
      >
        <LineSign line={line} selectable={selectable} selected={selected} onToggle={onToggle} />
        {line.kind === "note" ? t("diff.noNewlineAtEof") : <CodeText line={line} html={html} />}
      </td>
    </tr>
  );
});

type HunkHeaderRowProps = {
  itemId: string;
  hunkIndex: number;
  header: string;
  following: boolean;
  colSpan: number;
  isCurrent: boolean;
  showActions: boolean;
  staged: boolean;
  ignoreWhitespace: boolean;
  hunkActionsDisabled: boolean;
  selectedCount: number;
  onClearSelection: () => void;
  onHunkAction: (hunkIndex: number, action: HunkAction) => void;
};

const HunkHeaderRow = memo(function HunkHeaderRow({
  itemId,
  hunkIndex,
  header,
  following,
  colSpan,
  isCurrent,
  showActions,
  staged,
  ignoreWhitespace,
  hunkActionsDisabled,
  selectedCount,
  onClearSelection,
  onHunkAction,
}: HunkHeaderRowProps) {
  const { t } = useI18n();
  return (
    <tr
      data-vkey={itemId}
      data-hunk-index={hunkIndex}
      className={`diff-hunk${following ? " is-following" : ""}${selectedCount ? " has-selection" : ""}`}
      tabIndex={-1}
      aria-current={isCurrent ? "true" : undefined}
    >
      <td colSpan={colSpan}>
        <span className="hunk-header-content">
          <span>{header}</span>
          {showActions && (
            <HunkActions
              staged={staged}
              disabledReason={ignoreWhitespace ? t("hunk.ignoreWhitespaceActiveHint") : undefined}
              disabled={hunkActionsDisabled}
              selectedCount={selectedCount}
              onClearSelection={onClearSelection}
              onAction={(action) => onHunkAction(hunkIndex, action)}
            />
          )}
        </span>
      </td>
    </tr>
  );
});

type GapRowProps = {
  itemId: string;
  gapId: string;
  position: GapPosition;
  hiddenCount: number;
  colSpan: number;
  onExpand: (gapId: string, direction: "up" | "down" | "all") => void;
};

const GapRow = memo(function GapRow({
  itemId,
  gapId,
  position,
  hiddenCount,
  colSpan,
  onExpand,
}: GapRowProps) {
  const { t } = useI18n();
  const step = Math.min(EXPAND_GAP_STEP, hiddenCount);
  return (
    <tr data-vkey={itemId} className="diff-gap-row">
      <td colSpan={colSpan}>
        <div className="diff-gap-bar">
          {position !== "top" && (
            <button type="button" className="diff-gap-btn" onClick={() => onExpand(gapId, "down")}>
              ↓ +{step}
            </button>
          )}
          <button
            type="button"
            className="diff-gap-btn diff-gap-all"
            onClick={() => onExpand(gapId, "all")}
          >
            {t("diff.expandUnchangedLines", { count: hiddenCount })}
          </button>
          {position !== "bottom" && (
            <button type="button" className="diff-gap-btn" onClick={() => onExpand(gapId, "up")}>
              ↑ +{step}
            </button>
          )}
        </div>
      </td>
    </tr>
  );
});

type SplitContextRowProps = {
  itemId: string;
  line: DiffLine;
  oldHtml?: string;
  newHtml?: string;
  lineNumbers: boolean;
};

const SplitContextRow = memo(function SplitContextRow({
  itemId,
  line,
  oldHtml,
  newHtml,
  lineNumbers,
}: SplitContextRowProps) {
  return (
    <tr data-vkey={itemId}>
      <CodeCell
        line={line}
        side="old"
        html={oldHtml}
        lineNumbers={lineNumbers}
        searchCellId={`${itemId}:old`}
      />
      <CodeCell
        line={line}
        side="new"
        html={newHtml}
        lineNumbers={lineNumbers}
        searchCellId={`${itemId}:new`}
      />
    </tr>
  );
});

type SplitChangeRowProps = {
  itemId: string;
  hunkIndex: number;
  changeIndex: number;
  isFirstChunk: boolean;
  left: DiffLine[];
  right: DiffLine[];
  isCurrent: boolean;
  syntax: HighlightedDiff;
  lineNumbers: boolean;
  canSelectLines: boolean;
  selectedLines: number[];
  onToggleLine: (hunkIndex: number, lineIndex: number, range: boolean) => void;
  onLineContextMenu: (event: ReactMouseEvent, hunkIndex: number, lineIndex: number) => void;
};

const SplitChangeRow = memo(function SplitChangeRow({
  itemId,
  hunkIndex,
  changeIndex,
  isFirstChunk,
  left,
  right,
  isCurrent,
  syntax,
  lineNumbers,
  canSelectLines,
  selectedLines,
  onToggleLine,
  onLineContextMenu,
}: SplitChangeRowProps) {
  const sideSpan = lineNumbers ? 2 : 1;
  const renderSide = (lines: DiffLine[], side: "old" | "new") =>
    lines.map((line, idx) => {
      const lineIndex = isSelectableDiffLine(line) ? line.index : null;
      const lineNum = side === "old" ? line.oldLine : line.newLine;
      const html = lineNum === null ? undefined : syntax[side].get(lineNum);
      return (
        <SplitBlockLine
          key={`${side}-${line.index ?? idx}`}
          line={line}
          side={side}
          html={html}
          lineNumbers={lineNumbers}
          searchCellId={`${itemId}:${side}:${idx}`}
          selectable={canSelectLines}
          selected={lineIndex !== null && selectedLines.includes(lineIndex)}
          onToggle={
            lineIndex !== null
              ? (shiftKey) => onToggleLine(hunkIndex, lineIndex, shiftKey)
              : undefined
          }
          onContextMenu={
            lineIndex !== null
              ? (event) => onLineContextMenu(event, hunkIndex, lineIndex)
              : undefined
          }
        />
      );
    });
  return (
    <tr
      data-vkey={itemId}
      className="diff-split-change-row"
      data-target={isFirstChunk ? changeIndex : undefined}
      data-change={changeIndex}
      tabIndex={isFirstChunk ? -1 : undefined}
      aria-current={isFirstChunk && isCurrent ? "true" : undefined}
    >
      <td colSpan={sideSpan} className="diff-split-pane diff-split-pane-left">
        {renderSide(left, "old")}
      </td>
      <td colSpan={sideSpan} className="diff-split-pane diff-split-pane-right">
        {renderSide(right, "new")}
      </td>
    </tr>
  );
});

type DiffPanelProps = {
  onConflictResolved?: (path: string) => void;
  ignoreWhitespace?: boolean;
  onIgnoreWhitespaceChange: (value: boolean) => void;
  onHistoryRequestHandled?: () => void;
  historyRequest?: { path: string; view: "history" | "blame" };
  onSelectCommit?: (id: string) => void;
  historyEnabled?: boolean;
  initialView?: "diff" | "history" | "blame";
  head?: string | null;
  /** A file opened at a revision from the palette is not part of that commit's changes, so it has no diff. */
  diffEnabled?: boolean;
  /** A revision inside the History tab: the outer panel already has the file header, maximize and close. */
  embedded?: boolean;
  active?: boolean;
  operation: { current: boolean };
  externalBusy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => void;
  repositoryPath: string;
  selection: FileSelection | null;
  commitId?: string;
  refreshRevision: number;
  mode: DiffMode;
  onModeChange: (mode: DiffMode) => void;
  onClose: () => void;
  maximized: boolean;
  onToggleMaximize: () => void;
  editorPreferences?: EditorPreferences;
  onWordWrapChange?: (wordWrap: boolean) => void;
  onSplitConnectorsChange?: (enabled: boolean) => void;
};

export default function DiffPanel({
  active = true,
  repositoryPath,
  selection,
  commitId,
  refreshRevision,
  mode,
  onModeChange,
  onClose,
  maximized,
  onToggleMaximize,
  operation,
  externalBusy,
  onBusyChange,
  onRefresh,
  historyRequest,
  onHistoryRequestHandled,
  onSelectCommit,
  historyEnabled = true,
  initialView = "diff",
  head,
  embedded = false,
  ignoreWhitespace = false,
  onIgnoreWhitespaceChange,
  editorPreferences = defaultEditorPreferences,
  onWordWrapChange,
  onSplitConnectorsChange,
  onConflictResolved,
  diffEnabled = true,
}: DiffPanelProps) {
  const { t, message } = useI18n();
  const diffId = useId();
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const sideLabels = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [discard, setDiscard] = useState<{
    index: number;
    patch: string;
    lines?: number[];
    deletesNewFile: boolean;
  } | null>(null);
  const [lineSelection, setLineSelection] = useState<LineSelection | null>(null);
  const [view, setView] = useState<"diff" | "code" | "preview" | "history" | "blame">(initialView);
  const [fileSnapshot, setFileSnapshot] = useState<{ identity: string; file: FileContent } | null>(
    null,
  );
  const [allowLarge, setAllowLarge] = useState(false);
  const [forceFullFeatures, setForceFullFeatures] = useState(false);
  const [gapExpansions, setGapExpansions] = useState<GapExpansionMap>({});
  const discardDialog = useRef<HTMLDialogElement>(null);
  const discardTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (discard && active) {
      discardDialog.current?.showModal();
    } else {
      discardDialog.current?.close();
    }
  }, [discard, active]);
  function closeDiscard() {
    setDiscard(null);
    requestAnimationFrame(() => {
      if (discardTrigger.current?.isConnected) discardTrigger.current.focus();
    });
  }
  async function actHunk(
    action: HunkAction,
    index: number,
    patch: string,
    selectedLines?: number[],
  ) {
    if (
      !selection ||
      commitId ||
      ignoreWhitespace ||
      operation.current ||
      externalBusy ||
      pending
    ) {
      return;
    }
    operation.current = true;
    onBusyChange(true);
    setPending(true);
    setActionError("");
    setNotice("");
    try {
      await invoke("repository_hunk", {
        path: repositoryPath,
        filePath: selection.path,
        group: selection.group,
        index,
        expectedPatch: patch,
        action,
        ...(selectedLines?.length ? { selectedLines } : {}),
      });
      if (currentIdentity.current !== identity) return;
      closeDiscard();
      setLineSelection(null);
      setNotice(
        selectedLines?.length
          ? action === "discard"
            ? t("hunk.linesDiscarded", { count: selectedLines.length })
            : action === "stage"
              ? t("hunk.linesStaged", { count: selectedLines.length })
              : t("hunk.linesUnstaged", { count: selectedLines.length })
          : action === "discard"
            ? t("hunk.discarded")
            : action === "stage"
              ? t("hunk.staged")
              : t("hunk.unstaged"),
      );
    } catch (cause) {
      if (currentIdentity.current === identity) setActionError(String(cause));
    } finally {
      operation.current = false;
      onBusyChange(false);
      setPending(false);
      onRefresh();
    }
  }
  const [activeHunk, setActiveHunk] = useState(0);
  const identity = JSON.stringify([repositoryPath, commitId, selection?.group, selection?.path]);
  const viewportIdentity = JSON.stringify([
    repositoryPath,
    commitId,
    selection?.path,
    ignoreWhitespace,
  ]);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const [snapshot, setSnapshot] = useState<{
    identity: string;
    ignoreWhitespace: boolean;
    diff: FileDiff;
  } | null>(null);
  const fileDiff = snapshot?.identity === identity ? snapshot.diff : null;
  const diff = snapshot?.ignoreWhitespace === ignoreWhitespace ? fileDiff : null;
  const fileIdentity = JSON.stringify([identity, refreshRevision]);
  const fileContent = fileSnapshot?.identity === fileIdentity ? fileSnapshot.file : null;
  // History and blame read commits only: a local rename uses the path Git knows, and a local file is blamed at HEAD.
  const historyPath =
    !commitId && fileDiff?.status === "renamed"
      ? (fileDiff.originalPath ?? selection?.path ?? "")
      : (selection?.path ?? "");
  const blameRevision = commitId ?? head ?? null;
  const viewport = useRef({ identity: viewportIdentity, mode, top: 0, left: 0 });
  useEffect(() => {
    setNotice("");
    setActionError("");
    setDiscard(null);
    setLineSelection(null);
    setAllowLarge(false);
    setForceFullFeatures(false);
    setGapExpansions({});
  }, [identity]);
  useEffect(() => {
    setLineSelection(null);
    setGapExpansions({});
  }, [diff?.patch, ignoreWhitespace]);
  useEffect(() => {
    setView(diffEnabled ? initialView : initialView === "diff" ? "code" : initialView);
  }, [identity, initialView, diffEnabled]);
  useEffect(() => {
    if (historyRequest && historyRequest.path === selection?.path) {
      setView(historyRequest.view);
      onHistoryRequestHandled?.();
    }
  }, [historyRequest]);
  // A file opened at a revision has no diff to show: fall back to its contents.
  useEffect(() => {
    if (!diffEnabled && view === "diff") setView("code");
  }, [diffEnabled, view]);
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
    if (!selection) {
      setSnapshot(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    invoke<FileDiff>(
      commitId ? "repository_commit_diff" : "repository_diff",
      commitId
        ? { path: repositoryPath, filePath: selection.path, commitId, ignoreWhitespace, allowLarge }
        : {
            path: repositoryPath,
            filePath: selection.path,
            group: selection.group,
            ignoreWhitespace,
            allowLarge,
          },
    )
      .then((result) => {
        if (active) setSnapshot({ identity, ignoreWhitespace, diff: result });
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [
    repositoryPath,
    selection?.path,
    selection?.group,
    commitId,
    refreshRevision,
    ignoreWhitespace,
    allowLarge,
  ]);
  useEffect(() => {
    if (!selection || !["code", "preview"].includes(view)) {
      setFileSnapshot(null);
      return;
    }
    let active = true;
    setError("");
    setBusy(true);
    invoke<FileContent>("repository_file_content", {
      path: repositoryPath,
      filePath: selection.path,
      group: selection.group,
      commitId: commitId ?? null,
    })
      .then((file) => {
        if (active) setFileSnapshot({ identity: fileIdentity, file });
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision, view]);
  // The unified view reads the new side of the file to show the unchanged lines between hunks.
  const [unifiedSnapshot, setUnifiedSnapshot] = useState<{
    identity: string;
    content: string | null;
  } | null>(null);
  useEffect(() => {
    if (!selection || view !== "diff" || mode !== "inline") {
      setUnifiedSnapshot(null);
      return;
    }
    let active = true;
    invoke<FileContent>("repository_file_content", {
      path: repositoryPath,
      filePath: selection.path,
      group: selection.group,
      commitId: commitId ?? null,
    })
      .then((file) => {
        if (active) setUnifiedSnapshot({ identity, content: file.content });
      })
      .catch(() => {
        if (active) setUnifiedSnapshot({ identity, content: null });
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision, view, mode]);
  const hunks = useMemo(() => parsePatch(diff?.patch ?? ""), [diff]);
  const sizeSummary = useMemo(
    () => summarizeDiffSize(hunks, diff?.patchBytes ?? diff?.patch.length ?? 0),
    [hunks, diff?.patchBytes, diff?.patch.length],
  );
  const largeDiffMode = sizeSummary.isLarge && !forceFullFeatures;
  // A binary image has no text diff: the Diff tab shows the file's image instead (the new side; a deleted file has none).
  const imageDiff = view === "diff" && !!diff?.binary && diff.image && diff.status !== "deleted";
  const [imageSnapshot, setImageSnapshot] = useState<{
    identity: string;
    dataUrl: string | null;
  } | null>(null);
  useEffect(() => {
    if (!selection || !imageDiff) {
      setImageSnapshot(null);
      return;
    }
    let active = true;
    invoke<FileContent>("repository_file_content", {
      path: repositoryPath,
      filePath: selection.path,
      group: selection.group,
      commitId: commitId ?? null,
    })
      .then((file) => {
        if (active) {
          setImageSnapshot({ identity: fileIdentity, dataUrl: file.image ? file.dataUrl : null });
        }
      })
      .catch(() => {
        if (active) setImageSnapshot({ identity: fileIdentity, dataUrl: null });
      });
    return () => {
      active = false;
    };
  }, [repositoryPath, selection?.path, selection?.group, commitId, refreshRevision, imageDiff]);
  const diffImage =
    imageDiff && imageSnapshot?.identity === fileIdentity ? imageSnapshot.dataUrl : null;
  const unifiedContent =
    mode === "inline" && unifiedSnapshot?.identity === identity ? unifiedSnapshot.content : null;
  const shownHunks = useMemo(
    () =>
      (unifiedContent === null ? null : expandHunks(hunks, unifiedContent)) ??
      hunks.map((hunk) => ({ ...hunk, before: [], after: [] })),
    [hunks, unifiedContent],
  );
  const split = view === "diff" && mode === "split";
  const connected = split && editorPreferences.splitConnectors && !largeDiffMode;
  const enableWordDiff = split && !largeDiffMode;
  const groups = useMemo(() => (split ? reviewBlocks(shownHunks) : []), [split, shownHunks]);
  const changes = useMemo(() => groups.flat().filter((block) => block.kind === "change"), [groups]);

  // Only highlight revealed lines (never hidden collapsed gaps) so unified mode on huge files stays instant.
  const highlightHunks = useMemo<DiffHunk[]>(() => {
    if (view !== "diff" || !shownHunks.length) return [];
    if (mode !== "inline") return shownHunks;
    return shownHunks.map((hunk, index) => {
      const beforeSlice = sliceGapLines(hunk.before, gapExpansions[`before-${index}`]);
      const afterSlice = sliceGapLines(hunk.after, gapExpansions[`after-${index}`]);
      return {
        header: hunk.header,
        lines: [
          ...beforeSlice.topLines,
          ...beforeSlice.bottomLines,
          ...hunk.lines,
          ...afterSlice.topLines,
          ...afterSlice.bottomLines,
        ],
      };
    });
  }, [view, mode, shownHunks, gapExpansions]);

  const highlightLineCount = useMemo(
    () => highlightHunks.reduce((total, hunk) => total + hunk.lines.length, 0),
    [highlightHunks],
  );
  const wantsHighlighting =
    view === "diff" &&
    highlightHunks.length > 0 &&
    (editorPreferences.syntaxHighlighting || enableWordDiff);
  const syncHighlighting = wantsHighlighting && highlightLineCount <= SYNC_HIGHLIGHT_LINE_LIMIT;
  const syncSyntax = useMemo(
    () =>
      syncHighlighting
        ? computeDiffHighlighting({
            hunks: highlightHunks,
            path: selection?.path ?? "",
            originalPath: diff?.originalPath,
            enableSyntax: editorPreferences.syntaxHighlighting,
            enableWordDiff,
            groups,
          })
        : emptySyntax,
    [
      syncHighlighting,
      highlightHunks,
      selection?.path,
      diff?.originalPath,
      editorPreferences.syntaxHighlighting,
      enableWordDiff,
      groups,
    ],
  );
  const [asyncSyntax, setAsyncSyntax] = useState<HighlightedDiff>(emptySyntax);
  useEffect(() => {
    if (!wantsHighlighting || syncHighlighting) {
      setAsyncSyntax(emptySyntax);
      return;
    }
    const controller = new AbortController();
    setAsyncSyntax(emptySyntax);
    void requestDiffHighlighting(
      {
        hunks: highlightHunks,
        path: selection?.path ?? "",
        originalPath: diff?.originalPath,
        enableSyntax: editorPreferences.syntaxHighlighting,
        enableWordDiff,
        groups,
      },
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setAsyncSyntax(result);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [
    wantsHighlighting,
    syncHighlighting,
    highlightHunks,
    selection?.path,
    diff?.originalPath,
    editorPreferences.syntaxHighlighting,
    enableWordDiff,
    groups,
  ]);
  const syntax = syncHighlighting ? syncSyntax : asyncSyntax;

  const lineHeight = Math.max(20, Math.round((editorPreferences.fontSize * 5) / 3));
  const layout = useMemo(
    () => buildDiffItems({ shownHunks, groups, mode, connected, gapExpansions, lineHeight }),
    [shownHunks, groups, mode, connected, gapExpansions, lineHeight],
  );

  // Measure cache for variable-height rows (wrapped lines, split blocks, connected hunks).
  const measuredHeights = useRef<Map<string, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);
  useLayoutEffect(() => {
    measuredHeights.current.clear();
    setMeasureVersion((v) => v + 1);
  }, [
    identity,
    diff?.patch,
    mode,
    connected,
    editorPreferences.wordWrap,
    editorPreferences.fontSize,
    editorPreferences.lineNumbers,
  ]);

  const offsets = useMemo(
    () => buildOffsets(layout.items, measuredHeights.current),
    [layout.items, measureVersion],
  );
  const [scrollState, setScrollState] = useState({ top: 0, height: 0 });
  const scrollFrame = useRef(0);
  useEffect(
    () => () => {
      if (scrollFrame.current) cancelAnimationFrame(scrollFrame.current);
    },
    [],
  );
  useEffect(() => {
    const element = scroll.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const syncHeight = () => {
      const nextHeight = element.clientHeight;
      setScrollState((prev) =>
        prev.height === nextHeight ? prev : { ...prev, height: nextHeight },
      );
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(element);
    return () => observer.disconnect();
  }, [view]);

  const windowRange = useMemo(
    () => computeVirtualWindow(offsets, scrollState.top, scrollState.height),
    [offsets, scrollState.top, scrollState.height],
  );

  // Measure only currently mounted variable-height rows (~60-90 rows max).
  const needsMeasurement = editorPreferences.wordWrap || mode === "split";
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element || !needsMeasurement || view !== "diff") return;
    let changed = false;
    const rows = element.querySelectorAll<HTMLElement>("tr[data-vkey]");
    for (const row of rows) {
      const key = row.dataset.vkey;
      if (!key) continue;
      const height = row.offsetHeight;
      if (height <= 0) continue;
      const prev = measuredHeights.current.get(key);
      if (prev === undefined || Math.abs(prev - height) > 1) {
        measuredHeights.current.set(key, height);
        changed = true;
      }
    }
    if (changed) setMeasureVersion((v) => v + 1);
  }, [needsMeasurement, view, windowRange.start, windowRange.end, layout.items, syntax]);

  const rulerBuckets = useMemo(
    () => (split ? buildRulerBuckets(changes, layout.changeItemIndices, offsets) : []),
    [split, changes, layout.changeItemIndices, offsets],
  );

  const [change, setChange] = useState(0);
  const current = Math.min(change, Math.max(0, changes.length - 1));
  useLayoutEffect(() => {
    setChange(0);
  }, [viewportIdentity]);
  const additions = sizeSummary.additions;
  const removals = sizeSummary.removals;
  const blocked = busy || !!error || !!diff?.binary || !!diff?.truncated;
  const hunkActionsDisabled =
    ignoreWhitespace ||
    blocked ||
    pending ||
    externalBusy ||
    ["renamed", "copied", "typechanged"].includes(diff?.status ?? "");
  const canSelectLines = !commitId && selection?.group !== "conflicts" && !hunkActionsDisabled;
  const requestDiscard = useCallback(
    (index: number, patch: string, lines?: number[]) => {
      discardTrigger.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setActionError("");
      const totalChanged = hunks[index] ? selectableLineIndices(hunks[index]).length : 0;
      const deletesNewFile =
        diff?.status === "untracked" &&
        hunks.length === 1 &&
        (!lines?.length || lines.length === totalChanged);
      setDiscard({ index, patch, lines, deletesNewFile });
    },
    [hunks, diff?.status],
  );
  const toggleLine = useCallback(
    (hunkIndex: number, lineIndex: number, range: boolean) => {
      if (!canSelectLines || !hunks[hunkIndex]) return;
      setLineSelection((currentSel) =>
        toggleSelectedLine(currentSel, hunkIndex, lineIndex, hunks[hunkIndex].lines, range),
      );
    },
    [canSelectLines, hunks],
  );

  // Both split halves get the width of the widest line on either side, so they stay equal and the side labels line up.
  const splitWidth = useMemo(() => {
    if (mode !== "split") return undefined;
    if (editorPreferences.wordWrap) return "100%";
    const columns = Math.max(
      1,
      ...shownHunks.map((hunk) => splitColumns(hunk.lines, editorPreferences.tabWidth)),
    );
    return `max(560px, 100%, calc(2 * (${editorPreferences.lineNumbers ? 48 : 0}px + ${connected ? 49 : 33}px + ${columns}ch)))`;
  }, [
    mode,
    connected,
    shownHunks,
    editorPreferences.wordWrap,
    editorPreferences.tabWidth,
    editorPreferences.lineNumbers,
  ]);

  const hunkOffsets = useMemo(
    () => layout.hunkItemIndices.map((itemIndex) => offsets[itemIndex] ?? 0),
    [layout.hunkItemIndices, offsets],
  );
  const changeOffsets = useMemo(
    () => layout.changeItemIndices.map((itemIndex) => offsets[itemIndex] ?? 0),
    [layout.changeItemIndices, offsets],
  );

  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const previous = viewport.current;
    if (!diff && previous.identity === viewportIdentity) return;
    const hunkTop = hunkOffsets[activeHunk] ?? 0;
    const position = diffScrollPosition(previous, viewportIdentity, mode, hunkTop);
    element.scrollTop = position.top;
    element.scrollLeft = position.left;
    if (sideLabels.current) sideLabels.current.scrollLeft = element.scrollLeft;
    setScrollState({ top: element.scrollTop, height: element.clientHeight });
    setActiveHunk(
      hunkAtScroll(
        hunkOffsets,
        element.scrollTop,
        element.scrollHeight - element.clientHeight - element.scrollTop <= 2,
      ),
    );
    viewport.current = {
      identity: viewportIdentity,
      mode,
      top: element.scrollTop,
      left: element.scrollLeft,
    };
  }, [viewportIdentity, diff, mode]);

  const jump = useCallback(
    (index: number) => {
      const element = scroll.current;
      if (blocked || !element || index < 0 || index >= changes.length) return;
      setChange(index);
      const itemIndex = layout.changeItemIndices[index];
      if (itemIndex === undefined) return;
      const itemTop = offsets[itemIndex] ?? 0;
      const itemHeight = (offsets[itemIndex + 1] ?? itemTop + lineHeight) - itemTop;
      const nextTop = Math.max(0, itemTop - Math.max(0, (element.clientHeight - itemHeight) / 2));
      element.scrollTop = nextTop;
      setScrollState((prev) => ({ ...prev, top: nextTop }));
      requestAnimationFrame(() => {
        const target = element.querySelector<HTMLElement>(`[data-target="${index}"]`);
        if (target) {
          if (connected) {
            const top =
              target.getBoundingClientRect().top -
              element.getBoundingClientRect().top +
              element.scrollTop;
            element.scrollTop = Math.max(
              0,
              top - Math.max(0, (element.clientHeight - target.offsetHeight) / 2),
            );
          }
          target.focus({ preventScroll: true });
        }
      });
    },
    [blocked, changes.length, layout.changeItemIndices, offsets, lineHeight, connected],
  );

  const navigate = useCallback(
    (direction: -1 | 1) => {
      if (blocked || !hunks.length || !scroll.current) return;
      if (split) return jump(nextHunkIndex(current, changes.length, direction));
      const next = nextHunkIndex(activeHunk, hunks.length, direction);
      const targetTop = Math.max(0, hunkOffsets[next] ?? 0);
      setActiveHunk(next);
      scroll.current.scrollTo({
        top: targetTop,
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
      setScrollState((prev) => ({ ...prev, top: targetTop }));
      requestAnimationFrame(() => {
        scroll.current
          ?.querySelector<HTMLElement>(`[data-hunk-index="${next}"]`)
          ?.focus({ preventScroll: true });
      });
    },
    [blocked, hunks.length, split, jump, current, changes.length, activeHunk, hunkOffsets],
  );

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        !panel.current?.offsetParent ||
        event.defaultPrevented ||
        ignoresShortcuts(event.target) ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      // Alt+Z toggles word wrap, matching common editors; the physical key works whatever Option types on macOS.
      if (event.code === "KeyZ" && view === "diff" && selection && onWordWrapChange) {
        event.preventDefault();
        onWordWrapChange(!editorPreferences.wordWrap);
        return;
      }
      if (!["ArrowUp", "ArrowDown"].includes(event.key) || blocked || !hunks.length) {
        return;
      }
      event.preventDefault();
      navigate(event.key === "ArrowUp" ? -1 : 1);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [
    navigate,
    hunks.length,
    blocked,
    view,
    selection,
    editorPreferences.wordWrap,
    onWordWrapChange,
  ]);

  // ⌘F / Ctrl+F searches the open file; the History tab leaves it to the revision shown inside it.
  const [findOpen, setFindOpen] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const closeFind = useCallback(() => {
    setFindOpen(false);
    scroll.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        !active ||
        !panel.current?.offsetParent ||
        event.defaultPrevented ||
        view === "history" ||
        !selection
      ) {
        return;
      }
      if (event.key === "Escape" && findOpen && panel.current.contains(document.activeElement)) {
        event.preventDefault();
        closeFind();
        return;
      }
      if (
        event.key === "Escape" &&
        lineSelection &&
        !findOpen &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        event.stopPropagation();
        setLineSelection(null);
        return;
      }
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "f" ||
        document.querySelector("dialog[open]")
      ) {
        return;
      }
      event.preventDefault();
      setFindOpen(true);
      setFindRequest((value) => value + 1);
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [active, view, selection, findOpen, lineSelection, closeFind]);

  const findRevisionRef = useRef(0);
  const itemsRef = useRef(layout.items);
  const offsetsRef = useRef(offsets);
  if (itemsRef.current !== layout.items) {
    itemsRef.current = layout.items;
    findRevisionRef.current += 1;
  }
  offsetsRef.current = offsets;
  const diffModelSearch = useMemo<ModelSearchAdapter | undefined>(() => {
    if (view !== "diff" || blocked || !hunks.length) return undefined;
    return {
      revision: findRevisionRef.current,
      search: (query: string) => searchDiffItems(itemsRef.current, query),
      reveal: (match: ModelSearchMatch) => {
        const element = scroll.current;
        if (!element) return;
        const top = offsetsRef.current[match.itemIndex] ?? 0;
        const height = (offsetsRef.current[match.itemIndex + 1] ?? top + lineHeight) - top;
        const nextTop = Math.max(0, top - Math.max(0, (element.clientHeight - height) / 2));
        element.scrollTop = nextTop;
        setScrollState((prev) => ({ ...prev, top: nextTop }));
      },
    };
  }, [view, blocked, hunks.length, layout.items, lineHeight]);

  async function fileAction(action: FileAction) {
    if (!selection) return;
    setActionError("");
    try {
      await runFileAction(repositoryPath, [selection.path], action);
      if (action === "copy") setNotice(t("file.pathCopied"));
    } catch (cause) {
      setActionError(`${t(fileActionErrors[action])}: ${String(cause)}`);
    }
  }
  // Right-clicking the file name offers the same file actions as the change list.
  const showFileMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    const missing = diff?.status === "deleted";
    void Menu.new({
      items: [
        {
          id: "open-editor",
          text: t("file.openInExternalEditor"),
          enabled: !missing,
          action: () => void fileAction("editor"),
        },
        {
          id: "open-default",
          text: t("file.openWithDefaultApp"),
          enabled: !missing,
          action: () => void fileAction("default"),
        },
        { id: "reveal", text: t("file.revealInFinder"), action: () => void fileAction("reveal") },
        { id: "copy-path", text: t("file.copyFullPath"), action: () => void fileAction("copy") },
      ],
    })
      .then((menu) =>
        menu.popup(new LogicalPosition(...toWindowPoint(event.clientX, event.clientY))),
      )
      .catch((cause) => setActionError(String(cause)));
  };
  const showLineMenu = useCallback(
    (event: ReactMouseEvent, hunkIndex: number, lineIndex: number) => {
      if (!canSelectLines || !selection || !diff) return;
      if (window.getSelection()?.toString()) return;
      event.preventDefault();
      const targetLines =
        lineSelection && lineSelection.hunk === hunkIndex && lineSelection.lines.includes(lineIndex)
          ? lineSelection.lines
          : [lineIndex];
      const staged = selection.group === "staged";
      const items: Array<{ id: string; text: string; action: () => void } | { item: "Separator" }> =
        staged
          ? [
              {
                id: "unstage-lines",
                text: t("hunk.unstageLines", { count: targetLines.length }),
                action: () => void actHunk("unstage", hunkIndex, diff.patch, targetLines),
              },
            ]
          : [
              {
                id: "stage-lines",
                text: t("hunk.stageLines", { count: targetLines.length }),
                action: () => void actHunk("stage", hunkIndex, diff.patch, targetLines),
              },
              {
                id: "discard-lines",
                text: t("hunk.discardLines", { count: targetLines.length }),
                action: () => requestDiscard(hunkIndex, diff.patch, targetLines),
              },
            ];
      if (lineSelection) {
        items.push(
          { item: "Separator" as const },
          {
            id: "clear-line-selection",
            text: t("hunk.clearLineSelection"),
            action: () => setLineSelection(null),
          },
        );
      }
      void Menu.new({ items })
        .then((menu) =>
          menu.popup(new LogicalPosition(...toWindowPoint(event.clientX, event.clientY))),
        )
        .catch((cause) => setActionError(String(cause)));
    },
    [canSelectLines, selection, diff, lineSelection, t, requestDiscard],
  );

  const handleExpandGap = useCallback((gapId: string, direction: "up" | "down" | "all") => {
    setGapExpansions((prev) => expandGapState(prev, gapId, direction));
  }, []);

  const handleClearSelection = useCallback(() => setLineSelection(null), []);
  const handleHunkAction = useCallback(
    (hunkIndex: number, action: HunkAction) => {
      if (!diff) return;
      const selectedForHunk = lineSelection?.hunk === hunkIndex ? lineSelection.lines : [];
      const lines = selectedForHunk.length ? selectedForHunk : undefined;
      if (action === "discard") {
        requestDiscard(hunkIndex, diff.patch, lines);
      } else {
        void actHunk(action, hunkIndex, diff.patch, lines);
      }
    },
    [diff, lineSelection, requestDiscard],
  );

  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const element = event.currentTarget;
      if (sideLabels.current) sideLabels.current.scrollLeft = element.scrollLeft;
      if (diff) {
        viewport.current = {
          identity: viewportIdentity,
          mode,
          top: element.scrollTop,
          left: element.scrollLeft,
        };
      }
      if (scrollFrame.current) return;
      scrollFrame.current = requestAnimationFrame(() => {
        scrollFrame.current = 0;
        const el = scroll.current;
        if (!el) return;
        const top = el.scrollTop;
        const height = el.clientHeight;
        const atBottom = el.scrollHeight - height - top <= 2;
        setScrollState((prev) =>
          prev.top === top && prev.height === height ? prev : { top, height },
        );
        setActiveHunk(hunkAtScroll(hunkOffsets, top, atBottom));
        if (split && changeOffsets.length) {
          setChange(hunkAtScroll(changeOffsets, top + height * 0.25, atBottom));
        }
      });
    },
    [diff, viewportIdentity, mode, hunkOffsets, split, changeOffsets],
  );

  // A conflicted text file opens the merge editor in place of the diff, like the graph gives way to the diff.
  // Binary conflicts open it too, in whole-file mode.
  if (!commitId && selection?.group === "conflicts" && !diff?.image) {
    return (
      <ConflictResolution
        key={selection.path}
        repositoryPath={repositoryPath}
        filePath={selection.path}
        operation={operation}
        maximized={maximized}
        onToggleMaximize={onToggleMaximize}
        onBusyChange={onBusyChange}
        onClose={() => {
          onClose();
          onRefresh();
        }}
        onResolved={() => {
          if (onConflictResolved) {
            onConflictResolved(selection.path);
          } else {
            onClose();
          }
          onRefresh();
        }}
      />
    );
  }

  const colSpan =
    mode === "split"
      ? editorPreferences.lineNumbers
        ? 4
        : 2
      : editorPreferences.lineNumbers
        ? 3
        : 1;
  const visibleItems = layout.items.slice(windowRange.start, windowRange.end);
  const truncatedStats = diff?.truncated
    ? [
        diff.patchBytes
          ? diff.patchLines
            ? formatByteSize(diff.patchBytes)
            : `> ${formatByteSize(diff.patchBytes)}`
          : "",
        diff.patchLines ? t("diff.lineCount", { count: diff.patchLines }) : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <section
      ref={panel}
      className="diff-panel"
      data-file-find={view === "history" ? undefined : "true"}
      aria-labelledby={`${diffId}-title`}
      aria-busy={busy || pending}
    >
      <div
        className="diff-toolbar"
        data-tauri-drag-region={maximized && !embedded ? true : undefined}
      >
        <div className="file-view-tabs" role="group" aria-label={t("diff.fileView")}>
          {(
            [
              ["diff", "diff.view.diff"],
              ["code", "diff.view.code"],
              ["preview", "diff.view.preview"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              aria-pressed={view === id}
              disabled={!selection || (id === "diff" && !diffEnabled)}
              title={id === "diff" && !diffEnabled ? t("diff.noDiffAtRevision") : undefined}
              onClick={() => setView(id)}
            >
              {t(label)}
            </button>
          ))}
          {historyEnabled && (
            <button
              data-file-history-trigger
              disabled={!selection}
              aria-pressed={view === "history"}
              onClick={() => setView("history")}
            >
              {t("file.history")}
            </button>
          )}
          {(historyEnabled || commitId) && (
            <button
              disabled={!selection}
              aria-pressed={view === "blame"}
              onClick={() => setView("blame")}
            >
              {t("file.blame")}
            </button>
          )}
        </div>
        {view === "diff" && (
          <>
            <DiffNavigation
              changes={split}
              current={split ? current : activeHunk}
              count={blocked ? 0 : split ? changes.length : hunks.length}
              onNavigate={navigate}
            />
            <DiffOptions
              ignoreWhitespace={ignoreWhitespace}
              whitespaceDisabled={!selection || pending || externalBusy}
              onIgnoreWhitespaceChange={onIgnoreWhitespaceChange}
              wordWrap={editorPreferences.wordWrap}
              wordWrapDisabled={!selection || !onWordWrapChange}
              onWordWrapChange={(value) => onWordWrapChange?.(value)}
              splitConnectors={
                mode === "split" &&
                !!selection &&
                !diff?.binary &&
                !largeDiffMode &&
                editorPreferences.splitConnectors
              }
              splitConnectorsDisabled={
                !selection ||
                mode !== "split" ||
                !!diff?.binary ||
                largeDiffMode ||
                !onSplitConnectorsChange
              }
              splitConnectorsTitle={
                largeDiffMode
                  ? t("diff.largeDiff.connectorsPausedHint")
                  : mode === "split"
                    ? t("settings.editor.splitConnectorsDescription")
                    : t("diff.connectorsSplitOnly")
              }
              onSplitConnectorsChange={(value) => onSplitConnectorsChange?.(value)}
            />
            <div className="diff-mode" role="group" aria-label={t("diff.display")}>
              <button
                disabled={blocked || !selection}
                aria-pressed={mode === "hunk"}
                onClick={() => onModeChange("hunk")}
                title={t("diff.hunkView")}
              >
                Hunk
              </button>
              <button
                disabled={blocked || !selection}
                aria-pressed={mode === "split"}
                onClick={() => onModeChange("split")}
                title={t("diff.sideBySideView")}
              >
                {t("diff.split")}
              </button>
              <button
                disabled={blocked || !selection}
                aria-pressed={mode === "inline"}
                onClick={() => onModeChange("inline")}
                title={t("diff.inlineView")}
              >
                {t("diff.unified")}
              </button>
            </div>
          </>
        )}
        {embedded ? (
          <button
            className="icon-button"
            aria-label={t("diff.showCommitInGraph")}
            title={t("diff.showCommitInGraph")}
            disabled={!onSelectCommit || !commitId}
            onClick={() => {
              if (commitId) onSelectCommit?.(commitId);
            }}
          >
            <Icon name="git-commit-horizontal" />
          </button>
        ) : (
          <button
            className="diff-maximize icon-button"
            aria-label={maximized ? t("diff.restore") : t("diff.maximize")}
            title={maximized ? t("diff.restore") : t("diff.maximize")}
            aria-pressed={maximized}
            onClick={onToggleMaximize}
          >
            <Icon name={maximized ? "minimize-2" : "maximize-2"} />
          </button>
        )}
      </div>
      {!embedded && (
        <header className="diff-header" onContextMenu={selection ? showFileMenu : undefined}>
          <Icon name="file" size={14} />
          <h2 id={`${diffId}-title`} title={selection?.path}>
            {selection?.path ?? t("diff.placeholderTitle")}
          </h2>
          {selection && (
            <>
              <span className="diff-group">
                {commitId ? `Commit ${commitId.slice(0, 7)}` : t(groupLabels[selection.group])}
              </span>
              {view === "diff" && !diff?.binary && !diff?.truncated && (
                <span className="diff-counts">
                  <b>+{additions}</b>
                  <i>−{removals}</i>
                </span>
              )}
              <button
                className="icon-button"
                aria-label={t("file.openInExternalEditor")}
                title={t("file.openInExternalEditor")}
                disabled={diff?.status === "deleted"}
                onClick={() => void fileAction("editor")}
              >
                <Icon name="square-arrow-out-up-right" size={14} />
              </button>
              <button
                className="icon-button"
                aria-label={t("file.revealInFinder")}
                title={t("file.revealInFinder")}
                onClick={() => void fileAction("reveal")}
              >
                <Icon name="folders" size={14} />
              </button>
              <button
                className="icon-button"
                aria-label={t("file.copyFullPath")}
                title={t("file.copyFullPath")}
                onClick={() => void fileAction("copy")}
              >
                <Icon name="copy" size={14} />
              </button>
              <button
                className="close-diff icon-button"
                aria-label={t("diff.close")}
                title={t("diff.close")}
                onClick={onClose}
              >
                <Icon name="x" size={14} />
              </button>
            </>
          )}
        </header>
      )}
      {busy && selection && view === "diff" && (
        <div className="diff-loading" role="status">
          {t("diff.readingDifferences")}
        </div>
      )}
      {actionError && (
        <div className="error diff-error" role="alert">
          {message(actionError)}
        </div>
      )}
      <dialog
        ref={discardDialog}
        className="discard-hunk-dialog"
        aria-labelledby={`${diffId}-discard-title`}
        onCancel={(event) => {
          event.preventDefault();
          if (!pending) closeDiscard();
        }}
      >
        <header className="dialog-header">
          <span className="dialog-glyph">
            <Icon name="trash-2" size={14} />
          </span>
          <h2 id={`${diffId}-discard-title`}>
            {discard?.lines?.length
              ? t("hunk.discardLinesConfirmTitle", { count: discard.lines.length })
              : t("hunk.discardConfirmTitle")}
          </h2>
        </header>
        <p>
          {discard?.deletesNewFile
            ? t("hunk.discardNewFileDescription")
            : discard?.lines?.length
              ? t("hunk.discardLinesConfirmDescription", { count: discard.lines.length })
              : t("hunk.discardConfirmDescription")}
        </p>
        <code>{selection?.path}</code>
        {actionError && <p role="alert">{message(actionError)}</p>}
        <footer>
          <button autoFocus={!!discard} disabled={pending} onClick={closeDiscard}>
            {t("common.cancel")}
          </button>
          <button
            className="discard-hunk"
            disabled={pending || externalBusy}
            onClick={() => {
              if (discard) void actHunk("discard", discard.index, discard.patch, discard.lines);
            }}
          >
            {pending
              ? t("operation.inProgress")
              : discard?.lines?.length
                ? t("hunk.discardLines", { count: discard.lines.length })
                : t("hunk.discard")}
          </button>
        </footer>
      </dialog>
      {view === "diff" && selection && ignoreWhitespace && (
        <div className="diff-notice" role="status">
          {t("diff.whitespaceIgnoredNotice")}
          {!commitId && selection.group !== "conflicts" && <> {t("hunk.filterActiveHint")}</>}
        </div>
      )}
      {view === "diff" && selection && !diff?.truncated && !diff?.binary && sizeSummary.isLarge && (
        <div className="diff-notice diff-large-notice" role="status">
          <span>
            <strong>{t("diff.largeDiff.badge")}</strong>{" "}
            {largeDiffMode
              ? t("diff.largeDiff.fastModeActive", { count: sizeSummary.totalLines })
              : t("diff.largeDiff.fullModeActive", { count: sizeSummary.totalLines })}
          </span>
          {split && (
            <button
              type="button"
              className="diff-notice-action"
              onClick={() => setForceFullFeatures((v) => !v)}
            >
              {largeDiffMode ? t("diff.largeDiff.enableFull") : t("diff.largeDiff.returnFast")}
            </button>
          )}
        </div>
      )}
      {diff?.originalPath && (
        <div className="diff-notice">
          {t("diff.renamedLabel")} <code>{diff.originalPath}</code> → <code>{diff.path}</code>
        </div>
      )}
      {!commitId && selection?.group === "conflicts" && (diff?.binary || diff?.image) && (
        <div className="diff-notice conflict-notice" role="status">
          <strong>{t(diff.binary ? "diff.conflict.binary" : "diff.conflict.image")}</strong>
          <span>{t("diff.conflict.externalToolHint")}</span>
        </div>
      )}
      {diff?.conflict && (
        <div className="diff-notice conflict-notice">
          {t("diff.conflict.unresolvedDescription")}
        </div>
      )}
      {view === "diff" && selection && !error && !diff?.truncated && hunks.length > 0 && (
        <div className={`diff-side-labels${mode === "split" ? " split" : ""}`} ref={sideLabels}>
          {mode === "split" ? (
            <div
              className="diff-side-track"
              data-connected={connected || undefined}
              style={{ width: splitWidth }}
            >
              <span>
                {commitId
                  ? t("diff.firstParentOrEmptyBase")
                  : selection.group === "staged"
                    ? "HEAD"
                    : selection.group === "conflicts"
                      ? t("diff.ourVersion")
                      : t("diff.index")}
              </span>
              {connected && <span className="diff-side-gutter" aria-hidden="true" />}
              <span>
                {commitId
                  ? `Commit ${commitId.slice(0, 7)}`
                  : selection.group === "staged"
                    ? t("diff.index")
                    : t("diff.workingDirectory")}
              </span>
            </div>
          ) : (
            <span>
              {t("diff.previousVersion")}{" "}
              {commitId
                ? `Commit ${commitId.slice(0, 7)}`
                : selection.group === "staged"
                  ? t("diff.index")
                  : t("diff.workingDirectory")}
            </span>
          )}
          <span className="diff-counts">
            <b>+{additions}</b>
            <i>−{removals}</i>
          </span>
        </div>
      )}
      {view === "blame" && !commitId && selection && (
        <div className="diff-notice" role="status">
          {t("diff.localChangesNotIncluded")}
        </div>
      )}
      {view !== "history" && selection && (
        <FileFind
          open={findOpen}
          scope={scroll}
          focusRequest={findRequest}
          onClose={closeFind}
          modelSearch={diffModelSearch}
        />
      )}
      {view === "history" && selection ? (
        <FileHistoryPanel
          key={identity}
          repositoryPath={repositoryPath}
          filePath={historyPath}
          commitId={commitId}
          onClose={() => {
            setView("diff");
            requestAnimationFrame(() =>
              panel.current
                ?.querySelector<HTMLButtonElement>("[data-file-history-trigger]")
                ?.focus(),
            );
          }}
          renderRevision={(revision) => (
            <DiffPanel
              key={`${revision.id}:${revision.path}`}
              active={active}
              ignoreWhitespace={ignoreWhitespace}
              onIgnoreWhitespaceChange={onIgnoreWhitespaceChange}
              repositoryPath={repositoryPath}
              selection={{ group: "staged", path: revision.path }}
              commitId={revision.id}
              refreshRevision={0}
              mode={mode}
              onModeChange={onModeChange}
              onClose={onClose}
              maximized={maximized}
              onToggleMaximize={onToggleMaximize}
              operation={operation}
              externalBusy={externalBusy}
              onBusyChange={onBusyChange}
              onRefresh={onRefresh}
              editorPreferences={editorPreferences}
              onWordWrapChange={onWordWrapChange}
              onSplitConnectorsChange={onSplitConnectorsChange}
              onSelectCommit={onSelectCommit}
              historyEnabled={false}
              embedded
            />
          )}
        />
      ) : (
        <div className="diff-viewport">
          <div
            ref={scroll}
            className="diff-scroll"
            data-refreshing={busy && !!diff ? "true" : undefined}
            onScroll={handleScroll}
            tabIndex={0}
            role="region"
            aria-label={
              view === "diff"
                ? mode === "split"
                  ? t("diff.sideBySide")
                  : mode === "hunk"
                    ? t("diff.hunkDiff")
                    : t("diff.inline")
                : view === "blame"
                  ? t("diff.fileBlame")
                  : view === "code"
                    ? t("diff.fileContents")
                    : t("diff.filePreview")
            }
          >
            {view === "blame" ? (
              blameRevision ? (
                <FileBlameView
                  key={`${blameRevision}:${historyPath}`}
                  repositoryPath={repositoryPath}
                  filePath={historyPath}
                  commitId={blameRevision}
                  onCommit={onSelectCommit}
                />
              ) : (
                <p className="diff-message" role="status">
                  {t("diff.noHistoryInReference")}
                </p>
              )
            ) : view !== "diff" ? (
              busy && !fileContent ? (
                <p className="diff-message" role="status">
                  {t(view === "code" ? "diff.readingFileContents" : "diff.preparingPreview")}
                </p>
              ) : error ? (
                <p className="diff-message error" role="alert">
                  {message(error)}
                </p>
              ) : fileContent && selection ? (
                <FilePreview
                  path={selection.path}
                  file={fileContent}
                  syntaxHighlighting={editorPreferences.syntaxHighlighting}
                  lineNumbers={editorPreferences.lineNumbers}
                  codeOnly={view === "code"}
                />
              ) : null
            ) : !selection ? (
              <div className="diff-empty">
                <Icon name="file" size={28} />
                <p>{t("diff.selectFile")}</p>
                <span>{t("settings.editor.keywords")}</span>
              </div>
            ) : error ? (
              <div className="error diff-error" role="alert">
                <strong>{t("diff.error.readFailed")}</strong>
                <p>{message(error)}</p>
              </div>
            ) : diff?.binary ? (
              diffImage ? (
                <div className="image-preview diff-image">
                  <img src={diffImage} alt={t("filePreview.label", { path: selection.path })} />
                </div>
              ) : (
                <p className="diff-message">{t("diff.binaryFile")}</p>
              )
            ) : diff?.truncated ? (
              <div className="diff-large-gate">
                <div className="diff-large-gate-card">
                  {truncatedStats && (
                    <span className="diff-large-gate-stats">{truncatedStats}</span>
                  )}
                  <h3>{t("diff.tooLargeTitle")}</h3>
                  <p>
                    {diff.canLoadLarge
                      ? t("diff.tooLarge")
                      : diff.message
                        ? message(diff.message)
                        : t("diff.tooLargeHard")}
                  </p>
                  <div className="diff-large-gate-actions">
                    {diff.canLoadLarge && (
                      <button type="button" className="primary" onClick={() => setAllowLarge(true)}>
                        {t("diff.loadAnyway")}
                      </button>
                    )}
                    {diff.status !== "deleted" && (
                      <button type="button" onClick={() => void fileAction("editor")}>
                        {t("file.openInExternalEditor")}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : busy && !diff ? null : hunks.length === 0 ? (
              <p className="diff-message">
                {(diff?.message ? message(diff.message) : "") ||
                  (ignoreWhitespace
                    ? t("diff.noDifferencesWithWhitespaceFilter")
                    : diff?.status === "renamed"
                      ? t("diff.renamedWithoutChanges")
                      : t("diff.noTextDifferences"))}
              </p>
            ) : (
              <table
                className={`diff-table ${mode}${editorPreferences.lineNumbers ? " has-line-numbers" : ""}${editorPreferences.wordWrap ? " wrap" : ""}`}
                style={splitWidth ? { width: splitWidth } : undefined}
                aria-label={t("diff.changedLines")}
              >
                <colgroup>
                  {mode === "split" ? (
                    editorPreferences.lineNumbers ? (
                      <>
                        <col className="number-column" />
                        <col />
                        <col className="number-column" />
                        <col />
                      </>
                    ) : (
                      <>
                        <col />
                        <col />
                      </>
                    )
                  ) : editorPreferences.lineNumbers ? (
                    <>
                      <col className="number-column" />
                      <col className="number-column" />
                      <col />
                    </>
                  ) : (
                    <col />
                  )}
                </colgroup>
                <tbody>
                  {windowRange.paddingTop > 0 && (
                    <tr className="diff-spacer" aria-hidden="true">
                      <td colSpan={colSpan} style={{ height: windowRange.paddingTop }} />
                    </tr>
                  )}
                  {visibleItems.map((item) => {
                    if (item.kind === "hunk") {
                      const selectedCount =
                        lineSelection?.hunk === item.hunkIndex ? lineSelection.lines.length : 0;
                      return (
                        <HunkHeaderRow
                          key={item.id}
                          itemId={item.id}
                          hunkIndex={item.hunkIndex}
                          header={item.hunk.header}
                          following={item.following}
                          colSpan={colSpan}
                          isCurrent={item.hunkIndex === activeHunk}
                          showActions={!commitId && selection?.group !== "conflicts"}
                          staged={selection?.group === "staged"}
                          ignoreWhitespace={ignoreWhitespace}
                          hunkActionsDisabled={hunkActionsDisabled}
                          selectedCount={selectedCount}
                          onClearSelection={handleClearSelection}
                          onHunkAction={handleHunkAction}
                        />
                      );
                    }
                    if (item.kind === "gap") {
                      return (
                        <GapRow
                          key={item.id}
                          itemId={item.id}
                          gapId={item.gapId}
                          position={item.position}
                          hiddenCount={item.hiddenCount}
                          colSpan={colSpan}
                          onExpand={handleExpandGap}
                        />
                      );
                    }
                    if (item.kind === "line") {
                      const side = item.line.kind === "removed" ? "old" : "new";
                      const lineNum = side === "old" ? item.line.oldLine : item.line.newLine;
                      const html = lineNum === null ? undefined : syntax[side].get(lineNum);
                      const selected =
                        item.hunkIndex !== undefined &&
                        isSelectableDiffLine(item.line) &&
                        lineSelection?.hunk === item.hunkIndex &&
                        lineSelection.lines.includes(item.line.index);
                      return (
                        <DiffLineRow
                          key={item.id}
                          itemId={item.id}
                          line={item.line}
                          hunkIndex={item.hunkIndex}
                          html={html}
                          lineNumbers={editorPreferences.lineNumbers}
                          canSelectLines={canSelectLines}
                          selected={selected}
                          onToggleLine={toggleLine}
                          onLineContextMenu={showLineMenu}
                        />
                      );
                    }
                    if (item.kind === "split-context") {
                      const oldHtml =
                        item.line.oldLine === null ? undefined : syntax.old.get(item.line.oldLine);
                      const newHtml =
                        item.line.newLine === null ? undefined : syntax.new.get(item.line.newLine);
                      return (
                        <SplitContextRow
                          key={item.id}
                          itemId={item.id}
                          line={item.line}
                          oldHtml={oldHtml}
                          newHtml={newHtml}
                          lineNumbers={editorPreferences.lineNumbers}
                        />
                      );
                    }
                    if (item.kind === "split-change") {
                      const selectedForHunk =
                        lineSelection?.hunk === item.hunkIndex
                          ? lineSelection.lines
                          : emptyLineSelection;
                      return (
                        <SplitChangeRow
                          key={item.id}
                          itemId={item.id}
                          hunkIndex={item.hunkIndex}
                          changeIndex={item.changeIndex}
                          isFirstChunk={item.isFirstChunk}
                          left={item.left}
                          right={item.right}
                          isCurrent={current === item.changeIndex}
                          syntax={syntax}
                          lineNumbers={editorPreferences.lineNumbers}
                          canSelectLines={canSelectLines}
                          selectedLines={selectedForHunk}
                          onToggleLine={toggleLine}
                          onLineContextMenu={showLineMenu}
                        />
                      );
                    }
                    const selectedForHunk =
                      lineSelection?.hunk === item.hunkIndex
                        ? lineSelection.lines
                        : emptyLineSelection;
                    const renderSplitLine = (
                      line: DiffLine,
                      side: "old" | "new",
                      cellId?: string,
                    ) => {
                      const lineIndex = isSelectableDiffLine(line) ? line.index : null;
                      const lineNum = side === "old" ? line.oldLine : line.newLine;
                      const html = lineNum === null ? undefined : syntax[side].get(lineNum);
                      return (
                        <SplitBlockLine
                          key={`${side}-${line.index ?? line.oldLine ?? line.newLine}`}
                          line={line}
                          side={side}
                          html={html}
                          lineNumbers={editorPreferences.lineNumbers}
                          searchCellId={cellId}
                          selectable={canSelectLines}
                          selected={lineIndex !== null && selectedForHunk.includes(lineIndex)}
                          onToggle={
                            lineIndex !== null
                              ? (shiftKey) => toggleLine(item.hunkIndex, lineIndex, shiftKey)
                              : undefined
                          }
                          onContextMenu={
                            lineIndex !== null
                              ? (event) => showLineMenu(event, item.hunkIndex, lineIndex)
                              : undefined
                          }
                        />
                      );
                    };
                    return (
                      <tr key={item.id} data-vkey={item.id}>
                        <td colSpan={colSpan}>
                          <SplitReview
                            itemId={item.id}
                            blocks={item.blocks}
                            current={current}
                            jump={jump}
                            renderLine={renderSplitLine}
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {windowRange.paddingBottom > 0 && (
                    <tr className="diff-spacer" aria-hidden="true">
                      <td colSpan={colSpan} style={{ height: windowRange.paddingBottom }} />
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
          {split && !!changes.length && !error && !diff?.truncated && (
            <ChangeRuler
              scroll={scroll}
              buckets={rulerBuckets}
              totalChanges={changes.length}
              current={current}
              connected={connected}
              jump={jump}
            />
          )}
        </div>
      )}
    </section>
  );
}
