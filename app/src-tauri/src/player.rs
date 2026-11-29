//! Audio engine. One thread owns the output device, the rodio player and the play queue;
//! windows send commands and receive state events. Media keys and the system media
//! controls (SMTC on Windows, Now Playing on macOS and iOS) are driven from the same thread.

#[cfg(not(target_os = "ios"))]
use crate::api::CLIENT;
use crate::api::Session;
use crate::i18n::tr;
use crate::stream::HttpStream;
use rodio::cpal::traits::{DeviceTrait, HostTrait};
use serde::{Deserialize, Serialize};
#[cfg(not(target_os = "ios"))]
use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig};
use std::fs;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_id: String,
    pub cover_art: Option<String>,
    pub duration: f64,
    pub suffix: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    #[default]
    Off,
    All,
    One,
}

#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub queue: Vec<Track>,
    pub queue_version: u64,
    pub index: Option<usize>,
    pub playing: bool,
    pub buffering: bool,
    pub position: f64,
    pub duration: f64,
    pub volume: f32,
    pub shuffle: bool,
    pub repeat: Repeat,
    /// Output device chosen in the app (its id); None follows the system's choice
    pub output: Option<String>,
}

/// State event: like Snapshot, but the queue is only included when it changed.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StateEvent<'a> {
    queue: Option<&'a [Track]>,
    queue_version: u64,
    index: Option<usize>,
    playing: bool,
    buffering: bool,
    position: f64,
    duration: f64,
    volume: f32,
    shuffle: bool,
    repeat: Repeat,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Cmd {
    SetQueue { tracks: Vec<Track>, index: usize, play: bool },
    Toggle,
    Play,
    Pause,
    Next,
    Prev,
    Seek { position: f64 },
    Volume { volume: f32 },
    Shuffle { on: bool },
    Repeat { mode: Repeat },
    Enqueue { tracks: Vec<Track>, next: bool },
    Remove { index: usize },
    /// Reorder the queue (the phone's queue view drags rows)
    Move { from: usize, to: usize },
    Jump { index: usize },
    /// Desktop: play through this output device (its id), or follow the system's choice (None)
    Output { id: Option<String> },
    #[serde(skip)]
    OutputLost,
    /// iOS: the lock screen artwork for this track has been saved
    #[cfg(target_os = "ios")]
    #[serde(skip)]
    Artwork { track: String, path: PathBuf },
    #[serde(skip)]
    Session(Option<Session>),
    #[serde(skip)]
    InitMedia(isize),
    #[serde(skip)]
    Shutdown,
}

#[derive(Clone)]
pub struct PlayerHandle {
    tx: Sender<Cmd>,
    shared: Arc<Mutex<Snapshot>>,
}

