export type ChangedFile = {
  path: string;
  originalPath: string | null;
  status: string;
  indexStatus: string;
  worktreeStatus: string;
};

export type WorktreeChanges = {
  bare: boolean;
  staged: ChangedFile[];
  unstaged: ChangedFile[];
  conflicts: ChangedFile[];
};
export type FileSelection = {
  group: "staged" | "unstaged" | "conflicts";
  path: string;
  paths?: string[];
  anchor?: string;
};
export function selectFiles(
  current: FileSelection | null,
  next: FileSelection,
  order: string[],
  toggle: boolean,
  range: boolean,
): FileSelection | null {
  const previous = current?.group === next.group ? current : null;
  const paths = previous?.paths ?? (previous ? [previous.path] : []);
  const anchor = previous?.anchor ?? previous?.path ?? next.path;
  if (range && previous && order.includes(anchor) && order.includes(next.path)) {
    const first = order.indexOf(anchor),
      last = order.indexOf(next.path);
    const selected = order.slice(Math.min(first, last), Math.max(first, last) + 1);
    return { ...next, anchor, paths: toggle ? [...new Set([...paths, ...selected])] : selected };
  }
  if (toggle && previous) {
    const selected = paths.includes(next.path)
      ? paths.filter((path) => path !== next.path)
      : [...paths, next.path];
    return selected.length
      ? {
          ...next,
          path: selected.includes(next.path) ? next.path : selected[selected.length - 1],
          anchor: next.path,
          paths: selected,
        }
      : null;
  }
  return { ...next, anchor: next.path, paths: [next.path] };
}
export function reconcileSelection(
  current: FileSelection | null,
  changes: WorktreeChanges,
  follow = false,
): FileSelection | null {
  if (!current) return null;
  const paths = current.paths ?? [current.path];
  const groups = [
    current.group,
    ...(follow && current.group !== "conflicts"
      ? ([current.group === "staged" ? "unstaged" : "staged"] as const)
      : []),
  ];
  for (const group of groups) {
    const remaining = paths.filter((path) => changes[group].some((file) => file.path === path));
    if (remaining.length)
      return {
        group,
        path: remaining.includes(current.path) ? current.path : remaining[remaining.length - 1],
        paths: remaining,
        anchor: remaining.includes(current.anchor ?? "") ? current.anchor : remaining[0],
      };
  }
  return null;
}
export type FileTree = { folders: Map<string, FileTree>; files: ChangedFile[] };

export function buildFileTree(files: ChangedFile[]): FileTree {
  const root: FileTree = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    parts.pop();
    let node = root;
    for (const part of parts) {
      let folder = node.folders.get(part);
      if (!folder) {
        folder = { folders: new Map(), files: [] };
        node.folders.set(part, folder);
      }
      node = folder;
    }
    node.files.push(file);
  }
  return root;
}

/** Every file below a folder, subfolders included. */
export function folderFiles(node: FileTree): ChangedFile[] {
  const files = [...node.files];
  for (const folder of node.folders.values()) files.push(...folderFiles(folder));
  return files;
}

export type IgnoreScope = "file" | "extension" | "folder";
// Escapes glob characters and a trailing space so .gitignore matches the literal name.
const ignoreLiteral = (value: string) => value.replace(/[\\*?[]/g, "\\$&").replace(/ $/, "\\ ");
/** Root .gitignore patterns for the selected files; empty when the scope doesn't fit every file. */
export function ignorePatterns(paths: string[], scope: IgnoreScope): string[] {
  const patterns = paths.map((path) => {
    const slash = path.lastIndexOf("/");
    if (scope === "file") return `/${ignoreLiteral(path)}`;
    if (scope === "folder") return slash < 0 ? null : `/${ignoreLiteral(path.slice(0, slash))}/`;
    const name = path.slice(slash + 1),
      dot = name.lastIndexOf(".");
    return dot > 0 && dot < name.length - 1 ? `*.${ignoreLiteral(name.slice(dot + 1))}` : null;
  });
  return patterns.includes(null) ? [] : [...new Set(patterns as string[])];
}
