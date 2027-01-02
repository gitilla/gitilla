import { StartTour } from "./FeatureTour";
import { useContext, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import BrandMark from "./BrandMark";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import { formatRelativeTime } from "./relativeTime";
import {
  DEFAULT_SHOW_WHATS_NEW,
  setShowWhatsNewOnUpdate,
  useShowWhatsNewOnUpdate,
} from "./whatsNew";
import {
  CHANGELOG_URL,
  DEFAULT_UPDATE_CHECK_INTERVAL,
  RELEASES_URL,
  REPO_URL,
  UPDATE_CHECK_INTERVALS,
  checkForUpdate,
  downloadAndInstallUpdate,
  formatVersion,
  loadCurrentVersion,
  openExternalUrl,
  openReleasesPage,
  restartToUpdate,
  setUpdateCheckInterval,
  useAppUpdate,
  type UpdateCheckInterval,
} from "./appUpdater";

function intervalLabelKey(interval: UpdateCheckInterval): string {
  switch (interval) {
    case "15m":
      return "settings.updates.intervalOption15m";
    case "30m":
      return "settings.updates.intervalOption30m";
    case "1h":
      return "settings.updates.intervalOption1h";
    case "6h":
      return "settings.updates.intervalOption6h";
    case "manual":
      return "settings.updates.intervalOptionManual";
  }
}

function detectPlatformLabel(): string {
  if (typeof navigator === "undefined") return "Desktop";
  const ua = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
  if (/Mac/i.test(ua)) return "macOS";
  if (/Win/i.test(ua)) return "Windows";
  if (/Linux/i.test(ua)) return "Linux";
  return "Desktop";
}

export default function AboutSettings({ onOpenWhatsNew }: { onOpenWhatsNew?: () => void }) {
  const startTour = useContext(StartTour);
  const { t, locale } = useI18n();
  const appUpdate = useAppUpdate();
  const showWhatsNew = useShowWhatsNewOnUpdate();
  const [copied, setCopied] = useState(false);
  const desktop = isTauri();

  useEffect(() => {
    void loadCurrentVersion();
  }, []);

  const versionLabel = appUpdate.currentVersion ? formatVersion(appUpdate.currentVersion) : "dev";
  const platformLabel = detectPlatformLabel();

  const statusHeadline = (() => {
    if (appUpdate.phase === "checking") return t("updates.checking");
    if (appUpdate.phase === "downloading") {
      return appUpdate.percent !== null
        ? t("updates.downloadingPercent", { percent: appUpdate.percent })
        : t("updates.downloading");
    }
    if (appUpdate.phase === "available" && appUpdate.version) {
      return t("updates.availableToast", { version: formatVersion(appUpdate.version) });
    }
    if (appUpdate.phase === "ready" && appUpdate.version) {
      return t("updates.readyToast", { version: formatVersion(appUpdate.version) });
    }
    if (appUpdate.phase === "error") return t("updates.checkFailed");
    return t("updates.upToDate");
  })();

  const lastCheckedText = appUpdate.checkedAt
    ? t("updates.lastChecked", { time: formatRelativeTime(appUpdate.checkedAt, locale) })
    : t("updates.neverChecked");

  const copyEnvironmentInfo = () => {
    const info = [
      `Gitilla ${versionLabel}`,
      `Platform: ${platformLabel} (${desktop ? "Desktop" : "Browser"})`,
      `Updater: ${appUpdate.checkInterval}`,
    ].join("\n");
    void navigator.clipboard
      ?.writeText(info)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  };

  const intervalModified = appUpdate.checkInterval !== DEFAULT_UPDATE_CHECK_INTERVAL;
  const whatsNewModified = showWhatsNew !== DEFAULT_SHOW_WHATS_NEW;

  return (
    <div className="about-settings">
      <div className="settings-page-heading">
        <h3>{t("settings.about.label")}</h3>
        <p>{t("settings.about.description")}</p>
      </div>

      <section className="about-hero" aria-label={t("settings.about.label")}>
        <div className="about-hero-brand">
          <BrandMark size={40} />
          <div className="about-hero-meta">
            <div className="about-hero-title">
              <strong>Gitilla</strong>
              <span className="about-version-chip">{versionLabel}</span>
            </div>
            <p className="about-hero-tagline">{t("settings.about.tagline")}</p>
            <div className="about-hero-links">
              <span className="about-license">{t("settings.about.license")}</span>
              <span className="about-link-sep" aria-hidden="true">
                ·
              </span>
              <button type="button" className="about-link-button" onClick={startTour}>
                {t("tour.start")}
              </button>
              {onOpenWhatsNew && (
                <button type="button" className="about-link-button" onClick={onOpenWhatsNew}>
                  <Icon name="sparkles" size={12} />
                  <span>{t("whatsNew.command")}</span>
                </button>
              )}
              <button
                type="button"
                className="about-link-button"
                onClick={() => void openExternalUrl(REPO_URL)}
              >
                <Icon name="github" size={12} />
                <span>{t("settings.about.github")}</span>
                <Icon name="square-arrow-out-up-right" size={11} />
              </button>
              <button
                type="button"
                className="about-link-button"
                onClick={() => void openExternalUrl(CHANGELOG_URL)}
              >
                <span>{t("settings.about.changelog")}</span>
                <Icon name="square-arrow-out-up-right" size={11} />
              </button>
              <button
                type="button"
                className="about-link-button"
                onClick={() => void openExternalUrl(RELEASES_URL)}
              >
                <span>{t("settings.about.releases")}</span>
                <Icon name="square-arrow-out-up-right" size={11} />
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="settings-group">
        <div className="setting-row setting-row-wide" data-setting="app-updates">
          <span className="setting-text">
            <strong>{t("settings.updates.label")}</strong>
            <small>
              {statusHeadline} · {lastCheckedText}
            </small>
          </span>
          <span className="setting-control">
            <span className="setting-stack about-update-stack">
              <span className="openrouter-key-row">
                {appUpdate.phase === "ready" ? (
                  <button
                    type="button"
                    className="settings-button primary"
                    onClick={() => void restartToUpdate()}
                  >
                    <Icon name="refresh-cw" size={12} />
                    <span>{t("updates.restartToUpdate")}</span>
                  </button>
                ) : appUpdate.phase === "available" && appUpdate.version ? (
                  <>
                    <button
                      type="button"
                      className="settings-button primary"
                      onClick={() => void downloadAndInstallUpdate()}
                    >
                      <Icon name="arrow-down-to-line" size={12} />
                      <span>{t("updates.downloadAndInstall")}</span>
                    </button>
                    <button
                      type="button"
                      className="settings-button"
                      onClick={() => void checkForUpdate({ silent: false })}
                    >
                      {t("updates.checkNow")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="settings-button"
                    disabled={
                      !desktop ||
                      appUpdate.phase === "checking" ||
                      appUpdate.phase === "downloading"
                    }
                    onClick={() => void checkForUpdate({ silent: false })}
                  >
                    {appUpdate.phase === "checking"
                      ? t("updates.checking")
                      : appUpdate.phase === "downloading"
                        ? appUpdate.percent !== null
                          ? t("updates.downloadingPercent", { percent: appUpdate.percent })
                          : t("updates.downloading")
                        : t("updates.checkForUpdates")}
                  </button>
                )}
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => void openReleasesPage()}
                >
                  {t("updates.openReleases")}
                </button>
              </span>
              {appUpdate.phase === "error" && appUpdate.error && (
                <small className="setting-error" role="alert">
                  {appUpdate.error}
                </small>
              )}
            </span>
          </span>
        </div>

        <div
          className={`setting-row${intervalModified ? " is-modified" : ""}`}
          data-setting="update-check-interval"
        >
          <span className="setting-text">
            <strong>{t("settings.updates.interval")}</strong>
            <small>{t("settings.updates.intervalDescription")}</small>
          </span>
          <span className="setting-control">
            {intervalModified && (
              <button
                type="button"
                className="icon-button setting-reset"
                onClick={() => setUpdateCheckInterval(DEFAULT_UPDATE_CHECK_INTERVAL)}
                aria-label={t("settings.resetNamedToDefault", {
                  name: t("settings.updates.interval"),
                })}
                title={t("settings.resetToDefault")}
              >
                <Icon name="undo-2" size={13} />
              </button>
            )}
            <select
              className="settings-select"
              aria-label={t("settings.updates.interval")}
              value={appUpdate.checkInterval}
              onChange={(event) =>
                setUpdateCheckInterval(event.target.value as UpdateCheckInterval)
              }
            >
              {UPDATE_CHECK_INTERVALS.map((interval) => (
                <option key={interval} value={interval}>
                  {t(intervalLabelKey(interval))}
                </option>
              ))}
            </select>
          </span>
        </div>

        <div
          className={`setting-row${whatsNewModified ? " is-modified" : ""}`}
          data-setting="whats-new-on-update"
        >
          <span className="setting-text">
            <strong>{t("settings.updates.showWhatsNew")}</strong>
            <small>{t("settings.updates.showWhatsNewDescription")}</small>
          </span>
          <span className="setting-control">
            {whatsNewModified && (
              <button
                type="button"
                className="icon-button setting-reset"
                onClick={() => setShowWhatsNewOnUpdate(DEFAULT_SHOW_WHATS_NEW)}
                aria-label={t("settings.resetNamedToDefault", {
                  name: t("settings.updates.showWhatsNew"),
                })}
                title={t("settings.resetToDefault")}
              >
                <Icon name="undo-2" size={13} />
              </button>
            )}
            <input
              type="checkbox"
              aria-label={t("settings.updates.showWhatsNew")}
              checked={showWhatsNew}
              onChange={(event) => setShowWhatsNewOnUpdate(event.target.checked)}
            />
          </span>
        </div>

        <div className="setting-row" data-setting="app-environment">
          <span className="setting-text">
            <strong>{t("settings.about.environment")}</strong>
            <small className="about-env-line">
              {desktop && <Icon name="shield-check" size={12} />}
              <span>
                {platformLabel} ·{" "}
                {t(desktop ? "settings.about.environmentDesktop" : "settings.about.environmentWeb")}
              </span>
            </small>
          </span>
          <span className="setting-control">
            <button type="button" className="settings-button" onClick={copyEnvironmentInfo}>
              <Icon name={copied ? "check" : "copy"} size={12} />
              <span>{t(copied ? "settings.about.copied" : "settings.about.copyInfo")}</span>
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
