//! Native desktop notifications for background events such as pipeline completions.

use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{Emitter, Manager};

const MAX_TITLE_CHARS: usize = 160;
const MAX_BODY_CHARS: usize = 400;
const MAX_PAYLOAD_BYTES: usize = 16 * 1024;
const MAX_PENDING_CLICKS: usize = 16;

pub const NOTIFICATION_CLICK_EVENT: &str = "gitilla-notification-click";

#[derive(Default)]
struct ClickQueue {
    ready: bool,
    pending: Vec<String>,
}

impl ClickQueue {
    /// Returns `true` when the frontend listener is already ready and the caller
    /// should emit immediately; otherwise queues the payload for later delivery.
    fn record_click(&mut self, payload: String) -> bool {
        if self.ready {
            return true;
        }
        if self.pending.len() >= MAX_PENDING_CLICKS {
            self.pending.remove(0);
        }
        self.pending.push(payload);
        false
    }

    fn mark_ready_and_take(&mut self) -> Vec<String> {
        self.ready = true;
        std::mem::take(&mut self.pending)
    }
}

static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
static CLICK_QUEUE: OnceLock<Mutex<ClickQueue>> = OnceLock::new();

fn click_queue() -> &'static Mutex<ClickQueue> {
    CLICK_QUEUE.get_or_init(|| Mutex::new(ClickQueue::default()))
}

fn focus_main_window(app: &tauri::AppHandle) {
    let window = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next());
    if let Some(window) = window {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn handle_notification_click(payload: String) {
    if let Some(app) = APP_HANDLE.get() {
        focus_main_window(app);
        if payload.is_empty() {
            return;
        }
        let emit_now = click_queue()
            .lock()
            .map(|mut queue| queue.record_click(payload.clone()))
            .unwrap_or(true);
        if emit_now {
            let _ = app.emit(NOTIFICATION_CLICK_EVENT, payload);
        }
    }
}

pub fn init(app: &tauri::AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
    #[cfg(target_os = "macos")]
    {
        unsafe extern "C" {
            fn gitilla_notifications_init(
                callback: unsafe extern "C" fn(*const std::ffi::c_char),
            );
        }
        // SAFETY: `macos_notification_clicked` catches panics and copies the C string before returning.
        unsafe { gitilla_notifications_init(macos_notification_clicked) };
    }
}

#[cfg(target_os = "macos")]
unsafe extern "C" fn macos_notification_clicked(payload: *const std::ffi::c_char) {
    let _ = std::panic::catch_unwind(|| {
        let text = if payload.is_null() {
            String::new()
        } else {
            // SAFETY: Objective-C passes a valid NUL-terminated UTF-8 string for the duration of this call.
            unsafe { std::ffi::CStr::from_ptr(payload) }
                .to_string_lossy()
                .into_owned()
        };
        handle_notification_click(text);
    });
}

#[tauri::command]
pub fn take_pending_notification_clicks() -> Vec<String> {
    click_queue()
        .lock()
        .map(|mut queue| queue.mark_ready_and_take())
        .unwrap_or_default()
}

/// Strips ASCII control characters (except spaces) and bounds length so OS notification
/// daemons never receive malformed or oversized payloads.
fn sanitize(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut last_space = false;
    for ch in raw.chars() {
        let mapped = if ch == '\n' || ch == '\r' || ch == '\t' {
            ' '
        } else if ch.is_control() {
            continue;
        } else {
            ch
        };
        if mapped == ' ' {
            if out.is_empty() || last_space {
                continue;
            }
            last_space = true;
        } else {
            last_space = false;
        }
        if out.chars().count() >= max_chars {
            break;
        }
        out.push(mapped);
    }
    out.trim_end().to_owned()
}

fn sanitize_payload(raw: Option<String>) -> Option<String> {
    let value = raw?;
    if value.is_empty() || value.len() > MAX_PAYLOAD_BYTES || value.contains('\0') {
        return None;
    }
    Some(value)
}

#[cfg(any(target_os = "windows", test))]
fn escape_xml(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&apos;"),
            _ => escaped.push(ch),
        }
    }
    escaped
}

