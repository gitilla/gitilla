use serde::{Deserialize, Serialize};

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
}
