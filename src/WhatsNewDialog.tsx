import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import {
  CHANGELOG_URL,
  RELEASES_URL,
  formatVersion,
  openExternalUrl,
  type UpdateState,
} from "./appUpdater";
import { getBundledChangelog } from "./changelogData";
import {
  formatReleaseDate,
  normalizeVersion,
  parseChangelogInline,
  parseIncomingReleaseNotes,
  selectWhatsNewReleases,
  setShowWhatsNewOnUpdate,
  splitChangelogItem,
  useShowWhatsNewOnUpdate,
  type ChangelogRelease,
  type ChangelogSectionKind,
} from "./whatsNew";
import "./RepositoryDialogs.css";
import "./WhatsNewDialog.css";

function shortTagLabel(
  kind: ChangelogSectionKind,
  fallback: string,
  t: (key: string) => string,
): string {
  switch (kind) {
    case "added":
      return t("whatsNew.tag.added");
    case "changed":
      return t("whatsNew.tag.changed");
    case "fixed":
      return t("whatsNew.tag.fixed");
    case "removed":
      return t("whatsNew.tag.removed");
    case "security":
      return t("whatsNew.tag.security");
    default:
      return fallback || t("whatsNew.tag.other");
  }
}

function InlineBoldText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
          <code key={index}>{part.slice(1, -1)}</code>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function InlineChangelogText({ text }: { text: string }) {
  return (
    <>
      {parseChangelogInline(text).map((token, index) => {
        switch (token.kind) {
          case "code":
            return <code key={index}>{token.text}</code>;
          case "bold":
            return (
              <strong key={index}>
                <InlineBoldText text={token.text} />
              </strong>
            );
          case "italic":
            return <em key={index}>{token.text}</em>;
          case "link":
            return (
              <a
                key={index}
                href={token.url}
                rel="noopener noreferrer"
                onClick={(event) => {
                  event.preventDefault();
                  void openExternalUrl(token.url);
                }}
              >
                {token.text}
              </a>
            );
          default:
            return <span key={index}>{token.text}</span>;
        }
      })}
    </>
  );
}

export type WhatsNewDialogProps = {
  currentVersion: string | null;
  fromVersion?: string | null;
  afterUpdate?: boolean;
  initialFocus?: "update" | "current";
  updateState?: Pick<UpdateState, "phase" | "version" | "notes" | "percent" | "error"> | null;
  onDownloadUpdate?: () => void;
  onRestartUpdate?: () => void;
  releases?: readonly ChangelogRelease[];
  onClose: () => void;
};

