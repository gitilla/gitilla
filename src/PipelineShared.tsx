import { useEffect, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import type { GitRef } from "./HistoryGraph";
import { pipelineStatuses, pipelineStatusKey, safeGitLabUrl } from "./gitlab";
import { safeGitHubUrl } from "./github";
import { safeForgejoUrl } from "./forgejo";
import { sortTagNames } from "./tagOrder";

export type PipelineProvider = "github" | "gitlab" | "forgejo" | "bitbucket";

export type UnifiedRemote = {
  provider: PipelineProvider;
  name: string;
  host: string;
  project: string;
  instance: string;
};

export type PipelineRef = { name: string; tag: boolean };
export const pipelineRefKey = (ref: PipelineRef) => `${ref.tag ? "tag" : "branch"}:${ref.name}`;

export function pipelineRefs(refs: GitRef[], remote: string): PipelineRef[] {
  const prefix = `${remote}/`;
  return [
    ...refs
      .filter(
        (ref) =>
          ref.kind === "remote" && ref.name.startsWith(prefix) && !ref.name.endsWith("/HEAD"),
      )
      .map((ref) => ({ name: ref.name.slice(prefix.length), tag: false })),
    ...sortTagNames(
      refs.filter((ref) => ref.kind === "tag"),
      (ref) => ref.name,
    ).map((ref) => ({ name: ref.name, tag: true })),
  ];
}

export function StatusGlyph({ status, size = 14 }: { status: string; size?: number }) {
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

export function Status({
  status,
  compact = false,
  size,
}: {
  status: string;
  compact?: boolean;
  size?: number;
}) {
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

export function ProviderBadge({ provider }: { provider: PipelineProvider }) {
  const title =
    provider === "github"
      ? "GitHub Actions"
      : provider === "forgejo"
        ? "Forgejo / Gitea Actions"
        : provider === "bitbucket"
          ? "Bitbucket"
          : "GitLab CI";
  const label =
    provider === "github"
      ? "GH"
      : provider === "forgejo"
        ? "FJ"
        : provider === "bitbucket"
          ? "BB"
          : "GL";
  return (
    <span className="pipeline-provider-badge" data-provider={provider} title={title}>
      {label}
    </span>
  );
}

export function ProviderLink({
  provider,
  url,
  instance,
  className,
  children,
}: {
  provider: PipelineProvider;
  url: string | null;
  instance: string;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const safe = url
    ? provider === "github"
      ? safeGitHubUrl(url, instance)
      : provider === "forgejo"
        ? safeForgejoUrl(url, instance)
        : safeGitLabUrl(url, instance)
    : null;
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

export function useWindowFocus() {
  const [focused, setFocused] = useState(
    () => document.visibilityState !== "hidden" && document.hasFocus(),
  );
  useEffect(() => {
    const changed = () => setFocused(document.visibilityState !== "hidden" && document.hasFocus());
    window.addEventListener("focus", changed);
    window.addEventListener("blur", changed);
    document.addEventListener("visibilitychange", changed);
    return () => {
      window.removeEventListener("focus", changed);
      window.removeEventListener("blur", changed);
      document.removeEventListener("visibilitychange", changed);
    };
  }, []);
  return focused;
}

export function formatDuration(seconds: number) {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export type PipelineFilter = "branch" | "all" | "running" | "failed";
export const pipelineFilters: [PipelineFilter, string][] = [
  ["branch", "pipelines.filter.branchShort"],
  ["all", "pipelines.filter.all"],
  ["running", "pipelines.filter.running"],
  ["failed", "pipelines.filter.failed"],
];
