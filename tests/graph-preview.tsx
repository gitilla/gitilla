// Fixture solo per il dev server: l'entrypoint di produzione non importa questo file.
import { createRoot } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import capabilities from "../src-tauri/capabilities/default.json";
import type { Channel } from "@tauri-apps/api/core";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import App from "../src/App";
import { I18nProvider } from "../src/i18n";
import type { Commit, History } from "../src/HistoryGraph";
import { parsePatch } from "../src/diff";
import type { ChangedFile, WorktreeChanges } from "../src/worktree";

const sha = (value: number) => value.toString(16).padStart(8, "0").repeat(5);
const authorEmail = new URLSearchParams(location.search).get("authorEmail") ?? "autore@example.test";
const commit = (value: number, parents: number[], subject: string): Commit => ({
  id: sha(value), parents: parents.map(sha), subject, author: value % 2 ? "Giulia Rossi" : "Marco Bianchi", authorEmail, timestamp: 1780000000 - value * 3600,
});
const commits = [commit(4, [3, 2], "Unisci feature/login in main"), commit(3, [1], "Correggi validazione del form"), commit(2, [1], "Aggiungi accesso utente"), commit(1, [1000], "Imposta struttura del progetto")];
for (let index = 1000; index < 1205; index++) commits.push(commit(index, index === 1204 ? [] : [index + 1], `Commit precedente ${index - 999}`));

const file = (path: string, status: string, indexStatus = " ", worktreeStatus = " ", originalPath: string | null = null): ChangedFile => ({ path, status, indexStatus, worktreeStatus, originalPath });
function initialChanges(path?: string | null): WorktreeChanges {
  if (path === "/fixture/bare") return { bare: true, staged: [], unstaged: [], conflicts: [] };
  if (path === "/fixture/clean" || path === "/fixture/empty") return { bare: false, staged: [], unstaged: [], conflicts: [] };
  return {
    bare: false,
    staged: [file("nuovo nome.txt", "renamed", "R", " ", "vecchio nome.txt"), file("src/App.tsx", "modified", "M", "M"), file("src/nuovo.ts", "added", "A")],
    unstaged: [file("docs/guida è nuova.txt", "untracked", "?", "?"), file("README.md", "modified", " ", "M"), file("src/App.tsx", "modified", "M", "M"), ...(path === "/fixture/many-files" ? Array.from({ length: 200 }, (_, index) => file(`large/extra-${index}.txt`, "untracked", "?", "?")) : []), ...(path === "/fixture/diff-cases" ? [file("immagine.png", "untracked"), file("grande.txt", "untracked"), file("errore.txt", "modified"), file("vuoto.txt", "untracked")] : [])],
    conflicts: path === "/fixture/conflicts" ? [file("src/conflitto.txt", "conflicted", "U", "U")] : [],
  };
}
const hunkPatches = new Map<string, string>();
const editedFiles = new Map<string, string>();
type WorktreeFixture = { path: string; head: string; branch: string | null; main: boolean; current: boolean; bare: boolean; locked: string | null; prunable: boolean; changes: number | null };
const worktreeSnapshots = new Map<string, WorktreeFixture[]>();
// Only the shop repositories have linked worktrees, so the other fixtures keep a single main worktree.
function worktreeFixtures(root: string): WorktreeFixture[] {
  const main: WorktreeFixture = { path: root, head: sha(4), branch: "main", main: true, current: false, bare: false, locked: null, prunable: false, changes: 6 };
  if (!worktreeSnapshots.has(root)) worktreeSnapshots.set(root, root.startsWith("/fixture/shop/") ? [main,
    { path: `${root}.worktrees/feature-login`, head: sha(2), branch: "feature/login", main: false, current: false, bare: false, locked: null, prunable: false, changes: 3 },
    { path: `${root}.worktrees/hotfix`, head: sha(3), branch: "hotfix/iva", main: false, current: false, bare: false, locked: "Su disco esterno", prunable: false, changes: 0 },
    { path: `${root}.worktrees/review`, head: sha(1), branch: null, main: false, current: false, bare: false, locked: null, prunable: false, changes: 0 },
    { path: `${root}-old`, head: sha(1), branch: "release/2.3", main: false, current: false, bare: false, locked: null, prunable: true, changes: null },
  ] : [main]);
  return worktreeSnapshots.get(root)!;
}
const stashSnapshots = new Map<string, { id: string; message: string; changes: WorktreeChanges }[]>();
let nextStash = 9000;
const stageSnapshots = new Map<string, WorktreeChanges>();
const changesFor = (path?: string | null) => stageSnapshots.get(path ?? "") ?? initialChanges(path);
const savedCommits = new Map<string, Commit[]>();
const pullUpstreams = new Map<string, { remote: string; branch: string }>();

