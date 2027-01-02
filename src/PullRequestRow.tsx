import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { formatRelativeTime } from "./relativeTime";
import { type PullRequestSummary } from "./pullRequests";

export function prVisualState(
  item: Pick<PullRequestSummary, "state" | "draft">,
): "open" | "draft" | "merged" | "closed" {
  if (item.state === "merged") return "merged";
  if (item.state === "closed") return "closed";
  return item.draft ? "draft" : "open";
}

type PrStateGlyphProps = {
  state: string;
  draft: boolean;
  size?: number;
};

export function PrStateGlyph({ state, draft, size = 14 }: PrStateGlyphProps) {
  const visual = prVisualState({ state, draft });
  return (
    <span className="pr-state-glyph" data-state={visual} aria-hidden="true">
      <Icon name={visual === "merged" ? "git-merge" : "git-pull-request"} size={size} />
    </span>
  );
}

type PullRequestRowProps = {
  item: PullRequestSummary;
  selected: boolean;
  refPrefix: string;
  onSelect: (number: number) => void;
};

export function PullRequestRow({ item, selected, refPrefix, onSelect }: PullRequestRowProps) {
  const { t, locale } = useI18n();
  const updatedMs = Date.parse(item.updatedAt ?? item.createdAt);

  return (
    <button
      type="button"
      className="pr-row"
      data-pr-number={item.number}
      aria-pressed={selected}
      onClick={() => onSelect(item.number)}
    >
      <PrStateGlyph state={item.state} draft={item.draft} size={14} />
      <div className="pr-row-body">
        <span className="pr-row-title">
          {item.draft && <span className="pr-draft-tag">{t("gitlabRemotes.draft")}</span>}
          {item.title}
        </span>
        {(item.sourceBranch || item.targetBranch) && (
          <span className="pr-row-branches" title={`${item.sourceBranch} → ${item.targetBranch}`}>
            {item.sourceBranch} → {item.targetBranch}
          </span>
        )}
        <div className="pr-row-meta">
          <span className="pr-row-num">
            {refPrefix}
            {item.number}
          </span>
          {item.author && <span className="pr-row-author">@{item.author.username}</span>}
          {Number.isFinite(updatedMs) && (
            <span className="pr-row-time">· {formatRelativeTime(updatedMs, locale)}</span>
          )}
          {item.commentsCount > 0 && (
            <span
              className="pr-row-comments"
              title={t("pullRequests.commentsCount", { count: item.commentsCount })}
            >
              <Icon name="message-square" size={11} />
              <span>{item.commentsCount}</span>
            </span>
          )}
        </div>
      </div>
    </button>
  );
}
