//! Opening repository files and folders in other apps: the system default app, the
//! external editor and the external terminal chosen in the settings.

use std::{
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

/// Used when the editor setting is empty.
const DEFAULT_EDITOR: &str = "code";

/// Used when the terminal setting is empty.
fn default_terminal() -> &'static str {
    if cfg!(target_os = "macos") {
        "Terminal"
    } else if cfg!(windows) {
        "wt"
    } else {
        "x-terminal-emulator"
    }
}

/// Files inside the repository, refusing paths that would climb out of it.
fn repository_files(repository: &str, paths: &[String]) -> Result<Vec<PathBuf>, String> {
    let root = PathBuf::from(repository);
    if paths.is_empty() {
        return Err(app_error!("external.error.noFileSelected"));
    }
    paths
        .iter()
        .map(|path| {
            let relative = Path::new(path);
            if !relative
                .components()
                .all(|component| matches!(component, Component::Normal(_) | Component::CurDir))
            {
                return Err(app_error!("external.error.invalidPath", path = path));
            }
            let full = root.join(relative);
            if !full.exists() {
                return Err(app_error!("external.error.fileNotFound", path = path));
            }
            Ok(full)
        })
        .collect()
}

/// Directories where editor command line tools usually live, for apps opened from the
/// Finder or the Start menu whose PATH misses them.
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/Applications/Visual Studio Code.app/Contents/Resources/app/bin"),
        PathBuf::from("/Applications/Cursor.app/Contents/Resources/app/bin"),
    ];
    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        dirs.push(local.join("Programs").join("Microsoft VS Code").join("bin"));
        dirs.push(
            local
                .join("Programs")
                .join("cursor")
                .join("resources")
                .join("app")
                .join("bin"),
        );
        dirs.push(local.join("Microsoft").join("WindowsApps"));
    }
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        dirs.push(home.join(".local/bin"));
    }
    dirs
}

/// The executable for a program name, looking in PATH and the usual install folders.
/// On Windows the name may omit its extension, as in a shell.
fn find_program(name: &str) -> Option<PathBuf> {
    let direct = PathBuf::from(name);
    if direct.is_absolute() || name.contains('/') || name.contains('\\') {
        return direct.is_file().then_some(direct);
    }
    let extensions: &[&str] = if cfg!(windows) {
        &["", ".exe", ".cmd", ".bat", ".com"]
    } else {
        &[""]
    };
    let found = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .chain(extra_dirs())
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| {
            extensions
                .iter()
                .map(move |extension| dir.join(format!("{name}{extension}")))
        })
        .find(|candidate| candidate.is_file());
    if found.is_some() || cfg!(windows) {
        return found;
    }
    // Last resort on macOS and Linux: the login shell knows the user's full PATH.
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    let output = Command::new(shell)
        .arg("-lc")
        .arg(format!("command -v '{}'", name.replace('\'', "")))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let line = String::from_utf8_lossy(&output.stdout)
        .lines()
        .last()?
        .trim()
        .to_owned();
    let candidate = PathBuf::from(line);
    (candidate.is_absolute() && candidate.is_file()).then_some(candidate)
}

/// A setting is a program followed by optional arguments, split on spaces. A value that
/// is itself an existing path (it may contain spaces) is taken whole.
fn split_setting(value: &str) -> (String, Vec<String>) {
    let value = value.trim();
    if Path::new(value).exists() {
        return (value.to_owned(), Vec::new());
    }
    let mut parts = value.split_whitespace().map(str::to_owned);
    (parts.next().unwrap_or_default(), parts.collect())
}

/// Starts the program without waiting for it; a thread reaps it when it exits.
fn launch(command: &mut Command) -> Result<(), String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(windows)]
fn hide_console(command: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    // Editor launchers like code.cmd would otherwise flash a console window.
    command.creation_flags(0x0800_0000)
}

#[cfg(not(windows))]
fn hide_console(command: &mut Command) -> &mut Command {
    command
}

/// macOS apps named by their app name (like "Sublime Text") open through `open -a`.
fn open_with_mac_app(app: &str, args: &[String], targets: &[PathBuf]) -> Result<(), String> {
    let mut command = Command::new("/usr/bin/open");
    command.arg("-a").arg(app).args(targets);
    if !args.is_empty() {
        command.arg("--args").args(args);
    }
    launch(&mut command).map_err(|error| app_error!("external.error.openFailed", target = app, error = error))
}

