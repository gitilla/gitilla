//! The OpenRouter and TrustedRouter API keys, kept in the system keychain (Credential Manager
//! on Windows, Keychain on macOS, Secret Service on Linux) so they never reach localStorage, a
//! config file or a log. `OPENROUTER_API_KEY` and `TRUSTEDROUTER_API_KEY` override the keychain
//! for CI and for people who prefer not to store a key at all.

const SERVICE: &str = "gitilla";

/// Where one provider's key lives. Each provider has its own keychain account and environment
/// variable, so a key is only ever sent to the provider it belongs to.
#[derive(Clone, Copy)]
pub struct KeySlot {
    /// The provider's name in messages.
    pub name: &'static str,
    /// The keychain account, which is also the provider id used by the settings.
    account: &'static str,
    /// The environment variable that overrides the keychain.
    pub env_var: &'static str,
}

pub const OPENROUTER: KeySlot = KeySlot {
    name: "OpenRouter",
    account: "openrouter",
    env_var: "OPENROUTER_API_KEY",
};
pub const TRUSTEDROUTER: KeySlot = KeySlot {
    name: "TrustedRouter",
    account: "trustedrouter",
    env_var: "TRUSTEDROUTER_API_KEY",
};

/// The slot of a provider id sent by the settings.
pub fn key_slot(provider: &str) -> Result<KeySlot, String> {
    [OPENROUTER, TRUSTEDROUTER]
        .into_iter()
        .find(|slot| slot.account == provider)
        .ok_or_else(|| app_error!("commitMessage.error.unsupportedProvider", provider = provider))
}

/// Tests that set or clear a key variable take this lock, so they cannot see each
/// other's value while running in parallel.
#[cfg(test)]
pub(crate) static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The keychain slot to use. Tests pass their own service and account so a test run can never
/// read or delete the key a developer stored for real use.
fn entry_for(service: &str, account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service, account)
        .map_err(|error| app_error!("commitMessage.error.keychainUnavailable", error = error))
}

/// The key from the environment first, then the keychain. `None` when neither has one.
pub fn api_key(slot: KeySlot) -> Result<Option<String>, String> {
    api_key_in(SERVICE, slot)
}

