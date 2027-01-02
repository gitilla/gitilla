import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import Skeleton from "./Skeleton";
import { showToast } from "./Toasts";
import "./ActivityLog.css";

export type Activity = {
  id: number;
  operation: string;
  startedAt: number;
  durationMs: number | null;
  status: "running" | "success" | "error";
  exitCode: number | null;
  output: string;
  hooks: { name: string; exitCode: number | null; durationMs: number | null }[];
  hooksAvailable: boolean;
  truncated: boolean;
};

export default function ActivityLog({
  path,
  visible,
  refreshRevision,
  id,
  labelledBy,
}: {
  path: string;
  visible: boolean;
  refreshRevision: number;
  id?: string;
  labelledBy?: string;
}) {
  const { t, locale, message } = useI18n();
  const [entries, setEntries] = useState<Activity[] | null>(null);
  const [filter, setFilter] = useState<"all" | Activity["status"]>("all");
  const lastError = useRef("");
  useEffect(() => {
    if (!visible) return;
    let active = true,
      pending = false;
    const update = async () => {
      if (pending) return;
      pending = true;
      try {
        const entries = await invoke<Activity[]>("repository_activity", { path });
        if (active) {
          setEntries(entries);
          lastError.current = "";
        }
      } catch (error) {
        if (active && String(error) !== lastError.current) {
          lastError.current = String(error);
          showToast({
            text: t("activity.error.cannotRead", { error: String(error) }),
            error: true,
          });
        }
      } finally {
        pending = false;
      }
    };
    void update();
    const timer = window.setInterval(() => void update(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [path, visible, refreshRevision, t]);
  const status = (value: Activity["status"]) =>
    t(
      value === "running"
        ? "activity.status.running"
        : value === "success"
          ? "activity.status.completed"
          : "activity.status.failed",
    );
  const filters = ["all", "running", "success", "error"] as const;
  const filterLabel = {
    all: t("activity.filter.all"),
    running: t("activity.filter.running"),
    success: t("activity.filter.success"),
    error: t("activity.filter.error"),
  };
  const shown = entries?.filter((entry) => filter === "all" || entry.status === filter) ?? [];
  return (
    <div
      className="activity-log"
      id={id}
      role={labelledBy ? "tabpanel" : "region"}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : t("activity.title")}
      hidden={!visible}
    >
      <div className="activity-toolbar">
        <div className="activity-filters" role="group" aria-label={t("activity.filterLabel")}>
          {filters.map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {filterLabel[value]}
              {value !== "all" && entries ? (
                <span>{entries.filter((entry) => entry.status === value).length}</span>
              ) : null}
            </button>
          ))}
        </div>
        <span className="activity-spacer" />
        {entries && (
          <span className="activity-count">{t("activity.count", { count: shown.length })}</span>
        )}
      </div>
      <p className="activity-note">
        <Icon name="info" size={13} />
        {t("activity.description")}
      </p>
      {!entries ? (
        <Skeleton rows={3} label={t("activity.loading")} />
      ) : !shown.length ? (
        <p className="activity-empty">
          {t(entries.length ? "activity.emptyFiltered" : "activity.empty")}
        </p>
      ) : (
        <ol>
          {shown.map((entry) => (
            <li key={entry.id} className={`activity-entry activity-${entry.status}`}>
              <details>
                <summary>
                  <Icon name="chevron-down" />
                  <Icon
                    name={
                      entry.status === "error"
                        ? "info"
                        : entry.status === "success"
                          ? "circle-check"
                          : "refresh-cw"
                    }
                  />
                  <code>{entry.operation}</code>
                  <span>{status(entry.status)}</span>
                  {entry.hooks.length > 0 && (
                    <span>{t("activity.hookLabel", { count: entry.hooks.length })}</span>
                  )}
                  <span className="activity-spacer" />
                  <time dateTime={new Date(entry.startedAt).toISOString()}>
                    {new Date(entry.startedAt).toLocaleTimeString(locale)}
                  </time>
                  {entry.durationMs !== null && (
                    <span>{t("activity.durationMs", { duration: entry.durationMs })}</span>
                  )}
                </summary>
                {entry.exitCode !== null && (
                  <p>{t("activity.exitCode", { code: entry.exitCode })}</p>
                )}
                <ul className="activity-hooks" aria-label={t("activity.hookActivity")}>
                  {entry.hooks.map((hook, index) => (
                    <li key={index}>
                      <code>{hook.name}</code>
                      <span>
                        {hook.exitCode === null
                          ? t(
                              entry.status === "running"
                                ? "activity.status.running"
                                : "activity.outcomeUnavailable",
                            )
                          : status(hook.exitCode === 0 ? "success" : "error")}
                      </span>
                      {hook.exitCode !== null && (
                        <span>{t("activity.exitCode", { code: hook.exitCode })}</span>
                      )}
                      {hook.durationMs !== null && (
                        <span>{t("activity.durationMs", { duration: hook.durationMs })}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {!entry.hooks.length && (
                  <p>
                    {t(
                      !entry.hooksAvailable
                        ? "activity.hookDataUnavailable"
                        : "activity.noHooksExecuted",
                    )}
                  </p>
                )}
                {entry.output && <pre>{message(entry.output)}</pre>}
                {entry.truncated && <p>{t("activity.outputTruncated")}</p>}
              </details>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
