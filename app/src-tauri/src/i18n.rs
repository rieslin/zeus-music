//! Interface language of the native side: error messages, menus, taskbar buttons and window
//! titles. The pages decide the language (setting, or the system's) and report it at start-up
//! and whenever it changes.

use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn set_english(on: bool) {
    ENGLISH.store(on, Ordering::Relaxed);
}

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

/// The Chinese or the English wording, after the interface language.
pub fn tr(zh: &'static str, en: &'static str) -> &'static str {
    if english() { en } else { zh }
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

/// Script for every window, run before the page: the system language (empty: the page asks the web view).
pub fn init_script() -> String {
    format!("window.__ZEUS_SYSLANG__ = {};", serde_json::to_string(&system_language()).unwrap_or_else(|_| "\"\"".into()))
}
