use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    io::Read,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::{Mutex, OnceLock},
    time::Duration,
};
use url::{Host, Url};

const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_IMAGE_REDIRECTS: usize = 5;
const MAX_CACHED_IMAGES: usize = 48;
const MAX_IMAGE_CACHE_BYTES: usize = 24 * 1024 * 1024;

#[derive(Default)]
struct ImageCache {
    entries: HashMap<String, String>,
    order: VecDeque<String>,
    total_bytes: usize,
}

impl ImageCache {
    fn get(&mut self, key: &str) -> Option<String> {
        let value = self.entries.get(key)?.clone();
        if let Some(pos) = self.order.iter().position(|item| item == key) {
            self.order.remove(pos);
            self.order.push_back(key.to_owned());
        }
        Some(value)
    }

    fn insert(&mut self, key: String, value: String) {
        if value.len() > MAX_IMAGE_CACHE_BYTES {
            return;
        }
        if let Some(previous) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(previous.len());
            if let Some(pos) = self.order.iter().position(|item| item == &key) {
                self.order.remove(pos);
            }
        }
        while self.entries.len() >= MAX_CACHED_IMAGES
            || self.total_bytes.saturating_add(value.len()) > MAX_IMAGE_CACHE_BYTES
        {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(removed) = self.entries.remove(&oldest) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
        self.total_bytes = self.total_bytes.saturating_add(value.len());
        self.order.push_back(key.clone());
        self.entries.insert(key, value);
    }
}

/// Shared HTTP client and bounded in-memory cache for remote images embedded in issue Markdown.
#[derive(Default)]
pub struct IssueImages {
    http: OnceLock<ureq::Agent>,
    cache: Mutex<ImageCache>,
}

