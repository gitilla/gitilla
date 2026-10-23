use crate::{
    repository::{git, git_command, inspect_repository},
    worktree::read_worktree_changes,
};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    process::{Output, Stdio},
    sync::Mutex,
};

static MUTATION: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize)]
pub struct Stash {
    pub id: String,
    pub selector: String,
    pub message: String,
}
#[derive(Debug, Serialize)]
pub struct StashResult {
    pub conflicts: bool,
}

fn required(output: Output) -> Result<Output, String> {
    if output.status.success() {
        Ok(output)
    } else {
        Err(format!(
            "Operazione stash non riuscita: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

pub fn read_stashes(path: &Path) -> Result<Vec<Stash>, String> {
    let repository = inspect_repository(path)?;
    let output = required(git(
        Path::new(&repository.path),
        &["stash", "list", "--format=%H%x00%gd%x00%gs%x00"],
    )?)?;
    let mut records = output.stdout.split(|b| *b == 0);
    let mut stashes = Vec::new();
    while let Some(id) = records.next() {
        let id = std::str::from_utf8(id)
            .map_err(|_| "Risposta stash non UTF-8.")?
            .trim_start_matches('\n');
        if id.is_empty() {
            continue;
        }
        let selector = records.next().ok_or("Risposta stash incompleta.")?;
        let message = records.next().ok_or("Risposta stash incompleta.")?;
        stashes.push(Stash {
            id: id.into(),
            selector: String::from_utf8_lossy(selector).into_owned(),
            message: String::from_utf8_lossy(message).into_owned(),
        });
    }
    Ok(stashes)
}

// Hold Git's real index lock while stash operates on an isolated index.
struct StashIndex {
    index: PathBuf,
    lock: PathBuf,
    temporary: PathBuf,
    final_index: PathBuf,
    file: Option<File>,
    published: bool,
}
impl Drop for StashIndex {
    fn drop(&mut self) {
        self.file.take();
        if !self.published {
            let _ = fs::remove_file(&self.lock);
        }
        for path in [&self.temporary, &self.final_index] {
            let _ = fs::remove_file(path);
            let _ = fs::remove_file(format!("{}.lock", path.display()));
        }
    }
}
impl StashIndex {
    fn new(root: &Path) -> Result<Self, String> {
        let result = required(git(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", "index"],
        )?)?;
        let index = PathBuf::from(
            std::str::from_utf8(&result.stdout)
                .map_err(|_| "Indice non UTF-8.")?
                .trim_end_matches('\n'),
        );
        let lock = PathBuf::from(format!("{}.lock", index.display()));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
            .map_err(|e| format!("Indice Git occupato o non accessibile: {e}"))?;
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let transaction = Self {
            temporary: index
                .with_file_name(format!("gitilla-stash-{}-{unique}", std::process::id())),
            final_index: index.with_file_name(format!(
                "gitilla-stash-final-{}-{unique}",
                std::process::id()
            )),
            index,
            lock,
            file: Some(file),
            published: false,
        };
        for target in [&transaction.temporary, &transaction.final_index] {
            let bytes = fs::read(&transaction.index)
                .map_err(|e| format!("Impossibile leggere l’indice: {e}"))?;
            OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(target)
                .and_then(|mut f| f.write_all(&bytes))
                .map_err(|e| format!("Impossibile preparare l’indice stash: {e}"))?;
        }
        Ok(transaction)
    }
    fn run(&self, root: &Path, index: &Path, args: &[&str]) -> Result<Output, String> {
        required(
            crate::activity::output(root, git_command(root)
                .args(args)
                .env("GIT_INDEX_FILE", index)
                .env_remove("GIT_LITERAL_PATHSPECS")
                .env_remove("GIT_GLOB_PATHSPECS")
                .env_remove("GIT_NOGLOB_PATHSPECS")
                .env_remove("GIT_ICASE_PATHSPECS"))
                .map_err(|e| format!("Impossibile eseguire Git: {e}"))?,
        )
    }
    fn publish(&mut self) -> Result<(), String> {
        let bytes = fs::read(&self.final_index)
            .map_err(|e| format!("Stash salvato, impossibile leggere l’indice aggiornato: {e}"))?;
        let file = self.file.as_mut().unwrap();
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| format!("Stash salvato, impossibile salvare l’indice aggiornato: {e}"))?;
        self.file.take();
        fs::rename(&self.lock, &self.index)
            .map_err(|e| format!("Stash salvato, impossibile aggiornare l’indice: {e}"))?;
        self.published = true;
        Ok(())
    }
}

pub fn create_stash(path: &Path, message: &str, paths: Option<Vec<String>>) -> Result<(), String> {
    let _guard = MUTATION.lock().map_err(|_| "Operazione stash occupata.")?;
    if message.contains('\0') {
        return Err("Messaggio stash non valido.".into());
    }
    let repository = inspect_repository(path)?;
    if repository.bare || repository.head.is_none() {
        return Err(
            "Lo stash richiede un repository con almeno un commit e una directory di lavoro."
                .into(),
        );
    }
    let root = Path::new(&repository.path);
    let mut index = StashIndex::new(root)?;
    let changes = read_worktree_changes(root)?;
    if !changes.conflicts.is_empty() {
        return Err("Risolvi i conflitti prima di creare uno stash.".into());
    }
    if changes.staged.is_empty() && changes.unstaged.is_empty() {
        return Err("Non ci sono modifiche da salvare nello stash.".into());
    }
    let mut targets = BTreeSet::new();
    if let Some(paths) = &paths {
        if paths.is_empty() {
            return Err("Seleziona almeno un file.".into());
        }
        for path in paths {
            let mut found = false;
            for file in changes
                .staged
                .iter()
                .chain(&changes.unstaged)
                .filter(|f| &f.path == path)
            {
                found = true;
                targets.insert(file.path.clone());
                if file.status == "renamed" {
                    if let Some(original) = &file.original_path {
                        targets.insert(original.clone());
                    }
                }
            }
            if !found
                || path.contains('\0')
                || Path::new(path).is_absolute()
                || Path::new(path)
                    .components()
                    .any(|part| matches!(part, std::path::Component::ParentDir))
            {
                return Err(format!(
                    "Il file non appartiene più alle modifiche selezionate: {path}"
                ));
            }
        }
        for file in changes.staged.iter().chain(&changes.unstaged) {
            if !targets.contains(&file.path)
                && targets.iter().any(|target| {
                    file.path.starts_with(&format!("{target}/"))
                        || target.starts_with(&format!("{}/", file.path))
                })
            {
                return Err(format!(
                    "Seleziona anche le modifiche collegate alla conversione file/cartella: {}",
                    file.path
                ));
            }
        }
        // Native pathspec stash also captures unrelated stage; exclude it from the temporary index.
        let mut unrelated = BTreeSet::new();
        for file in &changes.staged {
            unrelated.insert(file.path.as_str());
            if file.status == "renamed" {
                if let Some(original) = &file.original_path {
                    unrelated.insert(original.as_str());
                }
            }
        }
        unrelated.retain(|path| !targets.contains(*path));
        if !unrelated.is_empty() {
            let mut reset = vec!["--literal-pathspecs", "reset", "--quiet", "HEAD", "--"];
            reset.extend(unrelated);
            index.run(root, &index.temporary, &reset)?;
        }
        // Stash rejects deleted index paths; expose their HEAD entries so it captures their worktree deletion.
        let indexed = index.run(root, &index.temporary, &["ls-files", "-z"])?;
        let indexed: BTreeSet<&[u8]> = indexed.stdout.split(|byte| *byte == 0).collect();
        let missing: Vec<&str> = targets
            .iter()
            .filter(|target| !indexed.contains(target.as_bytes()))
            .map(String::as_str)
            .collect();
        if !missing.is_empty() {
            let mut reset = vec!["--literal-pathspecs", "reset", "--quiet", "HEAD", "--"];
            reset.extend(missing);
            index.run(root, &index.temporary, &reset)?;
        }
        let mut reset = vec!["--literal-pathspecs", "reset", "--quiet", "HEAD", "--"];
        reset.extend(targets.iter().map(String::as_str));
        index.run(root, &index.final_index, &reset)?;
    } else {
        index.run(root, &index.final_index, &["read-tree", "HEAD"])?;
    }
    let mut args = Vec::new();
    if paths.is_some() {
        args.push("--literal-pathspecs");
    }
    args.extend(["stash", "push", "--include-untracked"]);
    if !message.trim().is_empty() {
        args.extend(["--message", message.trim()]);
    }
    if paths.is_some() {
        args.push("--");
        args.extend(targets.iter().map(String::as_str));
    }
    let count = read_stashes(root)?.len();
    index.run(root, &index.temporary, &args)?;
    if read_stashes(root)?.len() <= count {
        return Err("Git non ha creato uno stash. Le modifiche ai submodule devono essere salvate nel relativo repository.".into());
    }
    index.publish()
}

pub fn stash_action(path: &Path, id: &str, action: &str) -> Result<StashResult, String> {
    let _guard = MUTATION.lock().map_err(|_| "Operazione stash occupata.")?;
    if !matches!(action, "apply" | "pop" | "drop") {
        return Err("Operazione stash non valida.".into());
    }
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Err("Un repository bare non supporta questa operazione stash.".into());
    }
    let root = Path::new(&repository.path);
    let current = || -> Result<Stash, String> {
        read_stashes(root)?
            .into_iter()
            .find(|stash| stash.id == id)
            .ok_or_else(|| "Lo stash non esiste più. Aggiorna l’elenco e riprova.".into())
    };
    current()?;
    if action != "drop" {
        if !read_worktree_changes(root)?.conflicts.is_empty() {
            return Err("Risolvi i conflitti prima di applicare uno stash.".into());
        }
        let _aside = UntrackedAside::new(root, id)?;
        let output = git(root, &["stash", "apply", id])?;
        if !output.status.success() {
            if !read_worktree_changes(root)?.conflicts.is_empty() {
                // Git keeps a stash whose pop conflicts: drop it once the conflicts are resolved.
                if action == "pop" {
                    if let Ok(marker) = pending_pop(root) {
                        let _ = fs::write(marker, id);
                    }
                }
                return Ok(StashResult { conflicts: true });
            }
            required(output)?;
        }
    }
    if action != "apply" {
        // shortcut: external Git clients are not serialized; coordinate reflog locking before supporting concurrent stash writers.
        let stash = current()?;
        required(git(root, &["stash", "drop", &stash.selector])?)?;
    }
    Ok(StashResult { conflicts: false })
}

fn pending_pop(root: &Path) -> Result<PathBuf, String> {
    let output = required(git(
        root,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "gitilla-pending-pop",
        ],
    )?)?;
    Ok(PathBuf::from(
        String::from_utf8_lossy(&output.stdout).trim_end_matches(['\r', '\n']),
    ))
}

/// Drops the stash of a conflicted Pop once its conflicts are resolved. A working directory
/// left without changes means the pop was abandoned (changes discarded), so the stash is kept.
pub fn finish_pending_pop(path: &Path) -> Result<(), String> {
    let _guard = MUTATION.lock().map_err(|_| "Operazione stash occupata.")?;
    let repository = inspect_repository(path)?;
    if repository.bare {
        return Ok(());
    }
    let root = Path::new(&repository.path);
    let marker = pending_pop(root)?;
    let Ok(id) = fs::read_to_string(&marker) else {
        return Ok(());
    };
    let changes = read_worktree_changes(root)?;
    if !changes.conflicts.is_empty() {
        return Ok(());
    }
    let _ = fs::remove_file(&marker);
    if changes.staged.is_empty() && changes.unstaged.is_empty() {
        return Ok(());
    }
    if let Some(stash) = read_stashes(root)?
        .into_iter()
        .find(|stash| stash.id == id.trim())
    {
        required(git(root, &["stash", "drop", &stash.selector])?)?;
    }
    Ok(())
}

// Untracked files of a stash that already exist with the same content (Finder recreates
// `.DS_Store`, for example) are moved away during apply: Git refuses to restore over them after
// it has already applied the tracked changes, so Pop would leave the stash in the list.
struct UntrackedAside {
    directory: PathBuf,
    moved: Vec<(PathBuf, PathBuf)>,
}
impl Drop for UntrackedAside {
    fn drop(&mut self) {
        for (original, aside) in &self.moved {
            if fs::symlink_metadata(original).is_err() {
                let _ = fs::rename(aside, original);
            } else {
                let _ = fs::remove_file(aside);
            }
        }
        let _ = fs::remove_dir(&self.directory);
    }
}
impl UntrackedAside {
    fn new(root: &Path, id: &str) -> Result<Self, String> {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let name = format!("gitilla-stash-aside-{}-{unique}", std::process::id());
        let directory = required(git(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", &name],
        )?)?;
        let mut aside = Self {
            directory: PathBuf::from(
                String::from_utf8_lossy(&directory.stdout).trim_end_matches('\n'),
            ),
            moved: Vec::new(),
        };
        let untracked = format!("{id}^3");
        if !git(root, &["rev-parse", "--verify", "--quiet", &untracked])?
            .status
            .success()
        {
            return Ok(aside);
        }
        let listed = required(git(
            root,
            &["ls-tree", "-r", "-z", "--full-tree", &untracked],
        )?)?;
        let mut existing = Vec::new();
        for record in listed.stdout.split(|b| *b == 0) {
            let record = String::from_utf8_lossy(record);
            let Some((meta, path)) = record.split_once('\t') else {
                continue;
            };
            let worktree = root.join(path);
            if fs::symlink_metadata(&worktree).is_ok() {
                let oid = meta.split(' ').nth(2).unwrap_or_default().to_owned();
                existing.push((path.to_owned(), worktree, oid));
            }
        }
        for (path, worktree, oid) in existing {
            let same = fs::symlink_metadata(&worktree).is_ok_and(|meta| meta.is_file())
                && required(git(root, &["hash-object", "--", path.as_str()])?)
                    .is_ok_and(|output| String::from_utf8_lossy(&output.stdout).trim() == oid)
                && required(git(
                    root,
                    &["--literal-pathspecs", "ls-files", "-z", "--", path.as_str()],
                )?)
                .is_ok_and(|output| output.stdout.is_empty());
            if !same {
                return Err(format!(
                    "Il file non tracciato {path} esiste già con un contenuto diverso da quello dello stash: spostalo o eliminalo e riprova."
                ));
            }
            fs::create_dir_all(&aside.directory)
                .map_err(|e| format!("Impossibile preparare lo stash: {e}"))?;
            let target = aside.directory.join(aside.moved.len().to_string());
            fs::rename(&worktree, &target)
                .map_err(|e| format!("Impossibile preparare lo stash: {e}"))?;
            aside.moved.push((worktree, target));
        }
        Ok(aside)
    }
}

/// Replaces the commit of one stash entry, keeping its message and its position in the list.
/// The entries above it are dropped and stored again, because Git only adds stashes on top.
pub fn replace_stash_entry(
    root: &Path,
    index: usize,
    expected: &str,
    oid: &str,
) -> Result<(), String> {
    let stashes = read_stashes(root)?;
    if stashes.get(index).map(|stash| stash.id.as_str()) != Some(expected) {
        return Err("Lo stash non esiste più. Aggiorna l’elenco e riprova.".into());
    }
    let above = &stashes[..=index];
    let store = |stash: &Stash, oid: &str| {
        required(git(
            root,
            &["stash", "store", "-q", "-m", &stash.message, oid],
        )?)
        .map(|_| ())
    };
    for dropped in 0..above.len() {
        if let Err(error) = required(git(root, &["stash", "drop", "-q", "stash@{0}"])?) {
            for stash in above[..dropped].iter().rev() {
                let _ = store(stash, &stash.id);
            }
            return Err(error);
        }
    }
    let mut result = Ok(());
    for (position, stash) in above.iter().enumerate().rev() {
        let stored = if position == index {
            store(stash, oid).or_else(|error| store(stash, &stash.id).and(Err(error)))
        } else {
            store(stash, &stash.id)
        };
        if result.is_ok() {
            result = stored;
        }
    }
    result
}

// A throwaway index used to edit the stash trees without touching the repository's own.
struct ScratchIndex(PathBuf);
impl Drop for ScratchIndex {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let _ = fs::remove_file(format!("{}.lock", self.0.display()));
    }
}
impl ScratchIndex {
    fn run(&self, root: &Path, args: &[&str]) -> Result<String, String> {
        let output = required(
            git_command(root)
                .args(args)
                .env("GIT_INDEX_FILE", &self.0)
                .output()
                .map_err(|e| format!("Impossibile eseguire Git: {e}"))?,
        )?;
        Ok(String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_owned())
    }
    /// Loads `tree`, puts `paths` back as they are in `base` (or removes them) and writes the tree.
    fn rewrite(
        &self,
        root: &Path,
        tree: &str,
        base: Option<&str>,
        paths: &BTreeSet<String>,
    ) -> Result<(String, bool), String> {
        let _ = fs::remove_file(&self.0);
        self.run(root, &["read-tree", tree])?;
        for path in paths {
            let mut entry = None;
            if let Some(base) = base {
                let listed = required(git(
                    root,
                    &["ls-tree", "-z", "--full-tree", base, "--", path],
                )?)?;
                entry = listed.stdout.split(|b| *b == 0).find_map(|record| {
                    let record = std::str::from_utf8(record).ok()?;
                    let (meta, name) = record.split_once('\t')?;
                    let mut meta = meta.split(' ');
                    let (mode, kind, oid) = (meta.next()?, meta.next()?, meta.next()?);
                    (name == path && kind != "tree").then(|| format!("{mode},{oid},{path}"))
                });
            }
            match entry {
                Some(info) => self.run(root, &["update-index", "--add", "--cacheinfo", &info])?,
                None => self.run(root, &["update-index", "--force-remove", "--", path])?,
            };
        }
        let empty = self.run(root, &["ls-files", "-z"])?.is_empty();
        Ok((self.run(root, &["write-tree"])?, empty))
    }
}