export default function WhatsNewDialog({
  currentVersion,
  fromVersion = null,
  afterUpdate = false,
  initialFocus = "current",
  updateState = null,
  onDownloadUpdate,
  onRestartUpdate,
  releases,
  onClose,
}: WhatsNewDialogProps) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const showOnUpdate = useShowWhatsNewOnUpdate();

  const hasPendingUpdate = Boolean(
    updateState &&
      updateState.version &&
      (updateState.phase === "available" ||
        updateState.phase === "downloading" ||
        updateState.phase === "ready" ||
        updateState.phase === "error"),
  );

  const incomingRelease = useMemo(() => {
    if (!hasPendingUpdate || !updateState?.version) return null;
    return parseIncomingReleaseNotes(updateState.version, updateState.notes);
  }, [hasPendingUpdate, updateState?.version, updateState?.notes]);

  const allReleases = releases ?? getBundledChangelog();
  const { highlighted, earlier } = useMemo(
    () => selectWhatsNewReleases(allReleases, { currentVersion, fromVersion }),
    [allReleases, currentVersion, fromVersion],
  );
  const bundledReleases = useMemo(() => [...highlighted, ...earlier], [highlighted, earlier]);
  const availableReleases = useMemo(() => {
    if (!incomingRelease) return bundledReleases;
    const withoutDup = bundledReleases.filter((entry) => entry.version !== incomingRelease.version);
    return [incomingRelease, ...withoutDup];
  }, [incomingRelease, bundledReleases]);

  const highlightedVersions = useMemo(
    () => new Set(highlighted.map((entry) => entry.version)),
    [highlighted],
  );
  const cleanCurrent = normalizeVersion(currentVersion);

  const [selectedVersion, setSelectedVersion] = useState<string>(() => {
    if (initialFocus === "update" && incomingRelease) return incomingRelease.version;
    return highlighted[0]?.version ?? availableReleases[0]?.version ?? "";
  });

  const activeRelease = useMemo(
    () =>
      availableReleases.find((entry) => entry.version === selectedVersion) ??
      availableReleases[0] ??
      null,
    [availableReleases, selectedVersion],
  );

  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    element.focus({ preventScroll: true });
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);

  const rows = useMemo(() => {
    if (!activeRelease) return [];
    return activeRelease.sections.flatMap((section) =>
      section.items.map((item) => ({
        kind: section.kind,
        tagLabel: shortTagLabel(section.kind, section.heading, t),
        ...splitChangelogItem(item),
      })),
    );
  }, [activeRelease, t]);

  const isIncomingSelected = Boolean(
    incomingRelease && activeRelease?.version === incomingRelease.version,
  );
  const isCurrentSelected = Boolean(
    activeRelease &&
      !isIncomingSelected &&
      (activeRelease.version === cleanCurrent || activeRelease.version === highlighted[0]?.version),
  );
  const activeDate = activeRelease ? formatReleaseDate(activeRelease.date, locale) : "";
  const displayVersion =
    activeRelease?.tag ?? (currentVersion ? formatVersion(currentVersion) : "");
  const headerTitle = activeRelease ? `Gitilla ${activeRelease.version}` : t("whatsNew.title");

  const subtitle = (() => {
    if (isIncomingSelected && updateState) {
      if (updateState.phase === "ready") return t("whatsNew.incomingReady");
      if (updateState.phase === "downloading") {
        return updateState.percent !== null
          ? t("updates.downloadingPercent", { percent: updateState.percent })
          : t("updates.downloading");
      }
      return currentVersion
        ? t("whatsNew.incomingAvailableFrom", { from: formatVersion(currentVersion) })
        : t("whatsNew.incomingAvailable");
    }
    if (afterUpdate && isCurrentSelected && fromVersion && displayVersion) {
      if (highlighted.length > 1) {
        const base = t("whatsNew.updatedFromMulti", {
          from: formatVersion(fromVersion),
          to: displayVersion,
          count: highlighted.length,
        });
        return activeDate ? `${activeDate} · ${base}` : base;
      }
      const base = t("whatsNew.updatedFrom", {
        from: formatVersion(fromVersion),
        to: displayVersion,
      });
      return activeDate ? `${activeDate} · ${base}` : base;
    }
    if (afterUpdate && isCurrentSelected && displayVersion) {
      const base = t("whatsNew.updatedTo", { version: displayVersion });
      return activeDate ? `${activeDate} · ${base}` : base;
    }
    if (isCurrentSelected && activeDate) {
      return `${activeDate} · ${t("whatsNew.currentBadge")}`;
    }
    return activeDate || t("whatsNew.subtitle");
  })();

  const handleNavKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (availableReleases.length < 2) return;
    event.preventDefault();
    const index = availableReleases.findIndex((entry) => entry.version === activeRelease?.version);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = (index + delta + availableReleases.length) % availableReleases.length;
    const next = availableReleases[nextIndex];
    if (next) {
      setSelectedVersion(next.version);
      const nav = event.currentTarget;
      requestAnimationFrame(() => {
        nav.querySelector<HTMLButtonElement>(`[data-release-version="${next.version}"]`)?.focus();
      });
    }
  };

  const renderReleaseCaption = (entry: ChangelogRelease) => {
    const isInc = Boolean(incomingRelease && entry.version === incomingRelease.version);
    if (isInc && updateState) {
      if (updateState.phase === "ready") return t("whatsNew.statusReady");
      if (updateState.phase === "downloading") {
        return updateState.percent !== null
          ? `${updateState.percent}%`
          : t("updates.downloadingShort");
      }
      return t("whatsNew.statusAvailable");
    }
    const date = formatReleaseDate(entry.date, locale);
    const isCur =
      Boolean(cleanCurrent && entry.version === cleanCurrent) ||
      (!cleanCurrent && entry.version === highlighted[0]?.version);
    if (afterUpdate && highlighted.length > 1 && highlightedVersions.has(entry.version)) {
      return date ? `${t("whatsNew.newBadge")} · ${date}` : t("whatsNew.newBadge");
    }
    if (isCur) {
      return date ? `${t("whatsNew.currentBadge")} · ${date}` : t("whatsNew.currentBadge");
    }
    return date;
  };

  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      className="git-dialog whats-new-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="whats-new-shell">
        <nav
          className="whats-new-nav"
          aria-label={t("whatsNew.versionSelect")}
          onKeyDown={handleNavKeyDown}
        >
          <div className="whats-new-nav-heading">{t("whatsNew.releasesHeading")}</div>
          <div className="whats-new-nav-list">
            {availableReleases.map((entry) => {
              const isInc = Boolean(incomingRelease && entry.version === incomingRelease.version);
              const isCur =
                !isInc &&
                (Boolean(cleanCurrent && entry.version === cleanCurrent) ||
                  (!cleanCurrent && entry.version === highlighted[0]?.version));
              const isSelected = activeRelease?.version === entry.version;
              return (
                <button
                  key={entry.version}
                  type="button"
                  data-release-version={entry.version}
                  className={`whats-new-ver-btn${isSelected ? " is-selected" : ""}`}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => setSelectedVersion(entry.version)}
                >
                  <span className="whats-new-ver-row">
                    <strong>{entry.tag}</strong>
                    {isInc && (
                      <span
                        className={`whats-new-ver-dot${updateState?.phase === "ready" ? " is-ready" : " is-update"}`}
                        aria-hidden="true"
                      />
                    )}
                    {isCur && <span className="whats-new-ver-dot is-current" aria-hidden="true" />}
                  </span>
                  <small>{renderReleaseCaption(entry)}</small>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="whats-new-doc">
          <header className="whats-new-doc-head">
            <div className="whats-new-doc-title-group">
              <h2 id={titleId}>{headerTitle}</h2>
              <p className="whats-new-subtitle">{subtitle}</p>
            </div>
            <button
              type="button"
              className="icon-button whats-new-close"
              aria-label={t("common.close")}
              title={t("common.close")}
              onClick={onClose}
            >
              <Icon name="x" size={14} />
            </button>
          </header>

          <div className="whats-new-body">
            {isIncomingSelected && updateState?.phase === "error" && updateState.error && (
              <div className="whats-new-error" role="alert">
                {updateState.error}
              </div>
            )}

            {rows.length > 0 ? (
              <div className="whats-new-rows">
                {rows.map((row, index) => (
                  <article className="whats-new-row" key={index}>
                    <span className={`whats-new-row-tag is-${row.kind}`}>{row.tagLabel}</span>
                    <div className="whats-new-row-content">
                      <strong className="whats-new-row-title">
                        <InlineChangelogText text={row.title} />
                      </strong>
                      {row.body && (
                        <p className="whats-new-row-body">
                          <InlineChangelogText text={row.body} />
                        </p>
                      )}
                      {row.subitems.length > 0 && (
                        <ul className="whats-new-sublist">
                          {row.subitems.map((subitem, subIndex) => (
                            <li key={subIndex}>
                              <InlineChangelogText text={subitem} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="whats-new-empty-box">
                <p className="whats-new-empty">
                  {t(isIncomingSelected ? "whatsNew.incomingEmpty" : "whatsNew.empty")}
                </p>
                <button
                  type="button"
                  className="whats-new-link-inline"
                  onClick={() =>
                    void openExternalUrl(isIncomingSelected ? RELEASES_URL : CHANGELOG_URL)
                  }
                >
                  <span>
                    {t(isIncomingSelected ? "updates.openReleases" : "whatsNew.fullChangelog")}
                  </span>
                  <Icon name="square-arrow-out-up-right" size={11} />
                </button>
              </div>
            )}
          </div>

          <footer className="whats-new-footer">
            <label className="whats-new-auto-toggle">
              <input
                type="checkbox"
                checked={showOnUpdate}
                onChange={(event) => setShowWhatsNewOnUpdate(event.target.checked)}
              />
              <span>{t("whatsNew.showAfterUpdate")}</span>
            </label>
            <span className="dialog-spacer" />
            <button
              type="button"
              className="whats-new-releases-btn"
              onClick={() =>
                void openExternalUrl(isIncomingSelected ? RELEASES_URL : CHANGELOG_URL)
              }
            >
              <span>
                {t(isIncomingSelected ? "settings.about.github" : "whatsNew.fullChangelog")}
              </span>
              <Icon name="square-arrow-out-up-right" size={11} />
            </button>
            <button type="button" onClick={onClose}>
              {t("common.close")}
            </button>
            {hasPendingUpdate && updateState?.phase === "ready" && onRestartUpdate && (
              <button type="button" className="whats-new-ready-btn" onClick={onRestartUpdate}>
                <Icon name="refresh-cw" size={12} />
                <span>{t("updates.restartNow")}</span>
              </button>
            )}
            {hasPendingUpdate && updateState?.phase === "downloading" && (
              <button type="button" disabled aria-busy="true">
                {updateState.percent !== null
                  ? t("updates.downloadingPercent", { percent: updateState.percent })
                  : t("updates.downloading")}
              </button>
            )}
            {hasPendingUpdate &&
              (updateState?.phase === "available" || updateState?.phase === "error") &&
              onDownloadUpdate && (
                <button type="button" className="primary" onClick={onDownloadUpdate}>
                  <Icon name="arrow-down-to-line" size={12} />
                  <span>{t("updates.downloadAndInstall")}</span>
                </button>
              )}
          </footer>
        </div>
      </div>
    </dialog>
  );
}