impl IssueImages {
    fn agent(&self) -> &ureq::Agent {
        self.http.get_or_init(|| {
            ureq::Agent::config_builder()
                .timeout_global(Some(Duration::from_secs(15)))
                .max_redirects(0)
                .http_status_as_error(false)
                .tls_config(
                    ureq::tls::TlsConfig::builder()
                        .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                        .build(),
                )
                .build()
                .into()
        })
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueImageData {
    pub data_url: String,
    pub mime: String,
}

fn default_page() -> u32 {
    1
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueQuery {
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub assignee: String,
    #[serde(default = "default_page")]
    pub page: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueUser {
    pub username: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueLabel {
    pub name: String,
    pub color: Option<String>,
    pub description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueSummary {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub state_reason: Option<String>,
    pub author: Option<IssueUser>,
    pub assignees: Vec<IssueUser>,
    pub labels: Vec<IssueLabel>,
    pub milestone: Option<String>,
    pub comments_count: u64,
    pub created_at: String,
    pub updated_at: Option<String>,
    pub web_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueComment {
    pub id: u64,
    pub author: Option<IssueUser>,
    pub author_association: Option<String>,
    pub body: String,
    pub created_at: String,
    pub updated_at: Option<String>,
    pub web_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    pub issue: IssueSummary,
    pub body: String,
    pub comments: Vec<IssueComment>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuePage {
    pub items: Vec<IssueSummary>,
    pub next_page: Option<u32>,
}

/// Normalizes a hex color (with or without `#`, 3 or 6 hex digits) into `#rrggbb`.
pub fn normalize_hex_color(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim().trim_start_matches('#');
    if !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match trimmed.len() {
        6 => Some(format!("#{}", trimmed.to_ascii_lowercase())),
        3 => {
            let mut out = String::with_capacity(7);
            out.push('#');
            for ch in trimmed.chars() {
                let lower = ch.to_ascii_lowercase();
                out.push(lower);
                out.push(lower);
            }
            Some(out)
        }
        _ => None,
    }
}

pub fn normalize_state(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "open" | "opened" => "open".into(),
        "closed" => "closed".into(),
        other => other.into(),
    }
}

pub fn normalize_query_state(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "closed" => "closed",
        "all" => "all",
        _ => "open",
    }
}

pub fn non_empty(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
}

fn same_origin(url: &Url, allowed_instance: Option<&Url>) -> bool {
    let Some(instance) = allowed_instance else {
        return false;
    };
    if url.scheme() != instance.scheme()
        || url.port_or_known_default() != instance.port_or_known_default()
    {
        return false;
    }
    match (url.host_str(), instance.host_str()) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        _ => false,
    }
}

fn is_non_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (a == 100 && (64..=127).contains(&b)) // CGNAT 100.64.0.0/10
        || a == 0
}

fn is_non_public_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_non_public_v4(v4);
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (seg0 & 0xfe00) == 0xfc00 // Unique local fc00::/7
        || (seg0 & 0xffc0) == 0xfe80 // Link-local fe80::/10
}

fn is_non_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_non_public_v4(v4),
        IpAddr::V6(v6) => is_non_public_v6(v6),
    }
}

fn validate_image_url(url: &Url, allowed_instance: Option<&Url>) -> Result<(), String> {
    if !url.username().is_empty() || url.password().is_some() {
        return Err("invalid_url".into());
    }
    let is_instance = same_origin(url, allowed_instance);
    match url.scheme() {
        "https" => {}
        "http" if is_instance => {}
        _ => return Err("unsupported_scheme".into()),
    }
    if is_instance {
        return Ok(());
    }
    match url.host() {
        Some(Host::Domain(domain)) => {
            let lower = domain.trim_end_matches('.').to_ascii_lowercase();
            if lower.is_empty()
                || lower == "localhost"
                || lower.ends_with(".localhost")
                || lower.ends_with(".local")
                || lower.ends_with(".internal")
            {
                return Err("disallowed_host".into());
            }
            if let Ok(ip) = lower.parse::<IpAddr>() {
                if is_non_public_ip(ip) {
                    return Err("disallowed_host".into());
                }
            }
            Ok(())
        }
        Some(Host::Ipv4(v4)) => {
            if is_non_public_v4(v4) {
                Err("disallowed_host".into())
            } else {
                Ok(())
            }
        }
        Some(Host::Ipv6(v6)) => {
            if is_non_public_v6(v6) {
                Err("disallowed_host".into())
            } else {
                Ok(())
            }
        }
        None => Err("invalid_url".into()),
    }
}

fn detect_image_mime(content_type: Option<&str>, bytes: &[u8]) -> Option<&'static str> {
    let header_mime = content_type
        .and_then(|value| value.split(';').next())
        .map(|value| value.trim().to_ascii_lowercase());

    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && matches!(&bytes[8..12], b"avif" | b"avis" | b"mif1")
    {
        return Some("image/avif");
    }
    if bytes.starts_with(b"BM")
        && matches!(
            header_mime.as_deref(),
            Some("image/bmp" | "image/x-ms-bmp" | "application/octet-stream") | None
        )
    {
        return Some("image/bmp");
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00])
        && matches!(
            header_mime.as_deref(),
            Some("image/x-icon" | "image/vnd.microsoft.icon")
        )
    {
        return Some("image/x-icon");
    }
    if header_mime.as_deref() == Some("image/svg+xml") {
        if let Ok(text) = std::str::from_utf8(bytes) {
            let lower = text.to_ascii_lowercase();
            if lower.contains("<svg")
                && !lower.contains("<script")
                && !lower.contains("<foreignobject")
                && !lower.contains("javascript:")
            {
                return Some("image/svg+xml");
            }
        }
    }
    None
}

fn read_image_limited(mut reader: impl Read, max_bytes: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut buf = [0u8; 16384];
    loop {
        let count = reader.read(&mut buf).map_err(|_| "network".to_owned())?;
        if count == 0 {
            break;
        }
        if out.len().saturating_add(count) > max_bytes {
            return Err("image_too_large".into());
        }
        out.extend_from_slice(&buf[..count]);
    }
    if out.is_empty() {
        return Err("empty_image".into());
    }
    Ok(out)
}

