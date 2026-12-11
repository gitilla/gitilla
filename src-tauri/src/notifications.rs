//! Native desktop notifications for background events such as GitLab pipeline completions.

use std::process::{Command, Stdio};

const MAX_TITLE_CHARS: usize = 160;
const MAX_BODY_CHARS: usize = 400;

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
fn dispatch(title: &str, body: &str, _critical: bool) -> Result<(), String> {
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
fn dispatch(title: &str, body: &str, critical: bool) -> Result<(), String> {
    let urgency = if critical { "critical" } else { "normal" };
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
fn dispatch(title: &str, body: &str, _critical: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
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
fn dispatch(_title: &str, _body: &str, _critical: bool) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn send_desktop_notification(
    title: String,
    body: String,
    urgency: Option<String>,
) -> Result<(), String> {
    let title = sanitize(&title, MAX_TITLE_CHARS);
    let body = sanitize(&body, MAX_BODY_CHARS);
    if title.is_empty() && body.is_empty() {
        return Ok(());
    }
    let critical = urgency.as_deref() == Some("critical");
    tauri::async_runtime::spawn_blocking(move || dispatch(&title, &body, critical))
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
    fn escape_xml_escapes_special_characters() {
        assert_eq!(
            escape_xml("a & <b> \"c\" 'd'"),
            "a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos;"
        );
    }
}
