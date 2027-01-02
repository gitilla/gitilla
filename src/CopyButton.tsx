import { useEffect, useState } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";

export default function CopyButton({
  value,
  label,
  children,
}: {
  value: string;
  label: string;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 3000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  return (
    <>
      <button
        type="button"
        className={children ? "copy-value" : "icon-button copy-button"}
        aria-label={label}
        title={label}
        onClick={async (event) => {
          event.stopPropagation();
          try {
            await navigator.clipboard.writeText(value);
            setFeedback(t("fileStatus.copied"));
          } catch {
            setFeedback(t("copy.failed"));
          }
        }}
      >
        {children ?? <Icon name="copy" size={12} />}
      </button>
      {feedback && (
        <span className="sr-only" role="status">
          {feedback}
        </span>
      )}
    </>
  );
}
