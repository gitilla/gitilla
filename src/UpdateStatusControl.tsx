import type { CSSProperties } from "react";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import { formatVersion, type UpdateState } from "./appUpdater";
import "./UpdateStatusControl.css";

export type PostUpdateNotice = {
  fromVersion: string | null;
  dismissed: boolean;
};

export type UpdateStatusControlProps = {
  updateState: Pick<UpdateState, "phase" | "currentVersion" | "version" | "percent">;
  postUpdateNotice: PostUpdateNotice | null;
  updateCalloutDismissed: boolean;
  active?: boolean;
  onOpenReleaseNotes: (focus: "update" | "current") => void;
  onDownloadUpdate: () => void;
  onRestartUpdate: () => void;
  onDismissUpdateCallout: () => void;
  onDismissPostUpdate: () => void;
};

export default function UpdateStatusControl({
  updateState,
  postUpdateNotice,
  updateCalloutDismissed,
  active = true,
  onOpenReleaseNotes,
  onDownloadUpdate,
  onRestartUpdate,
  onDismissUpdateCallout,
  onDismissPostUpdate,
}: UpdateStatusControlProps) {
  const { t } = useI18n();
  const current = updateState.currentVersion ? formatVersion(updateState.currentVersion) : "";
  const incoming = updateState.version ? formatVersion(updateState.version) : "";

  if (!current && !incoming) return null;

  const isAvailable = updateState.phase === "available" && Boolean(incoming);
  const isDownloading = updateState.phase === "downloading";
  const isReady = updateState.phase === "ready";
  const isPostUpdate = !isAvailable && !isDownloading && !isReady && Boolean(postUpdateNotice);

  const showUpdateCallout = active && isAvailable && !updateCalloutDismissed;
  const showPostCallout = active && isPostUpdate && !postUpdateNotice?.dismissed;

  const buttonClass = [
    "status-version",
    isAvailable ? "is-available" : "",
    isDownloading ? "is-downloading" : "",
    isReady ? "is-ready" : "",
    isPostUpdate ? "is-post-update" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const progressStyle =
    isDownloading && updateState.percent !== null
      ? ({ "--update-progress": `${updateState.percent}%` } as CSSProperties)
      : undefined;

  const handleVersionClick = () => {
    if (isReady) {
      onRestartUpdate();
      return;
    }
    if (isAvailable || isDownloading) {
      onOpenReleaseNotes("update");
      return;
    }
    onOpenReleaseNotes("current");
  };

  const buttonTitle = isReady
    ? t("updates.restartToUpdate")
    : isAvailable && incoming
      ? t("updates.statusAvailableHint", { version: incoming })
      : isDownloading
        ? updateState.percent !== null
          ? t("updates.downloadingPercent", { percent: updateState.percent })
          : t("updates.downloading")
        : isPostUpdate && current
          ? t("updates.statusPostUpdateHint", { version: current })
          : t("updates.openReleaseNotesHint", { version: current || incoming });

  return (
    <div className="status-update-anchor">
      {showUpdateCallout && (
        <div className="status-update-callout" role="status" aria-live="polite">
          <span className="status-callout-dot is-accent" aria-hidden="true" />
          <span className="status-callout-text">
            {t("updates.calloutAvailable")}{" "}
            <span className="status-callout-version">{incoming}</span>
          </span>
          <button
            type="button"
            className="status-callout-btn"
            onClick={() => onOpenReleaseNotes("update")}
          >
            {t("whatsNew.command")}
          </button>
          <button
            type="button"
            className="status-callout-btn is-primary"
            onClick={onDownloadUpdate}
          >
            {t("updates.updateAction")}
          </button>
          <button
            type="button"
            className="status-callout-close"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={onDismissUpdateCallout}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      )}

      {showPostCallout && current && (
        <div className="status-update-callout" role="status" aria-live="polite">
          <span className="status-callout-dot is-green" aria-hidden="true" />
          <span className="status-callout-text">
            {t("updates.calloutUpdated")} <span className="status-callout-version">{current}</span>
          </span>
          <button
            type="button"
            className="status-callout-btn"
            onClick={() => onOpenReleaseNotes("current")}
          >
            {t("updates.seeWhatsNew")}
          </button>
          <button
            type="button"
            className="status-callout-close"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={onDismissPostUpdate}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      )}

      <button
        type="button"
        className={buttonClass}
        data-indeterminate={isDownloading && updateState.percent === null ? "true" : undefined}
        style={progressStyle}
        title={buttonTitle}
        aria-busy={isDownloading || undefined}
        onClick={handleVersionClick}
      >
        {isAvailable ? (
          <>
            <Icon name="arrow-down-to-line" size={11} />
            <span>{t("updates.statusUpdateVersion", { version: incoming })}</span>
          </>
        ) : isDownloading ? (
          <>
            <Icon name="arrow-down-to-line" size={11} />
            <span>
              {incoming || current}
              {updateState.percent !== null ? ` · ${updateState.percent}%` : ""}
            </span>
          </>
        ) : isReady ? (
          <>
            <Icon name="refresh-cw" size={11} />
            <span>
              {incoming
                ? t("updates.statusRestartVersion", { version: incoming })
                : t("updates.restart")}
            </span>
          </>
        ) : (
          <>
            {isPostUpdate && <span className="status-version-dot is-post" aria-hidden="true" />}
            <span>{current || incoming}</span>
          </>
        )}
      </button>
    </div>
  );
}
