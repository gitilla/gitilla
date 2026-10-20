//! Tags (GK-089 to GK-092): create lightweight and annotated tags, rewrite a tag's message,
//! push tags to a remote and delete them locally and on remotes.
use crate::repository::{Repository, git, git_command, inspect_repository};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagDetails {
    pub name: String,
    /// The commit the tag points to, through any tag objects.
    pub target: String,
    pub annotated: bool,
    pub message: String,
    pub tagger: Option<String>,
    pub date: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagRemotes {
    pub remotes: Vec<String>,
    /// origin when it exists, otherwise the first remote.
    pub default_remote: Option<String>,
}

fn run(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git(root, args)?;
    if !output.status.success() {
        return Err(format!(
            "Operazione sul tag non riuscita: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_owned())
}

fn valid_name(root: &Path, name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || !git(root, &["check-ref-format", &format!("refs/tags/{name}")])?
            .status
            .success()
    {
        return Err("Nome tag non valido.".into());
    }
    Ok(())
}

fn exists(root: &Path, name: &str) -> Result<bool, String> {
    Ok(git(
        root,
        &[
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/tags/{name}"),
        ],
    )?
    .status
    .success())
}

/// The commit a tag points to, or an error when the tag is gone or doesn't name a commit.
fn peeled(root: &Path, name: &str) -> Result<String, String> {
    valid_name(root, name)?;
    let output = git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/tags/{name}^{{commit}}"),
        ],
    )?;
    if !output.status.success() {
        return Err("Il tag non esiste più. Aggiorna il repository.".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn remotes(root: &Path) -> Result<Vec<String>, String> {
    Ok(run(root, &["remote"])?.lines().map(str::to_owned).collect())
}

pub fn read_tag(path: &Path, name: &str) -> Result<TagDetails, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let target = peeled(root, name)?;
    let fields = run(
        root,
        &[
            "for-each-ref",
            "--count=1",
            "--format=%(objecttype)%00%(taggername) %(taggeremail)%00%(taggerdate:unix)%00%(contents)",
            &format!("refs/tags/{name}"),
        ],
    )?;
    let mut fields = fields.splitn(4, '\0');
    let annotated = fields.next() == Some("tag");
    let tagger = fields
        .next()
        .map(str::trim)
        .filter(|value| annotated && !value.is_empty());
    let date = fields
        .next()
        .and_then(|value| value.parse().ok())
        .filter(|_| annotated);
    let message = if annotated {
        fields.next().unwrap_or_default().trim_end().to_owned()
    } else {
        String::new()
    };
    Ok(TagDetails {
        name: name.into(),
        target,
        annotated,
        message,
        tagger: tagger.map(str::to_owned),
        date,
    })
}

pub fn read_remotes(path: &Path) -> Result<TagRemotes, String> {
    let repository = inspect_repository(path)?;
    let remotes = remotes(Path::new(&repository.path))?;
    let default_remote = remotes
        .iter()
        .find(|remote| *remote == "origin")
        .or(remotes.first())
        .cloned();
    Ok(TagRemotes {
        remotes,
        default_remote,
    })
}

/// Creates `name` on `commit`: lightweight without a message, annotated with one. With `replace`,
/// the existing tag on the same commit is rewritten, which is how a message is added or changed.
pub fn create_tag(
    path: &Path,
    commit: &str,
    name: &str,
    message: &str,
    replace: bool,
) -> Result<Repository, String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    valid_name(root, name)?;
    if !(commit.len() == 40 || commit.len() == 64) || !commit.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err("Riferimento Git non valido.".into());
    }
    if !git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{commit}^{{commit}}"),
        ],
    )?
    .status
    .success()
    {
        return Err("Il commit non esiste più. Aggiorna il repository.".into());
    }
    if replace {
        if peeled(root, name)? != commit {
            return Err("Il tag non esiste più. Aggiorna il repository.".into());
        }
    } else if exists(root, name)? {
        return Err(format!("Esiste già un tag {name}."));
    }
    let message = message.trim();
    let mut args = vec!["tag"];
    if replace {
        args.push("-f");
    }
    if !message.is_empty() {
        // The message is kept as written: only surrounding blank lines go.
        args.extend(["-a", "--cleanup=whitespace", "-m", message]);
    }
    args.extend([name, commit]);
    run(root, &args)?;
    inspect_repository(root)
}