impl PlayerHandle {
    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }
    pub fn snapshot(&self) -> Snapshot {
        self.shared.lock().unwrap().clone()
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Saved {
    queue: Vec<Track>,
    original: Vec<Track>,
    index: Option<usize>,
    position: f64,
    volume: f32,
    shuffle: bool,
    repeat: Repeat,
    output: Option<String>,
}

pub fn spawn(app: AppHandle, session: Option<Session>, data_dir: PathBuf, mute: bool) -> PlayerHandle {
    let (tx, rx) = mpsc::channel();
    let shared = Arc::new(Mutex::new(Snapshot { volume: crate::appconfig::get().playback.default_volume, ..Default::default() }));
    let handle = PlayerHandle { tx: tx.clone(), shared: shared.clone() };
    thread::Builder::new()
        .name("audio".into())
        .spawn(move || Engine::new(app, rx, tx, shared, session, data_dir, mute).run())
        .expect("audio thread");
    handle
}

struct Engine {
    app: AppHandle,
    rx: Receiver<Cmd>,
    tx: Sender<Cmd>,
    shared: Arc<Mutex<Snapshot>>,
    session: Option<Session>,
    device: Option<rodio::MixerDeviceSink>,
    player: Option<rodio::Player>,
    queue: Vec<Track>,
    original: Vec<Track>,
    queue_version: u64,
    queue_dirty: bool,
    index: Option<usize>,
    loaded: bool,
    playing: bool,
    buffering: bool,
    resume_at: f64,
    volume: f32,
    mute: bool,
    shuffle: bool,
    repeat: Repeat,
    scrobbled: bool,
    /// Output device chosen in the app; None follows the system's choice
    output: Option<String>,
    #[cfg(not(target_os = "ios"))]
    media: Option<MediaControls>,
    /// iOS: the lock screen entry, sent in full on every change (None until the media controls start)
    #[cfg(target_os = "ios")]
    now: Option<crate::ios::NowPlaying>,
    save_path: PathBuf,
    last_save: Instant,
}

impl Engine {
    fn new(app: AppHandle, rx: Receiver<Cmd>, tx: Sender<Cmd>, shared: Arc<Mutex<Snapshot>>, session: Option<Session>, data_dir: PathBuf, mute: bool) -> Engine {
        let save_path = data_dir.join("player.json");
        let saved: Saved = fs::read_to_string(&save_path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Saved { volume: crate::appconfig::get().playback.default_volume, ..Default::default() });
        let index = saved.index.filter(|i| *i < saved.queue.len());
        Engine {
            app, rx, tx, shared, session,
            device: None, player: None,
            original: if saved.original.is_empty() { saved.queue.clone() } else { saved.original },
            queue: saved.queue,
            queue_version: 1, queue_dirty: true,
            index, loaded: false, playing: false, buffering: false,
            resume_at: if index.is_some() { saved.position } else { 0.0 },
            volume: saved.volume.clamp(0.0, 1.0), mute,
            shuffle: saved.shuffle, repeat: saved.repeat,
            scrobbled: false, output: saved.output,
            #[cfg(not(target_os = "ios"))]
            media: None,
            #[cfg(target_os = "ios")]
            now: None,
            save_path, last_save: Instant::now(),
        }
    }

    fn run(mut self) {
        self.publish();
        let mut last_progress = Instant::now();
        loop {
            match self.rx.recv_timeout(Duration::from_millis(100)) {
                Ok(Cmd::Shutdown) => {
                    self.save();
                    break;
                }
                Ok(cmd) => self.handle(cmd),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            self.tick();
            if self.playing && last_progress.elapsed() >= Duration::from_millis(250) {
                last_progress = Instant::now();
                self.progress();
            }
        }
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::SetQueue { tracks, index, play } => {
                if tracks.is_empty() {
                    return;
                }
                let index = index.min(tracks.len() - 1);
                self.original = tracks.clone();
                self.queue = tracks;
                self.index = Some(index);
                if self.shuffle {
                    self.shuffle_upcoming();
                }
                self.queue_changed();
                let i = self.index.unwrap();
                self.load(i, play, 0.0);
            }
            Cmd::Toggle => {
                if self.playing { self.pause() } else { self.play() }
            }
            Cmd::Play => self.play(),
            Cmd::Pause => self.pause(),
            Cmd::Next => self.advance(true),
            Cmd::Prev => self.prev(),
            Cmd::Seek { position } => self.seek(position),
            Cmd::Volume { volume } => {
                self.volume = volume.clamp(0.0, 1.0);
                self.apply_volume();
                self.publish();
            }
            Cmd::Shuffle { on } => {
                self.shuffle = on;
                if on {
                    self.original = self.queue.clone();
                    self.shuffle_upcoming();
                } else if let Some(cur) = self.current().cloned() {
                    self.queue = self.original.clone();
                    self.index = self.queue.iter().position(|t| t.id == cur.id).or(Some(0));
                }
                self.queue_changed();
                self.publish();
            }
            Cmd::Repeat { mode } => {
                self.repeat = mode;
                self.publish();
            }
            Cmd::Enqueue { tracks, next } => {
                if tracks.is_empty() {
                    return;
                }
                match (self.index, next) {
                    (None, _) => {
                        self.original = tracks.clone();
                        self.queue = tracks;
                        self.queue_changed();
                        self.load(0, true, 0.0);
                        return;
                    }
                    (Some(i), true) => {
                        let cur_id = self.queue[i].id.clone();
                        let oi = self.original.iter().position(|t| t.id == cur_id).map(|p| p + 1).unwrap_or(self.original.len());
                        self.original.splice(oi..oi, tracks.iter().cloned());
                        self.queue.splice(i + 1..i + 1, tracks);
                    }
                    (Some(_), false) => {
                        self.original.extend(tracks.iter().cloned());
                        self.queue.extend(tracks);
                    }
                }
                self.queue_changed();
                self.publish();
            }
            Cmd::Remove { index } => {
                if Some(index) == self.index || index >= self.queue.len() {
                    return;
                }
                let t = self.queue.remove(index);
                if let Some(oi) = self.original.iter().position(|o| o.id == t.id) {
                    self.original.remove(oi);
                }
                if let Some(i) = self.index {
                    if index < i {
                        self.index = Some(i - 1);
                    }
                }
                self.queue_changed();
                self.publish();
            }
            Cmd::Move { from, to } => {
                if from < self.queue.len() && to < self.queue.len() && from != to {
                    let t = self.queue.remove(from);
                    self.queue.insert(to, t);
                    if let Some(i) = self.index {
                        self.index = Some(if i == from {
                            to
                        } else if from < i && to >= i {
                            i - 1
                        } else if from > i && to <= i {
                            i + 1
                        } else {
                            i
                        });
                    }
                    self.queue_changed();
                    self.publish();
                }
            }
            Cmd::Jump { index } => {
                if index < self.queue.len() {
                    if Some(index) == self.index && self.loaded {
                        if self.playing { self.pause() } else { self.play() }
                    } else {
                        self.load(index, true, 0.0);
                    }
                }
            }
            Cmd::Output { id } => self.set_output(id),
            Cmd::OutputLost => self.output_lost(),
            #[cfg(target_os = "ios")]
            Cmd::Artwork { track, path } => {
                if self.current().is_some_and(|t| t.id == track) {
                    if let Some(now) = self.now.as_mut() {
                        now.artwork = Some(path);
                    }
                    self.push_now_playing();
                }
            }
            Cmd::Session(s) => {
                if s.is_none() {
                    self.stop_output();
                }
                self.session = s;
                self.publish();
            }
            Cmd::InitMedia(hwnd) => self.init_media(hwnd),
            Cmd::Shutdown => {}
        }
    }

    fn current(&self) -> Option<&Track> {
        self.index.and_then(|i| self.queue.get(i))
    }

    fn queue_changed(&mut self) {
        self.queue_version += 1;
        self.queue_dirty = true;
    }

    fn shuffle_upcoming(&mut self) {
        let Some(i) = self.index else { return };
        let cur = self.queue[i].clone();
        let mut rest: Vec<Track> = self.queue.iter().enumerate().filter(|(k, _)| *k != i).map(|(_, t)| t.clone()).collect();
        for k in (1..rest.len()).rev() {
            let j = (rand::random::<u64>() % (k as u64 + 1)) as usize;
            rest.swap(k, j);
        }
        self.queue = std::iter::once(cur).chain(rest).collect();
        self.index = Some(0);
    }

    fn ensure_output(&mut self) -> bool {
        if self.player.is_some() {
            return true;
        }
        let mut sink = None;
        if let Some(id) = self.output.clone() {
            sink = open_device(&id, self.tx.clone());
            if sink.is_none() {
                // The chosen device is unavailable: fall back to the system default
                self.output = None;
                self.notice(tr("error.the-selected-output-device-is-unavailable"));
            }
        }
        let sink = match sink {
            Some(s) => Ok(s),
            None => rodio::DeviceSinkBuilder::open_default_sink(),
        };
        match sink {
            Ok(mut device) => {
                device.log_on_drop(false);
                let player = rodio::Player::connect_new(device.mixer());
                self.device = Some(device);
                self.player = Some(player);
                self.apply_volume();
                true
            }
            Err(_) => {
                self.error(tr("error.unable-to-open-the-audio-output"));
                false
            }
        }
    }

    /// Switch the output device: the current track carries on from the same place on the new one.
    fn set_output(&mut self, id: Option<String>) {
        if id == self.output && self.player.is_some() {
            return;
        }
        self.output = id;
        self.reopen_output(self.playing);
        self.save();
    }

    /// The chosen device went away during playback: playback pauses, as when headphones are unplugged,
    /// and the system's output takes over.
    fn output_lost(&mut self) {
        if self.output.is_none() {
            return;
        }
        self.output = None;
        self.notice(tr("error.the-output-device-was-disconnected-playback"));
        self.reopen_output(false);
        self.save();
    }

    fn reopen_output(&mut self, play: bool) {
        let at = self.position();
        let (loaded, scrobbled) = (self.loaded, self.scrobbled);
        if let Some(p) = self.player.take() {
            p.stop();
        }
        self.device = None;
        self.loaded = false;
        self.playing = false;
        match self.index {
            Some(i) if loaded => {
                self.load(i, play, at);
                self.scrobbled = scrobbled;
            }
            _ => {
                self.resume_at = at;
                self.publish();
                self.update_media_playback();
            }
        }
    }

    fn stop_output(&mut self) {
        if let Some(p) = &self.player {
            p.clear();
        }
        self.loaded = false;
        self.playing = false;
    }

    fn apply_volume(&self) {
        if let Some(p) = &self.player {
            let v = if self.mute { 0.0 } else { self.volume * self.volume };
            p.set_volume(v);
        }
    }

    fn load(&mut self, idx: usize, autoplay: bool, start: f64) {
        let Some(track) = self.queue.get(idx).cloned() else { return };
        self.index = Some(idx);
        self.scrobbled = false;
        self.resume_at = 0.0;
        if !self.ensure_output() {
            return;
        }
        let player = self.player.as_ref().unwrap();
        player.clear();
        self.loaded = false;
        self.playing = false;
        self.buffering = true;
        self.publish();
        self.update_media_metadata(&track);

        let Some(mut session) = self.session.clone() else {
            self.buffering = false;
            self.error(tr("error.not-connected-to-a-music-server"));
            return;
        };
        let mut opened = HttpStream::open(&session.stream_url(&track.id));
        // The server did not answer at this address: another address of it may (a different network)
        if opened.as_ref().is_err_and(|f| !f.answered) {
            if let Some(next) = crate::reconnect(&self.app, Some(&session.server)).filter(|s| s.server != session.server) {
                session = next.clone();
                self.session = Some(next);
                opened = HttpStream::open(&session.stream_url(&track.id));
            }
        }
        let result = opened.map_err(|f| f.message).and_then(|stream| {
            let len = stream.len();
            let mut b = rodio::Decoder::builder().with_data(stream).with_seekable(true).with_gapless(true);
            if len > 0 {
                b = b.with_byte_len(len);
            }
            if let Some(ext) = &track.suffix {
                b = b.with_hint(ext);
            }
            b.build().map_err(|_| tr("error.unable-to-decode-this-track-the").to_string())
        });
        self.buffering = false;
        match result {
            Ok(decoder) => {
                let player = self.player.as_ref().unwrap();
                player.append(decoder);
                if start > 0.5 {
                    let _ = player.try_seek(Duration::from_secs_f64(start));
                }
                if autoplay { player.play() } else { player.pause() }
                self.loaded = true;
                self.playing = autoplay;
                if autoplay && !self.mute {
                    session.scrobble(&track.id, false);
                }
            }
            Err(msg) => self.error(&msg),
        }
        self.publish();
        self.update_media_playback();
        self.save();
    }

    fn play(&mut self) {
        let Some(i) = self.index else { return };
        if !self.loaded {
            let at = self.resume_at;
            self.load(i, true, at);
            return;
        }
        if let Some(p) = &self.player {
            p.play();
        }
        self.playing = true;
        self.publish();
        self.update_media_playback();
    }

    fn pause(&mut self) {
        if let Some(p) = &self.player {
            p.pause();
        }
        self.playing = false;
        self.publish();
        self.update_media_playback();
        self.save();
    }

    fn position(&self) -> f64 {
        if self.loaded {
            self.player.as_ref().map(|p| p.get_pos().as_secs_f64()).unwrap_or(0.0)
        } else {
            self.resume_at
        }
    }

    fn seek(&mut self, position: f64) {
        let Some(t) = self.current() else { return };
        let target = position.clamp(0.0, (t.duration - 0.25).max(0.0));
        if self.loaded {
            if let Some(p) = &self.player {
                let _ = p.try_seek(Duration::from_secs_f64(target));
            }
        } else {
            self.resume_at = target;
        }
        self.publish();
        self.update_media_playback();
    }

    fn prev(&mut self) {
        let Some(i) = self.index else { return };
        if self.position() > crate::appconfig::get().playback.restart_after_seconds || i == 0 {
            self.seek(0.0);
        } else {
            self.load(i - 1, true, 0.0);
        }
    }

    /// Move on after the current track. `by_user` is the Next button; otherwise the track ended.
    fn advance(&mut self, by_user: bool) {
        let Some(i) = self.index else { return };
        if !by_user && self.repeat == Repeat::One {
            self.load(i, true, 0.0);
        } else if i + 1 < self.queue.len() {
            self.load(i + 1, true, 0.0);
        } else if self.repeat == Repeat::All {
            self.load(0, true, 0.0);
        } else {
            self.stop_output();
            self.index = Some(0);
            self.resume_at = 0.0;
            self.publish();
            self.update_media_playback();
        }
    }

    fn tick(&mut self) {
        if !self.loaded {
            return;
        }
        let Some(p) = &self.player else { return };
        if p.empty() && self.playing {
            self.loaded = false;
            self.advance(false);
            return;
        }
        // Muted test runs do not scrobble
        if self.playing && !self.scrobbled && !self.mute {
            if let Some(t) = self.current() {
                let pos = p.get_pos().as_secs_f64();
                let rule = &crate::appconfig::get().playback.scrobble;
                if pos >= (t.duration * rule.played_share).min(rule.played_max_seconds) && t.duration > rule.min_track_seconds {
                    if let Some(s) = &self.session {
                        s.scrobble(&t.id, true);
                    }
                    self.scrobbled = true;
                }
            }
        }
        if self.playing && self.last_save.elapsed() > crate::appconfig::seconds(crate::appconfig::get().playback.save_interval_seconds) {
            self.save();
        }
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            queue: self.queue.clone(),
            queue_version: self.queue_version,
            index: self.index,
            playing: self.playing,
            buffering: self.buffering,
            position: self.position(),
            duration: self.current().map(|t| t.duration).unwrap_or(0.0),
            volume: self.volume,
            shuffle: self.shuffle,
            repeat: self.repeat,
            output: self.output.clone(),
        }
    }

    fn publish(&mut self) {
        let snap = self.snapshot();
        let ev = StateEvent {
            queue: if self.queue_dirty { Some(&snap.queue) } else { None },
            queue_version: snap.queue_version,
            index: snap.index,
            playing: snap.playing,
            buffering: snap.buffering,
            position: snap.position,
            duration: snap.duration,
            volume: snap.volume,
            shuffle: snap.shuffle,
            repeat: snap.repeat,
        };
        let _ = self.app.emit("player:state", &ev);
        self.queue_dirty = false;
        *self.shared.lock().unwrap() = snap;
    }

    fn progress(&mut self) {
        let position = self.position();
        let _ = self.app.emit("player:progress", serde_json::json!({ "position": position, "index": self.index }));
        self.shared.lock().unwrap().position = position;
    }

    fn error(&mut self, msg: &str) {
        self.playing = false;
        let _ = self.app.emit("player:error", msg);
        self.publish();
    }

    /// A message for the open windows that does not stop playback (shown like an error).
    fn notice(&self, msg: &str) {
        let _ = self.app.emit("player:error", msg);
    }

    fn save(&mut self) {
        self.last_save = Instant::now();
        let saved = Saved {
            queue: self.queue.clone(),
            original: self.original.clone(),
            index: self.index,
            position: self.position(),
            volume: self.volume,
            shuffle: self.shuffle,
            repeat: self.repeat,
            output: self.output.clone(),
        };
        if let Some(dir) = self.save_path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(&self.save_path, serde_json::to_string(&saved).unwrap_or_default());
    }

    /* ---------- System media controls (Windows and macOS) ---------- */

    #[cfg(not(target_os = "ios"))]
    fn init_media(&mut self, hwnd: isize) {
        let tx = self.tx.clone();
        let handler = move |event| {
            let cmd = match event {
                MediaControlEvent::Play => Cmd::Play,
                MediaControlEvent::Pause => Cmd::Pause,
                MediaControlEvent::Toggle => Cmd::Toggle,
                MediaControlEvent::Next => Cmd::Next,
                MediaControlEvent::Previous => Cmd::Prev,
                MediaControlEvent::Stop => Cmd::Pause,
                MediaControlEvent::SetPosition(MediaPosition(d)) => Cmd::Seek { position: d.as_secs_f64() },
                _ => return,
            };
            let _ = tx.send(cmd);
        };
        #[cfg(not(target_os = "macos"))]
        {
            let Ok(mut controls) = MediaControls::new(media_config(hwnd)) else { return };
            if controls.attach(handler).is_err() {
                return;
            }
            self.media = Some(controls);
        }
        // The MediaPlayer framework must be used from the main thread; the handle itself is stateless there.
        #[cfg(target_os = "macos")]
        {
            let _ = self.app.run_on_main_thread(move || {
                if let Ok(mut controls) = MediaControls::new(media_config(hwnd)) {
                    let _ = controls.attach(handler);
                }
            });
            self.media = MediaControls::new(media_config(hwnd)).ok();
        }
        if let Some(t) = self.current().cloned() {
            self.update_media_metadata(&t);
        }
        self.update_media_playback();
    }

    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    fn on_media(&mut self, f: impl FnOnce(&mut MediaControls)) {
        if let Some(m) = &mut self.media {
            f(m);
        }
    }

    #[cfg(target_os = "macos")]
    fn on_media(&mut self, f: impl FnOnce(&mut MediaControls) + Send + 'static) {
        if self.media.is_some() {
            let _ = self.app.run_on_main_thread(move || {
                if let Ok(mut m) = MediaControls::new(media_config(0)) {
                    f(&mut m);
                }
            });
        }
    }

    #[cfg(not(target_os = "ios"))]
    fn update_media_metadata(&mut self, t: &Track) {
        let cover = match (&self.session, &t.cover_art) {
            (Some(s), Some(c)) => Some(s.cover_url(c, 300)),
            _ => None,
        };
        let (title, artist, album) = (t.title.clone(), t.artist.clone(), t.album.clone());
        let duration = Duration::from_secs_f64(t.duration.max(0.0));
        self.on_media(move |m| {
            let _ = m.set_metadata(MediaMetadata {
                title: Some(&title),
                artist: Some(&artist),
                album: Some(&album),
                cover_url: cover.as_deref(),
                duration: Some(duration),
            });
        });
    }

    #[cfg(not(target_os = "ios"))]
    fn update_media_playback(&mut self) {
        let progress = Some(MediaPosition(Duration::from_secs_f64(self.position().max(0.0))));
        let state = if self.current().is_none() {
            MediaPlayback::Stopped
        } else if self.playing {
            MediaPlayback::Playing { progress }
        } else {
            MediaPlayback::Paused { progress }
        };
        self.on_media(move |m| {
            let _ = m.set_playback(state);
        });
    }

    /* ---------- Now playing on iOS: lock screen, Control Center, Dynamic Island ---------- */

    #[cfg(target_os = "ios")]
    fn init_media(&mut self, _hwnd: isize) {
        let tx = self.tx.clone();
        let _ = self.app.run_on_main_thread(move || {
            crate::ios::attach_remote_commands(move |r| {
                use crate::ios::Remote;
                let _ = tx.send(match r {
                    Remote::Play => Cmd::Play,
                    Remote::Pause => Cmd::Pause,
                    Remote::Toggle => Cmd::Toggle,
                    Remote::Next => Cmd::Next,
                    Remote::Previous => Cmd::Prev,
                    Remote::Seek(at) => Cmd::Seek { position: at },
                });
            });
        });
        self.now = Some(Default::default());
        if let Some(t) = self.current().cloned() {
            self.update_media_metadata(&t);
        }
        self.update_media_playback();
    }

    /// New track: its text goes out at once; the cover follows once it is in the cache folder.
    #[cfg(target_os = "ios")]
    fn update_media_metadata(&mut self, t: &Track) {
        let Some(now) = self.now.as_mut() else { return };
        now.title = t.title.clone();
        now.artist = t.artist.clone();
        now.album = t.album.clone();
        now.duration = t.duration.max(0.0);
        now.artwork = None;
        if let (Some(s), Some(id)) = (&self.session, t.cover_art.clone()) {
            let url = s.cover_url(&id, 600);
            let dir = self.save_path.parent().map(|d| d.join("media-covers")).unwrap_or_default();
            let (tx, track) = (self.tx.clone(), t.id.clone());
            thread::spawn(move || {
                if let Some(path) = cached_cover(&dir, &id, &url) {
                    let _ = tx.send(Cmd::Artwork { track, path });
                }
            });
        }
        self.push_now_playing();
    }

    #[cfg(target_os = "ios")]
    fn update_media_playback(&mut self) {
        let (elapsed, playing) = (self.position().max(0.0), self.playing);
        let Some(now) = self.now.as_mut() else { return };
        now.elapsed = elapsed;
        now.playing = playing;
        self.push_now_playing();
    }

    #[cfg(target_os = "ios")]
    fn push_now_playing(&self) {
        if self.now.is_none() {
            return;
        }
        let np = self.current().and(self.now.clone());
        let _ = self.app.run_on_main_thread(move || crate::ios::set_now_playing(np.as_ref()));
    }
}

