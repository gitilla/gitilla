//! Messages for the UI travel as an i18n key plus parameters, so the frontend can show them in
//! the user's language (see `localizeMessage` in `src/i18n.tsx`). The JSON payload sits between
//! two control characters that JSON always escapes, so a coded message can still be found when
//! it is wrapped inside another one or inside plain text such as Git output.

const START: char = '\u{1}';
const END: char = '\u{2}';

/// Encodes `key` with its parameters. Prefer the `app_error!` macro, which takes a literal key.
pub fn encode(key: &str, params: &[(&str, String)]) -> String {
    let params: serde_json::Map<String, serde_json::Value> = params
        .iter()
        .map(|(name, value)| ((*name).to_owned(), serde_json::Value::String(value.clone())))
        .collect();
    format!(
        "{START}{}{END}",
        serde_json::json!({ "key": key, "params": params })
    )
}

/// The `name` parameter of `message` when it is coded with `key`.
pub fn param(message: &str, key: &str, name: &str) -> Option<String> {
    let payload: serde_json::Value =
        serde_json::from_str(message.strip_prefix(START)?.strip_suffix(END)?).ok()?;
    if payload["key"] != key {
        return None;
    }
    payload["params"][name].as_str().map(str::to_owned)
}

/// Builds a coded message: `app_error!("commit.error.nothingStaged")` or
/// `app_error!("commit.error.runFailed", error = error)`.
macro_rules! app_error {
    ($key:literal) => {
        $crate::app_error::encode($key, &[])
    };
    ($key:literal, $($name:ident = $value:expr),+ $(,)?) => {
        $crate::app_error::encode($key, &[$((stringify!($name), ($value).to_string())),+])
    };
}

#[cfg(test)]
mod tests {
    #[test]
    fn nested_messages_stay_delimited() {
        let inner = app_error!("diff.error.readWithDetail", error = "fatal: \"x\"");
        let outer = app_error!("diff.error.loadFailed", error = inner);
        assert_eq!(outer.matches('\u{1}').count(), 1);
        assert_eq!(outer.matches('\u{2}').count(), 1);
        let payload: serde_json::Value =
            serde_json::from_str(outer.trim_matches(['\u{1}', '\u{2}'])).unwrap();
        assert_eq!(payload["key"], "diff.error.loadFailed");
        assert_eq!(payload["params"]["error"], inner.as_str());
    }
}
