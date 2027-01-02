import { useLayoutEffect, useRef, type RefObject } from "react";
import type { WorktreeChanges } from "./worktree";

type Position = { rect: DOMRect; ghost: HTMLElement; group: string; path: string };
const key = (group: string, path: string) => JSON.stringify([group, path]);
const otherGroup = (group: string) => (group === "staged" ? "unstaged" : "staged");
const folderRow = (panel: HTMLElement, group: string, path: string) =>
  panel.querySelector<HTMLElement>(
    `.file-folder[data-file-group="${group}"][data-folder-path="${CSS.escape(path)}"]`,
  );
function visibleRows(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(".file-row")).filter((row) => {
    const viewport = row.closest(".file-group-content")?.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    return (
      row.offsetParent !== null &&
      !!viewport &&
      rect.bottom > viewport.top &&
      rect.top < viewport.bottom
    );
  });
}

export default function useFileMotion(
  panel: RefObject<HTMLElement | null>,
  changes: WorktreeChanges | null,
) {
  const previous = useRef<Map<string, Position> | null>(null);
  const moving = useRef<{ paths: Set<string>; group: string } | null>(null);
  // A folder action moves the folder row itself, whose files are usually hidden inside a collapsed folder.
  const movingFolder = useRef<{
    rect: DOMRect;
    ghost: HTMLElement;
    group: string;
    path: string;
  } | null>(null);
  const focusFolder = useRef<{ group: string; path: string } | null>(null);
  const running = useRef<Animation[]>([]);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = null;
    const movement = moving.current;
    moving.current = null;
    const folder = movingFolder.current;
    movingFolder.current = null;
    const focus = focusFolder.current;
    focusFolder.current = null;
    if (!before || !panel.current) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (
      restoreFocus.current &&
      (document.activeElement === document.body || panel.current.contains(document.activeElement))
    ) {
      // The folder just staged is now in the other list: keep the keyboard there instead of losing focus.
      const moved = focus
        ? folderRow(panel.current, otherGroup(focus.group), focus.path)?.querySelector<HTMLElement>(
            ":scope > details > summary",
          )
        : null;
      const selected =
        moved?.offsetParent !== null
          ? moved
          : panel.current.querySelector<HTMLButtonElement>('.changed-file[aria-pressed="true"]');
      selected?.focus({ preventScroll: true });
      selected?.scrollIntoView({ block: "nearest" });
    }
    restoreFocus.current = false;
    if (reduced) return;
    const rows = visibleRows(panel.current);
    const destinations = new Map<string, DOMRect>();
    for (const row of rows) {
      const button = row.querySelector<HTMLElement>(".changed-file")!;
      const group = button.dataset.fileGroup!,
        path = button.dataset.filePath!;
      const rect = row.getBoundingClientRect();
      if (movement?.paths.has(path) && group !== movement.group) {
        destinations.set(path, rect);
        const color = getComputedStyle(row).getPropertyValue("--accent-border");
        running.current.push(
          row.animate(
            [
              { boxShadow: `inset 3px 0 ${color}`, backgroundColor: "var(--selected)" },
              { boxShadow: "inset 0 0 transparent", backgroundColor: "transparent" },
            ],
            { duration: 420, easing: "ease-out" },
          ),
        );
      }
      const old = before.get(key(group, path));
      const y = old ? old.rect.top - rect.top : 6;
      if (y || !old) {
        const animation = row.animate(
          [
            { transform: `translateY(${y}px)`, opacity: old ? 1 : 0.25 },
            { transform: "translateY(0)", opacity: 1 },
          ],
          { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
        running.current.push(animation);
      }
    }
    let ghosts = 0;
    for (const old of before.values()) {
      if (!movement?.paths.has(old.path) || old.group !== movement.group || ghosts >= 12) continue;
      // A folder action already moves the whole subtree in one ghost.
      if (folder && old.path.startsWith(`${folder.path}/`)) continue;
      const destination = destinations.get(old.path);
      const ghost = old.ghost;
      ghost.className = "stage-moving-file";
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      Object.assign(ghost.style, {
        position: "fixed",
        top: `${old.rect.top}px`,
        left: `${old.rect.left}px`,
        width: `${old.rect.width}px`,
        height: `${old.rect.height}px`,
        pointerEvents: "none",
        zIndex: "1000",
        margin: "0",
      });
      document.body.appendChild(ghost);
      const animation = ghost.animate(
        [
          { transform: "translate(0,0)", opacity: 0.85 },
          { offset: 0.7, opacity: 0.65 },
          {
            transform: `translate(${destination ? destination.left - old.rect.left : 0}px,${destination ? destination.top - old.rect.top : -8}px)`,
            opacity: 0,
          },
        ],
        { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
      animation.onfinish = () => ghost.remove();
      animation.oncancel = () => ghost.remove();
      running.current.push(animation);
      ghosts++;
    }
    if (folder && movement) {
      const destination = folderRow(
        panel.current,
        otherGroup(movement.group),
        folder.path,
      )?.querySelector<HTMLElement>(":scope > details > summary");
      const rect =
        destination && destination.offsetParent !== null
          ? destination.getBoundingClientRect()
          : null;
      const ghost = folder.ghost;
      ghost.className = "file-folder stage-moving-file";
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      Object.assign(ghost.style, {
        position: "fixed",
        top: `${folder.rect.top}px`,
        left: `${folder.rect.left}px`,
        width: `${folder.rect.width}px`,
        maxHeight: "260px",
        overflow: "hidden",
        pointerEvents: "none",
        zIndex: "1000",
        margin: "0",
      });
      document.body.appendChild(ghost);
      const animation = ghost.animate(
        [
          { transform: "translate(0,0)", opacity: 0.85 },
          { offset: 0.7, opacity: 0.65 },
          {
            transform: `translate(${rect ? rect.left - folder.rect.left : 0}px,${rect ? rect.top - folder.rect.top : -8}px)`,
            opacity: 0,
          },
        ],
        { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
      animation.onfinish = () => ghost.remove();
      animation.oncancel = () => ghost.remove();
      running.current.push(animation);
    }
    running.current = running.current.filter((animation) => animation.playState !== "finished");
  }, [changes, panel]);
  useLayoutEffect(
    () => () => {
      for (const animation of running.current) animation.cancel();
    },
    [],
  );
  return (paths: string[], group: string, folder?: string) => {
    for (const animation of running.current) animation.cancel();
    running.current = [];
    if (!panel.current) return;
    restoreFocus.current = !!document.activeElement?.closest(
      ".file-row, .group-stage-action, .folder-stage-action",
    );
    moving.current = { paths: new Set(paths), group };
    previous.current = new Map(
      visibleRows(panel.current).map((row) => {
        const button = row.querySelector<HTMLElement>(".changed-file")!;
        const group = button.dataset.fileGroup!,
          path = button.dataset.filePath!;
        return [
          key(group, path),
          {
            rect: row.getBoundingClientRect(),
            ghost: row.cloneNode(true) as HTMLElement,
            group,
            path,
          },
        ];
      }),
    );
    const row = folder ? folderRow(panel.current, group, folder) : null;
    const summary = row?.querySelector<HTMLElement>(":scope > details > summary");
    // The ghost carries the folder and the files it shows, so the whole subtree is seen moving.
    const ghost = row && summary ? (row.cloneNode(true) as HTMLElement) : null;
    if (ghost) {
      ghost.querySelectorAll("details").forEach((details) => {
        details.open = true;
      });
      ghost
        .querySelectorAll<HTMLElement>(".folder-stage-action")
        .forEach((button) => button.remove());
    }
    movingFolder.current =
      ghost && summary && folder
        ? { rect: summary.getBoundingClientRect(), ghost, group, path: folder }
        : null;
    focusFolder.current = folder ? { group, path: folder } : null;
  };
}