/// iOS lock screen artwork: the cover saved once per album in the cache folder.
#[cfg(target_os = "ios")]
fn cached_cover(dir: &std::path::Path, id: &str, url: &str) -> Option<PathBuf> {
    let name: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let path = dir.join(format!("{name}.jpg"));
    if path.exists() {
        return Some(path);
    }
    let bytes = crate::api::http().get(url).timeout(crate::api::request_timeout()).send().ok()?.error_for_status().ok()?.bytes().ok()?;
    fs::create_dir_all(dir).ok()?;
    fs::write(&path, &bytes).ok()?;
    Some(path)
}

/* ---------- Output devices (desktop) ---------- */

/// An output device the system offers now.
#[cfg(desktop)]
#[derive(Serialize)]
pub struct OutputDevice {
    pub id: String,
    pub name: String,
    /// builtin | bluetooth | airplay | usb | display | wired | virtual | other
    pub kind: &'static str,
}

/// The output devices the system offers, the system's current choice first.
#[cfg(desktop)]
pub fn output_devices() -> (Vec<OutputDevice>, Option<String>) {
    let host = rodio::cpal::default_host();
    let default = host.default_output_device().and_then(|d| d.id().ok()).map(|id| id.to_string());
    let mut list: Vec<OutputDevice> = host
        .output_devices()
        .map(|it| {
            it.filter_map(|d| {
                let id = d.id().ok()?;
                let desc = d.description().ok()?;
                Some(OutputDevice { kind: device_kind(&id, &desc), id: id.to_string(), name: desc.name().to_string() })
            })
            .collect()
        })
        .unwrap_or_default();
    list.sort_by_key(|d| (Some(&d.id) != default.as_ref(), kind_rank(d.kind)));
    (list, default)
}

