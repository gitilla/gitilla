import type { MouseEvent, PointerEvent } from "react";

// Pointer-driven drag of a branch onto any [data-merge-target] (WebView HTML5 drag-and-drop is unreliable).
let drag: {
  x: number;
  y: number;
  active: boolean;
  over: boolean;
  label: string;
  onDrop: (x: number, y: number) => void;
} | null = null;
let ghost: HTMLElement | null = null;
let suppressClick = false;

// Hit-test by bounds: the graph's SVG lanes sit above the rows, so elementFromPoint can miss them.
function mark(active: boolean, x = NaN, y = NaN) {
  document.documentElement.classList.toggle("branch-dragging", active);
  if (!active) {
    ghost?.remove();
    ghost = null;
  }
  let over = false;
  document.querySelectorAll("[data-merge-target]").forEach((element) => {
    const bounds = element.getBoundingClientRect();
    const hit = x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    element.classList.toggle("merge-drop-over", hit);
    over ||= hit;
  });
  if (active && drag) {
    // A chip under the cursor says what dropping will do.
    ghost ??= document.body.appendChild(
      Object.assign(document.createElement("div"), {
        className: "branch-drag-ghost",
        textContent: drag.label,
      }),
    );
    ghost.style.transform = `translate(${x + 14}px, ${y + 14}px)`;
    ghost.classList.toggle("merge-drop-over", over);
  }
  return over;
}

export function branchDragHandlers(label: string, onDrop: (x: number, y: number) => void) {
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0) return;
      // Without this WebKit starts a native text drag and cancels the pointer stream.
      event.preventDefault();
      drag = { x: event.clientX, y: event.clientY, active: false, over: false, label, onDrop };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (!drag || (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6))
        return;
      drag.active = true;
      drag.over = mark(true, event.clientX, event.clientY);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const current = drag;
      drag = null;
      mark(false);
      suppressClick = !!current?.active;
      if (current?.active && current.over) current.onDrop(event.clientX, event.clientY);
    },
    onPointerCancel() {
      drag = null;
      mark(false);
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