fn fetch_image_bytes(
    agent: &ureq::Agent,
    initial_url: Url,
    allowed_instance: Option<&Url>,
    auth_header: Option<(&str, &str)>,
) -> Result<(Vec<u8>, &'static str), String> {
    let mut current = initial_url;
    for _ in 0..=MAX_IMAGE_REDIRECTS {
        validate_image_url(&current, allowed_instance)?;
        let send_auth = same_origin(&current, allowed_instance)
            .then_some(auth_header)
            .flatten();

        let call_once = |auth: Option<(&str, &str)>| {
            let mut req = agent
                .get(current.as_str())
                .header(
                    "Accept",
                    "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml;q=0.8,*/*;q=0.1",
                )
                .header("User-Agent", "Gitilla");
            if let Some((name, value)) = auth {
                req = req.header(name, value);
            }
            req.call().map_err(|_| "network".to_owned())
        };

        let mut response = call_once(send_auth)?;
        let mut status = response.status().as_u16();
        // If an instance token is expired or unnecessary for a public asset, retry once unauthenticated.
        if send_auth.is_some() && matches!(status, 401 | 403) {
            response = call_once(None)?;
            status = response.status().as_u16();
        }

        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            let location = response
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "invalid_redirect".to_owned())?;
            current = current
                .join(location)
                .map_err(|_| "invalid_redirect".to_owned())?;
            continue;
        }

        if status != 200 {
            return Err(format!("http_{status}"));
        }

        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let bytes = read_image_limited(response.body_mut().as_reader(), MAX_IMAGE_BYTES)?;
        let mime = detect_image_mime(content_type.as_deref(), &bytes)
            .ok_or_else(|| "unsupported_media_type".to_owned())?;
        return Ok((bytes, mime));
    }
    Err("too_many_redirects".into())
}