#[cfg(desktop)]
fn kind_rank(kind: &str) -> u8 {
    match kind {
        "builtin" => 0,
        "bluetooth" | "airplay" => 1,
        "virtual" => 3,
        _ => 2,
    }
}

#[cfg(target_os = "macos")]
fn device_kind(id: &rodio::cpal::DeviceId, _desc: &rodio::cpal::DeviceDescription) -> &'static str {
    crate::macos::transport_kind(id.id())
}

#[cfg(all(desktop, not(target_os = "macos")))]
fn device_kind(id: &rodio::cpal::DeviceId, desc: &rodio::cpal::DeviceDescription) -> &'static str {
    use rodio::cpal::InterfaceType as I;
    match desc.interface_type() {
        I::BuiltIn | I::Pci => match endpoint_form_factor(&id.to_string()) {
            // cpal reports HDAUDIO endpoints as built-in; the endpoint form factor identifies monitor and S/PDIF outputs
            Some(9) => "display",
            Some(2) | Some(8) => "wired",
            _ => "builtin",
        },
        I::Bluetooth => "bluetooth",
        I::Usb => "usb",
        I::Hdmi | I::DisplayPort => "display",
        I::Line | I::Spdif => "wired",
        I::Virtual | I::Aggregate => "virtual",
        _ => "other",
    }
}

