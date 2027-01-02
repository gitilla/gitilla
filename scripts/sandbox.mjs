// Test mode: `npm run sandbox` opens Gitilla on a throwaway repository and deletes it on exit.
// The repository lives in a temporary folder with a local bare "origin": fetch, pull and push work offline,
// and before every fetch or pull a fake colleague publishes a new commit, so there is always something to pull.
// Two more tabs show layout edge cases: a repository with many parallel branches and 200 changed files,
// and one with no commits yet. Another one is a fork with several remotes (origin, upstream, two colleagues). Settings changed in this mode stay in memory (src/sandbox.ts).
// The "privato" remote of the first repository is served over HTTP with a login (prova / segreta),
// so a push or fetch towards it opens the credentials dialog.
// `--senza-app` only builds the repositories.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "gitilla-sandbox-")));
const repository = join(root, "ricettario"),
  fork = join(root, "ricettario-fork"),
  conflicted = join(root, "ricettario-conflitto"),
  regional = join(root, "archivio-ricette-regionali"),
  empty = join(root, "progetto-vuoto"),
  origin = join(root, "origin.git"),
  privateRemote = join(root, "privato.git"),
  backup = join(root, "backup.git"),
  colleague = join(root, "collega");
// An empty global config: the user's signing, hooks and templates must not affect the fake history.
const config = join(root, ".gitconfig");
writeFileSync(config, "[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n");

const giulia = ["Giulia Rossi", "giulia@example.invalid"],
  marco = ["Marco Bianchi", "marco@example.invalid"];
const sara = ["Sara Conti", "sara@example.invalid"],
  luca = ["Luca Ferri", "luca@example.invalid"];
const you = ["Tu (prova)", "prova@example.invalid"];
const now = Math.floor(Date.now() / 1000);

function git(cwd, args, author = you, hours = 0) {
  const date = `@${now - hours * 3600} +0200`;
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: author[0],
      GIT_AUTHOR_EMAIL: author[1],
      GIT_COMMITTER_NAME: author[0],
      GIT_COMMITTER_EMAIL: author[1],
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  }).trim();
}
function write(cwd, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
}
function commit(cwd, author, hours, message, files) {
  write(cwd, files);
  git(cwd, ["add", "--all"], author, hours);
  git(cwd, ["commit", "--quiet", "-m", message], author, hours);
}

const readme = (title = "Ricettario", intro = "Raccolta") =>
  `# ${title}\n\n${intro} di ricette di famiglia.\n\n## Avvio\n\nApri index.html nel browser.\nServe un browser recente.\n`;
// The cart module both sides of the sandbox merge edit; each option replaces one part of it.
const cart = ({
  iva = "0.22",
  spedizione = "4.9",
  rimuovi,
  totale,
  riepilogo,
  fine = "",
} = {}) => `// Carrello della spesa per le ricette.
export const IVA = ${iva};
export const SPEDIZIONE = ${spedizione};

export function nuovoCarrello() {
  return { righe: [], coupon: null };
}

export function aggiungi(carrello, ricetta, porzioni = 1) {
  carrello.righe.push({ ricetta, porzioni });
  return carrello;
}

${rimuovi ?? "export function rimuovi(carrello, nome) {\n  carrello.righe = carrello.righe.filter((r) => r.ricetta.nome !== nome);\n  return carrello;\n}\n\n"}export function subtotale(carrello) {
  return carrello.righe.reduce((somma, r) => somma + r.ricetta.prezzo * r.porzioni, 0);
}

export function totale(carrello) {
${totale ?? "  const base = subtotale(carrello);\n  return base + base * IVA + SPEDIZIONE;\n"}}

export function riepilogo(carrello) {
${riepilogo ?? '  return carrello.righe.map((r) => `${r.porzioni} × ${r.ricetta.nome}`).join("\\n");\n'}}
${fine}`;
const recipes = (names) =>
  `export const ricette = [\n${names.map((name) => `  ${name},\n`).join("")}];\n`;

