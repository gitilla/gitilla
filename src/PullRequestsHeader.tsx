import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { ProviderBadge, type UnifiedRemote } from "./PipelineShared";

type PullRequestsHeaderProps = {
  panelTitle: string;
  activeRemote?: UnifiedRemote;
  listLoading: boolean;
  listPending: boolean;
  detailLoading: boolean;
  count: number;
  onClose: () => void;
  onRefresh: () => void;
  onSettings: () => void;
};

export function PullRequestsHeader({
  panelTitle,
  activeRemote,
  listLoading,
  listPending,
  detailLoading,
  count,
  onClose,
  onRefresh,
  onSettings,
}: PullRequestsHeaderProps) {
  const { t } = useI18n();
  return (
    <header className="pr-bar">
      <div className="pr-bar-left">
        <button type="button" className="pr-back" onClick={onClose}>
          <Icon name="arrow-left" size={14} />
          <span>{t("pullRequests.back")}</span>
          <kbd>Esc</kbd>
        </button>
        <span className="pr-divider" aria-hidden="true" />
        <div className="pr-breadcrumb">
          <h2>{panelTitle}</h2>
          {activeRemote && (
            <>
              <span className="pr-slash" aria-hidden="true">
                /
              </span>
              <span className="pr-project" title={`${activeRemote.host}/${activeRemote.project}`}>
                {activeRemote.project}
              </span>
              <ProviderBadge provider={activeRemote.provider} />
            </>
          )}
        </div>
      </div>
      <div className="pr-bar-actions">
        {activeRemote && (
          <span className="pr-sync-pill" role="status">
            <span
              className={`pr-sync-dot${listLoading || listPending || detailLoading ? " is-busy" : ""}`}
              aria-hidden="true"
            />
            {listLoading || listPending
              ? t("common.loading")
              : t("pullRequests.countSummary", { count })}
          </span>
        )}
        <button
          type="button"
          className="pr-bar-icon"
          disabled={!activeRemote || listLoading}
          aria-label={t("pullRequests.refresh")}
          title={listLoading ? t("common.loading") : t("pullRequests.refresh")}
          onClick={onRefresh}
        >
          <Icon name="refresh-cw" size={14} />
        </button>
        <button
          type="button"
          className="pr-bar-icon"
          aria-label={t("pullRequests.settings")}
          title={t("pullRequests.settings")}
          onClick={onSettings}
        >
          <Icon name="settings-2" size={14} />
        </button>
      </div>
    </header>
  );
}
