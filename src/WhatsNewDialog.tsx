import { useEffect, useId, useMemo, useRef, useState } from "react";
import BrandMark from "./BrandMark";
import { Icon } from "./WorkspaceControls";
import { useI18n } from "./i18n";
import { CHANGELOG_URL, formatVersion, openExternalUrl } from "./appUpdater";
import { getBundledChangelog } from "./changelogData";
import {
  formatReleaseDate,
  parseChangelogInline,
  selectWhatsNewReleases,
  setShowWhatsNewOnUpdate,
  splitChangelogItem,
  useShowWhatsNewOnUpdate,
  type ChangelogRelease,
  type ChangelogSectionKind,
} from "./whatsNew";
import "./RepositoryDialogs.css";
import "./WhatsNewDialog.css";

function sectionLabel(kind: ChangelogSectionKind, fallback: string, t: (key: string) => string): string {
  switch (kind) {
    case "added": return t("whatsNew.section.added");
    case "changed": return t("whatsNew.section.changed");
    case "fixed": return t("whatsNew.section.fixed");
    case "removed": return t("whatsNew.section.removed");
    case "security": return t("whatsNew.section.security");
    default: return fallback;
  }
}

function sectionCountLabel(
  kind: ChangelogSectionKind,
  count: number,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  return t(`whatsNew.count.${kind}`, { count });
}

function kindSymbol(kind: ChangelogSectionKind): string {
  switch (kind) {
    case "added": return "+";
    case "changed": return "~";
    case "fixed": return "✓";
    case "removed": return "−";
    case "security": return "!";
    default: return "·";
  }
}

function InlineBoldText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2
          ? <code key={index}>{part.slice(1, -1)}</code>
          : <span key={index}>{part}</span>,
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
            return <strong key={index}><InlineBoldText text={token.text} /></strong>;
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
  releases?: readonly ChangelogRelease[];
  onClose: () => void;
};

