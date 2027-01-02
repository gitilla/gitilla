export type PanelPreferences = {
  commitPanelInMenu: boolean;
  compactGraph: boolean;
  singleRowHeader: boolean;
  groupWorktreeTabs: boolean;
};
export const defaultPanelPreferences: PanelPreferences = {
  commitPanelInMenu: false,
  compactGraph: false,
  singleRowHeader: true,
  groupWorktreeTabs: true,
};

export function readPanelPreferences(value: string | null): PanelPreferences {
  try {
    const saved = JSON.parse(value ?? "null");
    return {
      commitPanelInMenu:
        typeof saved?.commitPanelInMenu === "boolean" ? saved.commitPanelInMenu : false,
      compactGraph: saved?.compactGraph === true,
      singleRowHeader: saved?.singleRowHeader !== false,
      groupWorktreeTabs: saved?.groupWorktreeTabs !== false,
    };
  } catch {
    return defaultPanelPreferences;
  }
}
