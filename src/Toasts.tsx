import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import "./Toasts.css";

export type Toast = {
  id: number;
  text: string;
  title?: string;
  error?: boolean;
  duration?: number | null;
  action?: { label: string; run: () => void };
};
let nextId = 0;
let current: Toast[] = [];
const listeners = new Set<(toasts: Toast[]) => void>();
function publish(toasts: Toast[]) {
  current = toasts;
  listeners.forEach((listener) => listener(current));
}
export function dismissToast(id: number) {
  publish(current.filter((toast) => toast.id !== id));
}
/** A null duration allows recovery details to remain available for copying. */
export function showToast(toast: Omit<Toast, "id">) {
  const id = ++nextId;
  publish([...current.slice(-2), { ...toast, id }]);
  const timeout = toast.error
    ? null
    : toast.duration === undefined
      ? toast.action
        ? 8000
        : 3000
      : toast.duration;
  if (timeout !== null) window.setTimeout(() => dismissToast(id), timeout);
  return id;
}

let stackElement: HTMLElement | undefined;
/** Every bottom-left notification renders here, so they stack instead of overlapping. */
export function ToastSlot({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return <>{children}</>;
  if (!stackElement) {
    stackElement = document.createElement("div");
    stackElement.className = "toast-stack";
    document.body.append(stackElement);
  }
  return createPortal(children, stackElement);
}

export default function Toasts() {
  const { t, message } = useI18n();
  const [toasts, setToasts] = useState(current);
  useEffect(() => {
    listeners.add(setToasts);
    return () => {
      listeners.delete(setToasts);
    };
  }, []);
  return (
    <ToastSlot>
      <div className="toast-list" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`toast${toast.error ? " toast-error" : ""}${toast.title ? " toast-detailed" : ""}`}
            role={toast.error ? "alert" : undefined}
          >
            <Icon name={toast.error ? "info" : "circle-check"} size={14} />
            {toast.title ? (
              <div className="toast-body">
                <strong>{message(toast.title)}</strong>
                <p>{message(toast.text)}</p>
              </div>
            ) : (
              <span>{message(toast.text)}</span>
            )}
            {toast.action && (
              <button
                className="toast-action"
                onClick={() => {
                  dismissToast(toast.id);
                  toast.action!.run();
                }}
              >
                {t(toast.action.label)}
              </button>
            )}
            <button
              className="icon-button"
              aria-label={t("common.close")}
              title={t("common.close")}
              onClick={() => dismissToast(toast.id)}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
      </div>
    </ToastSlot>
  );
}
