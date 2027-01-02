import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { pipelineStatuses, pipelineStatusKey, type GitLabNotificationPreferences } from "./gitlab";
import { unwatchPipeline, type WatchedPipeline } from "./gitlabNotifications";
import { Status } from "./GitLabPipelineControls";
import type { RefObject, Dispatch, SetStateAction } from "react";

type PipelineNotificationsProps = {
  repositoryPath: string;
  watched: readonly WatchedPipeline[];
  bellRef: RefObject<HTMLDivElement | null>;
  bellOpen: boolean;
  setBellOpen: Dispatch<SetStateAction<boolean>>;
  notifyPrefs: GitLabNotificationPreferences;
  saveNotifyPrefs: (patch: Partial<GitLabNotificationPreferences>) => void;
  focusWatched: (entry: WatchedPipeline) => void;
};

export function PipelineNotifications({
  repositoryPath,
  watched,
  bellRef,
  bellOpen,
  setBellOpen,
  notifyPrefs,
  saveNotifyPrefs,
  focusWatched,
}: PipelineNotificationsProps) {
  const { t } = useI18n();
  const repoWatches = watched.filter((entry) => entry.repositoryPath === repositoryPath);
  const otherWatches = watched.filter((entry) => entry.repositoryPath !== repositoryPath);
  const totalWatchCount = watched.length;
  return (
    <div className="pipelines-bell-anchor" ref={bellRef}>
      <button
        type="button"
        className={`icon-button pipelines-bar-icon pipelines-bell-trigger${totalWatchCount > 0 || bellOpen ? " is-active" : ""}`}
        aria-expanded={bellOpen}
        aria-haspopup="dialog"
        aria-label={t("pipelines.notify.menuTitle")}
        title={
          totalWatchCount > 0
            ? t("pipelines.notify.activeCountTitle", { count: totalWatchCount })
            : t("pipelines.notify.menuTitle")
        }
        onClick={() => setBellOpen((open) => !open)}
      >
        <Icon name="bell" size={14} />
        {totalWatchCount > 0 && (
          <span className="pipelines-bell-badge" aria-hidden="true">
            {totalWatchCount}
          </span>
        )}
      </button>
      {bellOpen && (
        <div
          className="pipelines-bell-popover"
          role="dialog"
          aria-label={t("pipelines.notify.menuTitle")}
        >
          <header className="pipelines-bell-head">
            <span className="pipelines-bell-title">
              <Icon name="bell" size={13} />
              {t("pipelines.notify.menuTitle")}
            </span>
            <button
              type="button"
              className="icon-button pipelines-bell-close"
              aria-label={t("common.close")}
              onClick={() => setBellOpen(false)}
            >
              <Icon name="x" size={12} />
            </button>
          </header>
          <div className="pipelines-bell-section">
            <span className="pipelines-bell-kicker">
              {t("pipelines.notify.watchedHeading", { count: repoWatches.length })}
            </span>
            {repoWatches.length > 0 ? (
              <div className="pipelines-watched-list">
                {repoWatches.map((entry) => (
                  <div className="pipelines-watched-item" key={entry.key}>
                    <button
                      type="button"
                      className="pipelines-watched-jump"
                      onClick={() => focusWatched(entry)}
                    >
                      <Status status={entry.status} compact size={13} />
                      <span className="pipelines-watched-info">
                        <span className="pipelines-watched-name">
                          #{entry.iid ?? entry.pipelineId}
                          {entry.title ? ` · ${entry.title}` : ""}
                        </span>
                        <span className="pipelines-watched-meta">
                          {entry.ref} ·{" "}
                          {pipelineStatuses.includes(
                            entry.status as (typeof pipelineStatuses)[number],
                          )
                            ? t(pipelineStatusKey(entry.status))
                            : entry.status}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="icon-button pipelines-watched-remove"
                      aria-label={t("pipelines.notify.stopWatching")}
                      title={t("pipelines.notify.stopWatching")}
                      onClick={() => unwatchPipeline(entry.targetKey, entry.pipelineId)}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="pipelines-watched-empty">{t("pipelines.notify.noneWatched")}</p>
            )}
            {otherWatches.length > 0 && (
              <>
                <span className="pipelines-bell-kicker pipelines-bell-kicker-sub">
                  {t("pipelines.notify.otherReposHeading", { count: otherWatches.length })}
                </span>
                <div className="pipelines-watched-list">
                  {otherWatches.map((entry) => (
                    <div className="pipelines-watched-item" key={entry.key}>
                      <div className="pipelines-watched-static">
                        <Status status={entry.status} compact size={13} />
                        <span className="pipelines-watched-info">
                          <span className="pipelines-watched-name">
                            {entry.projectLabel || entry.repositoryPath} · #
                            {entry.iid ?? entry.pipelineId}
                          </span>
                          <span className="pipelines-watched-meta">{entry.ref}</span>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="icon-button pipelines-watched-remove"
                        aria-label={t("pipelines.notify.stopWatching")}
                        title={t("pipelines.notify.stopWatching")}
                        onClick={() => unwatchPipeline(entry.targetKey, entry.pipelineId)}
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="pipelines-bell-section">
            <span className="pipelines-bell-kicker">{t("pipelines.notify.whenHeading")}</span>
            <div
              className="pipelines-bell-mode"
              role="group"
              aria-label={t("pipelines.notify.whenHeading")}
            >
              <button
                type="button"
                aria-pressed={notifyPrefs.mode === "both"}
                onClick={() => saveNotifyPrefs({ mode: "both" })}
              >
                {t("pipelines.notify.modeBoth")}
              </button>
              <button
                type="button"
                aria-pressed={notifyPrefs.mode === "failed"}
                onClick={() => saveNotifyPrefs({ mode: "failed" })}
              >
                {t("pipelines.notify.modeFailed")}
              </button>
            </div>
            <label className="pipelines-bell-toggle">
              <span className="pipelines-bell-toggle-text">
                <strong>{t("pipelines.notify.osTitle")}</strong>
                <small>{t("pipelines.notify.osHint")}</small>
              </span>
              <input
                type="checkbox"
                checked={notifyPrefs.os}
                onChange={(event) => saveNotifyPrefs({ os: event.target.checked })}
              />
            </label>
            <label className="pipelines-bell-toggle">
              <span className="pipelines-bell-toggle-text">
                <strong>{t("pipelines.notify.autoWatchTitle")}</strong>
                <small>{t("pipelines.notify.autoWatchHint")}</small>
              </span>
              <input
                type="checkbox"
                checked={notifyPrefs.autoWatch}
                onChange={(event) => saveNotifyPrefs({ autoWatch: event.target.checked })}
              />
            </label>
          </div>
          <footer className="pipelines-bell-foot">
            <Icon name="info" size={12} />
            <span>{t("pipelines.notify.backgroundHint")}</span>
          </footer>
        </div>
      )}
    </div>
  );
}
