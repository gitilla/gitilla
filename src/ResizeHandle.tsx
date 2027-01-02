import { useRef } from "react";

export function resizedValue(value: number, delta: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value + delta));
}

export default function ResizeHandle({
  label,
  orientation,
  value,
  min,
  max,
  onChange,
  reverse = false,
  className = "",
  hidden = false,
}: {
  label: string;
  orientation: "horizontal" | "vertical";
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  reverse?: boolean;
  className?: string;
  hidden?: boolean;
}) {
  const drag = useRef<{ position: number; value: number; total: number } | null>(null);
  const horizontal = orientation === "horizontal";
  return (
    <div
      className={`workspace-resizer ${className}`}
      role="separator"
      aria-label={label}
      aria-orientation={orientation}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`${Math.round(value)}%`}
      tabIndex={0}
      hidden={hidden}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
        const total = horizontal ? bounds.height : bounds.width;
        if (!total) return;
        event.preventDefault();
        event.currentTarget.parentElement!.dataset.resizing = "true";
        drag.current = { position: horizontal ? event.clientY : event.clientX, value, total };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const delta =
          (((horizontal ? event.clientY : event.clientX) - drag.current.position) /
            drag.current.total) *
          100 *
          (reverse ? -1 : 1);
        onChange(resizedValue(drag.current.value, delta, min, max));
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onLostPointerCapture={(event) => {
        drag.current = null;
        delete event.currentTarget.parentElement!.dataset.resizing;
        // A handle left focused after a drag turns :focus-visible on the next key press and paints a full-height accent strip.
        if (document.activeElement === event.currentTarget) event.currentTarget.blur();
      }}
      onKeyDown={(event) => {
        const backward = horizontal ? "ArrowUp" : "ArrowLeft";
        const forward = horizontal ? "ArrowDown" : "ArrowRight";
        if (![backward, forward, "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        onChange(
          event.key === "Home"
            ? min
            : event.key === "End"
              ? max
              : resizedValue(
                  value,
                  (event.key === backward ? -2 : 2) * (reverse ? -1 : 1),
                  min,
                  max,
                ),
        );
      }}
    />
  );
}