fn api_key_in(service: &str, slot: KeySlot) -> Result<Option<String>, String> {
    if let Some(key) = env_key(std::env::var_os(slot.env_var).as_deref()) {
        return Ok(Some(key));
    }
    match entry_for(service, slot.account)?.get_password() {
        // A stored value with a stray newline would make an invalid HTTP header, so trim it.
        Ok(key) if !key.trim().is_empty() => Ok(Some(key.trim().to_owned())),
        Ok(_) => Ok(None),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(app_error!("commitMessage.error.keychainRead", error = error)),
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
pub fn api_key_configured(slot: KeySlot) -> Result<bool, String> {
    Ok(api_key(slot)?.is_some())
}

/// Whether the key comes from the environment, so the settings can explain why the
/// keychain buttons have no effect.
pub fn api_key_from_environment(slot: KeySlot) -> bool {
    env_key(std::env::var_os(slot.env_var).as_deref()).is_some()
}

pub fn set_api_key(slot: KeySlot, key: &str) -> Result<(), String> {
    set_api_key_in(SERVICE, slot, key)
}

fn set_api_key_in(service: &str, slot: KeySlot, key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Err(app_error!("commitMessage.error.keyEmpty", provider = slot.name));
    }
    if !valid_key(key) {
        return Err(app_error!("commitMessage.error.keyInvalid", provider = slot.name));
    }
    entry_for(service, slot.account)?
        .set_password(key)
        .map_err(|error| app_error!("commitMessage.error.keychainWrite", error = error))
}

pub fn clear_api_key(slot: KeySlot) -> Result<(), String> {
    clear_api_key_in(SERVICE, slot)
}

fn clear_api_key_in(service: &str, slot: KeySlot) -> Result<(), String> {
    match entry_for(service, slot.account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(app_error!("commitMessage.error.keychainDelete", error = error)),
    }
}

/// OpenRouter keys start with `sk-or-v1-`, TrustedRouter keys with `sk-tr-v1-`. Only printable
/// ASCII without spaces is accepted, so a pasted newline or a shell snippet cannot end up in an
/// HTTP header.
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
    const TEST_SLOT: KeySlot = KeySlot {
        account: "openrouter-test",
        ..OPENROUTER
    };

    #[test]
    fn accepts_router_keys_and_rejects_header_breaking_values() {
        assert!(valid_key("sk-or-v1-0123456789abcdef"));
        assert!(valid_key("sk-tr-v1-0123456789abcdef"));
        assert!(!valid_key("short"));
        assert!(!valid_key("sk-or-v1-0123 4567"));
        assert!(!valid_key("sk-or-v1-0123\n4567"));
        assert!(!valid_key("sk-or-v1-0123\"4567"));
        assert!(!valid_key(&"a".repeat(513)));
    }

    /// One provider's key must never be read for, or sent to, another provider.
    #[test]
    fn each_provider_has_its_own_slot() {
        assert_eq!(key_slot("openrouter").unwrap().env_var, "OPENROUTER_API_KEY");
        assert_eq!(key_slot("trustedrouter").unwrap().env_var, "TRUSTEDROUTER_API_KEY");
        assert_ne!(OPENROUTER.account, TRUSTEDROUTER.account);
        // Codex and Antigravity sign in through their own CLI, so they have no key here.
        assert!(key_slot("codex").is_err());
        assert!(key_slot("").is_err());

        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: the lock keeps other tests from reading the variables concurrently.
        unsafe { std::env::remove_var(OPENROUTER.env_var) };
        unsafe { std::env::set_var(TRUSTEDROUTER.env_var, "sk-tr-v1-fromenv") };
        assert_eq!(
            api_key(TRUSTEDROUTER).unwrap().as_deref(),
            Some("sk-tr-v1-fromenv")
        );
        assert!(api_key_from_environment(TRUSTEDROUTER));
        assert!(!api_key_from_environment(OPENROUTER));
        unsafe { std::env::remove_var(TRUSTEDROUTER.env_var) };
    }

    #[test]
    fn environment_key_wins_over_the_keychain() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // The environment is read first, so a set variable never touches the keychain.
        // SAFETY: the lock keeps other tests from reading the variable concurrently.
        unsafe { std::env::set_var(OPENROUTER.env_var, "sk-or-v1-fromenv") };
        assert_eq!(
            api_key(OPENROUTER).unwrap().as_deref(),
            Some("sk-or-v1-fromenv")
        );
        assert!(api_key_configured(OPENROUTER).unwrap());
        assert!(api_key_from_environment(OPENROUTER));
        unsafe { std::env::remove_var(OPENROUTER.env_var) };
        assert!(!api_key_from_environment(OPENROUTER));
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
        unsafe { std::env::remove_var(OPENROUTER.env_var) };
        let _ = clear_api_key_in(TEST_SERVICE, TEST_SLOT);
        assert_eq!(api_key_in(TEST_SERVICE, TEST_SLOT).unwrap(), None);
        set_api_key_in(TEST_SERVICE, TEST_SLOT, "sk-or-v1-roundtrip0123456789").unwrap();
        assert_eq!(
            api_key_in(TEST_SERVICE, TEST_SLOT)
                .unwrap()
                .as_deref(),
            Some("sk-or-v1-roundtrip0123456789")
        );
        clear_api_key_in(TEST_SERVICE, TEST_SLOT).unwrap();
        assert_eq!(api_key_in(TEST_SERVICE, TEST_SLOT).unwrap(), None);
    }

    /// A stored value with a trailing newline must not reach an HTTP header.
    #[test]
    fn stored_key_is_trimmed() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: the lock keeps other tests from reading the variable concurrently.
        unsafe { std::env::remove_var(OPENROUTER.env_var) };
        let _ = clear_api_key_in(TEST_SERVICE, TEST_SLOT);
        entry_for(TEST_SERVICE, TEST_SLOT.account)
            .unwrap()
            .set_password("sk-or-v1-padded0123456789\n")
            .unwrap();
        assert_eq!(
            api_key_in(TEST_SERVICE, TEST_SLOT)
                .unwrap()
                .as_deref(),
            Some("sk-or-v1-padded0123456789")
        );
        clear_api_key_in(TEST_SERVICE, TEST_SLOT).unwrap();
    }
}
