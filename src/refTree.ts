export type RefTree<T> = { folders: [string, RefTree<T>][]; leaves: { label: string; ref: T }[] };

// Groups references by their "/" segments: feat/settings-layout sits in feat, origin/main in origin.
export function buildRefTree<T extends { name: string }>(refs: readonly T[]): RefTree<T> {
  const root: RefTree<T> = { folders: [], leaves: [] };
  for (const ref of refs) {
    const segments = ref.name.split("/").filter(Boolean);
    const label = segments.pop() ?? ref.name;
    let node = root;
    for (const segment of segments) {
      let next = node.folders.find(([name]) => name === segment)?.[1];
      if (!next) {
        next = { folders: [], leaves: [] };
        node.folders.push([segment, next]);
      }
      node = next;
    }
    node.leaves.push({ label, ref });
  }
  return root;
}

// Every reference inside a folder, nested folders included.
export function refTreeRefs<T>(node: RefTree<T>): T[] {
  return [
    ...node.leaves.map((leaf) => leaf.ref),
    ...node.folders.flatMap(([, folder]) => refTreeRefs(folder)),
  ];
}