function build() {
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  git(root, ["init", "--quiet", "--initial-branch=main", repository]);
  for (const [key, value] of [
    ["user.name", you[0]],
    ["user.email", you[1]],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ])
    git(repository, ["config", key, value]);
  git(repository, ["remote", "add", "origin", origin]);
  const r = repository;

  // main with two tags and a merged feature branch.
  commit(r, giulia, 500, "Primo commit: struttura del progetto", {
    "README.md": readme().replace("\nServe un browser recente.", ""),
    "index.html":
      '<!doctype html>\n<title>Ricettario</title>\n<script type="module" src="src/app.js"></script>\n',
    "src/app.js": 'import { ricette } from "./ricette.js";\n\nconsole.log("Ricettario");\n',
  });
  commit(r, marco, 480, "Aggiungi elenco ricette", {
    "src/ricette.js": recipes(['"Carbonara"', '"Risotto"', '"Lasagne"']),
  });
  commit(r, giulia, 460, "Stile di base", {
    "styles.css": "body {\n  font-family: system-ui;\n  margin: 2rem;\n}\n",
  });
  git(r, ["tag", "-a", "v0.1.0", "-m", "Prima versione"], giulia, 455);
  git(r, ["switch", "--quiet", "-c", "feature/login"]);
  commit(r, sara, 440, "Form di accesso", {
    "src/login.js": "export function login(utente, password) {\n  return utente && password;\n}\n",
  });
  commit(r, sara, 420, "Validazione della password", {
    "src/login.js":
      "export function login(utente, password) {\n  return Boolean(utente) && password.length >= 8;\n}\n",
  });
  git(r, ["switch", "--quiet", "main"]);
  commit(r, marco, 430, "Ordina le ricette per nome", {
    "src/ricette.js": recipes(['"Carbonara"', '"Lasagne"', '"Risotto"']),
  });
  git(
    r,
    ["merge", "--quiet", "--no-ff", "-m", "Merge branch 'feature/login'", "feature/login"],
    giulia,
    400,
  );
  commit(r, luca, 380, "Istruzioni nel README", { "README.md": readme() });
  git(r, ["tag", "-a", "v0.2.0", "-m", "Accesso utenti"], luca, 375);

  // A feature branch diverging from main.
  git(r, ["switch", "--quiet", "-c", "feature/ricerca"]);
  commit(r, marco, 360, "Barra di ricerca", {
    "src/ricerca.js":
      "export function cerca(ricette, testo) {\n  return ricette.filter((r) => r.includes(testo));\n}\n",
  });
  commit(r, marco, 300, "Ricerca senza maiuscole", {
    "src/ricerca.js":
      "export function cerca(ricette, testo) {\n  const t = testo.toLowerCase();\n  return ricette.filter((r) => r.toLowerCase().includes(t));\n}\n",
  });
  git(r, ["switch", "--quiet", "main"]);
  commit(r, giulia, 340, "Pagina dettaglio ricetta", {
    "src/dettaglio.js": "export function dettaglio(nome) {\n  return `<h2>${nome}</h2>`;\n}\n",
  });
  // Pushed, then deleted locally: it only exists on origin.
  git(r, ["switch", "--quiet", "-c", "feature/vecchia-grafica"]);
  commit(r, luca, 330, "Prototipo della nuova grafica", {
    "styles.css": "body {\n  font-family: Georgia, serif;\n  margin: 3rem;\n}\n",
  });
  git(r, ["switch", "--quiet", "main"]);
  commit(r, sara, 320, "Testi in inglese", {
    "src/i18n.js": 'export const en = { titolo: "Recipe book" };\n',
  });

  // Both branches change the README title, the recipe list and several parts of the cart, and one deletes
  // the translations the other edits: merging conflitto/titolo into main gives simple, multi-block and
  // modify/delete conflicts to try the conflict editor on.
  commit(r, giulia, 270, "Carrello della spesa", { "src/carrello.js": cart() });
  git(r, ["switch", "--quiet", "-c", "conflitto/titolo"]);
  commit(r, sara, 260, "Titolo più descrittivo", { "README.md": readme("Ricettario di casa") });
  commit(r, sara, 255, "Aggiungi il tiramisù", {
    "src/ricette.js": recipes(['"Carbonara"', '"Lasagne"', '"Risotto"', '"Tiramisù"']),
  });
  commit(r, sara, 254, "Carrello: IVA agevolata, coupon e svuota", {
    "src/carrello.js": cart({
      iva: "0.10",
      rimuovi: "",
      totale:
        "  const base = subtotale(carrello);\n  const sconto = carrello.coupon ? base * carrello.coupon.percentuale : 0;\n  return (base - sconto) * (1 + IVA) + SPEDIZIONE;\n",
      riepilogo:
        '  return carrello.righe.map((r) => `${r.porzioni} x ${r.ricetta.nome}`).join("\\n");\n',
      fine: "\nexport function svuota(carrello) {\n  carrello.righe = [];\n  carrello.coupon = null;\n  return carrello;\n}\n",
    }),
  });
  git(r, ["rm", "--quiet", "src/i18n.js"], sara, 253);
  commit(r, sara, 253, "Rimuovi le traduzioni", {});
  git(r, ["switch", "--quiet", "main"]);
  commit(r, luca, 250, "Titolo con il nome del progetto", {
    "README.md": readme("Ricettario di famiglia"),
  });
  commit(r, luca, 248, "Carrello: spedizione, arrotondamento e nomi senza maiuscole", {
    "src/carrello.js": cart({
      iva: "0.04",
      spedizione: "5.9",
      rimuovi:
        "export function rimuovi(carrello, nome) {\n  carrello.righe = carrello.righe.filter((r) => r.ricetta.nome.toLowerCase() !== nome.toLowerCase());\n  return carrello;\n}\n\n",
      totale:
        "  const base = subtotale(carrello);\n  const lordo = base + base * IVA + SPEDIZIONE;\n  return Math.round(lordo * 100) / 100;\n",
      riepilogo:
        '  return carrello.righe.map((r) => `${r.porzioni} × ${r.ricetta.nome}`).join(" · ");\n',
      fine: "\nexport function vuoto(carrello) {\n  return carrello.righe.length === 0;\n}\n",
    }),
  });
  commit(r, luca, 247, "Traduzioni in italiano", {
    "src/i18n.js":
      'export const en = { titolo: "Recipe book" };\nexport const it = { titolo: "Ricettario" };\n',
  });

  git(r, [
    "push",
    "--quiet",
    "--follow-tags",
    "-u",
    "origin",
    "main",
    "feature/login",
    "feature/ricerca",
    "feature/vecchia-grafica",
    "conflitto/titolo",
  ]);
  git(r, ["branch", "--quiet", "-D", "feature/vecchia-grafica"]);

  // Tags. A second remote, backup, has the two releases too: deleting v0.1.0 "from every remote"
  // removes it from both. v0.2.1 is on origin with its old message and was re-annotated locally:
  // pushing it is refused until "replace" is chosen. v0.3.0-rc and prova-locale were never pushed.
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", backup]);
  git(r, ["remote", "add", "backup", backup]);
  git(r, ["push", "--quiet", "backup", "v0.1.0", "v0.2.0"]);
  git(r, ["tag", "-a", "v0.2.1", "-m", "Correzioni", "main~1"], luca, 300);
  git(r, ["push", "--quiet", "origin", "v0.2.1"]);
  git(
    r,
    ["tag", "-f", "-a", "v0.2.1", "-m", "Correzioni al README e al carrello", "main~1"],
    luca,
    290,
  );
  git(
    r,
    ["tag", "-a", "v0.3.0-rc", "-m", "Candidata per la versione 0.3.0", "feature/ricerca"],
    marco,
    280,
  );
  git(r, ["tag", "prova-locale", "main~3"]);

  // Force push examples. riscrittura/menu was pushed and then rewritten locally: pushing it is rejected
  // and opens the force push confirmation, which counts the two remote commits it would remove.
  git(r, ["switch", "--quiet", "-c", "riscrittura/menu", "main"]);
  commit(r, giulia, 240, "Menu settimanale", {
    "menu.md": "# Menu della settimana\n\n- Lunedì: carbonara\n- Martedì: risotto\n",
  });
  commit(r, giulia, 238, "Menu: aggiungi i dolci", {
    "menu.md":
      "# Menu della settimana\n\n- Lunedì: carbonara\n- Martedì: risotto\n\n## Dolci\n\n- Tiramisù\n",
  });
  git(r, ["push", "--quiet", "-u", "origin", "riscrittura/menu"]);
  git(r, ["reset", "--quiet", "--hard", "HEAD~2"]);
  commit(r, you, 40, "Menu settimanale con i dolci", {
    "menu.md":
      "# Menu\n\n| Giorno | Piatto |\n|---|---|\n| Lunedì | Carbonara |\n| Martedì | Risotto |\n| Domenica | Tiramisù |\n",
  });
  // riscrittura/prezzi is rewritten too, but a colleague pushes on it after the last fetch (below):
  // the confirmation opens, then the lease refuses to overwrite the colleague's commit.
  git(r, ["switch", "--quiet", "-c", "riscrittura/prezzi", "main"]);
  commit(r, luca, 236, "Prezzi delle ricette", { "prezzi.md": "Carbonara 9 €\nRisotto 11 €\n" });
  git(r, ["push", "--quiet", "-u", "origin", "riscrittura/prezzi"]);
  git(r, ["reset", "--quiet", "--hard", "HEAD~1"]);
  commit(r, you, 35, "Prezzi delle ricette, IVA inclusa", {
    "prezzi.md": "Carbonara 9,90 €\nRisotto 12,10 €\n",
  });
  git(r, ["switch", "--quiet", "main"]);

  // Local commits not pushed yet, on main and feature/ricerca.
  commit(r, you, 30, "Tempo di preparazione delle ricette", {
    "src/ricette.js": recipes([
      '{ nome: "Carbonara", minuti: 20 }',
      '{ nome: "Lasagne", minuti: 90 }',
      '{ nome: "Risotto", minuti: 35 }',
    ]),
  });
  git(r, ["switch", "--quiet", "feature/ricerca"]);
  commit(r, marco, 50, "Evidenzia i risultati", {
    "styles.css":
      "body {\n  font-family: system-ui;\n  margin: 2rem;\n}\n\nmark {\n  background: gold;\n}\n",
  });
  // One commit ahead of main: merging it into main is a fast-forward.
  git(r, ["switch", "--quiet", "-c", "fix/refuso", "main"]);
  commit(r, giulia, 20, "Correggi refuso nel README", {
    "README.md": readme("Ricettario di famiglia", "Una raccolta"),
  });
  git(r, ["switch", "--quiet", "main"]);

  // The colleague's clone: two commits already on origin that a fetch will bring in.
  git(root, ["clone", "--quiet", origin, colleague]);
  commit(colleague, marco, 12, "Ricetta del tiramisù", {
    "ricette/tiramisu.md": "# Tiramisù\n\n- mascarpone\n- savoiardi\n- caffè\n",
  });
  commit(colleague, giulia, 6, "Indice delle ricette", {
    "ricette/README.md": "Le ricette complete sono in questa cartella.\n",
  });
  git(colleague, ["push", "--quiet", "origin", "main"]);
  git(colleague, ["switch", "--quiet", "-c", "riscrittura/prezzi", "origin/riscrittura/prezzi"]);
  commit(colleague, luca, 4, "Prezzi: aggiungi le lasagne", {
    "prezzi.md": "Carbonara 9 €\nRisotto 11 €\nLasagne 12 €\n",
  });
  git(colleague, ["push", "--quiet", "origin", "riscrittura/prezzi"]);
  git(colleague, ["switch", "--quiet", "main"]);
  // The colleague's commit is known locally, so the push is a plain non-fast-forward rejection, but
  // origin/riscrittura/prezzi still shows the old tip: fetching from the clone keeps the remote-tracking branch as is.
  git(r, ["fetch", "--quiet", colleague, "riscrittura/prezzi:refs/sandbox/prezzi"]);
  git(r, ["update-ref", "-d", "refs/sandbox/prezzi"]);

  // A second working tree, opened as its own tab, stopped in the middle of a conflicted merge:
  // the main one has local changes, which block merges.
  git(r, ["worktree", "add", "--quiet", "-b", "prova/conflitto", conflicted, "main"]);
  try {
    git(conflicted, ["merge", "--no-edit", "conflitto/titolo"]);
    throw new Error("Il merge di prova non ha prodotto conflitti.");
  } catch (error) {
    if (!git(conflicted, ["diff", "--name-only", "--diff-filter=U"])) throw error;
  }

  // A stash, then staged, unstaged and untracked changes.
  write(r, {
    "styles.css":
      "body {\n  font-family: system-ui;\n  margin: 2rem;\n  background: #111;\n  color: #eee;\n}\n",
  });
  git(r, ["stash", "push", "--quiet", "-m", "Prova tema scuro"]);
  write(r, { "src/preferiti.js": "export const preferiti = new Set();\n" });
  git(r, ["add", "src/preferiti.js"]);
  // A staged rename, shown as "old → new" in the Staged list.
  git(r, ["mv", "src/dettaglio.js", "src/scheda.js"]);
  write(r, {
    "src/app.js":
      'import { ricette } from "./ricette.js";\n\nconsole.log("Ricettario", ricette.length);\n\n// TODO: mostra le ricette nella pagina\n',
    "src/ricette.js":
      recipes([
        '{ nome: "Carbonara", minuti: 20 }',
        '{ nome: "Gnocchi", minuti: 60 }',
        '{ nome: "Lasagne", minuti: 90 }',
        '{ nome: "Risotto", minuti: 35 }',
      ]) + "\nexport const totale = ricette.length;\n",
    "appunti.txt": "Idee: ricette vegetariane, tempi di cottura.\n",
  });

  // Every fetch or pull from origin first runs this: the colleague pushes a new commit on main and on
  // the branch checked out in ricettario. Its output must stay off stdout, which carries the Git protocol.
  const hook = join(root, "nuovo-commit.sh");
  writeFileSync(
    hook,
    `#!/bin/sh
export GIT_CONFIG_GLOBAL='${config}' GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME='${marco[0]}' GIT_AUTHOR_EMAIL='${marco[1]}' GIT_COMMITTER_NAME='${marco[0]}' GIT_COMMITTER_EMAIL='${marco[1]}'
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
cd '${colleague}' || exit 1
current=$(git -C '${repository}' symbolic-ref --quiet --short HEAD)
for branch in $(printf '%s\\n' main $current | sort -u); do
  git ls-remote --exit-code --heads origin "$branch" || continue
  git fetch --quiet origin "$branch" && git switch --quiet --force -C "$branch" FETCH_HEAD || continue
  count=$(git rev-list --count HEAD)
  printf 'Novità numero %s dal collega.\\n' "$count" > "novita-$count.md"
  git add --all && git commit --quiet -m "Novità $count su $branch" && git push --quiet origin "$branch"
done >/dev/null 2>&1
exec git upload-pack "$@"
`,
  );
  chmodSync(hook, 0o755);
  git(r, ["config", "remote.origin.uploadpack", hook]);
}