#[cfg(target_os = "macos")]
fn native_notification(message: Option<(&str, &str, Option<&str>)>) -> Result<bool, String> {
    use std::ffi::{CString, c_char, c_int};

    unsafe extern "C" {
        fn gitilla_notify(
            title: *const c_char,
            body: *const c_char,
            payload: *const c_char,
        ) -> c_int;
    }

    let result = if let Some((title, body, payload)) = message {
        let title = CString::new(title).map_err(|error| error.to_string())?;
        let body = CString::new(body).map_err(|error| error.to_string())?;
        let payload = match payload {
            Some(value) => Some(CString::new(value).map_err(|error| error.to_string())?),
            None => None,
        };
        let payload_ptr = payload.as_ref().map_or(std::ptr::null(), |v| v.as_ptr());
        // SAFETY: the bridge copies all strings before scheduling asynchronous work.
        unsafe { gitilla_notify(title.as_ptr(), body.as_ptr(), payload_ptr) }
    } else {
        // SAFETY: null pointers select the permission-only path.
        unsafe { gitilla_notify(std::ptr::null(), std::ptr::null(), std::ptr::null()) }
    };
    match result {
        0 => Ok(true),
        1 => Ok(false), // Legacy macOS or no app bundle
        2 => Err("notification_denied".into()),
        _ => Err("notification_failed".into()),
    }
}

#[tauri::command]
pub async fn request_notification_permission() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    tauri::async_runtime::spawn_blocking(|| native_notification(None))
        .await
        .map_err(|error| error.to_string())??;
    Ok(())
}

#[cfg(target_os = "macos")]
fn dispatch(
    title: &str,
    body: &str,
    _critical: bool,
    _action_label: Option<&str>,
    payload: Option<String>,
) -> Result<(), String> {
    if native_notification(Some((title, body, payload.as_deref())))? {
        return Ok(());
    }
    // Keep AppleScript for older systems and unbundled development builds.
    // Pass title and body via argv rather than interpolating them into AppleScript source.
    let script = r#"on run argv
  display notification (item 2 of argv) with title (item 1 of argv) sound name "default"
end run"#;
    let status = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .arg("--")
        .arg(title)
        .arg(body)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("osascript exited with status {status}"))
    }
}

#[cfg(target_os = "linux")]
fn notify_send_supports_actions() -> bool {
    static SUPPORTS_ACTIONS: OnceLock<bool> = OnceLock::new();
    *SUPPORTS_ACTIONS.get_or_init(|| {
        Command::new("notify-send")
            .arg("--help")
            .stdin(Stdio::null())
            .output()
            .map(|output| {
                let stdout = String::from_utf8_lossy(&output.stdout);
                let stderr = String::from_utf8_lossy(&output.stderr);
                stdout.contains("--action") || stderr.contains("--action")
            })
            .unwrap_or(false)
    })
}

#[cfg(target_os = "linux")]
fn dispatch(
    title: &str,
    body: &str,
    critical: bool,
    action_label: Option<&str>,
    payload: Option<String>,
) -> Result<(), String> {
    let urgency = if critical { "critical" } else { "normal" };
    if let Some(payload) = payload.filter(|_| notify_send_supports_actions()) {
        let label = action_label
            .map(|value| sanitize(value, 40))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "Open".to_owned());
        let child = Command::new("notify-send")
            .arg("--app-name=Gitilla")
            .arg(format!("--urgency={urgency}"))
            .arg(format!("--action=default={label}"))
            .arg("--")
            .arg(title)
            .arg(body)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        std::thread::spawn(move || {
            if let Ok(output) = child.wait_with_output() {
                if output.status.success()
                    && String::from_utf8_lossy(&output.stdout).trim() == "default"
                {
                    handle_notification_click(payload);
                }
            }
        });
        return Ok(());
    }
    let status = Command::new("notify-send")
        .arg("--app-name=Gitilla")
        .arg(format!("--urgency={urgency}"))
        .arg("--")
        .arg(title)
        .arg(body)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("notify-send exited with status {status}"))
    }
}

