import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const DESKTOP_NOTIFICATION_CLICK_EVENT = "gitilla-notification-click";

export type DesktopNotificationAction = {
  kind: "pipeline";
  provider: "gitlab" | "forgejo";
  repositoryPath: string;
  remote?: string;
  instance?: string;
  pipelineId: number;
  jobId?: number | null;
};

export function serializeNotificationAction(action: DesktopNotificationAction): string {
  return JSON.stringify({
    kind: action.kind,
    provider: action.provider,
    repositoryPath: action.repositoryPath,
    ...(action.remote ? { remote: action.remote } : {}),
    ...(action.instance ? { instance: action.instance } : {}),
    pipelineId: action.pipelineId,
    ...(typeof action.jobId === "number" && Number.isSafeInteger(action.jobId) && action.jobId > 0
      ? { jobId: action.jobId }
      : {}),
  });
}

export function parseNotificationAction(raw: string): DesktopNotificationAction | null {
  if (!raw || typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Record<string, unknown>;
  if (value.kind !== "pipeline") return null;
  if (value.provider !== "gitlab" && value.provider !== "forgejo") return null;
  if (typeof value.repositoryPath !== "string" || !value.repositoryPath.trim()) return null;
  if (
    typeof value.pipelineId !== "number" ||
    !Number.isSafeInteger(value.pipelineId) ||
    value.pipelineId <= 0
  ) {
    return null;
  }
  const remote = typeof value.remote === "string" && value.remote.trim() ? value.remote : undefined;
  const instance =
    typeof value.instance === "string" && value.instance.trim() ? value.instance : undefined;
  const jobId =
    typeof value.jobId === "number" && Number.isSafeInteger(value.jobId) && value.jobId > 0
      ? value.jobId
      : null;
  return {
    kind: "pipeline",
    provider: value.provider,
    repositoryPath: value.repositoryPath,
    remote,
    instance,
    pipelineId: value.pipelineId,
    jobId,
  };
}

export function sendDesktopNotification(options: {
  title: string;
  body: string;
  critical?: boolean;
  actionLabel?: string;
  action?: DesktopNotificationAction;
  onClick?: () => void;
  onError?: (error: unknown) => void;
}) {
  if (typeof window === "undefined") return;
  if (isTauri()) {
    void invoke("send_desktop_notification", {
      title: options.title,
      body: options.body,
      urgency: options.critical ? "critical" : "normal",
      actionLabel: options.actionLabel ?? null,
      payload: options.action ? serializeNotificationAction(options.action) : null,
    }).catch((error) => options.onError?.(error));
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      const notification = new Notification(options.title, { body: options.body });
      if (options.onClick) {
        notification.onclick = () => {
          window.focus();
          options.onClick?.();
          notification.close();
        };
      }
    } catch {
      /* Ignore browser notification restrictions. */
    }
  }
}

export function subscribeDesktopNotificationClicks(
  onAction: (action: DesktopNotificationAction) => void,
): () => void {
  if (typeof window === "undefined" || !isTauri()) return () => {};
  let active = true;
  let unlisten: (() => void) | undefined;
  const dispatch = (raw: string) => {
    if (!active) return;
    const action = parseNotificationAction(raw);
    if (action) onAction(action);
  };
  void listen<string>(DESKTOP_NOTIFICATION_CLICK_EVENT, ({ payload }) => dispatch(payload))
    .then((stop) => {
      if (!active) {
        stop();
        return;
      }
      unlisten = stop;
      return invoke<string[]>("take_pending_notification_clicks")
        .then((pending) => {
          for (const raw of pending) dispatch(raw);
        })
        .catch(() => undefined);
    })
    .catch(() => undefined);
  return () => {
    active = false;
    unlisten?.();
  };
}