// Layout edge cases: six unmerged branches make a wide graph, and 200 untracked files against 3 staged
// ones (a rename among them) split the Unstaged and Staged lists by file count.
function buildRegional() {
  const r = regional;
  git(root, ["init", "--quiet", "--initial-branch=main", r]);
  for (const [key, value] of [
    ["user.name", you[0]],
    ["user.email", you[1]],
    ["commit.gpgsign", "false"],
  ])
    git(r, ["config", key, value]);
  commit(r, giulia, 300, "Indice delle regioni", {
    "README.md": "# Archivio delle ricette regionali\n",
    "note/fonti.md": "Fonti delle ricette.\n",
  });
  const regions = [
    ["piemonte", giulia],
    ["liguria", marco],
    ["toscana", sara],
    ["campania", luca],
    ["sicilia", giulia],
    ["sardegna", marco],
  ];
  for (const [index, [region]] of regions.entries())
    git(r, ["branch", `regione/${region}-ricette-tradizionali`, "main"], you, 290 - index);
  for (let round = 0; round < 3; round++) {
    for (const [index, [region, author]] of regions.entries()) {
      git(r, ["switch", "--quiet", `regione/${region}-ricette-tradizionali`]);
      commit(
        r,
        author,
        280 - round * 40 - index * 5,
        `${region[0].toUpperCase()}${region.slice(1)}: ricetta ${round + 1} con ingredienti, tempi e varianti di famiglia`,
        { [`${region}/ricetta-${round + 1}.md`]: `# Ricetta ${round + 1}\n` },
      );
    }
  }
  git(r, ["switch", "--quiet", "main"]);
  commit(r, sara, 20, "Aggiorna le fonti", {
    "note/fonti.md": "Fonti delle ricette, con le date.\n",
  });
  git(r, ["tag", "-a", "v1.0.0-archivio-completo", "-m", "Archivio completo"], sara, 19);
  write(r, { "note/elenco.md": "Elenco delle ricette.\n" });
  git(r, ["add", "note/elenco.md"]);
  git(r, ["mv", "note/fonti.md", "note/bibliografia.md"]);
  write(r, { "README.md": "# Archivio delle ricette regionali\n\nUna ricetta per file.\n" });
  git(r, ["add", "README.md"]);
  const files = {};
  for (let index = 1; index <= 200; index++)
    files[`importate/ricetta-${String(index).padStart(3, "0")}.md`] =
      `# Ricetta importata ${index}\n`;
  write(r, files);
}

