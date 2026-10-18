import { join } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

export async function runFileAction(repositoryPath: string, paths: string[], action: "reveal" | "copy") {
  const absolutePaths = await Promise.all(paths.map((path) => join(repositoryPath, path)));
  if (action === "reveal") await revealItemInDir(absolutePaths);
  else await navigator.clipboard.writeText(absolutePaths.join("\n"));
}
