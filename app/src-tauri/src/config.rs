//! Stored connection: server and user in the app config folder, token and salt in the
//! system credential store (Windows Credential Manager, macOS Keychain).

use crate::api::Session;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

const SERVICE: &str = "ZEUS MUSiC";
const FILE: &str = "connection.json";

#[derive(Serialize, Deserialize)]
struct Stored {
    server: String,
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

/// Test runs on macOS keep the token in their own folder: the keychain prompts for permission
/// each time a differently signed test build reads an item.
fn test_file(dir: &Path) -> Option<std::path::PathBuf> {
    (cfg!(target_os = "macos") && crate::test_offscreen()).then(|| dir.join("test-secret.json"))
}

pub fn load(dir: &Path) -> Option<Session> {
    let stored: Stored = serde_json::from_str(&fs::read_to_string(dir.join(FILE)).ok()?).ok()?;
    let secret = match test_file(dir) {
        Some(f) => fs::read_to_string(f).ok()?,
        None => entry(&stored.server, &stored.user).ok()?.get_password().ok()?,
    };
    let secret: Secret = serde_json::from_str(&secret).ok()?;
    Some(Session { server: stored.server, user: stored.user, token: secret.token, salt: secret.salt })
}

pub fn save(dir: &Path, s: &Session) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let secret = serde_json::to_string(&Secret { token: s.token.clone(), salt: s.salt.clone() }).unwrap();
    match test_file(dir) {
        Some(f) => fs::write(f, secret).map_err(|e| e.to_string())?,
        None => entry(&s.server, &s.user)?.set_password(&secret).map_err(|_| crate::i18n::tr("无法将登录凭据保存到系统。", "Unable to save the sign-in credentials to the system.").to_string())?,
    }
    let stored = serde_json::to_string_pretty(&Stored { server: s.server.clone(), user: s.user.clone() }).unwrap();
    fs::write(dir.join(FILE), stored).map_err(|e| e.to_string())
}

pub fn clear(dir: &Path, s: Option<&Session>) {
    match (test_file(dir), s) {
        (Some(f), _) => {
            let _ = fs::remove_file(f);
        }
        (None, Some(s)) => {
            if let Ok(e) = entry(&s.server, &s.user) {
                let _ = e.delete_credential();
            }
        }
        (None, None) => {}
    }
    let _ = fs::remove_file(dir.join(FILE));
}

/// Development helper: read NAVIDROME_DEV_URL / _USER / _PASSWORD from an env file.
pub fn session_from_env_file(path: &Path) -> Result<Session, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let get = |key: &str| {
        text.lines()
            .filter_map(|l| l.split_once('='))
            .find(|(k, _)| k.trim() == key)
            .map(|(_, v)| v.trim().to_string())
            .ok_or_else(|| format!("{key} missing"))
    };
    Ok(Session::from_password(&get("NAVIDROME_DEV_URL")?, &get("NAVIDROME_DEV_USER")?, &get("NAVIDROME_DEV_PASSWORD")?))
}