export default function WhatsNewDialog({
  currentVersion,
  fromVersion = null,
  afterUpdate = false,
  releases,
  onClose,
}: WhatsNewDialogProps) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const showOnUpdate = useShowWhatsNewOnUpdate();

  const allReleases = releases ?? getBundledChangelog();
  const { highlighted, earlier } = useMemo(
    () => selectWhatsNewReleases(allReleases, { currentVersion, fromVersion }),
    [allReleases, currentVersion, fromVersion],
  );
  const availableReleases = useMemo(
    () => [...highlighted, ...earlier],
    [highlighted, earlier],
  );
  const highlightedVersions = useMemo(
    () => new Set(highlighted.map((entry) => entry.version)),
    [highlighted],
  );

  const [selectedVersion, setSelectedVersion] = useState<string>(
    () => highlighted[0]?.version ?? availableReleases[0]?.version ?? "",
  );
  const [expandedRows, setExpandedRows] = useState<Set<number>>(() => new Set());

  const activeRelease = useMemo(
    () => availableReleases.find((entry) => entry.version === selectedVersion) ?? availableReleases[0] ?? null,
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
        kindName: sectionLabel(section.kind, section.heading, t),
        ...splitChangelogItem(item),
      })),
    );
  }, [activeRelease, t]);

  const kindCounts = useMemo(() => {
    const order: ChangelogSectionKind[] = ["added", "changed", "fixed", "removed", "security", "other"];
    const counts = new Map<ChangelogSectionKind, number>();
    for (const row of rows) {
      counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
    }
    return order
      .filter((kind) => (counts.get(kind) ?? 0) > 0)
      .map((kind) => ({ kind, count: counts.get(kind)! }));
  }, [rows]);

  const hasExpandable = rows.some((row) => row.expandable);
  const isLatestSelected = !activeRelease || activeRelease.version === (highlighted[0]?.version ?? availableReleases[0]?.version);
  const activeDate = activeRelease ? formatReleaseDate(activeRelease.date, locale) : "";
  const displayVersion = activeRelease?.tag ?? (currentVersion ? formatVersion(currentVersion) : "");

  const subtitle = (() => {
    if (afterUpdate && isLatestSelected && fromVersion && displayVersion) {
      if (highlighted.length > 1) {
        const base = t("whatsNew.updatedFromMulti", {
          from: formatVersion(fromVersion),
          to: displayVersion,
          count: highlighted.length,
        });
        return activeDate ? `${base} · ${activeDate}` : base;
      }
      const base = t("whatsNew.updatedFrom", {
        from: formatVersion(fromVersion),
        to: displayVersion,
      });
      return activeDate ? `${base} · ${activeDate}` : base;
    }
    if (afterUpdate && isLatestSelected && displayVersion) {
      const base = t("whatsNew.updatedTo", { version: displayVersion });
      return activeDate ? `${base} · ${activeDate}` : base;
    }
    return activeDate || t("whatsNew.subtitle");
  })();

  const toggleRow = (index: number) => {
    setExpandedRows((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const selectVersion = (version: string) => {
    setSelectedVersion(version);
    setExpandedRows(new Set());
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
      <header className="whats-new-header">
        <span className="whats-new-brand">
          <BrandMark size={22} />
        </span>
        <div className="whats-new-header-text">
          <div className="whats-new-title-row">
            <h2 id={titleId}>{t("whatsNew.title")}</h2>
            {availableReleases.length > 1 ? (
              <select
                className="whats-new-version-select"
                aria-label={t("whatsNew.versionSelect")}
                value={activeRelease?.version ?? ""}
                onChange={(event) => selectVersion(event.target.value)}
              >
                {availableReleases.map((entry) => (
                  <option key={entry.version} value={entry.version}>
                    {afterUpdate && highlighted.length > 1 && highlightedVersions.has(entry.version)
                      ? `${entry.tag} · ${t("whatsNew.newBadge")}`
                      : entry.tag}
                  </option>
                ))}
              </select>
            ) : displayVersion ? (
              <span className="whats-new-version-chip">{displayVersion}</span>
            ) : null}
          </div>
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
        {rows.length > 0 ? (
          <>
            <div className="whats-new-summary-bar">
              <div className="whats-new-counts">
                {kindCounts.map(({ kind, count }) => (
                  <span className="whats-new-count-pill" key={kind}>
                    <span className={`whats-new-kind-dot is-${kind}`} aria-hidden="true" />
                    <span>{sectionCountLabel(kind, count, t)}</span>
                  </span>
                ))}
              </div>
              {hasExpandable && (
                <span className="whats-new-hint">{t("whatsNew.clickForDetails")}</span>
              )}
            </div>

            <div className="whats-new-group">
              {rows.map((row, index) => {
                const open = expandedRows.has(index);
                const detailId = `${titleId}-detail-${index}`;
                const badge = (
                  <span
                    className={`whats-new-row-badge is-${row.kind}`}
                    title={row.kindName}
                    aria-label={row.kindName}
                  >
                    {kindSymbol(row.kind)}
                  </span>
                );

                if (!row.expandable) {
                  return (
                    <div className="whats-new-row whats-new-row-static" key={index}>
                      {badge}
                      <span className="whats-new-row-head">
                        <strong className="whats-new-row-title">
                          <InlineChangelogText text={row.title} />
                        </strong>
                      </span>
                    </div>
                  );
                }

                return (
                  <div className={`whats-new-row${open ? " is-open" : ""}`} key={index}>
                    <button
                      type="button"
                      className="whats-new-row-trigger"
                      aria-expanded={open}
                      aria-controls={detailId}
                      onClick={() => toggleRow(index)}
                    >
                      {badge}
                      <span className="whats-new-row-head">
                        <strong className="whats-new-row-title">
                          <InlineChangelogText text={row.title} />
                        </strong>
                        {!open && row.preview && (
                          <span className="whats-new-row-preview">{row.preview}</span>
                        )}
                      </span>
                      <span className="whats-new-row-chevron" aria-hidden="true">
                        <Icon name="chevron-right" size={12} />
                      </span>
                    </button>
                    {open && (
                      <div className="whats-new-row-detail" id={detailId}>
                        {row.body && (
                          <p>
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
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <p className="whats-new-empty">{t("whatsNew.empty")}</p>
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
          onClick={() => void openExternalUrl(CHANGELOG_URL)}
        >
          <span>{t("whatsNew.fullChangelog")}</span>
          <Icon name="square-arrow-out-up-right" size={11} />
        </button>
        <button type="button" className="primary" onClick={onClose}>
          {t(afterUpdate ? "whatsNew.continue" : "common.close")}
        </button>
      </footer>
    </dialog>
  );
}
