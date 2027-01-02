import { useI18n } from "./i18n";
import { memo, type MouseEvent as ReactMouseEvent } from "react";
import { isSelectableDiffLine, type DiffLine } from "./diff";
import type { HighlightedDiff } from "./syntax";
import { EXPAND_GAP_STEP, type GapPosition } from "./diffVirtual";
import { Icon } from "./WorkspaceControls";

export type HunkAction = "stage" | "unstage" | "discard";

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

export const SplitBlockLine = memo(function SplitBlockLine({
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

export const DiffLineRow = memo(function DiffLineRow({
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

export const HunkHeaderRow = memo(function HunkHeaderRow({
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

export const GapRow = memo(function GapRow({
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

export const SplitContextRow = memo(function SplitContextRow({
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

export const SplitChangeRow = memo(function SplitChangeRow({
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