let signingEnabled = false;
const branchNames = new Map<string, string>();
const fixtureBranches = new Map<string, string[]>();
const changesCalls = new Map<string, number>();
const pushUpstreams = new Map<string, { remote: string; branch: string }>();
const fixtureUpstreams = new Map<string, string | null>();
const fixtureRemotes = new Map<string, { name: string; fetchUrl: string; pushUrl: string | null }[]>();
mockWindows("main");
Object.defineProperty(globalThis, "isTauri", { value: true, configurable: true });
const terminals = new Map<number, Channel<unknown>>();
let nextTerminal = 1;
let credentialFixtures = [
  { origin: "https://github.com", username: "octocat", store: "helper", helper: "osxkeychain", repositories: ["gitilla", "docs-site", "dotfiles"] },
  { origin: "http://localhost:8765", username: "demo", store: "helper", helper: "osxkeychain", repositories: ["docs-site"] },
  { origin: "https://gitea.example.local:3000", username: "alice", store: "session", helper: "osxkeychain", repositories: ["home-lab"] },
  { origin: "https://bitbucket.org", username: null, store: "missing", helper: "osxkeychain", repositories: ["legacy-site"] },
];
type PreviewMenuItem = { id?: string; text?: string; enabled?: boolean; item?: string; handler?: { id: number } };
let previewMenu: PreviewMenuItem[] = [];
function showPreviewMenu(items: PreviewMenuItem[], at: { x: number; y: number }) {
  document.querySelector(".preview-menu")?.remove();
  const list = document.createElement("div");
  list.className = "preview-menu";
  list.style.cssText = `position:fixed;left:${at.x}px;top:${at.y}px;z-index:1000;display:grid;min-width:220px;padding:4px;background:var(--panel, #222);border:1px solid var(--border, #555);border-radius:6px;font-size:12px;`;
  for (const item of items) {
    if (item.item === "Separator") { list.append(Object.assign(document.createElement("hr"), { style: "width:100%;border:0;border-top:1px solid var(--border, #555);margin:3px 0" })); continue; }
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: item.text ?? "", disabled: item.enabled === false });
    button.dataset.menuId = item.id ?? "";
    button.style.cssText = "text-align:left;padding:5px 8px;border:0;background:transparent;color:inherit;";
    button.onclick = () => { list.remove(); if (item.handler) (window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, data: unknown) => void } }).__TAURI_INTERNALS__.runCallback(item.handler.id, { index: 0, message: item.id }); };
    list.append(button);
  }
  document.body.append(list);
  setTimeout(() => document.addEventListener("pointerdown", (event) => { if (!list.contains(event.target as Node)) list.remove(); }, { once: true }));
}
mockIPC(async (command, args) => {
  if (command === "plugin:window|destroy") {
    if (!capabilities.permissions.includes("core:window:allow-destroy")) throw "Window destruction permission missing";
    appRoot.render(<p>Finestra chiusa (simulazione)</p>); return;
  }
  if (command === "git_credentials_list") return credentialFixtures;
  if (command === "git_credentials_update") { const { origin, username } = args as { origin: string; username: string }; credentialFixtures = credentialFixtures.map((item) => item.origin === origin ? { ...item, username, store: "helper", helper: "osxkeychain" } : item); return; }
  if (command === "git_credentials_remove") { const { origin } = args as { origin: string }; credentialFixtures = credentialFixtures.map((item) => item.origin === origin ? { ...item, username: null, store: "missing" } : item); return; }
  if (command === "git_credentials_verify") { await new Promise((resolve) => setTimeout(resolve, 300)); if ((args as { origin: string }).origin.includes("gitea")) throw "\u0001{\"key\":\"credentials.error.verifyFailed\",\"params\":{\"error\":\"Could not resolve host: gitea.casa.lan\"}}\u0002"; return; }
  // Native menus are drawn as a plain list, so menu actions can be tried in the preview.
  if (command === "plugin:menu|new") { previewMenu = (args as { options: { items: PreviewMenuItem[] } }).options.items; return [1, "menu"]; }
  if (command === "plugin:menu|popup") { showPreviewMenu(previewMenu, (args as { at: { position: { x: number; y: number } } }).at.position); return; }
  if (command.startsWith("plugin:menu|")) return;
  if (command === "repository_activity") return [
    { id: 3, operation: "git commit", startedAt: Date.now() - 3000, durationMs: 184, status: "error", exitCode: 1, output: "pre-commit: controlli non superati\nControlla la formattazione prima di riprovare.", hooksAvailable: true, truncated: false, hooks: [{ name: "pre-commit", exitCode: 1, durationMs: 132 }] },
    { id: 2, operation: "git checkout", startedAt: Date.now() - 60000, durationMs: 65, status: "success", exitCode: 0, output: "", hooksAvailable: true, truncated: false, hooks: [{ name: "post-checkout", exitCode: 0, durationMs: 24 }] },
    { id: 1, operation: "git add", startedAt: Date.now() - 65000, durationMs: 12, status: "success", exitCode: 0, output: "", hooksAvailable: true, truncated: false, hooks: [] },
  ];
  if (command === "terminal_open") {
    const { output, path } = args as { output: Channel<unknown>; path: string };
    const id = nextTerminal++;
    terminals.set(id, output);
    output.onmessage({ kind: "data", data: [...new TextEncoder().encode(`Terminal fixture ${id} · ${path}\r\n$ `)] });
    return id;
  }
  if (command === "terminal_write") {
    const { id, data } = args as { id: number; data: string };
    terminals.get(id)?.onmessage({ kind: "data", data: [...new TextEncoder().encode(data.replaceAll("\r", "\r\n$ "))] });
    return;
  }
  if (command === "terminal_resize") return;
  if (command === "terminal_close") {
    const { id, confirmed } = args as { id: number; confirmed: boolean };
    if (!confirmed) throw "Conferma la terminazione del terminale.";
    terminals.get(id)?.onmessage({ kind: "exit" }); terminals.delete(id); return;
  }
  const values = args as { path?: string | null; limit?: number; showTags?: boolean; hiddenBranches?: string[]; showStashes?: boolean; commitId?: string; filePath?: string; mode?: "merge" | "ff-only" | "rebase"; group?: "staged" | "unstaged" | "conflicts"; paths?: string[] | null; action?: string; index?: number; expectedPatch?: string; id?: string; message?: string; summary?: string; description?: string; branch?: string; remote?: string; targetBranch?: string; setUpstream?: boolean; kind?: string; name?: string; newName?: string; url?: string; parent?: string; query?: string; amendHead?: string | null; force?: boolean; names?: string[] };
  const key = values.path ?? "";
  if (command === "repository_file_history") return { anchor: values.commitId ?? null, hasMore: false, revisions: commits.slice(0, 10).map((item) => ({ id: item.id, author: item.author, authorEmail: item.authorEmail, timestamp: item.timestamp, subject: item.subject, path: values.filePath ?? "", originalPath: null, deleted: false })) };
  if (command === "repository_file_blame") return { message: null, lines: Array.from({ length: 40 }, (_, index) => ({ commitId: commits[index % 3].id, author: commits[index % 3].author, timestamp: commits[index % 3].timestamp, subject: commits[index % 3].subject, line: index + 1, content: `riga ${index + 1} di ${values.filePath}` })) };
  // Binary images come back as a data URL, like the backend does; other files keep the unmocked fallback.
  if (command === "repository_file_content" && values.filePath === "immagine.png") return { content: null, binary: true, tooLarge: false, image: true, dataUrl: `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" rx="12" fill="#2f81f7"/><circle cx="80" cy="70" r="28" fill="#ffd33d"/><path d="M20 140l60-50 40 30 50-60 50 80z" fill="#3fb950"/></svg>')}` };
  if (command === "repository_file") {
    const { filePath = "", action, content, expected, confirmed } = args as { filePath?: string; action: string; content?: string; expected?: string; confirmed?: boolean };
    const id = JSON.stringify([key, filePath]);
    const changes = structuredClone(changesFor(key));
    const entry = [...changes.staged, ...changes.unstaged].find((f) => f.path === filePath);
    const original = editedFiles.get(id) ?? (entry || filePath === "README.md" ? "# Gitilla\n\nUn progetto di esempio.\n" : null);
    if (action === "read") { if (original === null) throw "File non trovato."; return original; }
    if (action === "delete" && !confirmed) throw "Conferma l’eliminazione definitiva del file.";
    if (action === "create" && original !== null) throw "Esiste già un file con questo nome.";
    if (action === "save" && original !== expected) throw "Il file è cambiato sul disco.";
    changes.unstaged = changes.unstaged.filter((f) => f.path !== filePath);
    if (action === "delete") {
      editedFiles.delete(id);
      if (entry?.status !== "untracked") changes.unstaged.push(file(filePath, "deleted", " ", "D"));
    } else {
      editedFiles.set(id, content ?? "");
      changes.unstaged.push(file(filePath, action === "create" || entry?.status === "untracked" ? "untracked" : "modified", " ", "M"));
    }
    stageSnapshots.set(key, changes);
    return null;
  }
  if (command === "repository_signing") return { enabled: signingEnabled, source: values.path === "/fixture/clean" ? null : "account" };
  if (command === "repository_set_signing") { signingEnabled = !!(args as { enabled: boolean }).enabled; return { enabled: signingEnabled, source: "account" }; }
  if (command === "repository_signatures") {
    const statuses = ["verified", "other", "unknown", "bad", "unchecked"] as const;
    return (args as { ids: string[] }).ids.flatMap((id) => { const index = commits.findIndex((item) => item.id === id); return index >= 0 && index < statuses.length ? [{ id, status: statuses[index], signer: authorEmail, key: "SHA256:fixture" }] : []; });
  }
  if (command === "repository_git_account") return { id: null, name: "Autore fixture", email: authorEmail, sshKeyPath: null };
  // Counts feed the sync badges on the pull and push icons.
  if (command === "repository_sync_status") {
    const path = values.path ?? "";
    if (path === "/fixture/bare" || path === "/fixture/push-no-upstream" || path === "/fixture/push-detached" || path === "/fixture/empty") return null;
    if (path === "/fixture/clean") return { ahead: 0, behind: 0, published: 0 };
    if (path === "/fixture/merge") return { ahead: 0, behind: 140, published: 0 };
    return { ahead: 3, behind: 2, published: 2 };
  }
  if (command === "repository_cherry_pick" && values.action === "status") return { active: false, conflicts: 0, detail: "" };
  if (command === "select_clone_directory") return "/fixture";
  if (command === "clone_repository") {
    if (values.url?.includes("fail")) throw "Clonazione non riuscita.";
    const path = `${values.parent}/${values.name}`;
    return { name: values.name, path, gitDir: `${path}/.git`, branch: "main", head: sha(4), bare: false };
  }
  if (command === "repository_conflict") {
    const ours = "export function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return sum;\n}\n", theirs = "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n}\n";
    const worktree = "// Cart helpers\n<<<<<<< HEAD\nexport function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return sum;\n}\n=======\nexport function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n}\n>>>>>>> feature/login\n\nexport const currency = \"EUR\";\n<<<<<<< HEAD\nexport const vat = 0.22;\n=======\nexport const vat = 0.2;\nexport const rounding = 2;\n>>>>>>> feature/login\n";
    return { path: values.filePath, head: sha(4), branch: "feature/login", entries: "", ours: { id: sha(5), mode: "100644", text: ours }, theirs: { id: sha(6), mode: "100644", text: theirs }, worktree, fileMode: "100644", markerSize: 7, large: false };
  }
  if (command === "repository_commit_operation") {
    if (values.action === "status") return values.path === "/fixture/conflicts" ? { kind: "merge", active: true, conflicts: 1, detail: "", source: "feature/login", target: "main" } : { kind: null, active: false, conflicts: 0, detail: "" };
    throw "Cherry-pick e revert si verificano nell’app nativa su repository reali.";
  }
  if (command === "repository_branch") {
    const names = fixtureBranches.get(key) ?? ["main", "feature/login"];
    if (values.action === "create" || values.action === "rename") {
      if (!values.newName || values.newName.includes("..") || names.includes(values.newName)) throw "Nome branch non valido.";
      if (values.action === "rename") { names.splice(names.indexOf(values.name!), 1); if (branchNames.get(key) === values.name || values.name === "main") branchNames.set(key, values.newName); }
      else branchNames.set(key, values.newName);
      names.push(values.newName); fixtureBranches.set(key, names);
    } else if (values.action === "checkout") branchNames.set(key, values.kind === "local" ? values.name! : values.kind === "remote" ? values.name!.split("/").slice(1).join("/") : "Detached HEAD");
    return { branch: branchNames.get(key), head: sha(4) };
  }
  if (command === "repository_search_commits") {
    if (values.query === "failure") throw "Ricerca non riuscita.";
    const q = values.query?.toLowerCase() ?? "";
    return [...(savedCommits.get(key) ?? []), ...commits].filter((c) => `${c.id} ${c.author} ${c.subject}`.toLowerCase().includes(q)).slice(0, 100);
  }
  if (command === "repository_hunk") {
    const { group = "unstaged", filePath = "", index = -1, expectedPatch = "", action } = values;
    const path = values.path ?? "";
    const key = JSON.stringify([path, group, filePath]);
    if ((hunkPatches.has(key) && hunkPatches.get(key) !== expectedPatch) || !["stage", "unstage", "discard"].includes(action ?? "")) throw "Il diff è cambiato. Aggiorna le modifiche e riprova.";
    const hunks = parsePatch(expectedPatch);
    if (!hunks[index] || group === "conflicts") throw "Blocco non disponibile.";
    const chunks = expectedPatch.split(/(?=^@@ )/m);
    const prefix = chunks[0].startsWith('@@ ') ? '' : chunks.shift()!;
    const remaining = chunks.filter((_, current) => current !== index);
    hunkPatches.set(key, prefix + remaining.join(''));
    const changes = structuredClone(changesFor(path));
    const file = changes[group].find(file => file.path === filePath);
    if (!file) throw "File non disponibile.";
    if (!remaining.length) changes[group] = changes[group].filter(file => file.path !== filePath);
    if (action !== "discard") {
      const destination = action === "stage" ? "staged" : "unstaged";
      if (!changes[destination].some(file => file.path === filePath)) changes[destination].push({ ...file, status: 'modified' });
      const target = JSON.stringify([path, destination, filePath]);
      hunkPatches.set(target, (hunkPatches.get(target) ?? prefix) + chunks[index]);
    }
    stageSnapshots.set(path, changes);
    return null;
  }
  if (command === "repository_worktrees") {
    const path = values.path ?? "";
    const linked = /^(.*)\.worktrees\/[^/]+$/.exec(path);
    return worktreeFixtures(linked ? linked[1] : path).map((entry) => ({ ...entry, current: entry.path === path }));
  }
  if (command === "repository_worktree_suggestion") return `${values.path}.worktrees/${String(values.name).replace(/[\\/:*?"<>|\s]+/g, "-")}`;
  if (command === "repository_add_worktree") {
    const root = values.path ?? "";
    worktreeSnapshots.set(root, [...worktreeFixtures(root), { path: values.target, head: values.mode === "checkout" ? sha(2) : sha(4), branch: values.mode === "detach" ? null : values.mode === "create" ? values.newBranch : values.reference, main: false, current: false, bare: false, locked: null, prunable: false, changes: 0 }]);
    return values.target;
  }
  if (command === "repository_remove_worktree") { const root = values.path ?? ""; worktreeSnapshots.set(root, worktreeFixtures(root).filter((entry) => entry.path !== values.worktree)); return null; }
  if (command === "repository_lock_worktree") { const root = values.path ?? ""; worktreeSnapshots.set(root, worktreeFixtures(root).map((entry) => entry.path === values.worktree ? { ...entry, locked: values.lock ? values.reason : null } : entry)); return null; }
  if (command === "repository_prune_worktrees") { const root = values.path ?? ""; worktreeSnapshots.set(root, worktreeFixtures(root).filter((entry) => !entry.prunable || entry.locked !== null)); return null; }
  if (command === "repository_stashes") {
    return (stashSnapshots.get(values.path ?? "") ?? []).map((entry, index) => ({ id: entry.id, message: entry.message, selector: `stash@{${index}}` }));
  }
  if (command === "repository_stash_create") {
    const path = values.path ?? "", current = structuredClone(changesFor(path));
    if (current.bare || current.conflicts.length) throw "Impossibile creare lo stash.";
    const paths = values.paths ?? [...current.staged, ...current.unstaged].map(entry => entry.path);
    const saved = { bare: false, conflicts: [], staged: current.staged.filter(entry => paths.includes(entry.path)), unstaged: current.unstaged.filter(entry => paths.includes(entry.path)) };
    stashSnapshots.set(path, [{ id: sha(nextStash++), message: values.message || 'WIP on main', changes: saved }, ...(stashSnapshots.get(path) ?? [])]);
    current.staged = current.staged.filter(entry => !paths.includes(entry.path));
    current.unstaged = current.unstaged.filter(entry => !paths.includes(entry.path));
    stageSnapshots.set(path, current);
    return null;
  }
  if (command === "repository_stash_action") {
    const path = values.path ?? "", entries = stashSnapshots.get(path) ?? [], entry = entries.find(stash => stash.id === values.id);
    if (!entry) throw "Stash non più disponibile.";
    if (values.action !== "drop") {
      const current = structuredClone(changesFor(path));
      if (path === '/fixture/stash-conflicts') {
        current.conflicts = [file('src/conflitto.txt', 'conflicted', 'U', 'U')];
        stageSnapshots.set(path, current); return { conflicts: true };
      }
      const restored = [...new Map([...entry.changes.staged, ...entry.changes.unstaged].map(entry => [entry.path, entry])).values()];
      if (restored.some(entry => [...current.staged, ...current.unstaged].some(file => file.path === entry.path))) throw "Le modifiche locali impediscono l’applicazione dello stash.";
      current.unstaged.push(...restored.map(entry => ({ ...entry, indexStatus: ' ', worktreeStatus: 'M' })));
      stageSnapshots.set(path, current);
    }
    if (values.action === "pop" || values.action === "drop") stashSnapshots.set(path, entries.filter(stash => stash.id !== entry.id));
    return { conflicts: false };
  }
  if (command === "plugin:webview|set_webview_zoom") return;
  if (command === "repository_group_status") return ((args as { paths: string[] }).paths).map((path, index) => ({ path, branch: path.endsWith("checkout") ? "feat/retry-pagamenti" : path.endsWith("cart") ? "feat/carrello-v2" : "main", upstream: !path.endsWith("orders"), ahead: path.endsWith("checkout") || path.endsWith("cart") ? 1 : 0, behind: path.endsWith("checkout") ? 2 : path.endsWith("gateway") ? 3 : 0, changes: path.endsWith("cart") ? 4 : path.endsWith("checkout") ? 3 : 0, conflicts: 0, error: path.endsWith("missing") ? "Repository non trovato" : null, index }));
  if (command === "find_repositories") return ["catalog", "cart", "checkout", "gateway", "orders"].map((name) => ({ name, path: `/fixture/shop/${name}` }));
  if (command === "repository_fetch" && values.path === "/fixture/fetch-failure" && !(args as { remote?: string | null }).remote) throw "\u0001{\"key\":\"fetch.error.someRemotesFailed\",\"params\":{\"remotes\":\"luca\",\"detail\":\"luca: fatal: unable to access 'https://git.example/luca/app.git/': Could not resolve host\"}}\u0002";
  if (command === "repository_fetch") return { status: "completed", message: "Fetch completato." };
  if (command === "gitlab_remotes") return [{ name: "origin", host: "gitlab.example", project: "team/preview", instance: "https://gitlab.example/" }];
  if (command === "gitlab_fork") return { id: 42, path_with_namespace: "preview-user/preview", http_url_to_repo: "https://gitlab.example/preview-user/preview.git", ssh_url_to_repo: "git@gitlab.example:preview-user/preview.git", web_url: "https://gitlab.example/preview-user/preview", namespace: { path: "preview-user" } };
  if (command === "gitlab_project_remote") return { id: 7, path_with_namespace: "contributor/preview", http_url_to_repo: "https://gitlab.example/contributor/preview.git", ssh_url_to_repo: "git@gitlab.example:contributor/preview.git", web_url: "https://gitlab.example/contributor/preview", namespace: { path: "contributor" } };
  if (command === "gitlab_merge_requests") return [
    { iid: 18, title: "Retry payments on timeout", source_branch: "feat/retry", target_branch: "main", source_project_id: 1, target_project_id: 1, author: { name: "Preview User", username: "preview-user" }, web_url: "https://gitlab.example/team/preview/-/merge_requests/18", draft: false, updated_at: "2026-10-27T10:00:00Z" },
    { iid: 21, title: "Translate checkout copy", source_branch: "i18n/checkout", target_branch: "main", source_project_id: 7, target_project_id: 1, author: { name: "Contributor", username: "contributor" }, web_url: "https://gitlab.example/team/preview/-/merge_requests/21", draft: true, updated_at: "2026-10-28T09:00:00Z" },
  ];
  if (command === "repository_remotes") return fixtureRemotes.get(key) ?? [{ name: "origin", fetchUrl: "https://gitlab.example/team/preview.git", pushUrl: null }, { name: "backup", fetchUrl: "git@backup.example:team/preview.git", pushUrl: null }];
  if (["repository_add_remote", "repository_edit_remote", "repository_remove_remote"].includes(command)) {
    const remoteArgs = args as { name: string; newName?: string; fetchUrl?: string; pushUrl?: string | null };
    const list = [...(fixtureRemotes.get(key) ?? [{ name: "origin", fetchUrl: "https://gitlab.example/team/preview.git", pushUrl: null }, { name: "backup", fetchUrl: "git@backup.example:team/preview.git", pushUrl: null }])];
    if (command === "repository_add_remote" && list.some((remote) => remote.name === remoteArgs.name)) throw `Esiste già un remote chiamato ${remoteArgs.name}.`;
    const kept = list.filter((remote) => remote.name !== remoteArgs.name);
    if (command !== "repository_remove_remote") kept.push({ name: remoteArgs.newName ?? remoteArgs.name, fetchUrl: remoteArgs.fetchUrl ?? "", pushUrl: remoteArgs.pushUrl ?? null });
    fixtureRemotes.set(key, kept.sort((a, b) => a.name.localeCompare(b.name)));
    return { name: "preview", path: key, gitDir: `${key}/.git`, branch: "main", head: sha(4), bare: false };
  }
  if (command === "repository_push_local_refs") return;
  if (command === "repository_set_upstream") { const { branch, upstream } = args as { branch: string; upstream: string | null }; fixtureUpstreams.set(`${key}:${branch}`, upstream); return { name: "preview", path: key, gitDir: `${key}/.git`, branch: "main", head: sha(4), bare: false }; }
  if (command === "repository_pull_info") {
    if (values.path === "/fixture/push-detached") throw "Seleziona un branch locale prima del pull: HEAD è separato.";
    if (values.path === "/fixture/bare") throw "Un repository bare non permette il pull nella working directory.";
    if (values.path === "/fixture/empty") throw "Crea almeno un commit prima del pull.";
    const configured = pullUpstreams.get(values.path ?? "");
    const missing = values.path === "/fixture/pull-no-upstream" && !configured;
    return { branch: "main", remotes: values.path === "/fixture/push-no-remote" ? [] : ["origin", "backup"], upstreamRemote: missing ? null : configured?.remote ?? "origin", upstreamBranch: missing ? null : configured?.branch ?? "main" };
  }
  if (command === "repository_configure_pull_upstream") {
    if (values.branch !== "main" || !["origin", "backup"].includes(values.remote ?? "") || !values.targetBranch) throw "Upstream non valido.";
    if (values.targetBranch === "missing") throw "Il branch upstream non esiste sul remote.";
    pullUpstreams.set(values.path ?? "", { remote: values.remote!, branch: values.targetBranch });
    return { branch: "main", remotes: ["origin", "backup"], upstreamRemote: values.remote, upstreamBranch: values.targetBranch };
  }
  if (command === "repository_pull") {
    const configured = pullUpstreams.get(values.path ?? "") ?? { remote: "origin", branch: "main" };
    if (values.branch !== "main" || values.remote !== configured.remote || values.targetBranch !== configured.branch || !["merge", "ff-only", "rebase"].includes(values.mode ?? "")) throw "Destinazione o modalità pull non valida.";
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (values.path === "/fixture/pull-failure") throw "Pull non riuscito: impossibile aggiornare in fast-forward le cronologie divergenti.";
    if (values.path === "/fixture/pull-conflicts") {
      const changes = structuredClone(changesFor(values.path));
      changes.conflicts = [file("src/conflitto.txt", "conflicted", "U", "U")];
      stageSnapshots.set(values.path, changes);
      return { status: "conflicts", message: "Il pull ha prodotto conflitti. L’operazione resta aperta: risolvi i file prima di continuarla o annullarla." };
    }
    const saved = savedCommits.get(values.path ?? "") ?? [];
    const received = commit(6000 + saved.length, [], `Commit ricevuto con pull ${values.mode}`);
    received.parents = [saved[0]?.id ?? sha(4)];
    savedCommits.set(values.path ?? "", [received, ...saved]);
    return { status: "completed", message: "Pull completato da origin/main." };
  }
  if (command === "repository_commit_details") {
    if (values.path === "/fixture/commit-details-failure") throw "Oggetto commit non più disponibile.";
    const selected = [...(savedCommits.get(values.path ?? "") ?? []), ...commits].find((entry) => entry.id === values.commitId);
    if (!selected) throw "Commit non disponibile.";
    // Make an earlier selection deliberately slower to exercise stale-response protection.
    await new Promise((resolve) => setTimeout(resolve, selected.id === sha(4) ? 350 : 30));
    const files = selected.id === sha(1000) ? [] : [file("src/App.tsx", "modified"), file("docs/guida è nuova.txt", "added"), file("nuovo nome.txt", "renamed", " ", " ", "vecchio nome.txt"), file("rimosso.txt", "deleted"), file("immagine.png", "added")];
    return { ...selected, message: `${selected.subject}\n\nDescrizione completa del commit storico.\nContenuto <script>letterale</script> e Unicode: è ✓`, committer: selected.author, committerEmail: authorEmail, committerTimestamp: selected.timestamp, files };
  }
  if (command === "repository_commit_diff") {
    if (!values.commitId || !values.filePath) throw "Commit o file non valido.";
    const renamed = values.filePath === "nuovo nome.txt", binary = values.filePath === "immagine.png";
    return { path: values.filePath, originalPath: renamed ? "vecchio nome.txt" : null, status: renamed ? "renamed" : "modified", group: "commit", conflict: false, binary, image: binary, truncated: false, message: null, patch: renamed || binary ? "" : `@@ -1,2 +1,3 @@\n-versione del genitore\n+versione nel commit ${values.commitId.slice(-7)}\n+const storico = true;\n fine\n` };
  }
  if (command === "repository_tag") return { name: values.name, target: sha(1), annotated: values.name === "v1.0", message: values.name === "v1.0" ? "Prima versione pubblica" : "", tagger: values.name === "v1.0" ? "Giulia Rossi <giulia@example.test>" : null, date: values.name === "v1.0" ? 1780000000 : null };
  if (command === "repository_tag_remotes") return values.path === "/fixture/push-no-remote" ? { remotes: [], defaultRemote: null } : { remotes: ["origin", "backup"], defaultRemote: "origin" };
  if (command === "repository_create_tag" || command === "repository_delete_tag") return { branch: branchNames.get(key) ?? "main", head: sha(4) };
  if (command === "repository_push_tags") {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!values.force && values.names?.includes("v1.0")) throw "Tag già presenti su origin con un contenuto diverso: v1.0";
    return null;
  }
  if (command === "repository_push_info") {
    if (values.path === "/fixture/push-detached") throw "Seleziona un branch locale prima del push: HEAD è separato.";
    if (values.path === "/fixture/empty") throw "Crea almeno un commit prima del push.";
    const upstream = pushUpstreams.get(values.path ?? "") ?? (values.path === "/fixture/push-no-upstream" ? null : { remote: "origin", branch: "main" });
    return { branch: "main", remotes: values.path === "/fixture/push-no-remote" ? [] : ["origin", "backup"], defaultRemote: values.path === "/fixture/push-no-remote" ? null : upstream?.remote ?? "origin", upstreamRemote: upstream?.remote ?? null, upstreamBranch: upstream?.branch ?? null };
  }
  if (command === "repository_push") {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (values.path === "/fixture/push-failure") throw "Push non riuscito verso origin.\nIl branch remoto contiene commit da integrare (non-fast-forward).";
    if (values.branch !== "main" || !["origin", "backup"].includes(values.remote ?? "") || !values.targetBranch) throw "Destinazione push non valida.";
    if (values.setUpstream) pushUpstreams.set(values.path ?? "", { remote: values.remote!, branch: values.targetBranch });
    return null;
  }
  if (command === "repository_compose_commits") {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const changes = changesFor(values.path);
    const files = [...changes.staged, ...changes.unstaged].filter((entry, index, all) => all.findIndex((other) => other.path === entry.path) === index).map((entry, index) => ({ path: entry.path, originalPath: entry.originalPath, status: entry.status, additions: entry.status === "renamed" ? 0 : 4 + index * 9, deletions: entry.status === "untracked" || entry.status === "added" ? 0 : index % 3 + 1 }));
    return {
      head: sha(4), files, unassigned: ["README.md"],
      commits: [
        { summary: "Rinomina il file delle note", description: "", files: files.filter((entry) => entry.status === "renamed").map((entry) => entry.path) },
        { summary: "Aggiungi il modulo nuovo all'app", description: "Collega src/nuovo.ts al componente principale.", files: files.filter((entry) => entry.path.startsWith("src/")).map((entry) => entry.path) },
        { summary: "Scrivi la guida", description: "", files: files.filter((entry) => entry.path.startsWith("docs/")).map((entry) => entry.path) },
      ].filter((entry) => entry.files.length),
    };
  }
  if (command === "repository_create_composed_commits") {
    const planned = (args as { commits: { summary: string; files: string[] }[] }).commits;
    const saved = savedCommits.get(values.path ?? "") ?? [];
    const made = planned.map((entry, index) => ({ ...commit(6000 + saved.length + index, [], entry.summary.trim()), timestamp: Math.floor(Date.now() / 1000) }));
    made.forEach((entry, index) => { entry.parents = [index ? made[index - 1].id : saved[0]?.id ?? sha(4)]; });
    savedCommits.set(values.path ?? "", [...made.reverse(), ...saved]);
    const committed = new Set(planned.flatMap((entry) => entry.files));
    const changes = structuredClone(changesFor(values.path));
    changes.staged = [];
    changes.unstaged = changes.unstaged.filter((entry) => !committed.has(entry.path));
    stageSnapshots.set(values.path ?? "", changes);
    return { commits: made.map((entry) => ({ id: entry.id, summary: entry.subject })), error: null };
  }
  if (command === "repository_commit") {
    if (values.path === "/fixture/commit-failure") throw "Commit non creato: pre-commit hook: riepilogo rifiutato.";
    const changes = structuredClone(changesFor(values.path));
    if (!values.summary?.trim() || (!changes.staged.length && !values.amendHead) || changes.conflicts.length) throw "Messaggio, stage o conflitti non validi.";
    const saved = savedCommits.get(values.path ?? "") ?? [];
    const created = commit(5000 + saved.length, [], values.summary.trim());
    created.parents = values.amendHead ? (saved[0]?.parents ?? commits[0].parents) : saved[0] ? [saved[0].id] : values.path === "/fixture/empty" ? [] : [sha(4)];
    created.timestamp = Math.floor(Date.now() / 1000);
    savedCommits.set(values.path ?? "", [created, ...(values.amendHead ? saved.slice(1) : saved)]);
    changes.staged = [];
    stageSnapshots.set(values.path ?? "", changes);
    return { id: created.id, summary: created.subject };
  }
  if (command === "repository_stage") {
    if (values.path === "/fixture/stage-failure") throw "Indice Git occupato. Attendi la fine delle altre operazioni Git e riprova.";
    const result = structuredClone(changesFor(values.path));
    const source = values.action === "stage" ? "unstaged" : "staged";
    const destination = source === "staged" ? "unstaged" : "staged";
    const selected = values.paths ?? result[source].map((entry) => entry.path);
    const moved = result[source].filter((entry) => selected.includes(entry.path));
    result[source] = result[source].filter((entry) => !selected.includes(entry.path));
    for (const entry of moved) {
      const previous = result[destination].find((candidate) => candidate.path === entry.path);
      result[destination] = result[destination].filter((candidate) => candidate.path !== entry.path);
      const status = source === "unstaged" ? entry.status === "untracked" ? "added" : previous?.status ?? entry.status : entry.status === "added" ? "untracked" : "modified";
      result[destination].push({ ...entry, status, indexStatus: source === "unstaged" ? "M" : " ", worktreeStatus: source === "unstaged" ? " " : "M" });
    }
    stageSnapshots.set(values.path ?? "", result);
    return result;
  }
  if (command === "repository_diff") {
    const entry = changesFor(values.path)[values.group ?? "unstaged"].find((file) => file.path === values.filePath);
    if (!entry || values.filePath === "errore.txt") throw "Il file non è più accessibile. Aggiorna le modifiche.";
    const binary = entry.path === "immagine.png", truncated = entry.path === "grande.txt";
    const before = values.group === "staged" ? "base" : "versione in stage";
    let patch = `diff --git a/${entry.path} b/${entry.path}\n--- a/${entry.path}\n+++ b/${entry.path}\n@@ -1,3 +1,4 @@\n # Gitilla\n-${before}\n+${values.group === "staged" ? "versione in stage" : "modifica locale"}\n+Una nuova riga con Unicode: è ✓\n fine\n`;
    if (entry.status === "untracked") patch = "@@ -0,0 +1,2 @@\n+Nuovo documento\n+Senza newline finale\n\\ No newline at end of file\n";
    if (entry.status === "renamed" || entry.path === "vuoto.txt" || binary || truncated) patch = "";
    if (values.group === "conflicts") patch = "@@ -1 +1,5 @@\n+<<<<<<< HEAD\n nostra versione\n+=======\n+altra versione\n+>>>>>>> feature\n";
    if (entry.path === "src/App.tsx") patch = `@@ -1,6 +1,7 @@\n import { useState } from "react";\n /* Componente principale:\n    il commento continua sulla riga successiva. */\n export function App() {\n-  const titolo = "Gitilla";\n+  const titolo = "Gitilla — diff a colori";\n+  const pronto = true;\n   return <h1>{titolo}</h1>;\n@@ -20,250 +21,250 @@\n${Array.from({length:250},(_,i)=>` ${i === 42 ? '<script>alert("literal text")</script>' : `const riga${i} = "test dello scroll interno";`}`).join("\n")}\n`;
    patch = hunkPatches.get(JSON.stringify([values.path ?? "", values.group ?? "unstaged", entry.path])) ?? patch;
    const edited = editedFiles.get(JSON.stringify([key, entry.path]));
    if (edited !== undefined && entry.status === "untracked") {
      const lines = edited.split("\n");
      if (lines.at(-1) === "") lines.pop();
      patch = edited ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}\n` : "";
    }
    return { path: entry.path, originalPath: entry.originalPath, status: entry.status, group: values.group, conflict: values.group === "conflicts", binary, image: binary, truncated, patch, message: null };
  }
  if (command === "open_repository") {
    if (values.path === "/cancel") return null;
    if (values.path === "/invalid") throw "Il percorso selezionato non è un repository Git.";
    const path = values.path ?? "/fixture/merge";
    const linked = /^(.*)\.worktrees\/([^/]+)$/.exec(path);
    if (linked) return { name: linked[2], path, gitDir: `${linked[1]}/.git/worktrees/${linked[2]}`, branch: worktreeFixtures(linked[1]).find((entry) => entry.path === path)?.branch ?? null, head: sha(2), bare: false };
    return { name: path.split("/").pop(), path, gitDir: `${path}/.git`, branch: "main", head: sha(4), bare: path === "/fixture/bare" };
  }
  if (command === "repository_changes") {
    const calls = changesCalls.get(values.path ?? "") ?? 0;
    changesCalls.set(values.path ?? "", calls + 1);
    if (values.path === "/fixture/failure" || (values.path === "/fixture/refresh-failure" && calls > 0)) throw "Directory di lavoro non più accessibile.";
    return changesFor(values.path);
  }
  if (command === "repository_history") {
    if (values.path === "/fixture/failure") throw "Repository non più accessibile.";
    const saved = savedCommits.get(values.path ?? "") ?? [];
    const empty = values.path === "/fixture/empty" && !saved.length;
    const head = saved[0]?.id ?? sha(4);
    const stashEntries = values.showStashes === false ? [] : stashSnapshots.get(values.path ?? "") ?? [];
    const stashCommits: Commit[] = stashEntries.map((entry, index) => ({ id: entry.id, parents: [head], subject: entry.message, author: "Giulia Rossi", timestamp: 1780000100 + stashEntries.length - index }));
    const historyCommits = [...stashCommits, ...saved, ...(values.path === "/fixture/empty" ? [] : commits)];
    const changes = changesFor(values.path);
    const limit = values.limit ?? 200;
    const result: History = {
      githubRepository: "fixture/preview",
      commits: historyCommits.slice(0, limit), hasMore: historyCommits.length > limit,
      refs: empty ? [] : [
        ...(fixtureBranches.get(key) ?? ["main", "feature/login"]).map((name) => ({ name, kind: "local", target: name === "feature/login" ? sha(2) : head, current: name === (branchNames.get(key) ?? "main"), upstream: fixtureUpstreams.has(`${key}:${name}`) ? fixtureUpstreams.get(`${key}:${name}`) ?? undefined : name === "main" ? "origin/main" : undefined })),
        { name: "origin/main", kind: "remote", target: sha(4), current: false },
        { name: "v1.0", kind: "tag", target: sha(1), current: false, annotated: true },
        { name: "prova", kind: "tag", target: sha(3), current: false },
        { name: "HEAD", kind: "head", target: head, current: true },
        ...stashEntries.map((entry, index) => ({ name: `stash@{${index}}`, kind: "stash", target: entry.id, current: false })),
      ],
      wip: changes.bare ? null : { staged: changes.staged.length, unstaged: changes.unstaged.filter((entry) => entry.status !== "untracked").length, untracked: changes.unstaged.filter((entry) => entry.status === "untracked").length, conflicts: changes.conflicts.length, files: new Set([...changes.staged, ...changes.unstaged, ...changes.conflicts].map((entry) => entry.path)).size, parent: empty ? null : head },
    };
    const byId = new Map(historyCommits.map((commit) => [commit.id, commit]));
    const reachable = new Set<string>();
    const currentBranch = result.refs.find((ref) => ref.kind === "local" && ref.current);
    const pending = result.refs.filter((ref) => ref.kind === "head" ? !currentBranch || !values.hiddenBranches?.includes(`local:${currentBranch.name}`) : ref.kind === "tag" ? values.showTags !== false : ref.kind === "stash" ? values.showStashes !== false : !values.hiddenBranches?.includes(`${ref.kind}:${ref.name}`)).map((ref) => ref.target);
    while (pending.length) {
      const id = pending.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      pending.push(...(byId.get(id)?.parents ?? []));
    }
    const visible = historyCommits.filter((commit) => reachable.has(commit.id));
    result.commits = visible.slice(0, limit);
    result.hasMore = visible.length > limit;
    return result;
  }
  throw new Error(`Comando inatteso nella fixture: ${command}`);
}, { shouldMockEvents: true });

const appRoot = createRoot(document.getElementById("root")!);
appRoot.render(<><div style={{ background: "#514321", padding: 12, fontSize: 12 }}><button type="button" onClick={() => void emit("tauri://close-requested")}>Simula chiusura finestra</button> VERIFICA UI · IPC simulato, dati sintetici. Percorsi: /fixture/merge, /fixture/commit-failure, /fixture/stage-failure, /fixture/diff-cases, /fixture/conflicts, /fixture/many-files, /fixture/refresh-failure, /fixture/empty, /fixture/clean, /fixture/bare, /fixture/failure, /fixture/push-failure, /fixture/push-no-remote, /fixture/push-no-upstream, /fixture/push-detached, /invalid, /cancel.</div><I18nProvider><App /></I18nProvider></>);
