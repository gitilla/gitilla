export type PanelPreferences = { commitPanelInMenu: boolean; compactGraph: boolean };
export const defaultPanelPreferences: PanelPreferences = { commitPanelInMenu: false, compactGraph: false };

export function readPanelPreferences(value: string | null): PanelPreferences {
  try {
    const saved = JSON.parse(value ?? "null");
    return { commitPanelInMenu: typeof saved?.commitPanelInMenu === "boolean" ? saved.commitPanelInMenu : false, compactGraph: saved?.compactGraph === true };
  } catch { return defaultPanelPreferences; }
}
