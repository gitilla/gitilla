#[macro_use]
mod app_error;
mod activity;
mod ai_secrets;
mod bitbucket;
mod branches;
mod clone;
mod commit;
mod commit_composer;
mod commit_explanation;
mod commit_message;
mod commit_details;
mod conflicts;
mod credentials;
mod diagnostics;
mod diff;
mod explanation_cache;
mod external;
mod file_history;
mod file_view;
mod files;
mod forgejo;
mod git_identity;
mod github;
mod gitlab;
mod groups;
mod history;
mod hunks;
mod ignore;
mod init;
mod issues;
#[cfg(target_os = "macos")]
mod menu;
mod notifications;
mod pull;
mod pull_requests;
mod push;
mod repository;
mod restore;
mod remotes;
mod reword;
mod sequencer;
mod squash;
mod signing;
mod ssh_agent;
#[cfg(all(test, unix))]
mod test_agent;
mod staging;
mod stash;
mod tags;
mod terminal;
#[cfg(test)]
mod test_support;
mod undo;
mod workflows;
mod worktree;
mod worktrees;

use repository::{Repository, inspect_repository};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
async fn repository_activity(path: String) -> Result<Vec<activity::Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || activity::read(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn diagnostics_info() -> Result<diagnostics::Info, String> {
    diagnostics::info()
}

#[tauri::command]
fn diagnostics_set_extended(extended: bool) -> Result<(), String> {
    diagnostics::set_extended(extended)
}

#[tauri::command]
async fn diagnostics_record(entries: Vec<diagnostics::ClientEntry>) {
    let _ = tauri::async_runtime::spawn_blocking(move || diagnostics::record(entries)).await;
}

#[tauri::command]
fn diagnostics_open(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let path = diagnostics::path()?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| app_error!("diagnostics.error.openFailed", error = e))
}

#[tauri::command]
fn diagnostics_reveal(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .reveal_item_in_dir(diagnostics::path()?)
        .map_err(|e| app_error!("diagnostics.error.revealFailed", error = e))
}

