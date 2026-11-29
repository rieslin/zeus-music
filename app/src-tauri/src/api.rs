//! Subsonic / OpenSubsonic client: authentication, URLs and the few calls the backend makes itself.
//! The interface fetches library data directly; the backend handles login, streaming, scrobbling and lyrics.

use crate::i18n::{tr, trf};
use serde::{Deserialize, Serialize};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

pub const CLIENT: &str = "ZEUS MUSiC";
const API_VERSION: &str = "1.16.1";

pub fn http() -> &'static reqwest::blocking::Client {
    static CLIENT_CELL: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT_CELL.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .user_agent(concat!("ZEUS-MUSiC/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(crate::appconfig::seconds(crate::appconfig::get().network.connect_timeout_seconds))
            .build()
            .expect("HTTP client")
    })
}

pub fn request_timeout() -> Duration {
    crate::appconfig::seconds(crate::appconfig::get().network.request_timeout_seconds)
}

/// A logged-in connection. The password itself is never kept: Subsonic accepts the
/// salted token (md5(password + salt)) indefinitely, so only the token and salt are stored.
/// `servers` lists the addresses of the same server in order of preference; `server` is the one in use.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub server: String,
    #[serde(default)]
    pub servers: Vec<String>,
    pub user: String,
    pub token: String,
    pub salt: String,
}

/// What the interface receives: the address in use, all addresses and a ready-made auth query string.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub server: String,
    pub servers: Vec<String>,
    pub user: String,
    pub auth: String,
}

/// Why an address did not serve: `answered` is true when a server replied but refused (wrong account, other server).
#[derive(Clone, Debug)]
pub struct Failure {
    pub answered: bool,
    pub message: String,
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

/// Addresses as typed: normalized, blanks and repeats dropped, order kept.
pub fn normalize_servers(raw: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for r in raw {
        if r.trim().is_empty() {
            continue;
        }
        let s = normalize_server(r);
        if !out.iter().any(|o| o.eq_ignore_ascii_case(&s)) {
            out.push(s);
        }
    }
    out
}

impl Session {
    pub fn from_password(servers: &[String], user: &str, password: &str) -> Session {
        let salt = format!("{:012x}", rand::random::<u64>() & 0xffff_ffff_ffff);
        let token = format!("{:x}", md5::compute(format!("{password}{salt}")));
        let servers = normalize_servers(servers);
        let server = servers.first().cloned().unwrap_or_default();
        Session { server, servers, user: user.trim().to_string(), token, salt }
    }

    /// The preferred address (the first in the list).
    pub fn primary(&self) -> &str {
        self.servers.first().map(String::as_str).unwrap_or(&self.server)
    }

    /// The same account at another address.
    pub fn at(&self, server: &str) -> Session {
        Session { server: server.to_string(), ..self.clone() }
    }

