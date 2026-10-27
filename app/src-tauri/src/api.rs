//! Subsonic / OpenSubsonic client: authentication, URLs and the few calls the backend makes itself.
//! The interface fetches library data directly; the backend handles login, streaming, scrobbling and lyrics.

use crate::i18n::{english, tr};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;

pub const CLIENT: &str = "ZEUS MUSiC";
const API_VERSION: &str = "1.16.1";

pub fn http() -> &'static reqwest::blocking::Client {
    static CLIENT_CELL: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT_CELL.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .user_agent(concat!("ZEUS-MUSiC/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(8))
            .build()
            .expect("HTTP client")
    })
}

/// A logged-in connection. The password itself is never kept: Subsonic accepts the
/// salted token (md5(password + salt)) indefinitely, so only the token and salt are stored.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub server: String,
    pub user: String,
    pub token: String,
    pub salt: String,
}

/// What the interface receives: the server address and a ready-made auth query string.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub server: String,
    pub user: String,
    pub auth: String,
}

pub fn normalize_server(raw: &str) -> String {
    // Addresses typed with a Chinese or Japanese input method often contain full-width
    // characters (：／。) or spaces; read them as their plain forms.
    let s: String = raw
        .chars()
        .filter_map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0),
            '\u{3002}' | '\u{FF61}' => Some('.'),
            c if c.is_whitespace() => None,
            c => Some(c),
        })
        .collect();
    let s = s.trim_end_matches('/');
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        s.to_string()
    } else {
        format!("http://{s}")
    }
}

impl Session {
    pub fn from_password(server: &str, user: &str, password: &str) -> Session {
        let salt = format!("{:012x}", rand::random::<u64>() & 0xffff_ffff_ffff);
        let token = format!("{:x}", md5::compute(format!("{password}{salt}")));
        Session { server: normalize_server(server), user: user.trim().to_string(), token, salt }
    }

    fn auth_pairs(&self) -> [(&'static str, &str); 5] {
        [("u", &self.user), ("t", &self.token), ("s", &self.salt), ("v", API_VERSION), ("c", CLIENT)]
    }

    pub fn info(&self) -> SessionInfo {
        let mut q = reqwest::Url::parse("http://x/").unwrap();
        q.query_pairs_mut().extend_pairs(self.auth_pairs());
        SessionInfo { server: self.server.clone(), user: self.user.clone(), auth: q.query().unwrap_or("").to_string() }
    }

    pub fn url(&self, method: &str, params: &[(&str, &str)]) -> String {
        let mut u = reqwest::Url::parse(&format!("{}/rest/{}", self.server, method))
            .unwrap_or_else(|_| reqwest::Url::parse("http://invalid/").unwrap());
        u.query_pairs_mut().extend_pairs(self.auth_pairs()).append_pair("f", "json").extend_pairs(params);
        u.into()
    }

    pub fn get(&self, method: &str, params: &[(&str, &str)]) -> Result<serde_json::Value, String> {
        let resp = http()
            .get(self.url(method, params))
            .timeout(Duration::from_secs(20))
            .send()
            .map_err(|e| network_message(&e))?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            return Err(if english() { format!("The server returned an error (HTTP {code}).") } else { format!("服务器返回错误（HTTP {code}）。") });
        }
        let v: serde_json::Value = resp
            .json()
            .map_err(|_| tr("服务器的响应无法识别，请确认地址指向 Navidrome。", "The server's response was not recognized. Check that the address points to a Navidrome server.").to_string())?;
        let r = &v["subsonic-response"];
        if r["status"] == "ok" {
            Ok(r.clone())
        } else {
            Err(api_message(r["error"]["code"].as_i64().unwrap_or(0), r["error"]["message"].as_str()))
        }
    }

    pub fn ping(&self) -> Result<(), String> {
        self.get("ping", &[]).map(|_| ())
    }

    pub fn stream_url(&self, id: &str) -> String {
        self.url("stream", &[("id", id), ("format", "raw")])
    }

    pub fn cover_url(&self, id: &str, size: u32) -> String {
        self.url("getCoverArt", &[("id", id), ("size", &size.to_string())])
    }

    /// Fire-and-forget scrobble on a background thread.
    pub fn scrobble(&self, id: &str, submission: bool) {
        let s = self.clone();
        let id = id.to_string();
        std::thread::spawn(move || {
            let _ = s.get("scrobble", &[("id", &id), ("submission", if submission { "true" } else { "false" })]);
        });
    }
}

fn network_message(e: &reqwest::Error) -> String {
    let text = if e.is_timeout() {
        tr("连接服务器超时，请检查网络。", "The connection to the server timed out. Check your network.")
    } else if e.is_connect() {
        tr("无法连接到服务器，请检查地址与网络。", "Unable to connect to the server. Check the address and your network.")
    } else if e.is_builder() {
        tr("服务器地址格式不正确。", "The server address is not valid.")
    } else {
        tr("与服务器通信时出错，请稍后重试。", "An error occurred while communicating with the server. Try again later.")
    };
    text.into()
}

fn api_message(code: i64, msg: Option<&str>) -> String {
    match code {
        40 | 41 => tr("用户名或密码不正确。", "Incorrect username or password.").into(),
        50 => tr("该账号没有执行此操作的权限。", "This account is not permitted to perform this action.").into(),
        70 => tr("服务器上找不到所请求的内容。", "The requested item was not found on the server.").into(),
        _ => match msg {
            Some(m) if !m.is_empty() => {
                if english() { format!("The server returned an error: {m}") } else { format!("服务器返回错误：{m}") }
            }
            _ => tr("服务器返回未知错误。", "The server returned an unknown error.").into(),
        },
    }
}
