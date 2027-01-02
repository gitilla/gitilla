import { useI18n } from "./i18n";
import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { moveRailItem, railItems, setRailOrder, useRailOrder, type RailItem } from "./railOrder";
import { Icon } from "./WorkspaceControls";
import KeyboardHelp from "./KeyboardHelp";

type NavigationRailProps = {
  onViewClick: (event: MouseEvent<HTMLElement>) => void;
  onSettings?: () => void;
  children: (item: RailItem, props: ReturnType<typeof railItemProps>) => ReactNode;
};
type RailDrop = { item: RailItem; target: RailItem | null; after: boolean };
function railItemProps(item: RailItem, railDrop: RailDrop | null) {
  return {
    "data-rail-item": item,
    "data-rail-drop":
      railDrop?.item === item
        ? "source"
        : railDrop?.target === item && railDrop.target !== railDrop.item
          ? railDrop.after
            ? "after"
            : "before"
          : undefined,
    "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
  };
}

export function NavigationRail({ onViewClick, onSettings, children }: NavigationRailProps) {
  const { t } = useI18n();
  const railOrder = useRailOrder();
  const railDrag = useRef<{
    item: RailItem;
    pointer: number;
    y: number;
    active: boolean;
    target: RailItem | null;
    after: boolean;
  } | null>(null);
  const railDragged = useRef(false);
  const [railDrop, setRailDrop] = useState<RailDrop | null>(null);
  // Activity bar entries are reordered by dragging them along the rail, or with Alt+↑ / ↓ from the keyboard.
  function railItemAt(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>("[data-rail-item]") : null;
  }
  function startRailDrag(event: ReactPointerEvent<HTMLElement>) {
    const element = railItemAt(event.target);
    if (event.button !== 0 || !element) return;
    railDragged.current = false;
    railDrag.current = {
      item: element.dataset.railItem as RailItem,
      pointer: event.pointerId,
      y: event.clientY,
      active: false,
      target: null,
      after: false,
    };
  }
  function moveRailDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = railDrag.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (!drag.active) {
      if (Math.abs(event.clientY - drag.y) < 6) return;
      drag.active = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const entries = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[data-rail-item]"),
    );
    const target =
      entries.find((entry) => event.clientY < entry.getBoundingClientRect().bottom + 9) ??
      entries[entries.length - 1];
    const bounds = target?.getBoundingClientRect();
    drag.target = (target?.dataset.railItem as RailItem | undefined) ?? null;
    drag.after = !!bounds && event.clientY > bounds.top + bounds.height / 2;
    setRailDrop({ item: drag.item, target: drag.target, after: drag.after });
  }
  function endRailDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = railDrag.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    railDrag.current = null;
    setRailDrop(null);
    if (!drag.active) return;
    railDragged.current = true;
    requestAnimationFrame(() => {
      railDragged.current = false;
    });
    if (drag.target && drag.target !== drag.item) {
      setRailOrder(moveRailItem(railOrder, drag.item, drag.target, drag.after));
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }
  function cancelRailDrag() {
    railDrag.current = null;
    setRailDrop(null);
  }
  function railKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    const element = railItemAt(event.target);
    if (event.key === "Escape" && railDrag.current?.active) {
      event.preventDefault();
      event.stopPropagation();
      const pointer = railDrag.current.pointer;
      cancelRailDrag();
      if (event.currentTarget.hasPointerCapture(pointer)) {
        event.currentTarget.releasePointerCapture(pointer);
      }
      return;
    }
    if (
      !element ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !["ArrowUp", "ArrowDown"].includes(event.key)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const item = element.dataset.railItem as RailItem,
      rail = event.currentTarget;
    const shown = Array.from(rail.querySelectorAll<HTMLElement>("[data-rail-item]")).map(
      (entry) => entry.dataset.railItem as RailItem,
    );
    const next = shown[shown.indexOf(item) + (event.key === "ArrowUp" ? -1 : 1)];
    if (next) {
      setRailOrder(moveRailItem(railOrder, item, next, event.key === "ArrowDown"));
    }
    requestAnimationFrame(() =>
      rail.querySelector<HTMLElement>(`[data-rail-item="${item}"]`)?.focus(),
    );
  }
  return (
    <nav
      className="navigation-rail"
      data-grouped={railOrder.every((item, index) => item === railItems[index]) || undefined}
      aria-label={t("repository.mainNavigation")}
      onClickCapture={(event) => {
        if (railDragged.current) {
          railDragged.current = false;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        onViewClick(event);
      }}
      onPointerDown={startRailDrag}
      onPointerMove={moveRailDrag}
      onPointerUp={endRailDrag}
      onPointerCancel={cancelRailDrag}
      onLostPointerCapture={cancelRailDrag}
      onKeyDown={railKeyDown}
    >
      {railOrder.map((item) => children(item, railItemProps(item, railDrop)))}
      <div className="rail-spacer" />
      <KeyboardHelp />
      <button
        className="icon-button"
        onClick={() => onSettings?.()}
        aria-label={t("settings.title")}
        title={t("settings.title")}
      >
        <Icon name="settings-2" size={20} />
      </button>
    </nav>
  );
}