#[cfg(target_os = "windows")]
fn dispatch(
    title: &str,
    body: &str,
    _critical: bool,
    _action_label: Option<&str>,
    payload: Option<String>,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if let Some(payload) = payload {
        let script = concat!(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;",
            "[Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;",
            "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;",
            "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument;",
            "$xml.LoadXml('<toast><visual><binding template=\"ToastText02\"><text id=\"1\">' + $env:GITILLA_NOTIFY_TITLE + '</text><text id=\"2\">' + $env:GITILLA_NOTIFY_BODY + '</text></binding></visual></toast>');",
            "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml);",
            "Register-ObjectEvent -InputObject $toast -EventName Activated -SourceIdentifier 'GitillaActivated' > $null;",
            "Register-ObjectEvent -InputObject $toast -EventName Dismissed -SourceIdentifier 'GitillaDismissed' > $null;",
            "Register-ObjectEvent -InputObject $toast -EventName Failed -SourceIdentifier 'GitillaFailed' > $null;",
            "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Gitilla').Show($toast);",
            "$deadline = [DateTime]::UtcNow.AddSeconds(300);",
            "while ([DateTime]::UtcNow -lt $deadline) {",
            "  $remaining = [int][Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalSeconds);",
            "  if ($remaining -le 0) { break }",
            "  $ev = Wait-Event -Timeout $remaining;",
            "  if (-not $ev) { break }",
            "  Remove-Event -EventIdentifier $ev.EventIdentifier -ErrorAction SilentlyContinue;",
            "  if ($ev.SourceIdentifier -eq 'GitillaActivated') { [Console]::WriteLine('activated'); break }",
            "  if ($ev.SourceIdentifier -eq 'GitillaDismissed' -and $ev.SourceEventArgs.Reason -eq 'TimedOut') { continue }",
            "  break",
            "}"
        );
        let child = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("GITILLA_NOTIFY_TITLE", escape_xml(title))
            .env("GITILLA_NOTIFY_BODY", escape_xml(body))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        std::thread::spawn(move || {
            if let Ok(output) = child.wait_with_output() {
                if output.status.success()
                    && String::from_utf8_lossy(&output.stdout).trim() == "activated"
                {
                    handle_notification_click(payload);
                }
            }
        });
        return Ok(());
    }
    let script = concat!(
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;",
        "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;",
        "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument;",
        "$xml.LoadXml('<toast><visual><binding template=\"ToastText02\"><text id=\"1\">' + $env:GITILLA_NOTIFY_TITLE + '</text><text id=\"2\">' + $env:GITILLA_NOTIFY_BODY + '</text></binding></visual></toast>');",
        "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml);",
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Gitilla').Show($toast);"
    );
    let status = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("GITILLA_NOTIFY_TITLE", escape_xml(title))
        .env("GITILLA_NOTIFY_BODY", escape_xml(body))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("powershell exited with status {status}"))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn dispatch(
    _title: &str,
    _body: &str,
    _critical: bool,
    _action_label: Option<&str>,
    _payload: Option<String>,
) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn send_desktop_notification(
    title: String,
    body: String,
    urgency: Option<String>,
    action_label: Option<String>,
    payload: Option<String>,
) -> Result<(), String> {
    let title = sanitize(&title, MAX_TITLE_CHARS);
    let body = sanitize(&body, MAX_BODY_CHARS);
    if title.is_empty() && body.is_empty() {
        return Ok(());
    }
    let critical = urgency.as_deref() == Some("critical");
    let payload = sanitize_payload(payload);
    tauri::async_runtime::spawn_blocking(move || {
        dispatch(&title, &body, critical, action_label.as_deref(), payload)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_controls_collapses_whitespace_and_bounds_length() {
        assert_eq!(
            sanitize("  Pipeline #34\n\tcompletata\u{0000}!\r\n", 100),
            "Pipeline #34 completata!"
        );
        assert_eq!(sanitize("abcdef", 4), "abcd");
        assert_eq!(sanitize("\u{0007}\n  ", 10), "");
    }

    #[test]
    fn sanitize_payload_rejects_empty_nul_and_oversized_values() {
        assert_eq!(sanitize_payload(None), None);
        assert_eq!(sanitize_payload(Some(String::new())), None);
        assert_eq!(sanitize_payload(Some("abc\0def".into())), None);
        assert_eq!(sanitize_payload(Some("a".repeat(MAX_PAYLOAD_BYTES + 1))), None);
        assert_eq!(
            sanitize_payload(Some(r#"{"kind":"pipeline","pipelineId":42}"#.into())),
            Some(r#"{"kind":"pipeline","pipelineId":42}"#.into())
        );
    }

    #[test]
    fn click_queue_buffers_until_frontend_is_ready_and_bounds_size() {
        let mut queue = ClickQueue::default();
        for index in 0..(MAX_PENDING_CLICKS + 3) {
            assert!(!queue.record_click(format!("click-{index}")));
        }
        let drained = queue.mark_ready_and_take();
        assert_eq!(drained.len(), MAX_PENDING_CLICKS);
        assert_eq!(drained.first().map(String::as_str), Some("click-3"));
        assert_eq!(
            drained.last().map(String::as_str),
            Some(format!("click-{}", MAX_PENDING_CLICKS + 2).as_str())
        );
        assert!(queue.mark_ready_and_take().is_empty());
        assert!(queue.record_click("live-click".into()));
    }

    #[test]
    fn escape_xml_escapes_special_characters() {
        assert_eq!(
            escape_xml("a & <b> \"c\" 'd'"),
            "a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos;"
        );
    }
}