#[tauri::command]
pub async fn fetch_issue_image(
    app: tauri::AppHandle,
    url: String,
    provider: Option<String>,
    instance: Option<String>,
) -> Result<IssueImageData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let parsed = Url::parse(url.trim()).map_err(|_| "invalid_url".to_owned())?;
        let provider_key = provider
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .to_ascii_lowercase();
        let instance_key = instance.as_deref().map(str::trim).unwrap_or("");
        let cache_key = format!("{provider_key}|{instance_key}|{}", parsed.as_str());

        let images = app.state::<IssueImages>();
        if let Ok(mut cache) = images.cache.lock() {
            if let Some(cached) = cache.get(&cache_key) {
                let mime = cached
                    .strip_prefix("data:")
                    .and_then(|rest| rest.split(';').next())
                    .unwrap_or("image/png")
                    .to_owned();
                return Ok(IssueImageData {
                    data_url: cached,
                    mime,
                });
            }
        }

        // Only look up forge credentials when an instance was provided; validate origin before use.
        let (allowed_instance, auth_header) = if !instance_key.is_empty() {
            match provider_key.as_str() {
                "github" => app.state::<crate::github::GitHub>().image_auth(instance_key),
                "gitlab" => app.state::<crate::gitlab::GitLab>().image_auth(instance_key),
                "forgejo" => app
                    .state::<crate::forgejo::Forgejo>()
                    .image_auth(instance_key),
                _ => (None, None),
            }
        } else {
            (None, None)
        };

        let auth_ref = auth_header.as_ref().map(|(k, v)| (*k, v.as_str()));
        let (bytes, mime) =
            fetch_image_bytes(images.agent(), parsed, allowed_instance.as_ref(), auth_ref)?;
        let data_url = format!("data:{mime};base64,{}", BASE64_STANDARD.encode(&bytes));

        if let Ok(mut cache) = images.cache.lock() {
            cache.insert(cache_key, data_url.clone());
        }

        Ok(IssueImageData {
            data_url,
            mime: mime.to_owned(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_label_hex_colors() {
        assert_eq!(normalize_hex_color(Some("d73a4a")), Some("#d73a4a".into()));
        assert_eq!(normalize_hex_color(Some("#0A84FF")), Some("#0a84ff".into()));
        assert_eq!(normalize_hex_color(Some("f0a")), Some("#ff00aa".into()));
        assert_eq!(normalize_hex_color(Some("not-hex")), None);
        assert_eq!(normalize_hex_color(None), None);
    }

    #[test]
    fn normalizes_issue_states() {
        assert_eq!(normalize_state("opened"), "open");
        assert_eq!(normalize_state("OPEN"), "open");
        assert_eq!(normalize_state("closed"), "closed");
        assert_eq!(normalize_query_state(""), "open");
        assert_eq!(normalize_query_state("closed"), "closed");
        assert_eq!(normalize_query_state("all"), "all");
    }

    #[test]
    fn validates_image_urls_and_blocks_ssrf() {
        let local_forgejo = Url::parse("http://127.0.0.1:3000/").unwrap();
        let github = Url::parse("https://github.com/").unwrap();

        assert!(validate_image_url(
            &Url::parse("https://github.com/user-attachments/assets/abc").unwrap(),
            Some(&github),
        )
        .is_ok());
        assert!(validate_image_url(
            &Url::parse("http://127.0.0.1:3000/attachments/123").unwrap(),
            Some(&local_forgejo),
        )
        .is_ok());
        assert!(validate_image_url(
            &Url::parse("http://example.com/a.png").unwrap(),
            Some(&github),
        )
        .is_err());
        assert!(validate_image_url(
            &Url::parse("https://127.0.0.1/secret.png").unwrap(),
            Some(&github),
        )
        .is_err());
        assert!(validate_image_url(
            &Url::parse("https://169.254.169.254/latest/meta-data").unwrap(),
            Some(&github),
        )
        .is_err());
        assert!(validate_image_url(
            &Url::parse("https://localhost/a.png").unwrap(),
            Some(&github),
        )
        .is_err());
        assert!(validate_image_url(
            &Url::parse("https://user:pass@example.com/a.png").unwrap(),
            Some(&github),
        )
        .is_err());
    }

    #[test]
    fn detects_raster_magic_bytes_and_rejects_unsafe_svg_or_html() {
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0];
        assert_eq!(
            detect_image_mime(Some("application/octet-stream"), &png),
            Some("image/png")
        );
        assert_eq!(
            detect_image_mime(Some("text/html"), b"<html>login</html>"),
            None
        );
        assert_eq!(
            detect_image_mime(
                Some("image/svg+xml; charset=utf-8"),
                b"<svg xmlns='http://www.w3.org/2000/svg'><rect width='10' height='10'/></svg>"
            ),
            Some("image/svg+xml")
        );
        assert_eq!(
            detect_image_mime(
                Some("image/svg+xml"),
                b"<svg><script>alert(1)</script></svg>"
            ),
            None
        );
    }

    #[test]
    fn follows_same_origin_redirect_with_auth_and_blocks_cross_origin_http() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        use std::thread;

        let png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let png_clone = png.clone();

        let server = thread::spawn(move || {
            for idx in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut headers = Vec::new();
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap() > 0 {
                    if line == "\r\n" || line == "\n" {
                        break;
                    }
                    headers.push(line.trim().to_owned());
                    line.clear();
                }
                assert!(headers
                    .iter()
                    .any(|h| h.eq_ignore_ascii_case("authorization: token secret-tok")));
                if idx == 0 {
                    // Same-origin redirect -> should follow and return PNG.
                    let resp = "HTTP/1.1 302 Found\r\nLocation: /final.png\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    stream.write_all(resp.as_bytes()).unwrap();
                } else if idx == 1 {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        png_clone.len()
                    );
                    stream.write_all(resp.as_bytes()).unwrap();
                    stream.write_all(&png_clone).unwrap();
                } else {
                    // Cross-origin plain HTTP redirect -> must be blocked before connecting.
                    let resp = "HTTP/1.1 302 Found\r\nLocation: http://example.com/evil.png\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    stream.write_all(resp.as_bytes()).unwrap();
                }
            }
        });

        let agent: ureq::Agent = ureq::Agent::config_builder()
            .max_redirects(0)
            .http_status_as_error(false)
            .build()
            .into();
        let instance = Url::parse(&format!("http://{addr}/")).unwrap();

        let (bytes, mime) = fetch_image_bytes(
            &agent,
            Url::parse(&format!("http://{addr}/attachments/1")).unwrap(),
            Some(&instance),
            Some(("Authorization", "token secret-tok")),
        )
        .unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(bytes, png);

        let err = fetch_image_bytes(
            &agent,
            Url::parse(&format!("http://{addr}/attachments/2")).unwrap(),
            Some(&instance),
            Some(("Authorization", "token secret-tok")),
        )
        .unwrap_err();
        assert_eq!(err, "unsupported_scheme");

        server.join().unwrap();
    }
}
