//! Stored connection: server addresses and user in the app config folder, token and salt in the
//! system credential store (Windows Credential Manager, macOS Keychain), filed under the preferred address.

use crate::api::Session;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

const SERVICE: &str = "ZEUS MUSiC";
const FILE: &str = "connection.json";

#[derive(Serialize, Deserialize)]
struct Stored {
    /// The preferred address (the only one before addresses could be listed)
    server: String,
    #[serde(default)]
    servers: Vec<String>,
    user: String,
}

#[derive(Serialize, Deserialize)]
struct Secret {
    token: String,
    salt: String,
}

#[cfg(not(target_os = "ios"))]
fn entry(server: &str, user: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, &format!("{user}@{server}")).map_err(|e| e.to_string())
}

/// iOS: the keyring crate's default stores do not cover iOS; use the keychain's protected data store.
#[cfg(target_os = "ios")]
fn entry(server: &str, user: &str) -> Result<keyring_core::Entry, String> {
    static STORE: std::sync::Once = std::sync::Once::new();
    STORE.call_once(|| {
        if let Ok(store) = apple_native_keyring_store::protected::Store::new() {
            keyring_core::set_default_store(store);
        }
    });
    keyring_core::Entry::new(SERVICE, &format!("{user}@{server}")).map_err(|e| e.to_string())
}

/// Test runs keep the token in their own folder, never in the system credential store: the regular
/// sign-in stays untouched, and the macOS keychain would prompt each time a differently signed
/// test build reads an item.
fn test_file(dir: &Path) -> Option<std::path::PathBuf> {
    crate::test_offscreen().then(|| dir.join("test-secret.json"))
}

pub fn load(dir: &Path) -> Option<Session> {
    let stored: Stored = serde_json::from_str(&fs::read_to_string(dir.join(FILE)).ok()?).ok()?;
    let secret = match test_file(dir) {
        Some(f) => fs::read_to_string(f).ok()?,
        None => entry(&stored.server, &stored.user).ok()?.get_password().ok()?,
    };
    let secret: Secret = serde_json::from_str(&secret).ok()?;
    let servers = if stored.servers.is_empty() { vec![stored.server.clone()] } else { stored.servers };
    Some(Session { server: servers[0].clone(), servers, user: stored.user, token: secret.token, salt: secret.salt })
}

pub fn save(dir: &Path, s: &Session) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let secret = serde_json::to_string(&Secret { token: s.token.clone(), salt: s.salt.clone() }).unwrap();
    match test_file(dir) {
        Some(f) => fs::write(f, secret).map_err(|e| e.to_string())?,
        None => entry(s.primary(), &s.user)?.set_password(&secret).map_err(|_| crate::i18n::tr("error.unable-to-save-the-sign-in").to_string())?,
    }
    let stored = Stored { server: s.primary().to_string(), servers: s.info().servers, user: s.user.clone() };
    fs::write(dir.join(FILE), serde_json::to_string_pretty(&stored).unwrap()).map_err(|e| e.to_string())
}

/// New addresses for the same account: the sign-in moves when the preferred address changes.
pub fn replace(dir: &Path, old: &Session, new: &Session) -> Result<(), String> {
    save(dir, new)?;
    if test_file(dir).is_none() && old.primary() != new.primary() {
        if let Ok(e) = entry(old.primary(), &old.user) {
            let _ = e.delete_credential();
        }
    }
    Ok(())
}

/// Remove the stored connection. An error means part of it is still stored.
pub fn clear(dir: &Path, s: Option<&Session>) -> Result<(), String> {
    let mut left = false;
    match (test_file(dir), s) {
        (Some(f), _) => left |= !removed(&f),
        (None, Some(s)) => match entry(s.primary(), &s.user) {
            Ok(e) => {
                let _ = e.delete_credential();
                left |= e.get_password().is_ok();
            }
            Err(_) => left = true,
        },
        (None, None) => {}
    }
    left |= !removed(&dir.join(FILE));
    if left {
        return Err(crate::i18n::tr("error.unable-to-remove-the-sign-in").to_string());
    }
    Ok(())
}

/// Delete a file; true when it is gone afterwards.
fn removed(path: &Path) -> bool {
    match fs::remove_file(path) {
        Ok(()) => true,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// The test account for test runs, from an env file (NAVIDROME_DEV_URL, _USER, _PASSWORD).
pub fn session_from_env_file(path: &Path) -> Result<Session, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let get = |key: &str| {
        text.lines()
            .filter_map(|l| l.split_once('='))
            .find(|(k, _)| k.trim() == key)
            .map(|(_, v)| v.trim().to_string())
            .ok_or_else(|| format!("{key} missing"))
    };
    Ok(Session::from_password(&[get("NAVIDROME_DEV_URL")?], &get("NAVIDROME_DEV_USER")?, &get("NAVIDROME_DEV_PASSWORD")?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("zeus-music-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn clearing_removes_the_stored_connection() {
        let d = folder("clear");
        fs::write(d.join(FILE), "{}").unwrap();
        assert!(clear(&d, None).is_ok());
        assert!(!d.join(FILE).exists());
        // nothing stored: nothing to report
        assert!(clear(&d, None).is_ok());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_connection_that_cannot_be_removed_is_reported() {
        let d = folder("stuck");
        // a folder in the file's place: removing it as a file fails
        fs::create_dir_all(d.join(FILE).join("held")).unwrap();
        assert!(clear(&d, None).is_err());
        assert!(d.join(FILE).exists());
        let _ = fs::remove_dir_all(&d);
    }
}