/// Removes one file from a stash; returns the id of the rewritten stash.
pub fn remove_stash_file(path: &Path, id: &str, file: &str) -> Result<String, String> {
    let _guard = MUTATION.lock().map_err(|_| "Operazione stash occupata.")?;
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let index = read_stashes(root)?
        .iter()
        .position(|stash| stash.id == id)
        .ok_or("Lo stash non esiste più. Aggiorna l’elenco e riprova.")?;
    let commit = |format: &str, oid: &str| -> Result<String, String> {
        let output = required(git(
            root,
            &[
                "log",
                "-1",
                "--no-show-signature",
                "--date=raw",
                &format!("--format={format}"),
                oid,
                "--",
            ],
        )?)?;
        Ok(String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_owned())
    };
    let parents: Vec<String> = commit("%P", id)?
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    if parents.len() < 2 {
        return Err("Questo commit non è uno stash.".into());
    }
    // The file and, for a rename, its original path go back to how they were before the stash.
    let mut paths = BTreeSet::new();
    let changed = required(git(
        root,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--name-status",
            "--find-renames",
            &parents[0],
            id,
            "--",
        ],
    )?)?;
    let mut fields = changed
        .stdout
        .split(|b| *b == 0)
        .map(|field| String::from_utf8_lossy(field).into_owned());
    while let Some(code) = fields.next().filter(|code| !code.is_empty()) {
        let first = fields.next().unwrap_or_default();
        let second =
            matches!(code.as_bytes()[0], b'R' | b'C').then(|| fields.next().unwrap_or_default());
        if second.as_deref().unwrap_or(&first) == file {
            paths.insert(file.to_owned());
            if code.starts_with('R') {
                paths.insert(first);
            }
        }
    }
    let untracked = parents.get(2);
    if let Some(untracked) = untracked {
        let listed = required(git(
            root,
            &[
                "ls-tree",
                "-r",
                "-z",
                "--name-only",
                "--full-tree",
                untracked,
                "--",
                file,
            ],
        )?)?;
        if listed
            .stdout
            .split(|b| *b == 0)
            .any(|name| name == file.as_bytes())
        {
            paths.insert(file.to_owned());
        }
    }
    if paths.is_empty() {
        return Err(format!("Il file non fa parte dello stash: {file}"));
    }
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let scratch = ScratchIndex(std::env::temp_dir().join(format!(
        "gitilla-stash-edit-{}-{unique}",
        std::process::id()
    )));
    let base = format!("{}^{{tree}}", parents[0]);
    let base_tree = commit("%T", &parents[0])?;
    let (tree, _) = scratch.rewrite(root, &format!("{id}^{{tree}}"), Some(&base), &paths)?;
    let (index_tree, _) = scratch.rewrite(
        root,
        &format!("{}^{{tree}}", parents[1]),
        Some(&base),
        &paths,
    )?;
    let untracked_tree = untracked
        .map(|oid| scratch.rewrite(root, &format!("{oid}^{{tree}}"), None, &paths))
        .transpose()?;
    if tree == base_tree
        && index_tree == base_tree
        && untracked_tree.as_ref().is_none_or(|(_, empty)| *empty)
    {
        return Err(
            "È l’unico file dello stash: elimina lo stash invece di togliere il file.".into(),
        );
    }
    // New commits keep the authors, dates and messages of the ones they replace.
    let recommit = |original: &str, tree: &str, parents: &[&str]| -> Result<String, String> {
        let meta = commit(
            "%T%x00%P%x00%an%x00%ae%x00%ad%x00%cn%x00%ce%x00%cd",
            original,
        )?;
        let meta: Vec<&str> = meta.splitn(8, '\0').collect();
        if meta.len() != 8 {
            return Err("Metadati dello stash non validi.".into());
        }
        if meta[0] == tree && meta[1].split_whitespace().eq(parents.iter().copied()) {
            return Ok(original.to_owned());
        }
        // The message is copied byte for byte: `-m` would add a newline Git stash doesn't write.
        let raw = required(git(root, &["cat-file", "commit", original])?)?.stdout;
        let message = raw
            .windows(2)
            .position(|pair| pair == b"\n\n")
            .map_or(&[][..], |start| &raw[start + 2..]);
        let mut command = git_command(root);
        command.args(["commit-tree", tree]);
        for parent in parents {
            command.args(["-p", parent]);
        }
        let keys = [
            "GIT_AUTHOR_NAME",
            "GIT_AUTHOR_EMAIL",
            "GIT_AUTHOR_DATE",
            "GIT_COMMITTER_NAME",
            "GIT_COMMITTER_EMAIL",
            "GIT_COMMITTER_DATE",
        ];
        command.envs(keys.into_iter().zip(&meta[2..8]));
        let failed = |e: std::io::Error| format!("Impossibile eseguire Git: {e}");
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(failed)?;
        child
            .stdin
            .take()
            .ok_or("Impossibile eseguire Git.")?
            .write_all(message)
            .map_err(failed)?;
        let output = required(child.wait_with_output().map_err(failed)?)?;
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
    };
    let mut new_parents = vec![
        parents[0].clone(),
        recommit(&parents[1], &index_tree, &[&parents[0]])?,
    ];
    if let (Some(oid), Some((tree, false))) = (untracked, &untracked_tree) {
        new_parents.push(recommit(oid, tree, &[])?);
    }
    let new_parents: Vec<&str> = new_parents.iter().map(String::as_str).collect();
    let stash = recommit(id, &tree, &new_parents)?;
    replace_stash_entry(root, index, id, &stash)?;
    Ok(stash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "gitilla-stash-test-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            let fixture = Self(crate::repository::canonical(&root).unwrap());
            fixture.run(&["init", "-q", "--initial-branch=main"]);
            fixture.run(&["config", "user.name", "Test"]);
            fixture.run(&["config", "user.email", "test@example.com"]);
            for name in ["a", "b", "old"] {
                fixture.write(name, "base\n");
            }
            fixture.run(&["add", "."]);
            fixture.run(&["commit", "-qm", "initial"]);
            fixture
        }
        fn run(&self, args: &[&str]) -> String {
            String::from_utf8(required(git(&self.0, args).unwrap()).unwrap().stdout).unwrap()
        }
        fn write(&self, name: &str, value: &str) {
            fs::write(self.0.join(name), value).unwrap();
        }
        fn id(&self) -> String {
            read_stashes(&self.0).unwrap()[0].id.clone()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn selected_stash_excludes_unrelated_staged_files_and_captures_whole_selected_file() {
        let f = Fixture::new();
        f.write("a", "staged\n");
        f.run(&["add", "a"]);
        f.write("a", "working\n");
        f.write("b", "unrelated staged\n");
        f.run(&["add", "b"]);
        f.run(&["mv", "old", "renamed"]);
        f.write("untracked", "keep\n");
        create_stash(&f.0, "selected", Some(vec!["a".into()])).unwrap();
        assert_eq!(fs::read_to_string(f.0.join("a")).unwrap(), "base\n");
        assert_eq!(f.run(&["diff", "--cached", "--name-only"]), "b\nrenamed\n");
        assert_eq!(
            f.run(&["diff", "stash@{0}^", "stash@{0}", "--name-only"]),
            "a\n"
        );
        assert_eq!(f.run(&["show", "stash@{0}:a"]), "working\n");
        assert_eq!(f.run(&["show", "stash@{0}^2:a"]), "staged\n");
        assert_eq!(
            f.run(&["diff", "stash@{0}^", "stash@{0}^2", "--name-only"]),
            "a\n"
        );
        assert_eq!(fs::read_to_string(f.0.join("untracked")).unwrap(), "keep\n");
    }

    #[test]
    fn selected_rename_and_literal_untracked_paths_are_saved_without_other_files() {
        let f = Fixture::new();
        f.run(&["mv", "old", "renamed"]);
        f.write("a", "keep\n");
        let weird = crate::test_support::portable_name(":(glob)*[x]\n--file");
        f.write(weird, "new\n");
        f.write("other", "keep\n");
        create_stash(&f.0, "rename", Some(vec!["renamed".into(), weird.into()])).unwrap();
        assert!(f.0.join("old").exists());
        assert!(!f.0.join("renamed").exists());
        assert!(!f.0.join(weird).exists());
        assert!(f.0.join("other").exists());
        stash_action(&f.0, &f.id(), "apply").unwrap();
        assert_eq!(fs::read_to_string(f.0.join(weird)).unwrap(), "new\n");
        assert!(f.0.join("renamed").exists());
        assert!(!f.0.join("old").exists());
        assert_eq!(fs::read_to_string(f.0.join("a")).unwrap(), "keep\n");
    }

    #[test]
    fn all_stash_apply_retains_and_pop_removes_only_the_requested_id() {
        let f = Fixture::new();
        f.write("a", "saved\n");
        f.write("untracked", "saved\n");
        create_stash(&f.0, "all", None).unwrap();
        let id = f.id();
        assert!(
            read_worktree_changes(&f.0).unwrap().unstaged.is_empty(),
            "{}",
            f.run(&["status", "--short"])
        );
        stash_action(&f.0, &id, "apply").unwrap();
        assert_eq!(read_stashes(&f.0).unwrap().len(), 1);
        f.run(&["reset", "--hard", "HEAD"]);
        f.run(&["clean", "-fd"]);
        f.write("b", "another\n");
        create_stash(&f.0, "second", None).unwrap();
        let second = f.id();
        stash_action(&f.0, &id, "pop").unwrap();
        assert_eq!(read_stashes(&f.0).unwrap()[0].id, second);
        assert_eq!(fs::read_to_string(f.0.join("a")).unwrap(), "saved\n");
        stash_action(&f.0, &second, "drop").unwrap();
        assert!(read_stashes(&f.0).unwrap().is_empty());
        assert!(stash_action(&f.0, &id, "drop").is_err());
    }

    #[test]
    fn conflicting_pop_preserves_stash_and_returns_conflicts() {
        let f = Fixture::new();
        f.write("a", "stash value\n");
        create_stash(&f.0, "conflict", None).unwrap();
        let id = f.id();
        f.write("a", "committed value\n");
        f.run(&["add", "a"]);
        f.run(&["commit", "-qm", "change"]);
        assert!(stash_action(&f.0, &id, "pop").unwrap().conflicts);
        assert_eq!(f.id(), id);
        assert_eq!(read_worktree_changes(&f.0).unwrap().conflicts.len(), 1);
        assert!(create_stash(&f.0, "bad", None).is_err());
        assert!(stash_action(&f.0, &id, "apply").is_err());
        finish_pending_pop(&f.0).unwrap();
        assert_eq!(f.id(), id);
        f.write("a", "resolved value\n");
        f.run(&["add", "a"]);
        finish_pending_pop(&f.0).unwrap();
        assert!(read_stashes(&f.0).unwrap().is_empty());
    }

    #[test]
    fn abandoned_conflicting_pop_and_conflicting_apply_keep_the_stash() {
        let f = Fixture::new();
        f.write("a", "stash value\n");
        create_stash(&f.0, "conflict", None).unwrap();
        let id = f.id();
        f.write("a", "committed value\n");
        f.run(&["add", "a"]);
        f.run(&["commit", "-qm", "change"]);
        assert!(stash_action(&f.0, &id, "apply").unwrap().conflicts);
        f.run(&["checkout", "-q", "HEAD", "--", "a"]);
        finish_pending_pop(&f.0).unwrap();
        assert_eq!(f.id(), id);
        assert!(stash_action(&f.0, &id, "pop").unwrap().conflicts);
        f.run(&["reset", "-q", "--hard"]);
        finish_pending_pop(&f.0).unwrap();
        assert_eq!(f.id(), id);
    }

    #[test]
    fn pop_removes_the_stash_when_identical_untracked_files_exist_and_refuses_different_ones() {
        let f = Fixture::new();
        f.write("a", "saved\n");
        f.write(".DS_Store", "finder\n");
        f.write("note", "mine\n");
        create_stash(&f.0, "untracked", None).unwrap();
        f.write(".DS_Store", "finder\n");
        let id = f.id();
        assert!(!stash_action(&f.0, &id, "pop").unwrap().conflicts);
        assert!(read_stashes(&f.0).unwrap().is_empty());
        assert_eq!(fs::read_to_string(f.0.join("a")).unwrap(), "saved\n");
        assert_eq!(
            fs::read_to_string(f.0.join(".DS_Store")).unwrap(),
            "finder\n"
        );
        assert_eq!(fs::read_to_string(f.0.join("note")).unwrap(), "mine\n");

        create_stash(&f.0, "again", None).unwrap();
        f.write("note", "different\n");
        let id = f.id();
        assert!(stash_action(&f.0, &id, "pop").is_err());
        assert_eq!(f.id(), id);
        assert_eq!(fs::read_to_string(f.0.join("a")).unwrap(), "base\n");
        assert_eq!(fs::read_to_string(f.0.join("note")).unwrap(), "different\n");
    }

    #[test]
    fn rejects_unborn_bare_and_partial_directory_transitions() {
        let f = Fixture::new();
        f.run(&["checkout", "--orphan", "unborn"]);
        assert!(create_stash(&f.0, "no", None).is_err());
        f.run(&["checkout", "main"]);
        fs::remove_file(f.0.join("a")).unwrap();
        fs::create_dir(f.0.join("a")).unwrap();
        f.write("a/child", "keep\n");
        assert!(create_stash(&f.0, "no", Some(vec!["a".into()])).is_err());
        assert!(read_stashes(&f.0).unwrap().is_empty());
        let bare = f.0.join("bare.git");
        f.run(&["init", "--bare", bare.to_str().unwrap()]);
        assert!(create_stash(&bare, "no", None).is_err());
    }

    #[test]
    fn invalid_paths_and_apply_refusal_preserve_work_and_stash() {
        let f = Fixture::new();
        f.write("a", "saved\n");
        for paths in [vec![], vec!["../a".into()], vec!["missing".into()]] {
            assert!(create_stash(&f.0, "bad", Some(paths)).is_err());
        }
        assert!(read_stashes(&f.0).unwrap().is_empty());
        create_stash(&f.0, "keep", None).unwrap();
        let id = f.id();
        f.write("a", "do not overwrite\n");
        assert!(stash_action(&f.0, &id, "pop").is_err());
        assert_eq!(f.id(), id);
        assert_eq!(
            fs::read_to_string(f.0.join("a")).unwrap(),
            "do not overwrite\n"
        );
    }

    #[test]
    fn removing_a_file_rewrites_the_stash_in_place() {
        let f = Fixture::new();
        f.write("a", "newest\n");
        create_stash(&f.0, "newest", None).unwrap();
        f.write("a", "remove me\n");
        f.write("b", "staged\n");
        f.run(&["add", "b"]);
        f.write("b", "keep\n");
        f.write("untracked", "keep\n");
        create_stash(&f.0, "edited", None).unwrap();
        f.write("old", "top\n");
        create_stash(&f.0, "top", None).unwrap();
        let before = read_stashes(&f.0).unwrap();
        let id = before[1].id.clone();
        let rewritten = remove_stash_file(&f.0, &id, "a").unwrap();
        let after = read_stashes(&f.0).unwrap();
        assert_eq!(after.len(), 3);
        assert_eq!(
            (after[0].id.as_str(), after[2].id.as_str()),
            (before[0].id.as_str(), before[2].id.as_str())
        );
        assert_eq!(after[1].id, rewritten);
        assert_eq!(
            after.iter().map(|s| s.message.as_str()).collect::<Vec<_>>(),
            before
                .iter()
                .map(|s| s.message.as_str())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            f.run(&["diff", "stash@{1}^", "stash@{1}", "--name-only"]),
            "b\n"
        );
        assert_eq!(f.run(&["show", "stash@{1}^2:b"]), "staged\n");
        assert_eq!(f.run(&["show", "stash@{1}^3:untracked"]), "keep\n");
        assert_eq!(
            f.run(&["log", "-1", "--format=%ad%n%B", "stash@{1}"]),
            f.run(&["log", "-1", "--format=%ad%n%B", &id])
        );
        stash_action(&f.0, &rewritten, "apply").unwrap();
        assert_eq!(fs::read_to_string(f.0.join("a")).unwrap(), "base\n");
        assert_eq!(fs::read_to_string(f.0.join("b")).unwrap(), "keep\n");
        assert_eq!(fs::read_to_string(f.0.join("untracked")).unwrap(), "keep\n");
    }

    #[test]
    fn removing_renamed_and_untracked_files_and_refusing_the_last_one() {
        let f = Fixture::new();
        f.run(&["mv", "old", "renamed"]);
        f.write("a", "changed\n");
        f.write("untracked", "new\n");
        create_stash(&f.0, "mixed", None).unwrap();
        let id = remove_stash_file(&f.0, &f.id(), "renamed").unwrap();
        assert_eq!(
            f.run(&["diff", "stash@{0}^", "stash@{0}", "--name-only"]),
            "a\n"
        );
        assert_eq!(
            f.run(&["diff", "stash@{0}^", "stash@{0}^2", "--name-only"]),
            ""
        );
        let id = remove_stash_file(&f.0, &id, "untracked").unwrap();
        assert_eq!(
            f.run(&["rev-list", "--parents", "-1", "stash@{0}"])
                .split_whitespace()
                .count(),
            3
        );
        assert!(remove_stash_file(&f.0, &id, "a").is_err());
        assert!(remove_stash_file(&f.0, &id, "b").is_err());
        assert_eq!(f.id(), id);
    }
}