#[tauri::command]
async fn diagnostics_export(
    app: tauri::AppHandle,
    language: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(target) = app
            .dialog()
            .file()
            .set_title(if language.as_deref() == Some("en") {
                "Export diagnostic log"
            } else {
                "Esporta il log diagnostico"
            })
            .set_file_name(diagnostics::export_name())
            .add_filter("Log", &["log", "txt"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let target = target.into_path().map_err(|e| e.to_string())?;
        diagnostics::export(&target)?;
        Ok(Some(target.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_file_history(
    path: String,
    file_path: String,
    commit_id: Option<String>,
) -> Result<file_history::FileHistory, String> {
    tauri::async_runtime::spawn_blocking(move || {
        file_history::read_file_history(
            std::path::Path::new(&path),
            &file_path,
            commit_id.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_file_blame(
    path: String,
    file_path: String,
    commit_id: String,
) -> Result<file_history::FileBlame, String> {
    tauri::async_runtime::spawn_blocking(move || {
        file_history::read_file_blame(std::path::Path::new(&path), &file_path, &commit_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_conflict(
    path: String,
    file_path: String,
) -> Result<conflicts::ConflictFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        conflicts::read_conflict(std::path::Path::new(&path), &file_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_resolve_conflict(
    path: String,
    expected: conflicts::ConflictFile,
    choice: String,
    content: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        conflicts::resolve_conflict(std::path::Path::new(&path), &expected, &choice, &content)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Short ref name for undo labels: `refs/heads/x` → `x`, a full SHA → its first 8 characters.
fn label(reference: &str) -> String {
    let name = reference
        .strip_prefix("refs/heads/")
        .or_else(|| reference.strip_prefix("refs/remotes/"))
        .unwrap_or(reference);
    if name.len() >= 40 && name.bytes().all(|c| c.is_ascii_hexdigit()) {
        name[..8].into()
    } else {
        name.into()
    }
}

#[tauri::command]
async fn repository_undo_state(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
) -> Result<undo::UndoState, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || journal.state(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_undo(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    direction: String,
    id: u64,
    confirmed: bool,
) -> Result<undo::UndoState, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        journal.apply(std::path::Path::new(&path), direction == "undo", id, confirmed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_commit_operation(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    kind: String,
    mainline: Option<usize>,
    action: String,
    ids: Vec<String>,
    expected_head: String,
    expected_branch: String,
    onto: Option<String>,
    interactive: Option<bool>,
    actions: Option<Vec<String>>,
) -> Result<sequencer::CommitOperationState, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        let run = || {
            if kind == "merge" {
                return sequencer::run_merge(
                    path,
                    &action,
                    onto.as_deref().unwrap_or(""),
                    &expected_head,
                    &expected_branch,
                );
            }
            if kind == "rebase" {
                return sequencer::run_rebase(
                    path,
                    &action,
                    onto.as_deref().unwrap_or(""),
                    &ids,
                    &expected_head,
                    &expected_branch,
                    interactive.unwrap_or(false),
                    actions.as_deref().unwrap_or_default(),
                );
            }
            sequencer::run_operation(
                path,
                &kind,
                mainline,
                &action,
                &ids,
                &expected_head,
                &expected_branch,
            )
        };
        // Recorded once the operation completes, also after conflicts and continue.
        let starting = matches!(action.as_str(), "start" | "fast-forward" | "no-ff");
        let settling = matches!(action.as_str(), "continue" | "skip" | "abort");
        if !starting && !settling {
            return run();
        }
        let name = match kind.as_str() {
            "merge" | "rebase" => label(onto.as_deref().unwrap_or("")),
            _ => ids.iter().map(|id| label(id)).collect::<Vec<_>>().join(", "),
        };
        let undo_kind = match kind.as_str() {
            "merge" => "merge",
            "rebase" => "rebase",
            "revert" => "revert",
            _ => "cherry-pick",
        };
        let aborted = action == "abort";
        journal.record(
            path,
            undo::Action::new(undo_kind, name, undo::Move::Keep).detail(action.clone()),
            run,
            |state| match (state.active, starting) {
                (true, true) => undo::Outcome::Pending,
                (true, false) => undo::Outcome::Ignore,
                (false, true) => undo::Outcome::Done,
                (false, false) => undo::Outcome::Settled { aborted },
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_rebase_preview(
    path: String,
    onto: String,
) -> Result<sequencer::RebasePreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        sequencer::preview_rebase(std::path::Path::new(&path), &onto)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_search_commits(
    path: String,
    query: String,
    filters: Option<history::SearchFilters>,
) -> Result<Vec<history::Commit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        history::search_commits_filtered(
            std::path::Path::new(&path),
            &query,
            &filters.unwrap_or_default(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn repository_reset_preview(path: String, target: String) -> Result<branches::ResetPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        branches::preview_reset(std::path::Path::new(&path), &target)
    })
    .await
    .map_err(|e| app_error!("branch.error.operationFailed", detail = e))?
}

#[tauri::command]
async fn repository_branch_deletion_preview(
    path: String,
    branches: Vec<String>,
) -> Result<Vec<branches::BranchLoss>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        branches::preview_branch_deletion(std::path::Path::new(&path), &branches)
    })
    .await
    .map_err(|e| app_error!("branch.error.operationFailed", detail = e))?
}

#[tauri::command]
async fn repository_delete_branches(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    branches: Vec<String>,
    force: bool,
    confirmed: bool,
) -> Result<Repository, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let names: Vec<&str> = branches
            .iter()
            .filter_map(|entry| entry.strip_prefix("local:"))
            .collect();
        let mut action = undo::Action::new("branch-delete", names.join(", "), undo::Move::Checkout);
        if branches.iter().any(|entry| entry.starts_with("remote:")) {
            action = action.detail("remote");
        }
        let path = std::path::Path::new(&path);
        journal.record(
            path,
            action,
            || branches::delete_branches(path, &branches, force, confirmed),
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|e| app_error!("branch.error.operationFailed", detail = e))?
}

#[tauri::command]
async fn repository_rename_remote(
    path: String,
    name: String,
    new_name: String,
) -> Result<Repository, String> {
    tauri::async_runtime::spawn_blocking(move || {
        branches::rename_remote(std::path::Path::new(&path), &name, &new_name)
    })
    .await
    .map_err(|e| app_error!("remote.error.renameFailed", detail = e))?
}

#[tauri::command]
async fn repository_remotes(path: String) -> Result<Vec<remotes::RemoteInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || remotes::list_remotes(std::path::Path::new(&path)))
        .await
        .map_err(|e| app_error!("remote.error.failed", detail = e))?
}

#[tauri::command]
async fn repository_add_remote(
    path: String,
    name: String,
    fetch_url: String,
    push_url: Option<String>,
) -> Result<Repository, String> {
    tauri::async_runtime::spawn_blocking(move || {
        remotes::add_remote(std::path::Path::new(&path), &name, &fetch_url, push_url.as_deref())
    })
    .await
    .map_err(|e| app_error!("remote.error.failed", detail = e))?
}

#[tauri::command]
async fn repository_edit_remote(
    path: String,
    name: String,
    new_name: String,
    fetch_url: String,
    push_url: Option<String>,
) -> Result<Repository, String> {
    tauri::async_runtime::spawn_blocking(move || {
        remotes::edit_remote(std::path::Path::new(&path), &name, &new_name, &fetch_url, push_url.as_deref())
    })
    .await
    .map_err(|e| app_error!("remote.error.failed", detail = e))?
}

#[tauri::command]
async fn repository_remove_remote(path: String, name: String) -> Result<Repository, String> {
    tauri::async_runtime::spawn_blocking(move || remotes::remove_remote(std::path::Path::new(&path), &name))
        .await
        .map_err(|e| app_error!("remote.error.failed", detail = e))?
}

#[tauri::command]
async fn repository_set_upstream(path: String, branch: String, upstream: Option<String>) -> Result<Repository, String> {
    tauri::async_runtime::spawn_blocking(move || remotes::set_upstream(std::path::Path::new(&path), &branch, upstream.as_deref()))
        .await
        .map_err(|e| app_error!("upstream.error.configureFailed", error = e))?
}

#[tauri::command]
async fn repository_push_local_refs(path: String, remote: String, skip_hooks: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || remotes::push_local_refs(std::path::Path::new(&path), &remote, skip_hooks))
        .await
        .map_err(|e| app_error!("remote.error.failed", detail = e))?
}

#[tauri::command]
async fn repository_branch(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    action: String,
    kind: String,
    name: String,
    new_name: String,
    confirmed: Option<bool>,
) -> Result<Repository, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        let hard = action == "reset" && new_name == "hard";
        if hard && confirmed != Some(true) {
            return Err(app_error!("reset.hardConfirmRequired"));
        }
        let run = || branches::update_branch(path, &action, &kind, &name, &new_name);
        let entry = match action.as_str() {
            "create" => undo::Action::new("branch-create", new_name.as_str(), undo::Move::Checkout),
            "rename" => undo::Action::new(
                "branch-rename",
                format!("{name} → {new_name}"),
                undo::Move::Checkout,
            ),
            "checkout" => undo::Action::new("checkout", label(&name), undo::Move::Checkout),
            "tag" => undo::Action::new("tag", new_name.as_str(), undo::Move::Checkout),
            "reset" => undo::Action::new(
                "reset",
                label(&name),
                match new_name.as_str() {
                    "soft" => undo::Move::Soft,
                    "mixed" => undo::Move::Mixed,
                    _ => undo::Move::Keep,
                },
            )
            .detail(new_name.as_str())
            .saved(if hard {
                undo::save_local_changes(path)?
            } else {
                None
            }),
            _ => return run(),
        };
        journal.record(path, entry, run, |_| undo::Outcome::Done)
    })
    .await
    .map_err(|e| app_error!("branch.error.operationFailed", detail = e))?
}

#[tauri::command]
async fn repository_branch_worktree(
    path: String,
    name: String,
) -> Result<Option<branches::BranchWorktree>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        branches::branch_worktree(std::path::Path::new(&path), &name)
    })
    .await
    .map_err(|e| app_error!("branch.error.operationFailed", detail = e))?
}

#[tauri::command]
async fn repository_prune_worktrees(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        branches::prune_worktrees(std::path::Path::new(&path))
    })
    .await
    .map_err(|e| app_error!("branch.error.operationFailed", detail = e))?
}

#[tauri::command]
async fn repository_worktrees(path: String) -> Result<Vec<worktrees::Worktree>, String> {
    tauri::async_runtime::spawn_blocking(move || worktrees::list_worktrees(std::path::Path::new(&path)))
        .await
        .map_err(|e| app_error!("worktrees.error.operationFailed", error = e))?
}

#[tauri::command]
async fn repository_worktree_suggestion(
    path: String,
    name: String,
    preset: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        worktrees::suggest_path_with_preset(std::path::Path::new(&path), &name, preset.as_deref())
    })
    .await
    .map_err(|e| app_error!("worktrees.error.operationFailed", error = e))?
}

#[tauri::command]
async fn repository_worktree_copy_candidates(
    path: String,
    patterns: Vec<String>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        worktrees::find_copy_candidates(std::path::Path::new(&path), &patterns)
    })
    .await
    .map_err(|e| app_error!("worktrees.error.operationFailed", error = e))?
}

#[tauri::command]
async fn repository_add_worktree(
    path: String,
    target: String,
    mode: String,
    kind: String,
    reference: String,
    new_branch: String,
    copy_files: Option<Vec<String>>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let files = copy_files.unwrap_or_default();
        worktrees::add_worktree_with_copy(
            std::path::Path::new(&path),
            &target,
            &mode,
            &kind,
            &reference,
            &new_branch,
            &files,
        )
    })
    .await
    .map_err(|e| app_error!("worktrees.error.operationFailed", error = e))?
}

#[tauri::command]
async fn repository_remove_worktree(
    path: String,
    worktree: String,
    force: bool,
    branch: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        worktrees::remove_worktree(std::path::Path::new(&path), &worktree, force, &branch)
    })
    .await
    .map_err(|e| app_error!("worktrees.error.operationFailed", error = e))?
}

#[tauri::command]
async fn repository_lock_worktree(
    path: String,
    worktree: String,
    lock: bool,
    reason: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        worktrees::lock_worktree(std::path::Path::new(&path), &worktree, lock, &reason)
    })
    .await
    .map_err(|e| app_error!("worktrees.error.operationFailed", error = e))?
}

