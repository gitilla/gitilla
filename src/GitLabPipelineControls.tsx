import { type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import { pipelineStatuses, pipelineStatusKey, safeGitLabUrl } from "./gitlab";

type StatusGlyphProps = { status: string; size?: number };

function StatusGlyph({ status, size = 14 }: StatusGlyphProps) {
  if (status === "running") {
    return (
      <svg
        className="pipeline-status-svg pipeline-spin"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M21 12a9 9 0 1 1-6.22-8.56" />
      </svg>
    );
  }
  if (status === "success") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    );
  }
  if (status === "failed") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m15 9-6 6M9 9l6 6" />
      </svg>
    );
  }
  if (status === "canceled") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m8.5 8.5 7 7" />
      </svg>
    );
  }
  if (status === "skipped") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <line x1="8" y1="12" x2="16" y2="12" />
      </svg>
    );
  }
  if (status === "manual") {
    return (
      <svg
        className="pipeline-status-svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <polygon points="10 8.5 16 12 10 15.5 10 8.5" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg
      className="pipeline-status-svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

type StatusProps = {
  status: string;
  compact?: boolean;
  size?: number;
};

export function Status({ status, compact = false, size }: StatusProps) {
  const { t } = useI18n();
  const label = pipelineStatuses.includes(status as (typeof pipelineStatuses)[number])
    ? t(pipelineStatusKey(status))
    : status;
  return (
    <span
      className={compact ? "pipeline-status is-compact" : "pipeline-status is-badge"}
      data-status={status}
      title={compact ? label : undefined}
    >
      <StatusGlyph status={status} size={size ?? (compact ? 14 : 11)} />
      {compact ? <span className="sr-only">{label}</span> : label}
    </span>
  );
}

type GitLabLinkProps = {
  url: string | null;
  instance: string;
  className?: string;
  children: ReactNode;
};

export function GitLabLink({ url, instance, className, children }: GitLabLinkProps) {
  const { t } = useI18n();
  const safe = url ? safeGitLabUrl(url, instance) : null;
  return (
    <button
      type="button"
      className={className ? `gitlab-link ${className}` : "gitlab-link"}
      disabled={!safe}
      title={safe ?? t("pipelines.linkUnavailable")}
      onClick={() => {
        if (safe)
          void openUrl(safe).catch(() =>
            showToast({ error: true, text: t("pipelines.error.openFailed") }),
          );
      }}
    >
      {children}
      <Icon name="square-arrow-out-up-right" size={11} />
    </button>
  );
}
