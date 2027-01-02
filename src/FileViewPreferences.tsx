import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { Tooltip } from "./Tooltip";
import { Icon } from "./WorkspaceControls";

const storageKey = "gitilla.fileView";
const defaults = { tree: false, descending: false };
type FileView = typeof defaults;
const FileViewContext = createContext({ ...defaults, update: (_change: Partial<FileView>) => {} });

function readFileView(repositoryPath: string): FileView {
  try {
    // Migrate the active repository's view once, before its layout is rewritten.
    const raw =
      localStorage.getItem(storageKey) ?? localStorage.getItem(`gitilla.layout:${repositoryPath}`);
    const value = JSON.parse(raw ?? "null");
    return { tree: value?.tree === true, descending: value?.descending === true };
  } catch {
    return defaults;
  }
}

export function FileViewProvider({
  repositoryPath,
  children,
}: {
  repositoryPath: string;
  children: ReactNode;
}) {
  const [view, setView] = useState(() => readFileView(repositoryPath));
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(view));
    } catch {
      /* Keep the view in memory. */
    }
  }, [view]);
  return (
    <FileViewContext
      value={{ ...view, update: (change) => setView((current) => ({ ...current, ...change })) }}
    >
      {children}
    </FileViewContext>
  );
}

export const useFileView = () => useContext(FileViewContext);

export function FileViewControls() {
  const { t } = useI18n();
  const { tree, descending, update } = useFileView();
  return (
    <>
      <Tooltip label={descending ? t("changes.sort.descending") : t("changes.sort.ascending")}>
        <button
          className="icon-button sort-files"
          onClick={() => update({ descending: !descending })}
          aria-label={t("changes.sort.label", {
            direction: descending
              ? t("changes.sort.ascendingLower")
              : t("changes.sort.descendingLower"),
          })}
        >
          <Icon name={descending ? "arrow-down-z-a" : "arrow-down-a-z"} size={14} />
        </button>
      </Tooltip>
      <div className="file-view-toggle" role="group" aria-label={t("changes.viewMode")}>
        <Tooltip label={t("changes.view.list")}>
          <button
            aria-pressed={!tree}
            onClick={() => update({ tree: false })}
            aria-label={t("changes.view.list")}
          >
            <Icon name="list" size={14} />
          </button>
        </Tooltip>
        <Tooltip label={t("changes.view.tree")}>
          <button
            aria-pressed={tree}
            onClick={() => update({ tree: true })}
            aria-label={t("changes.view.tree")}
          >
            <Icon name="list-tree" size={14} />
          </button>
        </Tooltip>
      </div>
    </>
  );
}