// A fork with several remotes: origin is your fork, upstream the original project, sara and luca two
// colleagues' forks. Every remote has branches the others lack, main is behind upstream/main (the fork
// needs syncing) and luca was never fetched, so it has no remote branches yet.
function buildFork() {
  const remotes = Object.fromEntries(
    ["upstream", "origin", "sara", "luca"].map((name) => [
      name,
      join(root, "remote", `${name}.git`),
    ]),
  );
  for (const path of Object.values(remotes))
    git(root, ["init", "--quiet", "--bare", "--initial-branch=main", path]);
  // The maintainer's clone writes upstream's history and, by URL, the forks' own branches.
  const m = join(root, "remote", "manutentore");
  git(root, ["init", "--quiet", "--initial-branch=main", m]);
  commit(m, giulia, 600, "Primo commit: struttura del progetto", {
    "README.md": readme(),
    "src/ricette.js": recipes(['"Carbonara"', '"Risotto"']),
  });
  commit(m, marco, 580, "Aggiungi le lasagne", {
    "src/ricette.js": recipes(['"Carbonara"', '"Lasagne"', '"Risotto"']),
  });
  git(m, ["tag", "-a", "v1.0.0", "-m", "Prima versione"], giulia, 575);
  // The forks start here.
  for (const name of ["upstream", "origin", "sara", "luca"])
    git(m, ["push", "--quiet", "--follow-tags", remotes[name], "main"]);
  git(m, ["switch", "--quiet", "-c", "fix/allergeni"]);
  commit(m, sara, 520, "Elenco degli allergeni", {
    "allergeni.md": "# Allergeni\n\n- Carbonara: uova, glutine\n- Lasagne: glutine, latte\n",
  });
  commit(m, sara, 500, "Allergeni: aggiungi il risotto", {
    "allergeni.md":
      "# Allergeni\n\n- Carbonara: uova, glutine\n- Lasagne: glutine, latte\n- Risotto: latte\n",
  });
  git(m, ["push", "--quiet", remotes.sara, "fix/allergeni"]);
  // sara's own main: checking out sara/main next to your main (which tracks origin) creates sara-main.
  git(m, ["switch", "--quiet", "-c", "sara-main", "main"]);
  commit(m, sara, 490, "Note per la traduzione", {
    "note.md": "Tradurre le ricette in inglese.\n",
  });
  git(m, ["push", "--quiet", remotes.sara, "sara-main:main"]);
  git(m, ["switch", "--quiet", "-c", "esperimento/foto", "main"]);
  commit(m, you, 450, "Prova: foto delle ricette", {
    "foto/README.md": "Foto delle ricette, una per piatto.\n",
  });
  git(m, ["push", "--quiet", remotes.origin, "esperimento/foto"]);
  git(m, ["switch", "--quiet", "main"]);
  git(m, ["branch", "--quiet", "-D", "fix/allergeni", "sara-main", "esperimento/foto"]);
  // Upstream moves on after the forks: a maintenance branch and three new commits on main.
  git(m, ["switch", "--quiet", "-c", "release/1.x"]);
  commit(m, giulia, 400, "Correggi i tempi della carbonara", {
    "README.md": readme("Ricettario", "Raccolta curata"),
  });
  git(m, ["tag", "-a", "v1.0.1", "-m", "Correzioni"], giulia, 399);
  git(m, ["switch", "--quiet", "main"]);
  commit(m, marco, 300, "Aggiungi il tiramisù", {
    "src/ricette.js": recipes(['"Carbonara"', '"Lasagne"', '"Risotto"', '"Tiramisù"']),
  });
  commit(m, giulia, 200, "Pagina dei dolci", { "dolci.md": "# Dolci\n\n- Tiramisù\n" });
  commit(m, luca, 100, "Indice delle ricette nel README", {
    "README.md": readme("Ricettario", "Raccolta indicizzata"),
  });
  git(m, ["push", "--quiet", "--follow-tags", remotes.upstream, "main", "release/1.x"]);

  // Your clone of the fork.
  const r = fork;
  git(root, ["clone", "--quiet", remotes.origin, r]);
  for (const [key, value] of [
    ["user.name", you[0]],
    ["user.email", you[1]],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ])
    git(r, ["config", key, value]);
  for (const name of ["upstream", "sara", "luca"]) git(r, ["remote", "add", name, remotes[name]]);
  git(r, ["fetch", "--quiet", "--tags", "upstream"]);
  git(r, ["fetch", "--quiet", "sara"]);
  // Your branch: pushed to origin, then one more local commit to push.
  git(r, ["switch", "--quiet", "-c", "feature/menu-vegano"]);
  commit(r, you, 60, "Menu vegano", { "vegano.md": "# Menu vegano\n\n- Risotto ai funghi\n" });
  git(r, ["push", "--quiet", "-u", "origin", "feature/menu-vegano"]);
  commit(r, you, 10, "Menu vegano: aggiungi un dolce", {
    "vegano.md": "# Menu vegano\n\n- Risotto ai funghi\n- Sorbetto al limone\n",
  });
  // Reviewing a colleague's branch: tracks sara/fix/allergeni.
  git(r, ["switch", "--quiet", "-c", "revisione/allergeni", "--track", "sara/fix/allergeni"]);
  git(r, ["switch", "--quiet", "main"]);
}

