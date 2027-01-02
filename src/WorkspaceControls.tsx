import { useId, useState, type ComponentProps, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import icons from "./assets/icons.svg";
import { useI18n } from "./i18n";

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} aria-hidden="true">
      <use href={`${icons}#${name}`} />
    </svg>
  );
}

export function WipButton({
  label,
  icon,
  className = "",
  ...props
}: { label: string; icon?: string; className?: string } & Omit<
  ComponentProps<"span">,
  "children"
>) {
  const { t } = useI18n();
  const tooltip = useId();
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const showTooltip = (event: SyntheticEvent<HTMLSpanElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    setPosition({
      left: Math.max(28, Math.min(window.innerWidth - 28, bounds.left + bounds.width / 2)),
      top: bounds.bottom + 40 < window.innerHeight ? bounds.bottom + 7 : bounds.top - 32,
    });
  };
  return (
    <span
      {...props}
      className={`wip-control ${className}`}
      tabIndex={0}
      title={t("common.wip")}
      aria-label={label}
      aria-describedby={position ? tooltip : undefined}
      onMouseEnter={showTooltip}
      onMouseLeave={(event) => {
        if (!event.currentTarget.contains(document.activeElement)) setPosition(null);
      }}
      onFocus={showTooltip}
      onBlur={() => setPosition(null)}
    >
      <button type="button" disabled tabIndex={-1}>
        {icon && <Icon name={icon} />}
        <span className="control-label">{label}</span>
      </button>
      {position &&
        createPortal(
          <span className="wip-tooltip" id={tooltip} role="tooltip" style={position}>
            {t("common.wip")}
          </span>,
          document.body,
        )}
    </span>
  );
}

export function GraphVisibilityButton({
  visible,
  label,
  onToggle,
}: {
  visible: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="graph-visibility-toggle"
      aria-label={label}
      title={label}
      aria-pressed={visible}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
    >
      <Icon name={visible ? "eye" : "eye-off"} size={14} />
    </button>
  );
}
