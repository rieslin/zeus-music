//! Progressive HTTP source: the file downloads on a background thread while the decoder
//! reads from what has arrived so far. Reads block until the requested bytes are there.

use crate::api;
use crate::i18n::{tr, trf};
use std::io::{self, Read, Seek, SeekFrom};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

#[derive(Default)]
struct Buffer {
    data: Vec<u8>,
    done: bool,
    failed: Option<String>,
    cancelled: bool,
}

struct Shared {
    buf: Mutex<Buffer>,
    ready: Condvar,
}

pub struct HttpStream {
    shared: Arc<Shared>,
    pos: u64,
    len: u64,
}

impl HttpStream {
    /// `Failure::answered` is false when the server could not be reached at all.
    pub fn open(url: &str) -> Result<HttpStream, api::Failure> {
        let refused = |message: String| api::Failure { answered: true, message };
        let mut resp = api::http()
            .get(url)
            .send()
            .map_err(|_| api::Failure { answered: false, message: tr("error.unable-to-reach-the-server-the").to_string() })?;
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            return Err(refused(trf("error.the-server-refused-the-playback-request", &[("code", &code.to_string())])));
        }
        let ctype = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
        if ctype.starts_with("application/json") || ctype.starts_with("text/xml") {
            return Err(refused(tr("error.the-server-cannot-provide-audio-for").into()));
        }
        let len = resp.content_length().unwrap_or(0);
        let shared = Arc::new(Shared {
            buf: Mutex::new(Buffer { data: Vec::with_capacity(len as usize), ..Default::default() }),
            ready: Condvar::new(),
        });
        let writer = shared.clone();
        thread::spawn(move || {
            let mut chunk = vec![0u8; 64 * 1024];
            loop {
                if writer.buf.lock().unwrap().cancelled {
                    break;
                }
                let result = resp.read(&mut chunk);
                let mut b = writer.buf.lock().unwrap();
                match result {
                    Ok(0) => b.done = true,
                    Ok(n) => b.data.extend_from_slice(&chunk[..n]),
                    Err(e) => {
                        b.failed = Some(e.to_string());
                        b.done = true;
                    }
                }
                let finished = b.done;
                drop(b);
                writer.ready.notify_all();
                if finished {
                    break;
                }
            }
        });
        Ok(HttpStream { shared, pos: 0, len })
    }

    pub fn len(&self) -> u64 {
        self.len
    }
}

impl Read for HttpStream {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let mut b = self.shared.buf.lock().unwrap();
        loop {
            let avail = b.data.len() as u64;
            if self.pos < avail {
                let n = out.len().min((avail - self.pos) as usize);
                let start = self.pos as usize;
                out[..n].copy_from_slice(&b.data[start..start + n]);
                self.pos += n as u64;
                return Ok(n);
            }
            if b.done || b.cancelled {
                return match &b.failed {
                    Some(e) if self.pos < self.len => Err(io::Error::other(e.clone())),
                    _ => Ok(0),
                };
            }
            b = self.shared.ready.wait(b).unwrap();
        }
    }
}

impl Seek for HttpStream {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let end = if self.len > 0 {
            self.len
        } else {
            let mut b = self.shared.buf.lock().unwrap();
            while !b.done && !b.cancelled {
                b = self.shared.ready.wait(b).unwrap();
            }
            b.data.len() as u64
        };
        let target = match to {
            SeekFrom::Start(n) => n as i64,
            SeekFrom::Current(d) => self.pos as i64 + d,
            SeekFrom::End(d) => end as i64 + d,
        };
        if target < 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "seek before start"));
        }
        self.pos = target as u64;
        Ok(self.pos)
    }
}

impl Drop for HttpStream {
    fn drop(&mut self) {
        self.shared.buf.lock().unwrap().cancelled = true;
        self.shared.ready.notify_all();
    }
}
