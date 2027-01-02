import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { formatVersion, restartToUpdate, type UpdateState } from "./appUpdater";
import type { PostUpdateNotice } from "./UpdateStatusControl";

type VersionButtonProps = {
  appUpdate: UpdateState;
  postUpdateNotice: PostUpdateNotice | null;
  openWhatsNew: (focus: "update" | "current") => void;
};

export function VersionButton({ appUpdate, postUpdateNotice, openWhatsNew }: VersionButtonProps) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={`header-version-chip${appUpdate.phase === "available" ? " is-available" : appUpdate.phase === "downloading" ? " is-downloading" : appUpdate.phase === "ready" ? " is-ready" : postUpdateNotice ? " is-post-update" : ""}`}
      title={
        appUpdate.phase === "ready"
          ? t("updates.restartToUpdate")
          : appUpdate.phase === "available" && appUpdate.version
            ? t("updates.statusAvailableHint", {
                version: formatVersion(appUpdate.version),
              })
            : t("updates.openReleaseNotesHint", {
                version: formatVersion(appUpdate.currentVersion ?? appUpdate.version ?? ""),
              })
      }
      onClick={() => {
        if (appUpdate.phase === "ready") {
          void restartToUpdate();
        } else if (appUpdate.phase === "available" || appUpdate.phase === "downloading") {
          openWhatsNew("update");
        } else {
          openWhatsNew("current");
        }
      }}
    >
      {appUpdate.phase === "downloading" ? (
        <>
          <Icon name="arrow-down-to-line" size={11} />
          <span>
            {formatVersion(appUpdate.version ?? appUpdate.currentVersion ?? "")}
            {appUpdate.percent !== null ? ` · ${appUpdate.percent}%` : ""}
          </span>
        </>
      ) : appUpdate.phase === "ready" ? (
        <>
          <Icon name="refresh-cw" size={11} />
          <span>{t("updates.restart")}</span>
        </>
      ) : (
        <>
          {(appUpdate.phase === "available" || postUpdateNotice) && (
            <span
              className={`header-version-dot${postUpdateNotice && appUpdate.phase !== "available" ? " is-post" : ""}`}
              aria-hidden="true"
            />
          )}
          <span>{formatVersion(appUpdate.currentVersion ?? appUpdate.version ?? "")}</span>
        </>
      )}
    </button>
  );
}