fn ensure_remote(root: &Path, remote: &str) -> Result<(), String> {
    if !remotes(root)?.iter().any(|name| name == remote) {
        return Err("Scegli un remote configurato nel repository.".into());
    }
    Ok(())
}

/// Runs `git push --porcelain` towards `remote` without prompts, hiding the remote's URLs in errors.
fn push(root: &Path, remote: &str, args: &[&str]) -> Result<(String, String, bool), String> {
    let urls = run(root, &["remote", "get-url", "--push", "--all", remote])?;
    let mut command = git_command(root);
    command.args([
        "-c",
        &format!("remote.{remote}.mirror=false"),
        "push",
        "--porcelain",
        "--no-follow-tags",
        "--recurse-submodules=no",
    ]);
    command.args(args);
    let output = crate::activity::output(root, crate::push::non_interactive(root, &mut command)?)
        .map_err(|error| format!("Impossibile eseguire il push: {error}"))?;
    let mut stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let mut stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    for url in urls.lines() {
        stdout = stdout.replace(url, remote);
        stderr = stderr.replace(url, remote);
    }
    Ok((stdout, stderr, output.status.success()))
}

/// Pushes the named tags, or every local tag when `names` is empty. `force` replaces tags that
/// already exist on the remote with different contents, e.g. after their message changed.
pub fn push_tags(
    path: &Path,
    remote: &str,
    names: &[String],
    force: bool,
    skip_hooks: bool,
) -> Result<(), String> {
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    ensure_remote(root, remote)?;
    let plus = if force { "+" } else { "" };
    let specs: Vec<String> = if names.is_empty() {
        if run(root, &["tag", "--list"])?.is_empty() {
            return Err("Non ci sono tag da inviare.".into());
        }
        vec![format!("{plus}refs/tags/*:refs/tags/*")]
    } else {
        names
            .iter()
            .map(|name| {
                peeled(root, name)?;
                Ok(format!("{plus}refs/tags/{name}:refs/tags/{name}"))
            })
            .collect::<Result<_, String>>()?
    };
    let mut args: Vec<&str> = Vec::new();
    if skip_hooks {
        args.push("--no-verify");
    }
    args.push("--");
    args.push(remote);
    args.extend(specs.iter().map(String::as_str));
    let (stdout, stderr, success) = push(root, remote, &args)?;
    if success {
        return Ok(());
    }
    // Porcelain lines: `!\trefs/tags/v1:refs/tags/v1\t[rejected] (already exists)`.
    let existing: Vec<&str> = stdout
        .lines()
        .filter(|line| line.starts_with('!') && line.contains("(already exists)"))
        .filter_map(|line| {
            line.split('\t')
                .nth(1)?
                .split(':')
                .next()?
                .strip_prefix("refs/tags/")
        })
        .collect();
    if !existing.is_empty()
        && stdout.lines().filter(|line| line.starts_with('!')).count() == existing.len()
    {
        return Err(format!(
            "Tag già presenti su {remote} con un contenuto diverso: {}",
            existing.join(", ")
        ));
    }
    Err(format!(
        "Push dei tag non riuscito verso {remote}.\n{}",
        format!("{stderr}\n{stdout}").trim()
    ))
}