#[tauri::command]
async fn init_repository(
    parent: String,
    name: String,
    branch: String,
) -> Result<Repository, String> {
    tauri::async_runtime::spawn_blocking(move || {
        init::init_repository(std::path::Path::new(&parent), &name, &branch)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_credentials_save(
    origin: String,
    username: String,
    password: String,
    remember: bool,
) -> Result<(), String> {
    // Keychain access can block (and on macOS can prompt), so it stays off the main thread.
    tauri::async_runtime::spawn_blocking(move || {
        credentials::save(&origin, &username, &password, remember)
    })
    .await
    .map_err(|error| app_error!("credentials.error.saveFailed", error = error))?
}

#[tauri::command]
async fn git_credentials_list(paths: Vec<String>) -> Result<Vec<credentials::StoredCredential>, String> {
    // Git's helpers and the keychain can be slow to answer, so they stay off the main thread.
    tauri::async_runtime::spawn_blocking(move || credentials::list(&paths))
        .await
        .map_err(|error| app_error!("credentials.error.listFailed", error = error))
}

#[tauri::command]
async fn git_credentials_update(
    origin: String,
    previous: Option<String>,
    username: String,
    password: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        credentials::update(&origin, previous.as_deref(), &username, &password)
    })
    .await
    .map_err(|error| app_error!("credentials.error.saveFailed", error = error))?
}

#[tauri::command]
async fn git_credentials_remove(origin: String, username: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || credentials::remove(&origin, username.as_deref()))
        .await
        .map_err(|error| app_error!("credentials.error.removeFailed", error = error))?
}

#[tauri::command]
async fn git_credentials_verify(origin: String, paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || credentials::verify(&origin, &paths))
        .await
        .map_err(|error| app_error!("credentials.error.verifyFailed", error = error))?
}

#[tauri::command]
async fn clone_repository(
    app: tauri::AppHandle,
    account: Option<git_identity::GitAccount>,
    url: String,
    parent: String,
    name: String,
    options: Option<clone::CloneOptions>,
    clone_id: Option<String>,
    on_progress: tauri::ipc::Channel<clone::CloneProgress>,
) -> Result<Repository, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut options = options.unwrap_or_default();
        if let Some(account) = account {
            let keys = app.path().app_config_dir().map_err(|e| e.to_string())?.join(ssh_agent::KEY_FOLDER);
            options.ssh_command = git_identity::clone_ssh_command(&account, &keys)?;
        }
        clone::clone_repository_streaming(
            &url,
            std::path::Path::new(&parent),
            &name,
            &options,
            clone_id,
            |progress| {
                let _ = on_progress.send(progress);
            },
        )
    })
    .await
    .map_err(|e| app_error!("clone.error.cloneFailed", error = e))?
}

#[tauri::command]
async fn cancel_clone(clone_id: String) -> bool {
    clone::cancel_clone(&clone_id)
}

#[tauri::command]
async fn check_clone_destination(
    parent: String,
    name: String,
) -> Result<clone::CloneDestinationStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        clone::check_clone_destination(std::path::Path::new(&parent), &name)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn select_clone_directory(
    app: tauri::AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut picker = app.dialog().file();
        if let Some(path) = default_path {
            picker = picker.set_directory(path);
        }
        picker
            .blocking_pick_folder()
            .map(|p| {
                p.into_path()
                    .map(|p| p.to_string_lossy().into_owned())
                    .map_err(|e| e.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn select_ssh_key(
    app: tauri::AppHandle,
    language: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut picker = app
            .dialog()
            .file()
            .set_title(if language.as_deref() == Some("en") {
                "Select SSH private key"
            } else {
                "Seleziona la chiave SSH privata"
            });
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            let directory = std::path::PathBuf::from(home).join(".ssh");
            if directory.is_dir() {
                picker = picker.set_directory(directory);
            }
        }
        picker
            .blocking_pick_file()
            .map(|file| {
                file.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|error| error.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_stashes(path: String) -> Result<Vec<stash::Stash>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        // A failed cleanup must not hide the list: the stash simply stays.
        let _ = stash::finish_pending_pop(path);
        stash::read_stashes(path)
    })
        .await
        .map_err(|e| app_error!("stash.error.readFailed", error = e))?
}

#[tauri::command]
async fn repository_stash_create(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    message: String,
    paths: Option<Vec<String>>,
) -> Result<(), String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        journal.record(
            path,
            undo::Action::stash(&message, paths.clone()),
            || stash::create_stash(path, &message, paths),
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|e| app_error!("stash.error.createFailed", error = e))?
}

#[tauri::command]
async fn repository_stash_action(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    id: String,
    action: String,
) -> Result<stash::StashResult, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        // Apply and pop change the working directory, which undo can't restore: only drop is recorded.
        if action != "drop" {
            return stash::stash_action(path, &id, &action);
        }
        let message = stash::read_stashes(path)?
            .into_iter()
            .find(|stash| stash.id == id)
            .map(|stash| stash.message)
            .unwrap_or_default();
        journal.record(
            path,
            undo::Action::new("stash-drop", message, undo::Move::Soft),
            || stash::stash_action(path, &id, &action),
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|e| app_error!("stash.error.operationFailed", error = e))?
}

#[tauri::command]
async fn repository_stash_remove_file(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    id: String,
    file: String,
) -> Result<String, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        let message = stash::read_stashes(path)?
            .into_iter()
            .find(|stash| stash.id == id)
            .map(|stash| stash.message)
            .unwrap_or_default();
        journal.record(
            path,
            undo::Action::new("stash-edit", message, undo::Move::Soft).detail(file.clone()),
            || stash::remove_stash_file(path, &id, &file),
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|e| app_error!("stash.error.removeFileFailed", error = e))?
}

#[tauri::command]
async fn repository_commit_details(
    path: String,
    commit_id: String,
) -> Result<commit_details::CommitDetails, String> {
    tauri::async_runtime::spawn_blocking(move || {
        commit_details::read_commit_details(std::path::Path::new(&path), &commit_id)
    })
    .await
    .map_err(|error| app_error!("commitDetails.error.readWithDetail", error = error))?
}

#[tauri::command]
async fn repository_commit_diff(
    path: String,
    commit_id: String,
    file_path: String,
    ignore_whitespace: Option<bool>,
    allow_large: Option<bool>,
) -> Result<diff::FileDiff, String> {
    tauri::async_runtime::spawn_blocking(move || {
        commit_details::read_commit_diff_options(
            std::path::Path::new(&path),
            &commit_id,
            &file_path,
            ignore_whitespace.unwrap_or(false),
            allow_large.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| app_error!("commitDetails.error.diffReadFailed", error = error))?
}

#[tauri::command]
async fn repository_pull_info(path: String) -> Result<pull::PullInfo, String> {
    tauri::async_runtime::spawn_blocking(move || pull::read_pull_info(std::path::Path::new(&path)))
        .await
        .map_err(|error| app_error!("pull.error.prepareFailed", error = error))?
}

#[tauri::command]
async fn repository_configure_pull_upstream(
    path: String,
    branch: String,
    remote: String,
    target_branch: String,
) -> Result<pull::PullInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pull::configure_pull_upstream(
            std::path::Path::new(&path),
            &branch,
            &remote,
            &target_branch,
        )
    })
    .await
    .map_err(|error| app_error!("upstream.error.configureFailed", error = error))?
}

#[tauri::command]
async fn repository_pull(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    branch: String,
    remote: String,
    target_branch: String,
    mode: String,
    confirmed: Option<pull::PullHeads>,
) -> Result<pull::PullResult, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        journal.record(
            path,
            undo::Action::new("pull", format!("{remote}/{target_branch}"), undo::Move::Keep)
                .detail(mode.as_str()),
            || pull::pull_branch(path, &branch, &remote, &target_branch, &mode, confirmed),
            |result| match result.status.as_str() {
                "confirmation" => undo::Outcome::Ignore,
                "completed" => undo::Outcome::Done,
                _ => undo::Outcome::Pending,
            },
        )
    })
    .await
    .map_err(|error| app_error!("pull.error.completeFailed", error = error))?
}