// A password-protected Git server on localhost, through Git's own CGI program.
const login = { user: "prova", password: "segreta" };
function startPrivateServer() {
  const expected = `Basic ${Buffer.from(`${login.user}:${login.password}`).toString("base64")}`;
  const server = createServer((request, response) => {
    if (request.headers.authorization !== expected) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="gitilla sandbox"' }).end();
      return;
    }
    const [path, query = ""] = (request.url ?? "/").split("?");
    const backend = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: path,
        QUERY_STRING: query,
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        CONTENT_LENGTH: request.headers["content-length"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: request.headers["git-protocol"] ?? "",
        REMOTE_USER: login.user,
        REMOTE_ADDR: "127.0.0.1",
      },
    });
    request.pipe(backend.stdin);
    const chunks = [];
    backend.stdout.on("data", (chunk) => chunks.push(chunk));
    backend.on("close", () => {
      const output = Buffer.concat(chunks);
      const end = output.indexOf("\r\n\r\n");
      const headers = {};
      let status = 200;
      for (const line of output.subarray(0, Math.max(end, 0)).toString().split("\r\n")) {
        const [name, ...value] = line.split(": ");
        if (name.toLowerCase() === "status") status = Number.parseInt(value.join(": "), 10);
        else if (name) headers[name] = value.join(": ");
      }
      response.writeHead(status, headers).end(end < 0 ? output : output.subarray(end + 4));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}
function addPrivateRemote(port) {
  const url = `http://127.0.0.1:${port}/privato.git`;
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", privateRemote]);
  git(privateRemote, ["config", "http.receivepack", "true"]);
  git(repository, ["push", "--quiet", privateRemote, "main"]);
  git(repository, ["remote", "add", "privato", url]);
  // The throwaway login must not reach the user's real credential helper, or a proxy.
  git(repository, ["config", `credential.${url.replace(/\/privato\.git$/, "")}.helper`, ""]);
  git(repository, ["config", `http.${url}.proxy`, ""]);
}

// npm run sandbox -- --stacked opens the stacked branch repro first.
const stacked = process.argv.includes("--stacked") ? join(root, "stacked") : null;
function buildStacked(path) {
  const remote = join(root, "stacked.git");
  git(root, ["init", "--bare", "--initial-branch=master", remote]);
  git(root, ["init", "--initial-branch=master", path]);
  git(path, ["config", "user.name", you[0]]);
  git(path, ["config", "user.email", you[1]]);
  git(path, ["remote", "add", "origin", remote]);
  commit(path, you, 3, "Initial commit", { "README.md": "# Stacked branches" });
  git(path, ["switch", "-c", "A"]);
  commit(path, you, 2, "Add A", { "A.txt": "A" });
  git(path, ["switch", "-c", "B"]);
  commit(path, you, 1, "Add B on top of A", { "B.txt": "B" });
  git(path, ["push", "-u", "origin", "master", "A", "B"]);
  git(path, ["switch", "A"]);
  console.log("Stacked branches:", path);
}

// npm run sandbox -- --large-diffs opens a dedicated repo exercising every large-diff optimization.
const largeDiffs = process.argv.includes("--large-diffs") ? join(root, "large-diffs") : null;
function buildLargeDiffs(path) {
  git(root, ["init", "--quiet", "--initial-branch=main", path]);
  for (const [key, value] of [
    ["user.name", you[0]],
    ["user.email", you[1]],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ]) {
    git(path, ["config", key, value]);
  }
  const makeGapFile = (v) => {
    const lines = [
      "// 2,500-line file with 15 scattered hunks: test Unified collapsed gaps and Cmd+F on PORTION",
    ];
    for (let i = 1; i <= 2500; i++) {
      const hit = v === 2 && i % 160 === 0;
      lines.push(
        `export const item_${i} = { id: ${i}, portion: "${hit ? "PORTION_DOUBLE" : "PORTION_BASE"}", note: "Line ${i}" };`,
      );
      if (hit) lines.push(`// Hunk update at line ${i} containing keyword PORTION`);
    }
    return lines.join("\n") + "\n";
  };
  const makeFastModeFile = (v) => {
    const lines = [
      "// Diff > 2,500 lines: automatically enables Large Diff Mode, Web Worker highlighting, and bucketed ChangeRuler",
    ];
    for (let i = 1; i <= 2000; i++) {
      if (v === 1) {
        lines.push(`export function compute_${i}(value: number): number { return value * ${i}; }`);
        lines.push(`export const label_${i} = "old_value_${i}";`);
      } else {
        lines.push(
          `export function compute_${i}(value: number): number { return value * ${i + 1}; }`,
        );
        lines.push(`export const label_${i} = "new_value_${i}";`);
      }
      if (i % 10 === 0) lines.push(`// Block separator ${i}`);
    }
    return lines.join("\n") + "\n";
  };
  const makeMinified = (v) =>
    `!function(e){const t=[${Array.from({ length: 240 }, (_, i) => `{"k":"key_${i}","v":${v === 1 ? i : i + 100}}`).join(",")}];console.log(t.length)}(window);\n`;
  const makeHugeJson = (v) => {
    const rows = ["{"];
    const total = v === 1 ? 100 : 14000;
    for (let i = 1; i <= total; i++) {
      const comma = i < total ? "," : "";
      rows.push(
        `  "entry_${String(i).padStart(5, "0")}": { "version": ${v}, "name": "Record ${i}", "active": ${i % 2 === 0} }${comma}`,
      );
    }
    rows.push("}");
    return rows.join("\n") + "\n";
  };
  const makeNewSingleBlock = () => {
    const lines = [
      "// New 4,000-line file: exercises Split view block chunking without mounting all rows at once",
    ];
    for (let i = 1; i <= 4000; i++) {
      lines.push(`export const record_${i} = { index: ${i}, token: "TKN_${i}", enabled: true };`);
    }
    return lines.join("\n") + "\n";
  };

  commit(path, giulia, 2, "Base revision for large diff tests", {
    "01-unified-gaps.ts": makeGapFile(1),
    "02-fast-mode.ts": makeFastModeFile(1),
    "03-minified.min.js": makeMinified(1),
    "04-over-limit-load-anyway.json": makeHugeJson(1),
  });
  write(path, {
    "01-unified-gaps.ts": makeGapFile(2),
    "02-fast-mode.ts": makeFastModeFile(2),
    "03-minified.min.js": makeMinified(2),
    "04-over-limit-load-anyway.json": makeHugeJson(2),
    "05-single-block-split.ts": makeNewSingleBlock(),
  });
  console.log("Large diffs sandbox:", path);
}

let cleaned = false;
function clean() {
  if (cleaned) return;
  cleaned = true;
  // Only the folder created above is deleted.
  rmSync(root, { recursive: true, force: true });
  console.log("Repository di prova eliminata.");
}

try {
  if (largeDiffs) buildLargeDiffs(largeDiffs);
  if (stacked) buildStacked(stacked);
  build();
  buildRegional();
  buildFork();
  git(root, ["init", "--quiet", "--initial-branch=main", empty]);
} catch (error) {
  clean();
  throw error;
}
const privateServer = await startPrivateServer();
try {
  addPrivateRemote(privateServer.address().port);
} catch (error) {
  clean();
  throw error;
}
console.log(
  `Repository di prova: ${repository}\nMerge con conflitti: ${conflicted}\nMolti rami e 200 file: ${regional}\nFork con più remote: ${fork}\nSenza commit: ${empty}\nRemote "privato" con login: ${login.user} / ${login.password}`,
);
if (process.argv.includes("--senza-app")) {
  console.log("Premi Ctrl+C per eliminarla.");
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      clean();
      process.exit(0);
    });
  setInterval(() => {}, 1 << 30);
} else {
  const app = spawn("npm", ["run", "tauri", "dev"], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      VITE_GITILLA_SANDBOX: JSON.stringify(
        [largeDiffs, stacked, repository, conflicted, regional, fork, empty].filter(Boolean),
      ),
    },
  });
  // Ctrl+C reaches the app too: clean up once it has exited.
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
  app.on("exit", (code) => {
    clean();
    process.exit(code ?? 0);
  });
}
