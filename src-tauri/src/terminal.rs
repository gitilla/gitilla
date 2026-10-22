use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{State, WebviewWindow, ipc::Channel};

struct Session {
    owner: String,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
}

fn terminate(child: &Mutex<Box<dyn Child + Send + Sync>>) -> Result<(), String> {
    let mut child = child.lock().map_err(|e| e.to_string())?;
    if child.try_wait().map_err(|e| e.to_string())?.is_none() {
        child.kill().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Default)]
pub struct Terminals {
    sessions: Arc<Mutex<HashMap<u64, Arc<Session>>>>,
    next: AtomicU64,
}

impl Drop for Terminals {
    fn drop(&mut self) {
        if let Ok(sessions) = self.sessions.lock() {
            for session in sessions.values() {
                let _ = terminate(&session.child);
            }
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", content = "data", rename_all = "lowercase")]
pub enum Output {
    Data(Vec<u8>),
    Exit,
    Error(String),
}

fn size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if cols == 0 || rows == 0 || cols > 1000 || rows > 1000 {
        return Err("Dimensioni del terminale non valide.".into());
    }
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}

impl Terminals {
    fn session(&self, id: u64, owner: &str) -> Result<Arc<Session>, String> {
        self.sessions
            .lock()
            .map_err(|e| e.to_string())?
            .get(&id)
            .filter(|s| s.owner == owner)
            .cloned()
            .ok_or_else(|| "Sessione terminale terminata.".into())
    }

    fn start(
        &self,
        path: String,
        owner: String,
        cols: u16,
        rows: u16,
        output: impl Fn(Output) -> bool + Send + 'static,
    ) -> Result<u64, String> {
        let path = crate::repository::canonical(std::path::Path::new(&path))
            .map_err(|e| e.to_string())?;
        if !path.is_dir() {
            return Err("Cartella del terminale non valida.".into());
        }
        let pair = native_pty_system()
            .openpty(size(cols, rows)?)
            .map_err(|e| e.to_string())?;
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let mut command = CommandBuilder::new_default_prog();
        command.cwd(path);
        command.env("TERM", "xterm-256color");
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        if sessions.values().filter(|s| s.owner == owner).count() >= 32 {
            return Err("Limite di 32 terminali raggiunto.".into());
        }
        let child = Arc::new(Mutex::new(
            pair.slave
                .spawn_command(command)
                .map_err(|e| e.to_string())?,
        ));
        drop(pair.slave);
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        sessions.insert(
            id,
            Arc::new(Session {
                owner,
                master: Mutex::new(pair.master),
                writer: Mutex::new(writer),
                child: child.clone(),
            }),
        );
        let registry = Arc::downgrade(&self.sessions);
        std::thread::spawn(move || {
            let mut buffer = [0; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => {
                        if !output(Output::Data(buffer[..n].to_vec())) {
                            let _ = terminate(&child);
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(e) => {
                        // Unix PTYs can report EIO instead of EOF when the shell exits.
                        if !(cfg!(unix) && e.raw_os_error() == Some(5)) {
                            output(Output::Error(e.to_string()));
                        }
                        let _ = terminate(&child);
                        break;
                    }
                }
            }
            loop {
                let status = child
                    .lock()
                    .map_err(|e| e.to_string())
                    .and_then(|mut child| child.try_wait().map_err(|e| e.to_string()));
                match status {
                    Ok(Some(_)) | Err(_) => break,
                    Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
                }
            }
            if let Some(registry) = registry.upgrade() {
                if let Ok(mut sessions) = registry.lock() {
                    sessions.remove(&id);
                }
            }
            output(Output::Exit);
        });
        Ok(id)
    }

    pub fn close_owner(&self, owner: &str) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.retain(|_, session| {
                if session.owner != owner {
                    return true;
                }
                let _ = terminate(&session.child);
                false
            });
        }
    }

    fn close(&self, id: u64, owner: &str, confirmed: bool) -> Result<(), String> {
        if !confirmed {
            return Err("Conferma la terminazione del terminale.".into());
        }
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(session) = sessions.get(&id).filter(|s| s.owner == owner) {
            terminate(&session.child)?;
            sessions.remove(&id);
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn terminal_open(
    window: WebviewWindow,
    state: State<'_, Terminals>,
    path: String,
    cols: u16,
    rows: u16,
    output: Channel<Output>,
) -> Result<u64, String> {
    state.start(path, window.label().to_owned(), cols, rows, move |event| {
        output.send(event).is_ok()
    })
}

#[tauri::command]
pub async fn terminal_write(
    window: WebviewWindow,
    state: State<'_, Terminals>,
    id: u64,
    data: String,
) -> Result<(), String> {
    if data.len() > 65536 {
        return Err("Input del terminale troppo grande.".into());
    }
    let session = state.session(id, window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut writer = session.writer.lock().map_err(|e| e.to_string())?;
        writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn terminal_resize(
    window: WebviewWindow,
    state: State<'_, Terminals>,
    id: u64,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state
        .session(id, window.label())?
        .master
        .lock()
        .map_err(|e| e.to_string())?
        .resize(size(cols, rows)?)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn terminal_close(
    window: WebviewWindow,
    state: State<'_, Terminals>,
    id: u64,
    confirmed: bool,
) -> Result<(), String> {
    state.close(id, window.label(), confirmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(unix)]
    fn interactive_sessions_are_isolated_resizable_and_terminated() {
        let terminals = Terminals::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let fixture = crate::test_support::Fixture::new("terminal");
        let id = terminals
            .start(
                fixture.0.to_string_lossy().into(),
                "main".into(),
                80,
                24,
                move |event| tx.send(event).is_ok(),
            )
            .unwrap();
        assert!(terminals.session(id, "other-window").is_err());
        let session = terminals.session(id, "main").unwrap();
        session
            .master
            .lock()
            .unwrap()
            .resize(size(100, 30).unwrap())
            .unwrap();
        assert_eq!(session.master.lock().unwrap().get_size().unwrap().cols, 100);
        session
            .writer
            .lock()
            .unwrap()
            .write_all(b"printf 'gitilla-%s\\n' 'pty-ok'; pwd\r")
            .unwrap();
        let mut output = Vec::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            if let Output::Data(bytes) =
                rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap()
            {
                output.extend(bytes);
            }
            let text = String::from_utf8_lossy(&output);
            if text.contains("gitilla-pty-ok") && text.contains(fixture.0.to_str().unwrap()) {
                break;
            }
        }
        assert!(String::from_utf8_lossy(&output).contains("gitilla-pty-ok"));
        assert!(String::from_utf8_lossy(&output).contains(fixture.0.to_str().unwrap()));
        let second = terminals
            .start(
                fixture.0.to_string_lossy().into(),
                "main".into(),
                80,
                24,
                |_| true,
            )
            .unwrap();
        assert!(terminals.close(id, "main", false).is_err());
        assert!(terminals.session(id, "main").is_ok());
        terminals.close(id, "main", true).unwrap();
        assert!(terminals.session(id, "main").is_err());
        assert!(terminals.session(second, "main").is_ok());
        terminals.close_owner("other-window");
        assert!(terminals.session(second, "main").is_ok());
        terminals.close_owner("main");
        assert!(terminals.session(second, "main").is_err());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let event = rx
                .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
                .unwrap();
            if matches!(event, Output::Exit) {
                break;
            }
        }
        assert!(size(0, 24).is_err());
        assert!(
            terminals
                .start("/nonexistent/gitilla".into(), "main".into(), 80, 24, |_| {
                    true
                })
                .is_err()
        );
    }
}
