import { useEffect, useState } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import "./Toasts.css";

export type Toast = { id: number; text: string; error?: boolean; action?: { label: string; run: () => void } };
let nextId = 0;
let current: Toast[] = [];
const listeners = new Set<(toasts: Toast[]) => void>();
function publish(toasts: Toast[]) { current = toasts; listeners.forEach((listener) => listener(current)); }
export function dismissToast(id: number) { publish(current.filter((toast) => toast.id !== id)); }
/** One place for operation feedback; actions such as Undo stay available a little longer. */
export function showToast(toast: Omit<Toast, "id">) {
  const id = ++nextId;
  publish([...current.slice(-2), { ...toast, id }]);
  window.setTimeout(() => dismissToast(id), toast.action || toast.error ? 8000 : 3000);
  return id;
}

export default function Toasts() {
  const { t, message } = useI18n();
  const [toasts, setToasts] = useState(current);
  useEffect(() => { listeners.add(setToasts); return () => { listeners.delete(setToasts); }; }, []);
  return <div className="toast-stack" role="status" aria-live="polite">{toasts.map((toast) => <div key={toast.id} className={`toast${toast.error ? " toast-error" : ""}`}>
    <Icon name={toast.error ? "info" : "circle-check"} size={14} /><span>{message(toast.text)}</span>
    {toast.action && <button className="toast-action" onClick={() => { dismissToast(toast.id); toast.action!.run(); }}>{t(toast.action.label)}</button>}
    <button className="icon-button" aria-label={t("Chiudi")} onClick={() => dismissToast(toast.id)}><Icon name="x" size={12} /></button>
  </div>)}</div>;
}
