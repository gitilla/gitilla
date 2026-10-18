export type EditorPreferences = { syntaxHighlighting: boolean; lineNumbers: boolean };
export const defaultEditorPreferences: EditorPreferences = { syntaxHighlighting: true, lineNumbers: true };

export function readEditorPreferences(value: string | null): EditorPreferences {
  try {
    const saved = JSON.parse(value ?? "null");
    return {
      syntaxHighlighting: typeof saved?.syntaxHighlighting === "boolean" ? saved.syntaxHighlighting : true,
      lineNumbers: typeof saved?.lineNumbers === "boolean" ? saved.lineNumbers : true,
    };
  } catch { return defaultEditorPreferences; }
}