#[tauri::command]
async fn repository_last_fetch(path: String) -> Result<Option<u64>, String> {
    tauri::async_runtime::spawn_blocking(move || pull::last_fetch(std::path::Path::new(&path)))
        .await
        .map_err(|error| app_error!("fetch.error.completeFailed", error = error))?
}

#[tauri::command]
async fn github_checkout_pull(path: String, remote: String, number: u64, sha: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pull::checkout_pull(std::path::Path::new(&path), &remote, number, &sha)
    })
    .await
    .map_err(|error| app_error!("fetch.error.completeFailed", error = error))?
}

#[tauri::command]
async fn forgejo_checkout_pull(path: String, remote: String, number: u64, sha: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pull::checkout_pull(std::path::Path::new(&path), &remote, number, &sha)
    })
    .await
    .map_err(|error| app_error!("fetch.error.completeFailed", error = error))?
}

#[tauri::command]
async fn repository_fetch(
    path: String,
    remote: Option<String>,
    prune: Option<bool>,
) -> Result<pull::PullResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pull::fetch_remotes(std::path::Path::new(&path), remote.as_deref(), prune.unwrap_or(false))
    })
    .await
    .map_err(|error| app_error!("fetch.error.completeFailed", error = error))?
}

#[tauri::command]
async fn repository_tag(path: String, name: String) -> Result<tags::TagDetails, String> {
    tauri::async_runtime::spawn_blocking(move || tags::read_tag(std::path::Path::new(&path), &name))
        .await
        .map_err(|e| app_error!("tag.error.failed", error = e))?
}

#[tauri::command]
async fn repository_tag_remotes(path: String) -> Result<tags::TagRemotes, String> {
    tauri::async_runtime::spawn_blocking(move || tags::read_remotes(std::path::Path::new(&path)))
        .await
        .map_err(|e| app_error!("tag.error.failed", error = e))?
}

#[tauri::command]
async fn repository_create_tag(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    commit: String,
    name: String,
    message: String,
    replace: bool,
) -> Result<Repository, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        let kind = if replace { "tag-edit" } else { "tag" };
        journal.record(
            path,
            undo::Action::new(kind, name.as_str(), undo::Move::Checkout),
            || tags::create_tag(path, &commit, &name, &message, replace),
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|e| app_error!("tag.error.failed", error = e))?
}

#[tauri::command]
async fn repository_push_tags(
    path: String,
    remote: String,
    names: Vec<String>,
    force: bool,
    skip_hooks: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        tags::push_tags(
            std::path::Path::new(&path),
            &remote,
            &names,
            force,
            skip_hooks.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| app_error!("push.error.completeFailed", error = error))?
}

#[tauri::command]
async fn repository_delete_tag(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    name: String,
    remotes: Vec<String>,
    confirmed: bool,
) -> Result<Repository, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        let mut action = undo::Action::new("tag-delete", name.as_str(), undo::Move::Checkout);
        if !remotes.is_empty() {
            action = action.detail("remote");
        }
        journal.record(
            path,
            action,
            || tags::delete_tag(path, &name, &remotes, confirmed),
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|e| app_error!("tag.error.failed", error = e))?
}

#[tauri::command]
async fn repository_push_info(path: String) -> Result<push::PushInfo, String> {
    tauri::async_runtime::spawn_blocking(move || push::read_push_info(std::path::Path::new(&path)))
        .await
        .map_err(|error| app_error!("push.error.prepareFailed", error = error))?
}

#[tauri::command]
async fn repository_group_status(paths: Vec<String>) -> Vec<groups::GroupRepositoryStatus> {
    let tasks: Vec<_> = paths
        .into_iter()
        .map(|path| tauri::async_runtime::spawn_blocking(move || groups::read_group_status(&path)))
        .collect();
    let mut statuses = Vec::with_capacity(tasks.len());
    for task in tasks {
        if let Ok(status) = task.await {
            statuses.push(status);
        }
    }
    statuses
}

#[tauri::command]
async fn find_repositories(folder: String) -> Result<Vec<groups::FoundRepository>, String> {
    tauri::async_runtime::spawn_blocking(move || groups::find_repositories(std::path::Path::new(&folder)))
        .await
        .map_err(|error| app_error!("repository.error.searchFailed", error = error))?
}

#[tauri::command]
async fn scan_project_folder(folder: String) -> Result<groups::ProjectFolderScan, String> {
    tauri::async_runtime::spawn_blocking(move || groups::scan_project_folder(std::path::Path::new(&folder)))
        .await
        .map_err(|error| app_error!("repository.error.searchFailed", error = error))?
}

#[tauri::command]
async fn pick_project_folder(
    app: tauri::AppHandle,
    default_path: Option<String>,
    language: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog =
            app.dialog()
                .file()
                .set_title(if language.as_deref() == Some("en") {
                    "Select a project folder to link"
                } else {
                    "Seleziona una cartella progetti da collegare"
                });
        if let Some(default_path) = default_path {
            dialog = dialog.set_directory(default_path);
        }
        dialog
            .blocking_pick_folder()
            .map(|selected| {
                selected
                    .into_path()
                    .map(|p| p.to_string_lossy().into_owned())
                    .map_err(|error| error.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|error| app_error!("repository.error.openCompleteFailed", error = error))?
}

#[tauri::command]
async fn pick_repository_path(
    app: tauri::AppHandle,
    default_path: Option<String>,
    language: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog =
            app.dialog()
                .file()
                .set_title(if language.as_deref() == Some("en") {
                    "Select a repository to open"
                } else {
                    "Seleziona un repository da aprire"
                });
        if let Some(default_path) = default_path {
            dialog = dialog.set_directory(default_path);
        }
        dialog
            .blocking_pick_folder()
            .map(|selected| {
                selected
                    .into_path()
                    .map(|p| p.to_string_lossy().into_owned())
                    .map_err(|error| error.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|error| app_error!("repository.error.openCompleteFailed", error = error))?
}

#[tauri::command]
async fn repository_sync_status(path: String) -> Result<Option<push::SyncStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        push::read_sync_status(std::path::Path::new(&path))
    })
    .await
    .map_err(|error| app_error!("repository.error.syncStatusFailed", error = error))?
}

#[tauri::command]
async fn repository_push(
    path: String,
    branch: String,
    remote: String,
    target_branch: String,
    set_upstream: bool,
    skip_hooks: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        push::push_branch(
            std::path::Path::new(&path),
            &branch,
            &remote,
            &target_branch,
            set_upstream,
            skip_hooks.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| app_error!("push.error.completeFailed", error = error))?
}

#[tauri::command]
async fn repository_push_rejection(
    path: String,
    remote: String,
    target_branch: String,
    refresh: bool,
) -> Result<push::PushRejection, String> {
    tauri::async_runtime::spawn_blocking(move || {
        push::push_rejection(std::path::Path::new(&path), &remote, &target_branch, refresh)
    })
    .await
    .map_err(|error| app_error!("push.error.prepareFailed", error = error))?
}

#[tauri::command]
async fn repository_force_push(
    path: String,
    branch: String,
    remote: String,
    target_branch: String,
    set_upstream: bool,
    expected: String,
    confirmed: bool,
    skip_hooks: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        push::force_push_branch(
            std::path::Path::new(&path),
            &branch,
            &remote,
            &target_branch,
            set_upstream,
            &expected,
            confirmed,
            skip_hooks.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| app_error!("push.error.completeFailed", error = error))?
}

#[tauri::command]
async fn repository_commit(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    summary: String,
    description: String,
    amend_head: Option<String>,
    skip_hooks: Option<bool>,
) -> Result<commit::CommitResult, String> {
    let journal = journal.inner().clone();
    let skip_hooks = skip_hooks.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        let kind = if amend_head.is_some() { "amend" } else { "commit" };
        journal.record(
            path,
            undo::Action::new(kind, summary.as_str(), undo::Move::Soft),
            || match &amend_head {
                Some(head) => commit::amend_commit(path, &summary, &description, head, skip_hooks),
                None => commit::create_commit(path, &summary, &description, skip_hooks),
            },
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|error| app_error!("commit.error.createFailed", error = error))?
}

#[tauri::command]
async fn repository_reword_preview(
    path: String,
    commit_id: String,
) -> Result<reword::RewordPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        reword::preview_reword(std::path::Path::new(&path), &commit_id)
    })
    .await
    .map_err(|error| app_error!("commitDetails.error.readWithDetail", error = error))?
}

