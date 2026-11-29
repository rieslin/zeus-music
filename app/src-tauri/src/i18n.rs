//! Interface text: the Chinese and English tables in app/i18n (zh.json, en.json), shared by the
//! native side (error messages, menus, taskbar buttons, window titles) and the pages, which receive
//! both tables before their scripts run. The pages decide the language (setting, or the system's)
//! and report it at start-up and whenever it changes.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

const ZH: &str = include_str!("../../i18n/zh.json");
const EN: &str = include_str!("../../i18n/en.json");

static ENGLISH: AtomicBool = AtomicBool::new(false);

type Table = HashMap<String, String>;

fn tables() -> &'static (Table, Table) {
    static TABLES: OnceLock<(Table, Table)> = OnceLock::new();
    TABLES.get_or_init(|| (serde_json::from_str(ZH).expect("app/i18n/zh.json"), serde_json::from_str(EN).expect("app/i18n/en.json")))
}

pub fn set_english(on: bool) {
    ENGLISH.store(on, Ordering::Relaxed);
}

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

/// The text for a key in the interface language; a key missing from the tables shows as itself.
pub fn tr(key: &'static str) -> &'static str {
    let (zh, en) = tables();
    let found = if english() { en.get(key).or_else(|| zh.get(key)) } else { zh.get(key) };
    found.map(String::as_str).unwrap_or(key)
}

/// The text for a key with its {name} values filled in.
pub fn trf(key: &'static str, vars: &[(&str, &str)]) -> String {
    vars.iter().fold(tr(key).to_string(), |text, (name, value)| text.replace(&format!("{{{name}}}"), value))
}

/// The system's preferred language, e.g. "zh-Hans-CN" or "en-GB". On Apple systems the web view
/// reports the app's own localization instead, so the pages get this value from here.
pub fn system_language() -> String {
    #[cfg(target_vendor = "apple")]
    unsafe {
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject};
        let Some(class) = AnyClass::get(c"NSLocale") else { return String::new() };
        let langs: *mut AnyObject = msg_send![class, preferredLanguages];
        if langs.is_null() {
            return String::new();
        }
        let first: *const objc2_foundation::NSString = msg_send![langs, firstObject];
        if first.is_null() { String::new() } else { (*first).to_string() }
    }
    #[cfg(not(target_vendor = "apple"))]
    String::new()
}

/// Script for every window, run before the page: the system language (empty: the page asks the
/// web view) and the text tables.
pub fn init_script() -> String {
    format!(
        "window.__ZEUS_SYSLANG__ = {}; window.__ZEUS_TEXT__ = {{ zh: {ZH}, en: {EN} }};",
        serde_json::to_string(&system_language()).unwrap_or_else(|_| "\"\"".into())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_tables_have_the_same_keys() {
        let (zh, en) = tables();
        let mut a: Vec<_> = zh.keys().collect();
        let mut b: Vec<_> = en.keys().collect();
        a.sort();
        b.sort();
        assert_eq!(a, b);
    }

    #[test]
    fn values_are_filled_in() {
        set_english(true);
        assert_eq!(trf("error.the-server-refused-the-playback-request", &[("code", "503")]), "The server refused the playback request (HTTP 503).");
        set_english(false);
        assert_eq!(tr("no.such.key"), "no.such.key");
    }
}
