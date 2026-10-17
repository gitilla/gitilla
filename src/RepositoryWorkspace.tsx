import { useEffect, useRef, useState } from "react";
import HistoryGraph from "./HistoryGraph";
import WorktreePanel from "./WorktreePanel";
import DiffPanel from "./DiffPanel";
import type { FileSelection } from "./worktree";
import { ignoresShortcuts, nextItemIndex } from "./keyboard";

export default function RepositoryWorkspace({ repositoryPath, refreshRevision, onRefresh }: { repositoryPath: string; refreshRevision: number; onRefresh: () => void }) {
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const [mode, setMode] = useState<"inline" | "split">("split");
  const workspace = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const root = workspace.current;
      if (!root?.offsetParent || event.defaultPrevented || ignoresShortcuts(event.target)) return;
      const key = event.key.toLowerCase();
      const focusGraph = () => { setSelection(null); requestAnimationFrame(() => (root.querySelector<HTMLButtonElement>('.commit-select[aria-pressed="true"]') ?? root.querySelector<HTMLElement>(".graph-scroll"))?.focus({ preventScroll: true })); };
      const files = () => Array.from(root.querySelectorAll<HTMLButtonElement>(".changed-file"));
      const openFile = (row: HTMLButtonElement | undefined) => {
        if (!row) return;
        row.click();
        requestAnimationFrame(() => { row.focus({ preventScroll: true }); row.scrollIntoView({ block: "nearest" }); });
      };
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && (key === "1" || key === "2")) {
        event.preventDefault();
        if (key === "1") focusGraph();
        else openFile(files().find((row) => row.dataset.filePath === selection?.path && row.dataset.fileGroup === selection?.group) ?? files()[0]);
        return;
      }
      if (event.metaKey || event.ctrlKey) return;
      if (event.altKey && ["arrowup", "arrowdown"].includes(key) && selection) {
        event.preventDefault();
        const scroll = root.querySelector<HTMLElement>(".diff-scroll");
        if (scroll) {
          const positions = Array.from(scroll.querySelectorAll<HTMLElement>(".diff-hunk")).map((hunk) => hunk.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop);
          const position = key === "arrowdown" ? positions.find((top) => top > scroll.scrollTop + 2) : positions.reverse().find((top) => top < scroll.scrollTop - 2);
          if (position !== undefined) scroll.scrollTo({ top: position });
        }
        return;
      }
      if (event.altKey || event.shiftKey) return;
      const inFiles = event.target instanceof Element && !!event.target.closest(".changes-panel");
      const inFolder = event.target instanceof Element && !!event.target.closest("summary");
      if ((key === "escape" || key === "arrowleft" || key === "h") && selection && !inFolder) { event.preventDefault(); focusGraph(); }
      else if ((key === "arrowright" || key === "l") && !inFolder && !selection) { event.preventDefault(); openFile(files()[0]); }
      else if (selection && !inFiles && ["arrowup", "arrowdown", "j", "k"].includes(key)) {
        if ((selection.paths?.length ?? 1) > 1) return;
        event.preventDefault();
        const rows = files();
        const index = rows.findIndex((row) => row.dataset.filePath === selection.path && row.dataset.fileGroup === selection.group);
        openFile(rows[nextItemIndex(index, rows.length, key === "arrowup" || key === "k")]);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [selection]);
  return <div className="repository-content" ref={workspace}>
    <div className="workspace-history" hidden={!!selection}><HistoryGraph repositoryPath={repositoryPath} refreshRevision={refreshRevision} onRefresh={onRefresh} /></div>
    {selection && <DiffPanel key={`${selection.group}:${selection.path}`} repositoryPath={repositoryPath} selection={selection} refreshRevision={refreshRevision} mode={mode} onModeChange={setMode} onClose={() => setSelection(null)} />}
    <WorktreePanel repositoryPath={repositoryPath} refreshRevision={refreshRevision} onRefresh={onRefresh} selection={selection} setSelection={setSelection} />
  </div>;
}