/// Deletes a local tag and, first, the same tag on `remotes`. A remote that doesn't have the tag
/// counts as done; when a remote refuses, the local tag stays so the deletion can be retried.
pub fn delete_tag(
    path: &Path,
    name: &str,
    remotes_to_clean: &[String],
    confirmed: bool,
) -> Result<Repository, String> {
    if !confirmed {
        return Err("Conferma l’eliminazione del tag.".into());
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    peeled(root, name)?;
    for remote in remotes_to_clean {
        ensure_remote(root, remote)?;
    }
    let mut failures = Vec::new();
    for remote in remotes_to_clean {
        let (stdout, stderr, success) = push(
            root,
            remote,
            &["--delete", "--", remote, &format!("refs/tags/{name}")],
        )?;
        if !success && !stderr.contains("remote ref does not exist") {
            failures.push(format!(
                "{remote}: {}",
                format!("{stderr}\n{stdout}").trim()
            ));
        }
    }
    if !failures.is_empty() {
        return Err(format!(
            "Eliminazione remota del tag non riuscita: il tag locale è stato conservato.\n{}",
            failures.join("\n")
        ));
    }
    run(root, &["tag", "-d", name])?;
    inspect_repository(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;

    fn remote(f: &Fixture, name: &str) -> Fixture {
        let remote = Fixture::new(&format!("tags-remote-{name}"));
        remote.run(&["config", "core.bare", "true"]);
        f.run(&[
            "remote",
            "add",
            name,
            remote.0.join(".git").to_str().unwrap(),
        ]);
        remote
    }

    fn remote_tags(remote: &Fixture) -> String {
        remote.run(&[
            "for-each-ref",
            "--format=%(refname:short) %(objecttype) %(contents:subject)",
            "refs/tags",
        ])
    }

    #[test]
    fn creates_lightweight_and_annotated_tags_on_any_commit() {
        let f = Fixture::new("tags-create");
        let first = f.commit("first");
        let second = f.commit("second");
        create_tag(&f.0, &first, "light", "", false).unwrap();
        create_tag(&f.0, &first, "v1.0.0", "Release 1.0\n\nNotes è ✓\n", false).unwrap();
        assert_eq!(f.run(&["rev-parse", "light"]), first);
        assert_eq!(f.run(&["cat-file", "-t", "light"]), "commit");
        assert_eq!(f.run(&["cat-file", "-t", "v1.0.0"]), "tag");
        assert_eq!(f.run(&["rev-parse", "v1.0.0^{commit}"]), first);
        assert_eq!(f.run(&["rev-parse", "HEAD"]), second);

        let light = read_tag(&f.0, "light").unwrap();
        assert!(!light.annotated && light.message.is_empty() && light.tagger.is_none());
        let annotated = read_tag(&f.0, "v1.0.0").unwrap();
        assert!(annotated.annotated && annotated.date.is_some());
        assert_eq!(annotated.target, first);
        assert_eq!(annotated.message, "Release 1.0\n\nNotes è ✓");
        assert_eq!(
            annotated.tagger.as_deref(),
            Some("Gitilla Test <test@example.invalid>")
        );

        assert_eq!(
            create_tag(&f.0, &second, "light", "", false).unwrap_err(),
            "Esiste già un tag light."
        );
        for name in ["", "-bad", "a..b", "bad name"] {
            assert!(create_tag(&f.0, &second, name, "", false).is_err());
        }
        assert!(create_tag(&f.0, "HEAD", "head", "", false).is_err());
        assert!(create_tag(&f.0, &"0".repeat(40), "missing", "", false).is_err());
    }

    #[test]
    fn rewrites_a_tag_message_on_the_same_commit_only() {
        let f = Fixture::new("tags-annotate");
        let first = f.commit("first");
        let second = f.commit("second");
        create_tag(&f.0, &first, "v1", "", false).unwrap();
        create_tag(&f.0, &first, "v1", "Now annotated", true).unwrap();
        assert_eq!(read_tag(&f.0, "v1").unwrap().message, "Now annotated");
        create_tag(&f.0, &first, "v1", "Changed", true).unwrap();
        let details = read_tag(&f.0, "v1").unwrap();
        assert_eq!(
            (details.message.as_str(), details.target.as_str()),
            ("Changed", first.as_str())
        );
        // A stale dialog can't move the tag or recreate a deleted one.
        assert!(create_tag(&f.0, &second, "v1", "Moved", true).is_err());
        assert!(create_tag(&f.0, &first, "gone", "Message", true).is_err());
        // Clearing the message makes it a lightweight tag again.
        create_tag(&f.0, &first, "v1", "  ", true).unwrap();
        assert!(!read_tag(&f.0, "v1").unwrap().annotated);
    }

    #[test]
    fn pushes_one_or_all_tags_and_replaces_changed_ones_only_when_forced() {
        let f = Fixture::new("tags-push");
        let first = f.commit("first");
        let origin = remote(&f, "origin");
        let backup = remote(&f, "backup");
        assert_eq!(
            read_tag(&f.0, "missing").unwrap_err(),
            "Il tag non esiste più. Aggiorna il repository."
        );
        create_tag(&f.0, &first, "v1", "One", false).unwrap();
        create_tag(&f.0, &first, "v2", "", false).unwrap();
        let remotes = read_remotes(&f.0).unwrap();
        assert_eq!(remotes.remotes, ["backup", "origin"]);
        assert_eq!(remotes.default_remote.as_deref(), Some("origin"));

        push_tags(&f.0, "origin", &["v1".into()], false, false).unwrap();
        assert_eq!(remote_tags(&origin), "v1 tag One");
        push_tags(&f.0, "backup", &[], false, false).unwrap();
        assert_eq!(remote_tags(&backup), "v1 tag One\nv2 commit first");
        assert!(push_tags(&f.0, "nowhere", &[], false, false).is_err());
        assert!(push_tags(&f.0, "origin", &["missing".into()], false, false).is_err());

        create_tag(&f.0, &first, "v1", "One, edited", true).unwrap();
        assert_eq!(
            push_tags(&f.0, "origin", &["v1".into()], false, false).unwrap_err(),
            "Tag già presenti su origin con un contenuto diverso: v1"
        );
        assert_eq!(remote_tags(&origin), "v1 tag One");
        push_tags(&f.0, "origin", &["v1".into()], true, false).unwrap();
        assert_eq!(remote_tags(&origin), "v1 tag One, edited");
    }

    #[test]
    fn deletes_locally_or_also_on_remotes_after_confirmation() {
        let f = Fixture::new("tags-delete");
        let first = f.commit("first");
        let origin = remote(&f, "origin");
        let backup = remote(&f, "backup");
        for name in ["local-only", "on-origin", "everywhere"] {
            create_tag(&f.0, &first, name, "", false).unwrap();
        }
        push_tags(&f.0, "origin", &[], false, false).unwrap();
        push_tags(&f.0, "backup", &["everywhere".into()], false, false).unwrap();

        assert!(delete_tag(&f.0, "local-only", &[], false).is_err());
        assert!(exists(&f.0, "local-only").unwrap());
        delete_tag(&f.0, "local-only", &[], true).unwrap();
        assert!(!exists(&f.0, "local-only").unwrap());
        assert!(remote_tags(&origin).contains("local-only"));

        delete_tag(&f.0, "on-origin", &["origin".into()], true).unwrap();
        assert!(!remote_tags(&origin).contains("on-origin"));
        // backup never had it: deleting from every remote still succeeds.
        delete_tag(
            &f.0,
            "everywhere",
            &["backup".into(), "origin".into()],
            true,
        )
        .unwrap();
        assert_eq!(remote_tags(&backup), "");
        assert_eq!(remote_tags(&origin), "local-only commit first");

        create_tag(&f.0, &first, "kept", "", false).unwrap();
        assert!(delete_tag(&f.0, "kept", &["nowhere".into()], true).is_err());
        assert!(exists(&f.0, "kept").unwrap());
        assert!(delete_tag(&f.0, "gone", &[], true).is_err());
    }
}
