import { useLayoutEffect, useRef, type RefObject } from "react";
import type { WorktreeChanges } from "./worktree";

type Position = { rect: DOMRect; ghost: HTMLElement; group: string; path: string };
const key = (group: string, path: string) => JSON.stringify([group, path]);
function visibleRows(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(".file-row")).filter((row) => {
    const viewport = row.closest(".file-group-content")?.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    return row.offsetParent !== null && !!viewport && rect.bottom > viewport.top && rect.top < viewport.bottom;
  });
}

export default function useFileMotion(panel: RefObject<HTMLElement | null>, changes: WorktreeChanges | null) {
  const previous = useRef<Map<string, Position> | null>(null);
  const moving = useRef<{ paths: Set<string>; group: string } | null>(null);
  const running = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = null;
    const movement = moving.current;
    moving.current = null;
    if (!before || !panel.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const rows = visibleRows(panel.current);
    const destinations = new Map<string, DOMRect>();
    for (const row of rows) {
      const button = row.querySelector<HTMLElement>(".changed-file")!;
      const group = button.dataset.fileGroup!, path = button.dataset.filePath!;
      const rect = row.getBoundingClientRect();
      if (movement?.paths.has(path) && group !== movement.group) destinations.set(path, rect);
      const old = before.get(key(group, path));
      const y = old ? old.rect.top - rect.top : 6;
      if (y || !old) {
        const animation = row.animate([{ transform: `translateY(${y}px)`, opacity: old ? 1 : .25 }, { transform: "translateY(0)", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
        running.current.push(animation);
      }
    }
    let ghosts = 0;
    for (const old of before.values()) {
      if (!movement?.paths.has(old.path) || old.group !== movement.group || ghosts >= 12) continue;
      const destination = destinations.get(old.path);
      const ghost = old.ghost;
      ghost.className = "stage-moving-file";
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      Object.assign(ghost.style, { position: "fixed", top: `${old.rect.top}px`, left: `${old.rect.left}px`, width: `${old.rect.width}px`, height: `${old.rect.height}px`, pointerEvents: "none", zIndex: "1000", margin: "0" });
      document.body.appendChild(ghost);
      const animation = ghost.animate([{ transform: "translate(0,0)", opacity: .85 }, { transform: `translate(${destination ? destination.left - old.rect.left : 0}px,${destination ? destination.top - old.rect.top : -8}px)`, opacity: 0 }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" });
      animation.onfinish = () => ghost.remove();
      animation.oncancel = () => ghost.remove();
      running.current.push(animation);
      ghosts++;
    }
    running.current = running.current.filter((animation) => animation.playState !== "finished");
  }, [changes, panel]);
  useLayoutEffect(() => () => { for (const animation of running.current) animation.cancel(); }, []);
  return (paths: string[], group: string) => {
    for (const animation of running.current) animation.cancel();
    running.current = [];
    if (!panel.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    moving.current = { paths: new Set(paths), group };
    previous.current = new Map(visibleRows(panel.current).map((row) => {
      const button = row.querySelector<HTMLElement>(".changed-file")!;
      const group = button.dataset.fileGroup!, path = button.dataset.filePath!;
      return [key(group, path), { rect: row.getBoundingClientRect(), ghost: row.cloneNode(true) as HTMLElement, group, path }];
    }));
  };
}
