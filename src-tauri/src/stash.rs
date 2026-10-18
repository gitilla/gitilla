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
    process::Output,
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
        let output = git(root, &["stash", "apply", id])?;
        if !output.status.success() {
            if !read_worktree_changes(root)?.conflicts.is_empty() {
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
            let fixture = Self(root.canonicalize().unwrap());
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
        let weird = ":(glob)*[x]\n--file";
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
}
