//! Lyrics: first what the server has (tags or .lrc files via OpenSubsonic getLyricsBySongId),
//! then the public LRCLIB database (or the LRCLIB-compatible service set in the configuration) if
//! online lookup is allowed. Results are cached on disk, including "nothing found", which is
//! retried after the configured number of days.

use crate::api::{self, Session};
use crate::i18n::tr;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub time: Option<f64>,
    pub text: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    pub synced: bool,
    pub instrumental: bool,
    pub lines: Vec<Line>,
    pub source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: f64,
    pub online: bool,
}

#[derive(Serialize, Deserialize)]
struct Cached {
    fetched: u64,
    online: bool,
    lyrics: Option<Lyrics>,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn fetch(session: &Session, dir: &Path, q: &Query) -> Result<Option<Lyrics>, String> {
    let safe: String = q.id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    let file = dir.join(format!("{safe}.json"));
    if let Some(c) = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Cached>(&t).ok()) {
        let retry_after = (crate::appconfig::get().lyrics.retry_missing_after_days * 86_400.0).max(0.0) as u64;
        let fresh = now().saturating_sub(c.fetched) < retry_after;
        if c.lyrics.is_some() || (fresh && (c.online || !q.online)) {
            return Ok(c.lyrics);
        }
    }
    let mut found = from_server(session, &q.id);
    if found.is_none() && q.online && !crate::appconfig::get().lyrics.lrclib.is_empty() {
        found = from_lrclib(q)?;
    }
    let _ = fs::create_dir_all(dir);
    let _ = fs::write(&file, serde_json::to_string(&Cached { fetched: now(), online: q.online, lyrics: found.clone() }).unwrap());
    Ok(found)
}

fn from_server(s: &Session, id: &str) -> Option<Lyrics> {
    let r = s.get("getLyricsBySongId", &[("id", id)]).ok()?;
    let list = r["lyricsList"]["structuredLyrics"].as_array()?;
    let pick = list.iter().find(|l| l["synced"] == true).or_else(|| list.first())?;
    let synced = pick["synced"] == true;
    let lines: Vec<Line> = pick["line"]
        .as_array()?
        .iter()
        .map(|l| Line {
            time: if synced { l["start"].as_f64().map(|ms| ms / 1000.0) } else { None },
            text: l["value"].as_str().unwrap_or("").trim().to_string(),
        })
        .collect();
    if lines.iter().all(|l| l.text.is_empty()) {
        return None;
    }
    Some(Lyrics { synced, instrumental: false, lines, source: "server".into() })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    duration: Option<f64>,
    instrumental: Option<bool>,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

fn from_lrclib(q: &Query) -> Result<Option<Lyrics>, String> {
    let cfg = &crate::appconfig::get().lyrics;
    let service = cfg.lrclib.trim_end_matches('/');
    let timeout = crate::appconfig::seconds(cfg.timeout_seconds);
    let offline = |_| tr("error.unable-to-reach-the-online-lyrics").to_string();
    let dur = (q.duration.round() as i64).to_string();
    let resp = api::http()
        .get(format!("{service}/get"))
        .query(&[("artist_name", q.artist.as_str()), ("track_name", q.title.as_str()), ("album_name", q.album.as_str()), ("duration", dur.as_str())])
        .timeout(timeout)
        .send()
        .map_err(offline)?;
    // The exact lookup is sometimes busy (503); the search endpoint is the fallback for any miss.
    let record: Option<Record> = if resp.status().is_success() {
        resp.json().ok()
    } else if resp.status().is_client_error() || resp.status().is_server_error() {
        let search = api::http()
            .get(format!("{service}/search"))
            .query(&[("track_name", q.title.as_str()), ("artist_name", q.artist.as_str())])
            .timeout(timeout)
            .send()
            .map_err(offline)?;
        // Busy is not "no lyrics": report it, so the result is not cached and the next request asks again.
        if !search.status().is_success() {
            return Err(tr("error.the-online-lyrics-library-is-busy").into());
        }
        let list: Vec<Record> = search.json().unwrap_or_default();
        let close = |r: &Record| (r.duration.unwrap_or(0.0) - q.duration).abs() <= cfg.duration_tolerance_seconds;
        let mut it = list.into_iter().filter(close).collect::<Vec<_>>();
        it.sort_by_key(|r| r.synced_lyrics.is_none());
        it.into_iter().next()
    } else {
        return Err(tr("error.the-online-lyrics-library-is-unavailable").into());
    };
    let Some(r) = record else { return Ok(None) };
    if r.instrumental == Some(true) {
        return Ok(Some(Lyrics { synced: false, instrumental: true, lines: vec![], source: "lrclib".into() }));
    }
    if let Some(text) = r.synced_lyrics.filter(|t| !t.trim().is_empty()) {
        let lines = parse_lrc(&text);
        if !lines.is_empty() {
            return Ok(Some(Lyrics { synced: true, instrumental: false, lines, source: "lrclib".into() }));
        }
    }
    if let Some(text) = r.plain_lyrics.filter(|t| !t.trim().is_empty()) {
        let lines = text.lines().map(|l| Line { time: None, text: l.trim().to_string() }).collect();
        return Ok(Some(Lyrics { synced: false, instrumental: false, lines, source: "lrclib".into() }));
    }
    Ok(None)
}

/// Parse "[mm:ss.xx] text" lines; a line may carry several time tags. Metadata tags are skipped.
fn parse_lrc(text: &str) -> Vec<Line> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let mut rest = raw.trim();
        let mut times = Vec::new();
        while let Some(stripped) = rest.strip_prefix('[') {
            let Some(end) = stripped.find(']') else { break };
            let tag = &stripped[..end];
            match parse_time(tag) {
                Some(t) => times.push(t),
                None => {
                    times.clear();
                    rest = "";
                    break;
                }
            }
            rest = stripped[end + 1..].trim_start();
        }
        for t in times {
            out.push(Line { time: Some(t), text: rest.trim().to_string() });
        }
    }
    out.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    out
}

fn parse_time(tag: &str) -> Option<f64> {
    let (m, s) = tag.split_once(':')?;
    let m: f64 = m.trim().parse().ok()?;
    let s: f64 = s.trim().replace(',', ".").parse().ok()?;
    Some(m * 60.0 + s)
}
