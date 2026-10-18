import { useEffect, useRef } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./WorkspaceControls";
import type { RepositoryTab } from "./repositorySession";

export default function RepositoryTabs({ tabs, activePath, showOpen, busy, busyPaths, onSelect, onClose }: {
  tabs: RepositoryTab[]; activePath: string | null; showOpen: boolean; busy: boolean; busyPaths: Set<string>;
  onSelect: (path: string) => void; onClose: (path: string) => void;
}) {
  const { t } = useI18n();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => { if (activePath) buttons.current.get(activePath)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [activePath]);
  return <nav className="repository-tabs" role="tablist" aria-orientation="horizontal" aria-label={t("Repository aperti")}>
    {tabs.map(({ repository }, index) => <div className="repository-tab-item" role="presentation" data-active={repository.path === activePath && !showOpen} key={repository.path}>
      <button ref={(node) => { if (node) buttons.current.set(repository.path, node); else buttons.current.delete(repository.path); }} id={`repository-tab-${index}`} className="repository-tab" role="tab" aria-selected={repository.path === activePath && !showOpen} aria-controls={`repository-panel-${index}`} tabIndex={repository.path === activePath ? 0 : -1} title={repository.path} disabled={busy} onClick={() => onSelect(repository.path)} onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
        const path = tabs[target].repository.path;
        onSelect(path); buttons.current.get(path)?.focus({ preventScroll: true });
      }}><Icon name="folder-git-2" /><span>{repository.name}</span></button>
      {repository.path === activePath && !showOpen && <span id="workspace-branch-slot" className="tab-branch-slot" />}
      <button className="icon-button close-repository-tab" tabIndex={repository.path === activePath ? 0 : -1} disabled={busy || busyPaths.has(repository.path)} aria-label={t("Chiudi repository {name}", { name: repository.name })} title={busyPaths.has(repository.path) ? t("Attendi il completamento dell’operazione") : t("Chiudi repository {name}", { name: repository.name })} onClick={() => {
        const next = repository.path === activePath ? tabs[index + 1]?.repository.path ?? tabs[index - 1]?.repository.path : activePath;
        onClose(repository.path);
        requestAnimationFrame(() => { if (next) buttons.current.get(next)?.focus({ preventScroll: true }); });
      }}><Icon name="x" size={12} /></button>
    </div>)}
  </nav>;
}
