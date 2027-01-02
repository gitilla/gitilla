import { useId, useState, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";

type Position = { left: number; top: number };

// A tooltip anchored to its trigger, shown on hover and on keyboard focus. The trigger sits inside
// a wrapper because WebKit, which Tauri uses on macOS, reports no pointer events for a disabled
// button: the wrapper receives them instead, so a disabled action still explains itself.
export function Tooltip({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const [position, setPosition] = useState<Position | null>(null);
  const show = (event: SyntheticEvent<HTMLElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    setPosition({
      left: Math.max(28, Math.min(window.innerWidth - 28, bounds.left + bounds.width / 2)),
      top: bounds.bottom + 34 < window.innerHeight ? bounds.bottom + 7 : bounds.top - 32,
    });
  };
  return (
    <span
      className={`tooltip-anchor ${className}`}
      onMouseEnter={show}
      onMouseLeave={() => setPosition(null)}
      onFocus={show}
      onBlur={() => setPosition(null)}
      onClick={() => setPosition(null)}
    >
      {children}
      {position &&
        createPortal(
          <span className="app-tooltip" id={id} role="tooltip" style={position}>
            {label}
          </span>,
          document.body,
        )}
    </span>
  );
}
