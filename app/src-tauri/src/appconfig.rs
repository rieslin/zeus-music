//! Program configuration: the defaults shipped with the program (app/config/defaults.json),
//! overridden key by key by an optional config.json in the app's configuration folder. The native
//! side reads its sections here; every page receives the whole tree before its scripts run.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::OnceLock;

const DEFAULTS: &str = include_str!("../../config/defaults.json");
/// Local overrides: any subset of the keys in the defaults, with the same structure
const LOCAL_FILE: &str = "config.json";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub network: Network,
    pub lyrics: Lyrics,
    pub playback: Playback,
    pub windows: Windows,
}

/// Windows desktop behaviour
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Windows {
    /// The main window's close button minimises it instead of quitting
    pub close_button_minimizes: bool,
    /// Icon in the notification area with the play controls
    pub tray_icon: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Network {
    pub connect_timeout_seconds: f64,
    pub request_timeout_seconds: f64,
    /// Checking which server address answers: the longest wait for any address
    pub probe_timeout_seconds: f64,
    /// Head start of the preferred address before another address that answered is used
    pub preferred_wait_seconds: f64,
    /// While another address is in use, how often the preferred one is tried again
    pub preferred_recheck_seconds: f64,
    /// A failed request sets off a new check only this long after the previous one
    pub recheck_cooldown_seconds: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    /// LRCLIB-compatible service; empty turns the online lookup off
    pub lrclib: String,
    pub timeout_seconds: f64,
    pub duration_tolerance_seconds: f64,
    pub retry_missing_after_days: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playback {
    pub default_volume: f32,
    pub restart_after_seconds: f64,
    pub save_interval_seconds: f64,
    pub scrobble: Scrobble,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scrobble {
    pub min_track_seconds: f64,
    pub played_share: f64,
    pub played_max_seconds: f64,
}

/// Product details from the application configuration (tauri.conf.json, the copyright line by way of build.rs),
/// for the About section
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    pub name: String,
    pub version: String,
    pub copyright: String,
}

struct Loaded {
    config: Config,
    tree: Value,
    product: Product,
}

static LOADED: OnceLock<Loaded> = OnceLock::new();

fn defaults() -> Value {
    serde_json::from_str(DEFAULTS).expect("app/config/defaults.json")
}

/// Objects merge key by key; any other value replaces the default.
fn merge(base: &mut Value, over: Value) {
    match (base, over) {
        (Value::Object(b), Value::Object(o)) => {
            for (k, v) in o {
                match b.get_mut(&k) {
                    Some(slot) => merge(slot, v),
                    None => {
                        b.insert(k, v);
                    }
                }
            }
        }
        (slot, v) => *slot = v,
    }
}

fn build(local: Option<Value>, product: Product) -> Loaded {
    let mut tree = defaults();
    if let Some(local) = local {
        merge(&mut tree, local);
    }
    match serde_json::from_value::<Config>(tree.clone()) {
        Ok(config) => Loaded { config, tree, product },
        Err(e) => {
            eprintln!("{LOCAL_FILE} ignored: {e}");
            let tree = defaults();
            Loaded { config: serde_json::from_value(tree.clone()).expect("app/config/defaults.json"), tree, product }
        }
    }
}

fn read_local(dir: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(dir.join(LOCAL_FILE)).ok()?;
    match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(v) => Some(v),
        Err(e) => {
            eprintln!("{LOCAL_FILE} ignored: {e}");
            None
        }
    }
}

/// Load once at start-up, before any window or network request.
pub fn init(app: &tauri::AppHandle, config_dir: &Path) {
    let info = app.package_info();
    let product = Product {
        name: info.name.clone(),
        version: info.version.to_string(),
        copyright: env!("ZEUS_COPYRIGHT").to_string(),
    };
    let _ = LOADED.set(build(read_local(config_dir), product));
}

fn loaded() -> &'static Loaded {
    LOADED.get_or_init(|| build(None, Product::default()))
}

pub fn get() -> &'static Config {
    &loaded().config
}

/// A duration in seconds from the configuration; values that are not a valid duration count as zero.
pub fn seconds(value: f64) -> std::time::Duration {
    std::time::Duration::try_from_secs_f64(value).unwrap_or_default()
}

/// A colour of the default background's dark palette (`bg` or `panel`), for a window before its page paints.
pub fn window_color(key: &str) -> tauri::window::Color {
    let ui = &loaded().tree["interface"];
    let name = ui["defaults"]["background"].as_str().unwrap_or_default();
    let hex = ui["backgrounds"][name]["dark"][key].as_str().unwrap_or("#131313").trim_start_matches('#');
    let channel = |i: usize| hex.get(i..i + 2).and_then(|h| u8::from_str_radix(h, 16).ok()).unwrap_or(19);
    tauri::window::Color(channel(0), channel(2), channel(4), 255)
}

/// Script for every window, run before the page: the configuration and the product details.
pub fn page_script() -> String {
    let l = loaded();
    format!(
        "window.__ZEUS_CONFIG__ = {}; window.__ZEUS_PRODUCT__ = {};",
        serde_json::to_string(&l.tree).unwrap_or_else(|_| "{}".into()),
        serde_json::to_string(&l.product).unwrap_or_else(|_| "{}".into())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_values_override_defaults_key_by_key() {
        let local = serde_json::json!({ "lyrics": { "timeoutSeconds": 30 }, "library": { "variousArtists": ["VA"] } });
        let l = build(Some(local), Product::default());
        assert_eq!(l.config.lyrics.timeout_seconds, 30.0);
        assert_eq!(l.config.lyrics.lrclib, "https://lrclib.net/api");
        assert_eq!(l.tree["library"]["variousArtists"], serde_json::json!(["VA"]));
        assert_eq!(l.tree["library"]["pageSize"], 500);
    }

    #[test]
    fn invalid_local_values_fall_back_to_defaults() {
        let l = build(Some(serde_json::json!({ "network": { "connectTimeoutSeconds": "slow" } })), Product::default());
        assert_eq!(l.config.network.connect_timeout_seconds, 8.0);
    }
}
