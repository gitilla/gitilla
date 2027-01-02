import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";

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

export function DiffOptions({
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