/// Windows: the endpoint's form factor (PKEY_AudioEndpoint_FormFactor) as the system records it,
/// from the endpoint GUID at the end of the device id ("wasapi:{0.0.0.00000000}.{guid}").
#[cfg(windows)]
fn endpoint_form_factor(id: &str) -> Option<u32> {
    use windows::core::{w, HSTRING};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD};
    let guid = id.rsplit('.').next().filter(|g| g.starts_with('{'))?;
    let path = HSTRING::from(format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render\{guid}\Properties"));
    let mut data: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let rc = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, &path, w!("{1da5d803-d492-4edd-8c23-e0c0ffee7f0e},0"), RRF_RT_REG_DWORD, None, Some(&mut data as *mut u32 as *mut _), Some(&mut size))
    };
    if rc.is_ok() { Some(data) } else { None }
}

#[cfg(all(desktop, not(any(windows, target_os = "macos"))))]
fn endpoint_form_factor(_id: &str) -> Option<u32> {
    None
}

/// Open the device with this id, if the system offers it now. A device that goes away later
/// reports through `tx` (OutputLost).
fn open_device(id: &str, tx: Sender<Cmd>) -> Option<rodio::MixerDeviceSink> {
    let device = rodio::cpal::default_host().output_devices().ok()?.find(|d| d.id().is_ok_and(|i| i.to_string() == id))?;
    rodio::DeviceSinkBuilder::from_device(device)
        .ok()?
        .with_error_callback(move |e: rodio::cpal::Error| {
            if e.kind() == rodio::cpal::ErrorKind::DeviceNotAvailable {
                let _ = tx.send(Cmd::OutputLost);
            }
        })
        .open_stream()
        .ok()
}

#[cfg(not(target_os = "ios"))]
fn media_config(hwnd: isize) -> PlatformConfig<'static> {
    PlatformConfig {
        dbus_name: "zeus_music",
        display_name: CLIENT,
        hwnd: if hwnd != 0 { Some(hwnd as *mut std::ffi::c_void) } else { None },
    }
}
