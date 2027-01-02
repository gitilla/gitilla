import { useI18n } from "./i18n";
import { useCallback } from "react";
import { showToast } from "./Toasts";
import { type Command } from "./CommandPalette";
import {
  checkForUpdate,
  downloadAndInstallUpdate,
  formatVersion,
  openReleasesPage,
  restartToUpdate,
  type UpdateState,
} from "./appUpdater";

export function useUpdateActions(appUpdate: UpdateState, desktop: boolean, viewGroup: string) {
  const { t } = useI18n();
  const runUpdateDownload = useCallback(async () => {
    const result = await downloadAndInstallUpdate();
    if (result.phase === "ready") {
      showToast({
        text: t("updates.readyToast", { version: formatVersion(result.version ?? "") }),
        action: { label: "updates.restart", run: () => void restartToUpdate() },
      });
    } else if (result.phase === "error") {
      showToast({
        error: true,
        title: t("updates.installFailedTitle"),
        text: result.error ?? t("updates.checkFailed"),
        action: { label: "updates.openReleases", run: () => void openReleasesPage() },
      });
    }
  }, [t]);
  const runManualUpdateCheck = useCallback(async () => {
    const result = await checkForUpdate({ silent: false });
    if (result.phase === "available" && result.version) {
      showToast({
        text: t("updates.availableToast", { version: formatVersion(result.version) }),
        action: { label: "updates.download", run: () => void runUpdateDownload() },
      });
    } else if (result.phase === "up-to-date") {
      showToast({
        text: result.currentVersion
          ? t("updates.upToDateVersion", { version: formatVersion(result.currentVersion) })
          : t("updates.upToDate"),
      });
    } else if (result.phase === "error") {
      showToast({
        error: true,
        title: t("updates.checkFailedTitle"),
        text: result.error ?? t("updates.checkFailed"),
        action: { label: "updates.openReleases", run: () => void openReleasesPage() },
      });
    }
  }, [t, runUpdateDownload]);
  const updateCommand: Command =
    appUpdate.phase === "ready"
      ? {
          id: "app-update",
          label: t("updates.restartToUpdate"),
          group: viewGroup,
          icon: "refresh-cw",
          disabled: !desktop,
          run: () => void restartToUpdate(),
        }
      : appUpdate.phase === "available" && appUpdate.version
        ? {
            id: "app-update",
            label: t("updates.updateTo", { version: formatVersion(appUpdate.version) }),
            group: viewGroup,
            icon: "arrow-down-to-line",
            disabled: !desktop,
            run: () => void runUpdateDownload(),
          }
        : {
            id: "app-update",
            label: t("updates.checkForUpdates"),
            group: viewGroup,
            icon: "refresh-cw",
            disabled:
              !desktop || appUpdate.phase === "checking" || appUpdate.phase === "downloading",
            disabledReason: !desktop ? t("repository.openDesktopAppHint") : undefined,
            run: () => void runManualUpdateCheck(),
          };
  return { runUpdateDownload, updateCommand };
}
