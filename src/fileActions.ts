import { join } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { openInExternalEditor, openWithDefaultApp } from "./externalTools";

export type FileAction = "reveal" | "copy" | "default" | "editor";
export const fileActionErrors: Record<FileAction, string> = {
  reveal: "file.error.revealFailed",
  copy: "file.error.copyPathFailed",
  default: "file.error.openFailed",
  editor: "file.error.openInEditorFailed",
};

export async function runFileAction(repositoryPath: string, paths: string[], action: FileAction) {
  // Opening hands the backend repository-relative paths, so it can refuse ones that leave the repository.
  if (action === "default") return void (await openWithDefaultApp(repositoryPath, paths));
  if (action === "editor") return void (await openInExternalEditor(repositoryPath, paths));
  const absolutePaths = await Promise.all(paths.map((path) => join(repositoryPath, path)));
  if (action === "reveal") await revealItemInDir(absolutePaths);
  else await navigator.clipboard.writeText(absolutePaths.join("\n"));
}
