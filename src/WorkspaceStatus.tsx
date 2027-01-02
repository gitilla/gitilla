import { useI18n } from "./i18n";
import { formatRelativeTime } from "./relativeTime";
import { type CSSProperties, type ReactNode } from "react";
import { branchColorIndex } from "./graph";
import { Icon } from "./WorkspaceControls";
import { showToast } from "./Toasts";
import type { SyncStatus } from "./useRepositoryFetch";

type WorkspaceStatusProps = {
  branch: string;
  sync: SyncStatus | null;
  fetchStale: boolean;
  backgroundFetchError: string | null;
  mutating: boolean;
  fetchRemotes: (remote: string | null) => Promise<void>;
  clock: number;
  lastFetch: number | null;
  repositoryPath: string;
  updatedAt: Date | null;
  children: ReactNode;
};

export function WorkspaceStatus({
  branch,
  sync,
  fetchStale,
  backgroundFetchError,
  mutating,
  fetchRemotes,
  clock,
  lastFetch,
  repositoryPath,
  updatedAt,
  children,
}: WorkspaceStatusProps) {
  const { t, message, locale } = useI18n();
  return (
    <footer className="workspace-status">
      <span
        className="status-branch"
        style={{ "--lane": `var(--lane-${branchColorIndex(branch)})` } as CSSProperties}
      >
        <Icon name="git-branch" size={12} />
        {branch}
      </span>
      {sync ? (
        <span
          className={`status-sync${fetchStale ? " is-stale" : ""}`}
          title={
            sync.published
              ? `${t("repository.aheadBehind", sync)}\n${t("push.alreadyOnRemote", { count: sync.published })}`
              : t("repository.aheadBehind", sync)
          }
        >
          <Icon name="arrow-up-from-line" size={11} />
          {sync.ahead} <Icon name="arrow-down-to-line" size={11} />
          {sync.behind}
        </span>
      ) : (
        <span className="status-sync">{t("repository.noUpstream")}</span>
      )}
      {sync && (
        <button
          type="button"
          className={`status-fetch${fetchStale ? " is-stale" : ""}${backgroundFetchError ? " is-error" : ""}`}
          disabled={mutating}
          title={
            backgroundFetchError
              ? `${t("repository.backgroundFetchFailed")}\n${message(backgroundFetchError)}`
              : t(fetchStale ? "repository.fetchStaleHint" : "repository.fetchNow")
          }
          onClick={() => void fetchRemotes(null)}
        >
          {backgroundFetchError && <Icon name="triangle-alert" size={11} />}
          {lastFetch === null
            ? t("repository.neverFetched")
            : t("repository.lastFetch", {
                time: formatRelativeTime(lastFetch * 1000, locale, clock),
              })}
        </button>
      )}
      <button
        type="button"
        title={t("repository.copyPath")}
        className="status-path"
        onClick={() =>
          void navigator.clipboard.writeText(repositoryPath).then(
            () => showToast({ text: t("file.pathCopied") }),
            () => showToast({ text: t("file.error.copyPathFailed"), error: true }),
          )
        }
      >
        {repositoryPath}
      </button>
      <span className="status-spacer" />
      {updatedAt && (
        <span title={updatedAt.toLocaleString(locale)}>
          {t("pipelines.updatedAt", {
            time: updatedAt.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
          })}
        </span>
      )}
      {children}
      <Icon name="folder-git-2" size={12} />
      <span>{t("repository.local")}</span>
    </footer>
  );
}