#[tauri::command]
async fn repository_reword(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    commit_id: String,
    summary: String,
    description: String,
    expected_head: String,
    confirmed: bool,
) -> Result<reword::RewordResult, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        journal.record(
            path,
            undo::Action::new("reword", summary.trim(), undo::Move::Soft),
            || {
                reword::reword_commit(
                    path,
                    &commit_id,
                    &summary,
                    &description,
                    &expected_head,
                    confirmed,
                )
            },
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|error| app_error!("reword.error.editFailed", error = error))?
}

#[tauri::command]
async fn repository_squash_preview(
    path: String,
    commit_ids: Vec<String>,
) -> Result<squash::SquashPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        squash::preview_squash(std::path::Path::new(&path), &commit_ids)
    })
    .await
    .map_err(|error| app_error!("squash.error.read", error = error))?
}

#[tauri::command]
async fn repository_squash(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    commit_ids: Vec<String>,
    summary: String,
    description: String,
    expected_head: String,
    confirmed: bool,
) -> Result<squash::SquashResult, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        journal.record(
            path,
            undo::Action::new("squash", summary.trim(), undo::Move::Soft),
            || {
                squash::squash_commits(
                    path,
                    &commit_ids,
                    &summary,
                    &description,
                    &expected_head,
                    confirmed,
                )
            },
            |_| undo::Outcome::Done,
        )
    })
    .await
    .map_err(|error| app_error!("squash.error.failed", error = error))?
}

#[tauri::command]
async fn repository_discard_files(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    paths: Vec<String>,
) -> Result<worktree::WorktreeChanges, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        // Stashing the files is the discard itself; the refs and stash list end as they began,
        // so recording it afterwards still gives undo the commit that brings them back.
        let (saved, changes) = staging::discard_files(path, &paths)?;
        journal.record(path, undo::Action::discard_files(paths, saved), || Ok(changes), |_| undo::Outcome::Done)
    })
        .await
        .map_err(|error| app_error!("changes.error.discardFailed", error = error))?
}

#[tauri::command]
async fn repository_discard_all(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
) -> Result<worktree::WorktreeChanges, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        // Kept aside first, so Undo can bring back even the untracked files this deletes.
        let saved = staging::discard_all_check(path).and_then(|root| undo::save_all_local_changes(&root))?;
        journal.record(
            path,
            undo::Action::new("discard", "", undo::Move::Keep).saved(saved),
            || staging::discard_all(path),
            |_| undo::Outcome::Done,
        )
    })
        .await
        .map_err(|error| app_error!("changes.error.discardFailed", error = error))?
}

#[tauri::command]
async fn repository_ignore(
    path: String,
    patterns: Vec<String>,
    untrack: bool,
) -> Result<worktree::WorktreeChanges, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ignore::ignore_files(std::path::Path::new(&path), &patterns, untrack)
    })
    .await
    .map_err(|error| app_error!("ignore.error.failed", error = error))?
}

#[tauri::command]
async fn repository_untrack(
    path: String,
    paths: Vec<String>,
) -> Result<worktree::WorktreeChanges, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ignore::untrack_files(std::path::Path::new(&path), &paths)
    })
    .await
    .map_err(|error| app_error!("ignore.error.untrackFailed", error = error))?
}

#[tauri::command]
async fn repository_restore_files(
    path: String,
    commit_id: String,
    paths: Vec<String>,
    overwrite: bool,
) -> Result<worktree::WorktreeChanges, String> {
    tauri::async_runtime::spawn_blocking(move || {
        restore::restore_files(std::path::Path::new(&path), &commit_id, &paths, overwrite)
    })
    .await
    .map_err(|error| app_error!("restore.error.failed", error = error))?
}

#[tauri::command]
async fn repository_stage(
    path: String,
    paths: Option<Vec<String>>,
    action: String,
) -> Result<worktree::WorktreeChanges, String> {
    tauri::async_runtime::spawn_blocking(move || {
        staging::update_stage(std::path::Path::new(&path), paths, &action)
    })
    .await
    .map_err(|error| app_error!("hunk.error.stagingUpdateFailed", error = error))?
}

#[tauri::command]
async fn repository_hunk(
    path: String,
    file_path: String,
    group: String,
    index: usize,
    expected_patch: String,
    action: String,
    selected_lines: Option<Vec<usize>>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        hunks::update_hunk_lines(
            std::path::Path::new(&path),
            &file_path,
            &group,
            index,
            &expected_patch,
            &action,
            selected_lines.as_deref(),
        )
    })
    .await
    .map_err(|error| app_error!("hunk.error.updateFailed", error = error))?
}