fn open_in_editor(editor: &str, targets: &[PathBuf]) -> Result<(), String> {
    let setting = if editor.trim().is_empty() {
        DEFAULT_EDITOR
    } else {
        editor
    };
    let (program, args) = split_setting(setting);
    if cfg!(target_os = "macos") && program.ends_with(".app") {
        return open_with_mac_app(&program, &args, targets);
    }
    match find_program(&program) {
        Some(executable) => launch(hide_console(
            Command::new(executable).args(&args).args(targets),
        ))
        .map_err(|error| app_error!("external.error.editorStartFailed", program = program, error = error)),
        // Not a command line tool: on macOS it may be an app name.
        None if cfg!(target_os = "macos") => open_with_mac_app(setting.trim(), &[], targets),
        None => Err(app_error!("external.error.editorNotFound", program = program)),
    }
}

#[cfg(windows)]
fn open_terminal(terminal: &str, directory: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    let setting = if terminal.trim().is_empty() {
        default_terminal()
    } else {
        terminal
    };
    let (program, args) = split_setting(setting);
    let name = Path::new(&program)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    // App execution aliases like wt.exe aren't regular files, so let the system find what PATH lookup misses.
    let executable = find_program(&program).unwrap_or_else(|| PathBuf::from(&program));
    let result = if name == "wt" {
        // Windows Terminal opens its own window and takes the folder as an argument.
        launch(
            Command::new(&executable)
                .args(&args)
                .arg("-d")
                .arg(directory),
        )
        // Without Windows Terminal, the classic console is always there.
        .or_else(|_| {
            launch(
                Command::new("cmd.exe")
                    .current_dir(directory)
                    .creation_flags(CREATE_NEW_CONSOLE),
            )
        })
    } else {
        launch(
            Command::new(&executable)
                .args(&args)
                .current_dir(directory)
                .creation_flags(CREATE_NEW_CONSOLE),
        )
    };
    result.map_err(|error| app_error!("external.error.terminalOpenFailedCheckSettings", program = program, error = error))
}

#[cfg(target_os = "macos")]
fn open_terminal(terminal: &str, directory: &Path) -> Result<(), String> {
    let setting = if terminal.trim().is_empty() {
        default_terminal()
    } else {
        terminal.trim()
    };
    // Terminal, iTerm, Ghostty, Warp and the like open a window at the folder they receive.
    open_with_mac_app(setting, &[], &[directory.to_path_buf()])
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_terminal(terminal: &str, directory: &Path) -> Result<(), String> {
    let setting = if terminal.trim().is_empty() {
        default_terminal()
    } else {
        terminal
    };
    let (program, args) = split_setting(setting);
    let fallbacks = ["gnome-terminal", "konsole", "xfce4-terminal", "xterm"];
    let executable = find_program(&program)
        .or_else(|| if setting == default_terminal() { fallbacks.iter().find_map(|name| find_program(name)) } else { None })
        .ok_or_else(|| app_error!("external.error.terminalNotFound", program = program))?;
    launch(Command::new(executable).args(&args).current_dir(directory))
        .map_err(|error| app_error!("external.error.terminalOpenFailed", program = program, error = error))
}

#[tauri::command]
pub fn open_with_default_app(repository: String, paths: Vec<String>) -> Result<(), String> {
    for file in repository_files(&repository, &paths)? {
        tauri_plugin_opener::open_path(&file, None::<&str>)
            .map_err(|error| app_error!("external.error.openFailed", target = file.display(), error = error))?;
    }
    Ok(())
}

/// Opens files of the repository, or the repository folder itself when `paths` is absent.
#[tauri::command]
pub fn open_in_external_editor(
    repository: String,
    paths: Option<Vec<String>>,
    editor: String,
) -> Result<(), String> {
    let targets = match paths {
        Some(paths) => repository_files(&repository, &paths)?,
        None => vec![PathBuf::from(&repository)],
    };
    open_in_editor(&editor, &targets)
}

#[tauri::command]
pub fn open_in_external_terminal(repository: String, terminal: String) -> Result<(), String> {
    let directory = PathBuf::from(&repository);
    if !directory.is_dir() {
        return Err(app_error!("external.error.folderNotFound", path = repository));
    }
    open_terminal(&terminal, &directory)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_paths_outside_the_repository() {
        let root = std::env::temp_dir();
        assert!(repository_files(root.to_str().unwrap(), &["../escape".into()]).is_err());
        assert!(repository_files(root.to_str().unwrap(), &[]).is_err());
    }

    #[test]
    fn splits_program_and_arguments() {
        assert_eq!(
            split_setting("code -n"),
            ("code".into(), vec!["-n".to_owned()])
        );
        assert_eq!(split_setting("  "), (String::new(), Vec::new()));
        let existing = std::env::temp_dir();
        assert_eq!(
            split_setting(existing.to_str().unwrap()).0,
            existing.to_str().unwrap().trim()
        );
    }
}
