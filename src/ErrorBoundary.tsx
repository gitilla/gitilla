import { Component, type ErrorInfo, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import { logEntry } from "./diagnostics";
import "./ErrorBoundary.css";

// Keeps a crash inside one panel from blanking the whole window.
export default class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: unknown; fullScreen?: boolean },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
    logEntry({
      level: "error",
      category: "render",
      message: `${error.stack || error.message || String(error)}${info.componentStack ?? ""}`,
    });
  }
  componentDidUpdate(previous: { resetKey?: unknown }) {
    // A different selection gets a fresh attempt instead of the old error.
    if (this.state.error && previous.resetKey !== this.props.resetKey)
      this.setState({ error: null });
  }
  render() {
    return this.state.error ? (
      <ErrorFallback
        error={this.state.error}
        fullScreen={this.props.fullScreen}
        onRetry={() => this.setState({ error: null })}
      />
    ) : (
      this.props.children
    );
  }
}

function ErrorFallback({
  error,
  fullScreen,
  onRetry,
}: {
  error: Error;
  fullScreen?: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className={`error-boundary${fullScreen ? " error-boundary-full" : ""}`} role="alert">
      <Icon name="info" size={20} />
      <strong>{t("errorBoundary.title")}</strong>
      <p>{t("errorBoundary.description")}</p>
      <details>
        <summary>{t("errorBoundary.details")}</summary>
        <code>{error.message || String(error)}</code>
      </details>
      <button type="button" onClick={onRetry}>
        {t("common.retry")}
      </button>
    </div>
  );
}