    /// Ping every address at once and return the first in order of preference that answers.
    /// The preferred address gets a short head start; after that any address that has answered is taken.
    pub fn choose(&self) -> Result<String, Failure> {
        let net = &crate::appconfig::get().network;
        let limit = crate::appconfig::seconds(net.probe_timeout_seconds);
        let wait = crate::appconfig::seconds(net.preferred_wait_seconds);
        let servers = if self.servers.is_empty() { vec![self.server.clone()] } else { self.servers.clone() };
        let (tx, rx) = mpsc::channel();
        for (i, addr) in servers.iter().enumerate() {
            let (s, tx) = (self.at(addr), tx.clone());
            std::thread::spawn(move || {
                let _ = tx.send((i, s.ping_within(limit)));
            });
        }
        drop(tx);
        let mut results: Vec<Option<Result<(), Failure>>> = vec![None; servers.len()];
        let start = Instant::now();
        loop {
            let open = results.iter().position(|r| !matches!(r, Some(Err(_))));
            match open {
                None => {
                    let fail = |r: &Option<Result<(), Failure>>| match r {
                        Some(Err(f)) => Some(f.clone()),
                        _ => None,
                    };
                    let answered = results.iter().filter_map(fail).find(|f| f.answered);
                    return Err(answered.or_else(|| results.first().and_then(fail)).unwrap_or(Failure {
                        answered: false,
                        message: tr("error.unable-to-connect-to-the-server").into(),
                    }));
                }
                Some(k) if matches!(results[k], Some(Ok(()))) => return Ok(servers[k].clone()),
                Some(_) => {}
            }
            let elapsed = start.elapsed();
            if elapsed >= wait {
                if let Some(k) = results.iter().position(|r| matches!(r, Some(Ok(())))) {
                    return Ok(servers[k].clone());
                }
            }
            let next = if elapsed < wait { wait - elapsed } else { limit + Duration::from_secs(1) };
            match rx.recv_timeout(next) {
                Ok((i, r)) => results[i] = Some(r),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    for r in results.iter_mut().filter(|r| r.is_none()) {
                        *r = Some(Err(Failure { answered: false, message: tr("error.unable-to-connect-to-the-server").into() }));
                    }
                }
            }
        }
    }

    /// Ping each address and report every result (for checking addresses before they are saved).
    pub fn check_all(&self) -> Vec<Result<(), Failure>> {
        let limit = crate::appconfig::seconds(crate::appconfig::get().network.probe_timeout_seconds);
        let handles: Vec<_> = self
            .servers
            .iter()
            .map(|addr| {
                let s = self.at(addr);
                std::thread::spawn(move || s.ping_within(limit))
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or_else(|_| Err(Failure { answered: false, message: tr("error.unable-to-connect-to-the-server").into() })))
            .collect()
    }

    fn ping_within(&self, limit: Duration) -> Result<(), Failure> {
        self.request("ping", &[], limit).map(|_| ())
    }

    fn auth_pairs(&self) -> [(&'static str, &str); 5] {
        [("u", &self.user), ("t", &self.token), ("s", &self.salt), ("v", API_VERSION), ("c", CLIENT)]
    }

    pub fn info(&self) -> SessionInfo {
        let mut q = reqwest::Url::parse("http://x/").unwrap();
        q.query_pairs_mut().extend_pairs(self.auth_pairs());
        let servers = if self.servers.is_empty() { vec![self.server.clone()] } else { self.servers.clone() };
        SessionInfo { server: self.server.clone(), servers, user: self.user.clone(), auth: q.query().unwrap_or("").to_string() }
    }

    pub fn url(&self, method: &str, params: &[(&str, &str)]) -> String {
        let mut u = reqwest::Url::parse(&format!("{}/rest/{}", self.server, method))
            .unwrap_or_else(|_| reqwest::Url::parse("http://invalid/").unwrap());
        u.query_pairs_mut().extend_pairs(self.auth_pairs()).append_pair("f", "json").extend_pairs(params);
        u.into()
    }

    pub fn get(&self, method: &str, params: &[(&str, &str)]) -> Result<serde_json::Value, String> {
        self.request(method, params, request_timeout()).map_err(|f| f.message)
    }

    fn request(&self, method: &str, params: &[(&str, &str)], limit: Duration) -> Result<serde_json::Value, Failure> {
        let unreachable = |message: String| Failure { answered: false, message };
        let refused = |message: String| Failure { answered: true, message };
        let resp = http()
            .get(self.url(method, params))
            .timeout(limit)
            .send()
            .map_err(|e| unreachable(network_message(&e)))?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            return Err(refused(trf("connect.the-server-returned-an-error-http", &[("code", &code.to_string())])));
        }
        let v: serde_json::Value = resp
            .json()
            .map_err(|_| refused(tr("error.the-servers-response-was-not-recognized").to_string()))?;
        let r = &v["subsonic-response"];
        if r["status"] == "ok" {
            Ok(r.clone())
        } else {
            Err(refused(api_message(r["error"]["code"].as_i64().unwrap_or(0), r["error"]["message"].as_str())))
        }
    }

    pub fn stream_url(&self, id: &str) -> String {
        self.url("stream", &[("id", id), ("format", "raw")])
    }

    pub fn cover_url(&self, id: &str, size: u32) -> String {
        self.url("getCoverArt", &[("id", id), ("size", &size.to_string())])
    }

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
        tr("error.the-connection-to-the-server-timed")
    } else if e.is_connect() {
        tr("error.unable-to-connect-to-the-server")
    } else if e.is_builder() {
        tr("error.the-server-address-is-not-valid")
    } else {
        tr("error.an-error-occurred-while-communicating-with")
    };
    text.into()
}

