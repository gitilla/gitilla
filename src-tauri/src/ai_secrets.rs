//! The OpenRouter API key, kept in the system keychain (Credential Manager on Windows,
//! Keychain on macOS, Secret Service on Linux) so it never reaches localStorage, a config
//! file or a log. `OPENROUTER_API_KEY` overrides the keychain for CI and for people who
//! prefer not to store it at all.

const SERVICE: &str = "gitilla";
const ACCOUNT: &str = "openrouter";
const ENV_VAR: &str = "OPENROUTER_API_KEY";

/// Tests that set or clear `OPENROUTER_API_KEY` take this lock, so they cannot see each
/// other's value while running in parallel.
#[cfg(test)]
pub(crate) static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The keychain slot to use. Tests pass their own service and account so a test run can never
/// read or delete the key a developer stored for real use.
fn entry_for(service: &str, account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service, account)
        .map_err(|error| format!("Portachiavi di sistema non disponibile: {error}"))
}

/// The key from the environment first, then the keychain. `None` when neither has one.
pub fn openrouter_key() -> Result<Option<String>, String> {
    openrouter_key_in(SERVICE, ACCOUNT)
}

fn openrouter_key_in(service: &str, account: &str) -> Result<Option<String>, String> {
    if let Some(key) = env_key(std::env::var_os(ENV_VAR).as_deref()) {
        return Ok(Some(key));
    }
    match entry_for(service, account)?.get_password() {
        // A stored value with a stray newline would make an invalid HTTP header, so trim it.
        Ok(key) if !key.trim().is_empty() => Ok(Some(key.trim().to_owned())),
        Ok(_) => Ok(None),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!("Impossibile leggere la chiave dal portachiavi: {error}")),
    }
}

/// A blank or whitespace-only variable counts as unset, so an empty export cannot shadow
/// a key that is already in the keychain.
fn env_key(value: Option<&std::ffi::OsStr>) -> Option<String> {
    let key = value?.to_string_lossy().trim().to_owned();
    (!key.is_empty()).then_some(key)
}

/// Whether a key is available, without ever handing it to the frontend. A keychain that cannot
/// be read is reported as an error rather than as "no key", so the settings can show the cause.
pub fn openrouter_key_configured() -> Result<bool, String> {
    Ok(openrouter_key()?.is_some())
}

/// Whether the key comes from the environment, so the settings can explain why the
/// keychain buttons have no effect.
pub fn openrouter_key_from_environment() -> bool {
    env_key(std::env::var_os(ENV_VAR).as_deref()).is_some()
}

pub fn set_openrouter_key(key: &str) -> Result<(), String> {
    set_openrouter_key_in(SERVICE, ACCOUNT, key)
}

fn set_openrouter_key_in(service: &str, account: &str, key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("Inserisci una chiave API OpenRouter.".into());
    }
    if !valid_key(key) {
        return Err("La chiave API OpenRouter non è valida.".into());
    }
    entry_for(service, account)?
        .set_password(key)
        .map_err(|error| format!("Impossibile salvare la chiave nel portachiavi: {error}"))
}

pub fn clear_openrouter_key() -> Result<(), String> {
    clear_openrouter_key_in(SERVICE, ACCOUNT)
}

fn clear_openrouter_key_in(service: &str, account: &str) -> Result<(), String> {
    match entry_for(service, account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!(
            "Impossibile rimuovere la chiave dal portachiavi: {error}"
        )),
    }
}

/// OpenRouter keys are `sk-or-v1-` followed by hex. Only printable ASCII without spaces is
/// accepted, so a pasted newline or a shell snippet cannot end up in an HTTP header.
fn valid_key(key: &str) -> bool {
    (8..=512).contains(&key.len())
        && key
            .bytes()
            .all(|c| c.is_ascii_graphic() && c != b'"' && c != b'\\')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A slot that no real user has a key in, so the tests never touch the production entry.
    const TEST_SERVICE: &str = "gitilla-test";
    const TEST_ACCOUNT: &str = "openrouter-test";

    #[test]
    fn accepts_openrouter_keys_and_rejects_header_breaking_values() {
        assert!(valid_key("sk-or-v1-0123456789abcdef"));
        assert!(!valid_key("short"));
        assert!(!valid_key("sk-or-v1-0123 4567"));
        assert!(!valid_key("sk-or-v1-0123\n4567"));
        assert!(!valid_key("sk-or-v1-0123\"4567"));
        assert!(!valid_key(&"a".repeat(513)));
    }

    #[test]
    fn environment_key_wins_over_the_keychain() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // The environment is read first, so a set variable never touches the keychain.
        // SAFETY: the lock keeps other tests from reading the variable concurrently.
        unsafe { std::env::set_var(ENV_VAR, "sk-or-v1-fromenv") };
        assert_eq!(
            openrouter_key().unwrap().as_deref(),
            Some("sk-or-v1-fromenv")
        );
        assert!(openrouter_key_configured().unwrap());
        assert!(openrouter_key_from_environment());
        unsafe { std::env::remove_var(ENV_VAR) };
        assert!(!openrouter_key_from_environment());
    }

    #[test]
    fn blank_environment_key_is_ignored() {
        // Pure function, so no environment mutation races with the other tests.
        assert_eq!(env_key(None), None);
        assert_eq!(env_key(Some(std::ffi::OsStr::new(""))), None);
        assert_eq!(env_key(Some(std::ffi::OsStr::new("   "))), None);
        assert_eq!(
            env_key(Some(std::ffi::OsStr::new("  sk-or-v1-x  "))).as_deref(),
            Some("sk-or-v1-x")
        );
    }

    /// Exercises the real OS keychain, which is what makes the feature work at all: keyring 3
    /// silently falls back to an in-memory mock when no store feature is enabled. It uses a
    /// dedicated slot so a test run can never delete the key a developer stored for real use.
    #[test]
    fn keychain_round_trip() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: the lock keeps other tests from reading the variable concurrently.
        unsafe { std::env::remove_var(ENV_VAR) };
        let _ = clear_openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT);
        assert_eq!(openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT).unwrap(), None);
        set_openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT, "sk-or-v1-roundtrip0123456789").unwrap();
        assert_eq!(
            openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT)
                .unwrap()
                .as_deref(),
            Some("sk-or-v1-roundtrip0123456789")
        );
        clear_openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT).unwrap();
        assert_eq!(openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT).unwrap(), None);
    }

    /// A stored value with a trailing newline must not reach an HTTP header.
    #[test]
    fn stored_key_is_trimmed() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: the lock keeps other tests from reading the variable concurrently.
        unsafe { std::env::remove_var(ENV_VAR) };
        let _ = clear_openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT);
        entry_for(TEST_SERVICE, TEST_ACCOUNT)
            .unwrap()
            .set_password("sk-or-v1-padded0123456789\n")
            .unwrap();
        assert_eq!(
            openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT)
                .unwrap()
                .as_deref(),
            Some("sk-or-v1-padded0123456789")
        );
        clear_openrouter_key_in(TEST_SERVICE, TEST_ACCOUNT).unwrap();
    }
}
