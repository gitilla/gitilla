use crate::repository::{Repository, git, inspect_repository};
use std::path::{Component, Path};

pub fn init_repository(parent: &Path, name: &str, branch: &str) -> Result<Repository, String> {
    let mut components = Path::new(name).components();
    if name.is_empty()
        || name.trim() != name
        || name.contains(['/', '\\', '\0'])
        || !matches!(components.next(), Some(Component::Normal(_)))
        || components.next().is_some()
    {
        return Err("Inserisci un nome di cartella valido, senza separatori.".into());
    }
    if parent.as_os_str().is_empty() {
        return Err("Seleziona una cartella di destinazione.".into());
    }
    let parent = crate::repository::canonical(parent)
        .map_err(|e| format!("Cartella di destinazione non accessibile: {e}"))?;
    if !parent.is_dir() {
        return Err("Seleziona una cartella di destinazione.".into());
    }
    if branch.is_empty()
        || branch.starts_with('-')
        || branch == "HEAD"
        || branch.contains('\0')
        || !git(
            &parent,
            &["check-ref-format", &format!("refs/heads/{branch}")],
        )?
        .status
        .success()
    {
        return Err("Nome branch non valido.".into());
    }
    let destination = parent.join(name);
    // Reserve a new folder: never reinitialize or overwrite an existing destination.
    std::fs::create_dir(&destination)
        .map_err(|e| format!("La destinazione deve essere una nuova cartella: {e}"))?;
    let initialize = || {
        // Empty templates prevent user-configured hooks and files from entering the new project.
        let output = git(
            &destination,
            &["init", "--template=", "--initial-branch", branch, "--", "."],
        )?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
        }
        inspect_repository(&destination)
    };
    initialize().map_err(|error| format!(
        "Inizializzazione non riuscita. La cartella di destinazione può contenere dati parziali.\n{error}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Fixture;
    use std::fs;

    #[test]
    fn creates_an_unborn_repository_with_literal_paths_and_no_templates() {
        let parent = Fixture::new("init-parent");
        parent.write("keep", "existing contents");
        let head = parent.commit("existing project");
        let index = fs::read(parent.0.join(".git/index")).unwrap();
        let refs = parent.run(&["show-ref"]);
        let template = parent.0.join("template");
        fs::create_dir(&template).unwrap();
        fs::write(template.join("unexpected"), "must not be copied").unwrap();
        parent.run(&["config", "init.templateDir", template.to_str().unwrap()]);

        for (name, branch) in [
            ("progetto è 名 [x] $(touch marker)", "main"),
            ("-project", "feature/è"),
        ] {
            let result = init_repository(&parent.0, name, branch).unwrap();
            let destination = parent.0.join(name);
            assert_eq!(Path::new(&result.path), crate::repository::canonical(&destination).unwrap());
            assert_eq!(result.branch.as_deref(), Some(branch));
            assert!(result.head.is_none());
            assert!(!result.bare);
            assert_eq!(fs::read_dir(&destination).unwrap().count(), 1);
            assert!(!destination.join(".git/unexpected").exists());
            assert!(!destination.join(".git/hooks").exists());
            assert!(!destination.join(".git/index").exists());
            assert!(git(&destination, &["remote"]).unwrap().stdout.is_empty());
            assert!(init_repository(&parent.0, name, branch).is_err());
        }
        assert_eq!(parent.run(&["rev-parse", "HEAD"]), head);
        assert_eq!(parent.run(&["show-ref"]), refs);
        assert_eq!(fs::read(parent.0.join(".git/index")).unwrap(), index);
        assert_eq!(
            fs::read_to_string(parent.0.join("keep")).unwrap(),
            "existing contents"
        );
        assert!(!parent.0.join("marker").exists());
    }

    #[test]
    fn invalid_inputs_and_existing_destinations_never_change_data() {
        let parent = Fixture::new("init-validation");
        parent.write("existing", "keep me");
        for name in [
            "",
            ".",
            "..",
            "../escape",
            "/absolute",
            "dir/file",
            "dir\\file",
            " bad",
            "bad\0",
        ] {
            assert!(
                init_repository(&parent.0, name, "main").is_err(),
                "{name:?}"
            );
        }
        for branch in [
            "", "HEAD", "-option", "a b", "a..b", "@{-1}", "x\n", "x\0", "a.lock", "a//b",
        ] {
            assert!(
                init_repository(&parent.0, "invalid", branch).is_err(),
                "{branch:?}"
            );
        }
        assert!(!parent.0.join("invalid").exists());
        for path in [
            Path::new(""),
            &parent.0.join("missing"),
            &parent.0.join("existing"),
        ] {
            assert!(init_repository(path, "invalid", "main").is_err());
        }
        assert!(init_repository(&parent.0, "existing", "main").is_err());
        assert_eq!(
            fs::read_to_string(parent.0.join("existing")).unwrap(),
            "keep me"
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&parent.0, parent.0.join("link")).unwrap();
            assert!(init_repository(&parent.0, "link", "main").is_err());
            assert!(
                fs::symlink_metadata(parent.0.join("link"))
                    .unwrap()
                    .is_symlink()
            );
        }
    }
}
