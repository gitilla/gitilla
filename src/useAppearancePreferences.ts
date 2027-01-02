import { useEffect, useState } from "react";
import { applyTheme, systemDarkQuery, type ThemePreference } from "./themes";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { showToast } from "./Toasts";
import { modifierKey } from "./CommandPalette";
import { defaultZoom, readZoom, setAppliedZoom, stepZoom, zoomShortcut } from "./zoom";
import {
  codeStyleProperties,
  defaultEditorPreferences,
  readEditorPreferences,
  type EditorPreferences,
} from "./editorPreferences";
import {
  defaultPanelPreferences,
  readPanelPreferences,
  type PanelPreferences,
} from "./panelPreferences";

export function useAppearancePreferences(theme: ThemePreference, desktop: boolean) {
  const [editorPreferences, setEditorPreferences] = useState<EditorPreferences>(() => {
    try {
      return readEditorPreferences(localStorage.getItem("gitilla.editorPreferences"));
    } catch {
      return defaultEditorPreferences;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("gitilla.editorPreferences", JSON.stringify(editorPreferences));
    } catch {
      /* Editor settings also work without storage. */
    }
  }, [editorPreferences]);
  useEffect(() => {
    for (const [name, value] of Object.entries(codeStyleProperties(editorPreferences)))
      document.documentElement.style.setProperty(name, value);
  }, [editorPreferences]);
  const [panelPreferences, setPanelPreferences] = useState<PanelPreferences>(() => {
    try {
      return readPanelPreferences(localStorage.getItem("gitilla.panelPreferences"));
    } catch {
      return defaultPanelPreferences;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("gitilla.panelPreferences", JSON.stringify(panelPreferences));
    } catch {
      /* Panel preference also works without storage. */
    }
  }, [panelPreferences]);
  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem("gitilla.theme", theme);
    } catch {
      /* Theme selection works without storage. */
    }
    if (theme !== "system" || typeof matchMedia !== "function") return;
    const query = matchMedia(systemDarkQuery);
    const follow = () => applyTheme("system");
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, [theme]);

  const [zoom, setZoom] = useState(() => {
    try {
      return readZoom(localStorage.getItem("gitilla.zoom"));
    } catch {
      return defaultZoom;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("gitilla.zoom", String(zoom));
    } catch {
      /* Zoom works without storage. */
    }
    setAppliedZoom(desktop ? zoom : defaultZoom);
    document.documentElement.style.setProperty("--app-zoom", String(zoom));
    if (desktop) {
      getCurrentWebview()
        .setZoom(zoom)
        .catch((error) => showToast({ text: String(error), error: true }));
    } else {
      document.documentElement.style.setProperty("zoom", zoom === defaultZoom ? "" : String(zoom));
    }
  }, [desktop, zoom]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const direction = zoomShortcut(event, modifierKey === "⌘");
      if (direction === null) return;
      event.preventDefault();
      event.stopPropagation();
      setZoom((current) => (direction === 0 ? defaultZoom : stepZoom(current, direction)));
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, []);

  return {
    editorPreferences,
    setEditorPreferences,
    panelPreferences,
    setPanelPreferences,
    zoom,
    setZoom,
  };
}