fn api_message(code: i64, msg: Option<&str>) -> String {
    match code {
        40 | 41 => tr("error.incorrect-username-or-password").into(),
        50 => tr("error.this-account-is-not-permitted-to").into(),
        70 => tr("error.the-requested-item-was-not-found").into(),
        _ => match msg {
            Some(m) if !m.is_empty() => {
                trf("error.the-server-returned-an-error-message", &[("message", m)])
            }
            _ => tr("connect.the-server-returned-an-unknown-error").into(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// A local server that answers every request as a working Subsonic server.
    fn working() -> String {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", l.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut c in l.incoming().flatten() {
                let mut buf = [0u8; 2048];
                let _ = c.read(&mut buf);
                let body = r#"{"subsonic-response":{"status":"ok","version":"1.16.1"}}"#;
                let _ = write!(c, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
            }
        });
        addr
    }

    /// An address where nothing listens.
    fn refused() -> String {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", l.local_addr().unwrap())
    }

    /// A server that accepts connections and never answers.
    fn silent() -> String {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", l.local_addr().unwrap());
        std::thread::spawn(move || {
            let mut held = Vec::new();
            for c in l.incoming().flatten() {
                held.push(c);
            }
        });
        addr
    }

    fn session(servers: &[String]) -> Session {
        Session::from_password(servers, "u", "p")
    }

    #[test]
    fn addresses_are_normalized_and_deduplicated() {
        let list = normalize_servers(&["192.168.1.2:4533/".into(), " ".into(), "HTTP://192.168.1.2:4533".into(), "100.1.2.3：4533".into()]);
        assert_eq!(list, vec!["http://192.168.1.2:4533".to_string(), "http://100.1.2.3:4533".to_string()]);
    }

    #[test]
    fn preferred_address_wins_when_both_answer() {
        let (a, b) = (working(), working());
        assert_eq!(session(&[a.clone(), b]).choose().unwrap(), a);
    }

    #[test]
    fn refused_preferred_address_falls_back_at_once() {
        let (a, b) = (refused(), working());
        let t = Instant::now();
        assert_eq!(session(&[a, b.clone()]).choose().unwrap(), b);
        // Windows reports a refused local connection only after about two seconds: there the
        // alternate address is taken when the preferred one's head start ends
        let wait = crate::appconfig::seconds(crate::appconfig::get().network.preferred_wait_seconds);
        let limit = if cfg!(windows) { wait + Duration::from_secs(1) } else { Duration::from_secs(1) };
        assert!(t.elapsed() < limit);
    }

    #[test]
    fn silent_preferred_address_falls_back_after_its_head_start() {
        let (a, b) = (silent(), working());
        let t = Instant::now();
        assert_eq!(session(&[a, b.clone()]).choose().unwrap(), b);
        let wait = crate::appconfig::seconds(crate::appconfig::get().network.preferred_wait_seconds);
        assert!(t.elapsed() >= wait && t.elapsed() < wait + Duration::from_secs(1));
    }

    #[test]
    fn no_answer_is_an_error() {
        let f = session(&[refused(), refused()]).choose().unwrap_err();
        assert!(!f.answered);
    }
}