#[tauri::command]
async fn repository_diff(
    path: String,
    file_path: String,
    group: String,
    ignore_whitespace: Option<bool>,
    allow_large: Option<bool>,
) -> Result<diff::FileDiff, String> {
    tauri::async_runtime::spawn_blocking(move || {
        diff::read_diff_options(
            std::path::Path::new(&path),
            &file_path,
            &group,
            ignore_whitespace.unwrap_or(false),
            allow_large.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| app_error!("diff.error.loadFailed", error = error))?
}

#[tauri::command]
async fn repository_file_content(
    path: String,
    file_path: String,
    group: Option<String>,
    commit_id: Option<String>,
) -> Result<file_view::FileContent, String> {
    tauri::async_runtime::spawn_blocking(move || {
        file_view::read_file_content(
            std::path::Path::new(&path),
            &file_path,
            group.as_deref(),
            commit_id.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_file(
    path: String,
    file_path: String,
    action: String,
    content: Option<String>,
    expected: Option<String>,
    confirmed: Option<bool>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        files::file_action(
            std::path::Path::new(&path),
            &file_path,
            &action,
            content.as_deref(),
            expected.as_deref(),
            confirmed.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_tracked_files(
    path: String,
    revision: Option<String>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        files::tracked_files(std::path::Path::new(&path), revision.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_changes(path: String) -> Result<worktree::WorktreeChanges, String> {
    tauri::async_runtime::spawn_blocking(move || {
        worktree::read_worktree_changes(std::path::Path::new(&path))
    })
    .await
    .map_err(|error| app_error!("changes.error.loadFailed", error = error))?
}

#[tauri::command]
async fn repository_git_account(
    path: String,
) -> Result<git_identity::RepositoryGitAccount, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_identity::repository_account(std::path::Path::new(&path))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ssh_agent_keys(wait: bool) -> Result<ssh_agent::AgentKeys, String> {
    tauri::async_runtime::spawn_blocking(move || ssh_agent::keys(wait))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_apply_git_account(
    app: tauri::AppHandle,
    path: String,
    account: Option<git_identity::GitAccount>,
) -> Result<(), String> {
    let agent_keys = app.path().app_config_dir().map_err(|e| e.to_string())?.join(ssh_agent::KEY_FOLDER);
    tauri::async_runtime::spawn_blocking(move || {
        git_identity::apply_account(std::path::Path::new(&path), account.as_ref(), &agent_keys)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_signing(path: String) -> Result<signing::Signing, String> {
    tauri::async_runtime::spawn_blocking(move || signing::status(std::path::Path::new(&path)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_set_signing(app: tauri::AppHandle, path: String, enabled: bool) -> Result<signing::Signing, String> {
    let agent_keys = app.path().app_config_dir().map_err(|e| e.to_string())?.join(ssh_agent::KEY_FOLDER);
    tauri::async_runtime::spawn_blocking(move || signing::set_enabled(std::path::Path::new(&path), enabled, &agent_keys))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_signatures(app: tauri::AppHandle, path: String, ids: Vec<String>) -> Result<Vec<signing::Signature>, String> {
    let agent_keys = app.path().app_config_dir().map_err(|e| e.to_string())?.join(ssh_agent::KEY_FOLDER);
    tauri::async_runtime::spawn_blocking(move || signing::signatures(std::path::Path::new(&path), &ids, &agent_keys))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn repository_history(
    path: String,
    limit: Option<usize>,
    show_tags: Option<bool>,
    show_stashes: Option<bool>,
    hidden_branches: Option<Vec<String>>,
    reveal: Option<String>,
) -> Result<history::History, String> {
    tauri::async_runtime::spawn_blocking(move || {
        history::read_history_revealing(
            std::path::Path::new(&path),
            limit.unwrap_or(200),
            show_tags.unwrap_or(true),
            show_stashes.unwrap_or(true),
            &hidden_branches.unwrap_or_default(),
            reveal.as_deref(),
        )
    })
    .await
    .map_err(|error| app_error!("history.error.loadFailed", error = error))?
}

#[tauri::command]
async fn open_repository(
    app: tauri::AppHandle,
    path: Option<String>,
    default_path: Option<String>,
    language: Option<String>,
) -> Result<Option<Repository>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = match path {
            Some(path) => std::path::PathBuf::from(path),
            None => {
                let mut dialog =
                    app.dialog()
                        .file()
                        .set_title(if language.as_deref() == Some("en") {
                            "Select a repository to open"
                        } else {
                            "Seleziona un repository da aprire"
                        });
                if let Some(default_path) = default_path {
                    dialog = dialog.set_directory(default_path);
                }
                let Some(selected) = dialog.blocking_pick_folder() else {
                    return Ok(None);
                };
                selected.into_path().map_err(|error| error.to_string())?
            }
        };
        inspect_repository(&path).map(Some)
    })
    .await
    .map_err(|error| app_error!("repository.error.openCompleteFailed", error = error))?
}

#[tauri::command]
async fn repository_generate_commit_message(
    messages: tauri::State<'_, std::sync::Arc<commit_message::CommitMessages>>,
    path: String,
    instructions: String,
    amend: Option<bool>,
    ai: Option<commit_message::AiChoice>,
) -> Result<commit_message::GeneratedMessage, String> {
    let messages = messages.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        messages.generate(
            &path,
            &instructions,
            amend.unwrap_or(false),
            &ai.unwrap_or_default(),
        )
    })
    .await
    .map_err(|error| app_error!("commitMessage.error.generateFailed", error = error))?
}

#[tauri::command]
async fn ai_models(provider: String) -> Result<Vec<commit_message::AiModel>, String> {
    tauri::async_runtime::spawn_blocking(move || commit_message::list_models(&provider))
        .await
        .map_err(|error| app_error!("commitMessage.error.aiModelsFailed", error = error))?
}

/// Whether an OpenRouter key is available, and where it comes from. The key itself never
/// leaves the backend.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenRouterKeyStatus {
    configured: bool,
    from_environment: bool,
}

#[tauri::command]
async fn ai_openrouter_key_status() -> Result<OpenRouterKeyStatus, String> {
    // The keychain read can block (and on macOS can prompt), so it must not run on the main thread.
    tauri::async_runtime::spawn_blocking(|| {
        Ok(OpenRouterKeyStatus {
            configured: ai_secrets::openrouter_key_configured()?,
            from_environment: ai_secrets::openrouter_key_from_environment(),
        })
    })
    .await
    .map_err(|error| app_error!("commitMessage.error.keyStatusFailed", error = error))?
}

#[tauri::command]
async fn ai_set_openrouter_key(key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ai_secrets::set_openrouter_key(&key))
        .await
        .map_err(|error| app_error!("commitMessage.error.keySaveFailed", error = error))?
}

#[tauri::command]
async fn ai_clear_openrouter_key() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(ai_secrets::clear_openrouter_key)
        .await
        .map_err(|error| app_error!("commitMessage.error.keyRemoveFailed", error = error))?
}

#[tauri::command]
fn repository_cancel_commit_message(
    messages: tauri::State<'_, std::sync::Arc<commit_message::CommitMessages>>,
    path: String,
) {
    messages.cancel(&path);
}

#[tauri::command]
async fn repository_compose_commits(
    composer: tauri::State<'_, std::sync::Arc<commit_composer::CommitComposer>>,
    path: String,
    instructions: String,
    ai: Option<commit_message::AiChoice>,
) -> Result<commit_composer::ComposePlan, String> {
    let composer = composer.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        composer.propose(&path, &instructions, &ai.unwrap_or_default())
    })
    .await
    .map_err(|error| app_error!("commitComposer.error.proposeFailed", error = error))?
}

#[tauri::command]
fn repository_cancel_compose_commits(
    composer: tauri::State<'_, std::sync::Arc<commit_composer::CommitComposer>>,
    path: String,
) {
    composer.cancel(&path);
}

#[tauri::command]
async fn repository_create_composed_commits(
    journal: tauri::State<'_, undo::Journal>,
    path: String,
    commits: Vec<commit_composer::ComposedCommit>,
    expected_head: Option<String>,
    skip_hooks: Option<bool>,
) -> Result<commit_composer::ComposeResult, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&path);
        // One undo step takes back the whole sequence and leaves its changes staged.
        let name = commits.first().map(|commit| commit.summary.trim().to_owned()).unwrap_or_default();
        journal.record(
            path,
            undo::Action::new("compose", name, undo::Move::Soft).detail(commits.len().to_string()),
            || commit_composer::apply(path, &commits, expected_head.as_deref(), skip_hooks.unwrap_or(false)),
            |result| if result.commits.is_empty() { undo::Outcome::Ignore } else { undo::Outcome::Done },
        )
    })
    .await
    .map_err(|error| app_error!("commit.error.createFailed", error = error))?
}

#[tauri::command]
async fn repository_explain_commits(
    app: tauri::AppHandle,
    explanations: tauri::State<'_, std::sync::Arc<commit_explanation::CommitExplanations>>,
    path: String,
    commit_ids: Vec<String>,
    instructions: String,
    ai: Option<commit_message::AiChoice>,
    refresh: Option<bool>,
) -> Result<commit_explanation::CommitExplanation, String> {
    use tauri::Manager;
    let explanations = explanations.inner().clone();
    // The cache is a convenience: without a cache directory the request still runs.
    let cache = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("explanations"));
    tauri::async_runtime::spawn_blocking(move || {
        explanations.explain(
            &path,
            &commit_ids,
            &instructions,
            &ai.unwrap_or_default(),
            cache.as_deref(),
            refresh.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| app_error!("commitExplanation.error.spawnFailed", error = error))?
}

#[tauri::command]
async fn commit_explanation_cache_info(
    app: tauri::AppHandle,
) -> Result<explanation_cache::CacheInfo, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_cache_dir()
        .map(|dir| dir.join("explanations"))
        .map_err(|error| app_error!("commitExplanation.error.cacheReadFailed", error = error))?;
    tauri::async_runtime::spawn_blocking(move || Ok(explanation_cache::info(&dir)))
        .await
        .map_err(|error| app_error!("commitExplanation.error.cacheReadFailed", error = error))?
}

#[tauri::command]
async fn clear_commit_explanation_cache(app: tauri::AppHandle) -> Result<usize, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_cache_dir()
        .map(|dir| dir.join("explanations"))
        .map_err(|error| app_error!("commitExplanation.error.cacheClearFailed", error = error))?;
    tauri::async_runtime::spawn_blocking(move || explanation_cache::clear(&dir))
        .await
        .map_err(|error| app_error!("commitExplanation.error.cacheClearFailed", error = error))?
}

#[tauri::command]
fn repository_cancel_commit_explanation(
    explanations: tauri::State<'_, std::sync::Arc<commit_explanation::CommitExplanations>>,
    path: String,
) {
    explanations.cancel(&path);
}

/// Resolves the enclosing macOS `.app` bundle directory from an executable path
/// shaped like `<bundle>.app/Contents/MacOS/<binary>`.
#[cfg(any(target_os = "macos", test))]
fn macos_app_bundle_path(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let macos_dir = exe.parent()?;
    if macos_dir.file_name()? != "MacOS" {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name()? != "Contents" {
        return None;
    }
    let bundle_dir = contents_dir.parent()?;
    if bundle_dir.extension()? != "app" {
        return None;
    }
    Some(bundle_dir.to_path_buf())
}

/// Restarts the application after an update.
///
/// On macOS, `app.restart()` launches the new instance before the current
/// process finishes exiting, which causes the Dock to spawn a duplicate icon
/// when the app is pinned. Waiting for the current PID to exit and then
/// invoking `/usr/bin/open <bundle>.app` lets LaunchServices and the Dock
/// rebind cleanly to the existing pinned Dock icon.
#[tauri::command]
fn relaunch_app(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::process::CommandExt;
        use std::process::{Command, Stdio};

        if let Some(bundle) = std::env::current_exe()
            .ok()
            .and_then(|exe| macos_app_bundle_path(&exe))
        {
            let pid = std::process::id().to_string();
            let script = concat!(
                "pid=$1; bundle=$2; i=0; ",
                "while kill -0 \"$pid\" 2>/dev/null && [ \"$i\" -lt 200 ]; do ",
                "sleep 0.05; i=$((i + 1)); ",
                "done; ",
                "sleep 0.15; ",
                "exec /usr/bin/open \"$bundle\""
            );
            let mut cmd = Command::new("/bin/sh");
            cmd.arg("-c")
                .arg(script)
                .arg("gitilla-relaunch")
                .arg(pid)
                .arg(bundle)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0);
            if cmd.spawn().is_ok() {
                app.exit(0);
                return;
            }
        }
    }

    app.restart();
}

#[cfg(test)]
mod relaunch_tests {
    use super::macos_app_bundle_path;
    use std::path::{Path, PathBuf};

    #[test]
    fn resolves_macos_app_bundle_from_executable_path() {
        assert_eq!(
            macos_app_bundle_path(Path::new("/Applications/Gitilla.app/Contents/MacOS/gitilla")),
            Some(PathBuf::from("/Applications/Gitilla.app"))
        );
        assert_eq!(
            macos_app_bundle_path(Path::new(
                "/Users/dev/My Apps/Gitilla.app/Contents/MacOS/gitilla"
            )),
            Some(PathBuf::from("/Users/dev/My Apps/Gitilla.app"))
        );
    }

    #[test]
    fn ignores_non_bundle_or_non_macos_executable_paths() {
        assert_eq!(
            macos_app_bundle_path(Path::new("/Users/dev/gitilla/src-tauri/target/debug/gitilla")),
            None
        );
        assert_eq!(
            macos_app_bundle_path(Path::new(
                "/Applications/Gitilla.app/Contents/Resources/helper"
            )),
            None
        );
        assert_eq!(
            macos_app_bundle_path(Path::new("/Applications/Gitilla/Contents/MacOS/gitilla")),
            None
        );
    }
}

#[tauri::command]
fn workflows_list(
    app: tauri::AppHandle,
    path: String,
) -> Result<Vec<workflows::WorkflowDefinition>, String> {
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    workflows::list_workflows(&config_dir, std::path::Path::new(&path))
}

#[tauri::command]
fn workflows_save(
    app: tauri::AppHandle,
    path: String,
    workflow: workflows::WorkflowDefinition,
) -> Result<workflows::WorkflowDefinition, String> {
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    workflows::save_workflow(&config_dir, std::path::Path::new(&path), workflow)
}

#[tauri::command]
fn workflows_delete(
    app: tauri::AppHandle,
    path: String,
    workflow_id: String,
) -> Result<(), String> {
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    workflows::delete_workflow(&config_dir, std::path::Path::new(&path), &workflow_id)
}

#[tauri::command]
async fn workflows_preflight(
    app: tauri::AppHandle,
    path: String,
    workflow_id: String,
    tag_override: Option<String>,
) -> Result<workflows::PreflightReport, String> {
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        workflows::preflight(
            &config_dir,
            std::path::Path::new(&path),
            &workflow_id,
            tag_override.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn workflows_active_run(
    runner: tauri::State<'_, std::sync::Arc<workflows::WorkflowRunner>>,
    path: String,
) -> Option<workflows::WorkflowRunSnapshot> {
    runner.active_snapshot(std::path::Path::new(&path))
}

#[tauri::command]
fn workflows_clear_run(
    runner: tauri::State<'_, std::sync::Arc<workflows::WorkflowRunner>>,
    path: String,
) {
    runner.clear_finished(std::path::Path::new(&path));
}

#[tauri::command]
async fn workflows_run(
    app: tauri::AppHandle,
    runner: tauri::State<'_, std::sync::Arc<workflows::WorkflowRunner>>,
    path: String,
    workflow_id: String,
    tag_override: Option<String>,
    trust_commands: Option<bool>,
) -> Result<workflows::WorkflowRunSnapshot, String> {
    use tauri::Emitter;
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let runner = runner.inner().clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        workflows::run_workflow(
            &config_dir,
            &runner,
            std::path::Path::new(&path),
            &workflow_id,
            tag_override.as_deref(),
            trust_commands.unwrap_or(false),
            |snapshot| {
                let _ = app_handle.emit("workflow:progress", snapshot);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn workflows_resume(
    app: tauri::AppHandle,
    runner: tauri::State<'_, std::sync::Arc<workflows::WorkflowRunner>>,
    path: String,
) -> Result<workflows::WorkflowRunSnapshot, String> {
    use tauri::Emitter;
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let runner = runner.inner().clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        workflows::resume_workflow(
            &config_dir,
            &runner,
            std::path::Path::new(&path),
            |snapshot| {
                let _ = app_handle.emit("workflow:progress", snapshot);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn workflows_retry_step(
    app: tauri::AppHandle,
    runner: tauri::State<'_, std::sync::Arc<workflows::WorkflowRunner>>,
    path: String,
) -> Result<workflows::WorkflowRunSnapshot, String> {
    use tauri::Emitter;
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let runner = runner.inner().clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        workflows::retry_failed_step(
            &config_dir,
            &runner,
            std::path::Path::new(&path),
            |snapshot| {
                let _ = app_handle.emit("workflow:progress", snapshot);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn workflows_abort(
    app: tauri::AppHandle,
    runner: tauri::State<'_, std::sync::Arc<workflows::WorkflowRunner>>,
    path: String,
) -> Result<workflows::WorkflowRunSnapshot, String> {
    use tauri::Emitter;
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let runner = runner.inner().clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        workflows::abort_workflow(
            &config_dir,
            &runner,
            std::path::Path::new(&path),
            |snapshot| {
                let _ = app_handle.emit("workflow:progress", snapshot);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub use credentials::askpass_main;
pub use ssh_agent::connect_main;

pub fn run() {
    let builder = tauri::Builder::default();
    // ⌘W must close the active repository tab, not the window.
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(menu::build)
        .on_menu_event(|app, event| menu::handle_event(app, event.id().as_ref()));
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(terminal::Terminals::default())
        .manage(github::GitHub::new())
        .manage(gitlab::GitLab::new())
        .manage(forgejo::Forgejo::new())
        .manage(issues::IssueImages::default())
        .manage(bitbucket::Bitbucket::default())
        .manage(undo::Journal::default())
        .manage(std::sync::Arc::new(workflows::WorkflowRunner::default()))
        .manage(std::sync::Arc::new(commit_message::CommitMessages::default()))
        .manage(std::sync::Arc::new(commit_composer::CommitComposer::default()))
        .manage(std::sync::Arc::new(
            commit_explanation::CommitExplanations::default(),
        ))
        .setup(|app| {
            push::register_push_events(app.handle());
            notifications::init(app.handle());
            let path = app.path();
            if let (Ok(logs), Ok(config)) = (path.app_log_dir(), path.app_config_dir()) {
                diagnostics::init(logs, config);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window
                    .state::<terminal::Terminals>()
                    .close_owner(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            github::github_connection,
            github::github_repositories,
            github::github_remotes,
            github::github_project,
            github::github_pull_requests,
            github::github_issues,
            github::github_issue_detail,
            github_checkout_pull,
            github::github_workflows,
            github::github_runs,
            github::github_run_detail,
            github::github_job_log,
            github::github_run_action,
            github::github_job_action,
            gitlab::gitlab_connection,
            gitlab::gitlab_repositories,
            gitlab::gitlab_remotes,
            gitlab::gitlab_project,
            gitlab::gitlab_merge_requests,
            gitlab::gitlab_issues,
            gitlab::gitlab_issue_detail,
            gitlab::gitlab_project_remote,
            gitlab::gitlab_fork,
            gitlab::gitlab_pipelines,
            gitlab::gitlab_pipeline_detail,
            gitlab::gitlab_job_log,
            gitlab::gitlab_pipeline_action,
            gitlab::gitlab_job_action,
            gitlab::gitlab_pr_list,
            gitlab::gitlab_pr_detail,
            gitlab::gitlab_pr_comment_create,
            gitlab::gitlab_pr_comment_update,
            gitlab::gitlab_pr_comment_delete,
            gitlab::gitlab_pr_upload_file,
            github::github_pr_list,
            github::github_pr_detail,
            github::github_pr_comment_create,
            github::github_pr_comment_update,
            github::github_pr_comment_delete,
            forgejo::forgejo_pr_list,
            forgejo::forgejo_pr_detail,
            forgejo::forgejo_pr_comment_create,
            forgejo::forgejo_pr_comment_update,
            forgejo::forgejo_pr_comment_delete,
            bitbucket::bitbucket_connect,
            bitbucket::bitbucket_disconnect,
            bitbucket::bitbucket_remotes,
            bitbucket::bitbucket_pr_list,
            bitbucket::bitbucket_pr_detail,
            forgejo::forgejo_connect,
            forgejo::forgejo_repositories,
            forgejo::forgejo_verify,
            forgejo::forgejo_disconnect,
            forgejo::forgejo_remotes,
            forgejo::forgejo_project,
            forgejo::forgejo_pull_requests,
            forgejo::forgejo_issues,
            forgejo::forgejo_issue_detail,
            issues::fetch_issue_image,
            forgejo_checkout_pull,
            forgejo::forgejo_runs,
            forgejo::forgejo_run_jobs,
            forgejo::forgejo_job_log,
            forgejo::forgejo_cancel_run,
            notifications::request_notification_permission,
            notifications::send_desktop_notification,
            notifications::take_pending_notification_clicks,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            external::open_with_default_app,
            external::open_in_external_editor,
            external::open_in_external_terminal,
            repository_activity,
            diagnostics_info,
            diagnostics_set_extended,
            diagnostics_record,
            diagnostics_open,
            diagnostics_reveal,
            diagnostics_export,
            open_repository,
            select_ssh_key,
            repository_branch,
            repository_rename_remote,
            repository_remotes,
            repository_add_remote,
            repository_edit_remote,
            repository_remove_remote,
            repository_push_local_refs,
            repository_set_upstream,
            repository_branch_worktree,
            repository_prune_worktrees,
            repository_worktrees,
            repository_worktree_suggestion,
            repository_worktree_copy_candidates,
            repository_add_worktree,
            repository_remove_worktree,
            repository_lock_worktree,
            repository_reset_preview,
            repository_branch_deletion_preview,
            repository_delete_branches,
            sequencer::bisect::repository_bisect,
            sequencer::bisect::bisect_visualize,
            repository_commit_operation,
            repository_undo_state,
            repository_undo,
            repository_rebase_preview,
            repository_conflict,
            repository_resolve_conflict,
            clone_repository,
            cancel_clone,
            check_clone_destination,
            git_credentials_save,
            git_credentials_list,
            git_credentials_update,
            git_credentials_remove,
            git_credentials_verify,
            init_repository,
            select_clone_directory,
            repository_history,
            repository_search_commits,
            repository_commit_details,
            repository_commit_diff,
            repository_changes,
            repository_diff,
            repository_file_content,
            repository_file,
            repository_tracked_files,
            repository_file_history,
            repository_file_blame,
            repository_stage,
            repository_discard_all,
            repository_discard_files,
            repository_ignore,
            repository_untrack,
            repository_restore_files,
            repository_hunk,
            repository_commit,
            repository_generate_commit_message,
            repository_cancel_commit_message,
            repository_compose_commits,
            repository_cancel_compose_commits,
            repository_create_composed_commits,
            repository_explain_commits,
            repository_cancel_commit_explanation,
            commit_explanation_cache_info,
            clear_commit_explanation_cache,
            ai_models,
            ai_openrouter_key_status,
            ai_set_openrouter_key,
            ai_clear_openrouter_key,
            repository_reword_preview,
            repository_reword,
            repository_squash_preview,
            repository_squash,
            repository_pull_info,
            repository_configure_pull_upstream,
            repository_pull,
            repository_last_fetch,
            repository_fetch,
            repository_push_info,
            repository_sync_status,
            repository_group_status,
            find_repositories,
            scan_project_folder,
            pick_project_folder,
            pick_repository_path,
            repository_push,
            repository_push_rejection,
            repository_force_push,
            repository_tag,
            repository_tag_remotes,
            repository_create_tag,
            repository_push_tags,
            repository_delete_tag,
            repository_stashes,
            repository_stash_create,
            repository_stash_action,
            repository_stash_remove_file,
            repository_git_account,
            repository_apply_git_account,
            repository_signing,
            repository_set_signing,
            repository_signatures,
            ssh_agent_keys,
            relaunch_app,
            workflows_list,
            workflows_save,
            workflows_delete,
            workflows_preflight,
            workflows_active_run,
            workflows_clear_run,
            workflows_run,
            workflows_resume,
            workflows_retry_step,
            workflows_abort
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
