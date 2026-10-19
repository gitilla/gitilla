// Test mode (`npm run sandbox`): settings live in memory so nothing is saved, and only the fake repositories open.
export function enterSandbox(list: string) {
  const paths: string[] = JSON.parse(list);
  const values = new Map<string, string>();
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key !== null) values.set(key, localStorage.getItem(key) ?? "");
    }
  } catch { /* Start from defaults. */ }
  values.set("gitilla.repositorySession", JSON.stringify({ paths, activePath: paths[0] }));
  values.set("gitilla.recentRepositories", "[]");
  values.set("gitilla.lastRepositoryPath", paths[0]);
  const storage: Storage = {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); },
    clear: () => values.clear(),
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}
