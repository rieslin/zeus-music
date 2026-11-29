//! iOS integration: the Playback audio session (background audio and the silent switch), the
//! Bluetooth and AirPlay picker and the current output, window appearance after the app theme,
//! haptic taps, and the lock screen and Control Center entry with its remote commands.

use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::msg_send;
use objc2_avf_audio::{AVAudioSession, AVAudioSessionCategoryPlayback};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSNumber, NSString};
use serde::Serialize;
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::WebviewWindow;

pub fn audio_session() {
    unsafe {
        let session = AVAudioSession::sharedInstance();
        if let Some(category) = AVAudioSessionCategoryPlayback {
            let _ = session.setCategory_error(category);
        }
        let _ = session.setActive_error(true);
    }
}

#[derive(Serialize)]
pub struct Route {
    /// Name the system gives the output, e.g. "AirPods Pro" or the AirPlay speaker's name
    pub name: String,
    /// phone | wired | bluetooth | airplay | car | other
    pub kind: &'static str,
}

/// The output the audio is playing through now.
pub fn current_route() -> Route {
    unsafe {
        let outputs = AVAudioSession::sharedInstance().currentRoute().outputs();
        let Some(port) = outputs.firstObject() else { return Route { name: String::new(), kind: "phone" } };
        let kind = match port.portType().to_string().as_str() {
            "Speaker" | "Receiver" => "phone",
            "Headphones" | "USBAudio" | "LineOut" | "HDMIOutput" => "wired",
            "BluetoothA2DPOutput" | "BluetoothLE" | "BluetoothHFP" => "bluetooth",
            "AirPlay" => "airplay",
            "CarAudio" => "car",
            _ => "other",
        };
        Route { name: port.portName().to_string(), kind }
    }
}

/// A short tap of the Taptic Engine: "light" (play and pause), "medium" (long-press menus), "rigid" (the ends of the seek bar).
pub fn haptic(w: &WebviewWindow, kind: &str) {
    // UIImpactFeedbackStyle: light 0, medium 1, rigid 4
    let style: isize = match kind {
        "medium" => 1,
        "rigid" => 4,
        _ => 0,
    };
    let _ = w.run_on_main_thread(move || unsafe {
        let Some(class) = AnyClass::get(c"UIImpactFeedbackGenerator") else { return };
        let g: *mut AnyObject = msg_send![class, alloc];
        let g: *mut AnyObject = msg_send![g, initWithStyle: style];
        let Some(g) = Retained::from_raw(g) else { return };
        let _: () = msg_send![&*g, impactOccurred];
    });
}

/// The picker view stays attached (invisible) once created; tapping its button opens the system sheet.
static PICKER: Mutex<usize> = Mutex::new(0);

/// Open the system's Bluetooth and AirPlay device sheet. AVRoutePickerView has no method for this:
/// the sheet opens when its own button is tapped, so the (invisible) picker's button is triggered.
pub fn show_route_picker(w: &WebviewWindow) {
    let _ = w.with_webview(|pv| unsafe {
        let webview = pv.inner() as *mut AnyObject;
        let mut slot = PICKER.lock().unwrap();
        if *slot == 0 {
            let Some(class) = AnyClass::get(c"AVRoutePickerView") else { return };
            let frame = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(44.0, 44.0));
            let picker: *mut AnyObject = msg_send![class, alloc];
            let picker: *mut AnyObject = msg_send![picker, initWithFrame: frame];
            if picker.is_null() {
                return;
            }
            let _: () = msg_send![picker, setAlpha: 0.011f64];
            let _: () = msg_send![webview, addSubview: picker];
            let _: () = msg_send![picker, layoutIfNeeded];
            *slot = picker as usize;
        }
        let picker = *slot as *mut AnyObject;
        let _: () = msg_send![picker, layoutIfNeeded];
        match find_control(picker, 0) {
            // UIControlEventTouchUpInside | UIControlEventPrimaryActionTriggered
            Some(control) => {
                let _: () = msg_send![control, sendActionsForControlEvents: (1usize << 6) | (1usize << 13)];
            }
            None => eprintln!("route picker: no control found in AVRoutePickerView"),
        }
    });
}

/// Lay the system picker over the page's Bluetooth and AirPlay button, nearly transparent so the
/// page's button stays visible; taps then reach the system button directly, which opens the sheet
/// reliably. `rect` is the button's frame in points; None hides the picker.
pub fn place_route_picker(w: &WebviewWindow, rect: Option<(f64, f64, f64, f64)>) {
    let _ = w.with_webview(move |pv| unsafe {
        let webview = pv.inner() as *mut AnyObject;
        let mut slot = PICKER.lock().unwrap();
        if *slot == 0 {
            let Some(class) = AnyClass::get(c"AVRoutePickerView") else { return };
            let picker: *mut AnyObject = msg_send![class, alloc];
            let picker: *mut AnyObject = msg_send![picker, initWithFrame: CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(44.0, 44.0))];
            if picker.is_null() {
                return;
            }
            let _: () = msg_send![webview, addSubview: picker];
            *slot = picker as usize;
        }
        let picker = *slot as *mut AnyObject;
        match rect {
            Some((x, y, width, height)) => {
                let frame = CGRect::new(CGPoint::new(x, y), CGSize::new(width, height));
                let _: () = msg_send![picker, setFrame: frame];
                // Views below 0.01 alpha receive no touches
                let _: () = msg_send![picker, setAlpha: 0.02f64];
                let _: () = msg_send![picker, setHidden: false];
                let _: () = msg_send![webview, bringSubviewToFront: picker];
                let _: () = msg_send![picker, layoutIfNeeded];
                if let Some(control) = find_control(picker, 0) {
                    let bounds = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(width, height));
                    let _: () = msg_send![control, setFrame: bounds];
                }
            }
            None => {
                let _: () = msg_send![picker, setHidden: true];
            }
        }
    });
}

/// First UIControl (the picker's button) in a view tree.
unsafe fn find_control(view: *mut AnyObject, depth: u32) -> Option<*mut AnyObject> {
    let control = AnyClass::get(c"UIControl")?;
    let subviews: Retained<objc2_foundation::NSArray<AnyObject>> = msg_send![view, subviews];
    for sub in subviews.iter() {
        let p = Retained::as_ptr(&sub) as *mut AnyObject;
        let is_control: bool = msg_send![p, isKindOfClass: control];
        if is_control {
            return Some(p);
        }
        if depth < 4 {
            if let Some(found) = find_control(p, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

/// The page fills the whole screen, under the status bar and the home indicator; it keeps clear of
/// them itself through the safe-area insets (viewport-fit=cover). The page itself never bounces.
pub fn setup_webview(w: &WebviewWindow) {
    let _ = w.with_webview(|pv| unsafe {
        let webview = pv.inner() as *mut AnyObject;
        let scroll: *mut AnyObject = msg_send![webview, scrollView];
        if !scroll.is_null() {
            // UIScrollViewContentInsetAdjustmentNever
            let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: 2isize];
            let _: () = msg_send![scroll, setBounces: false];
        }
    });
}

/// "dark", "light" or "system": the window's interface style, which also sets the status bar colours.
pub fn set_appearance(w: &WebviewWindow, mode: &str) {
    let style: isize = match mode {
        "light" => 1,
        "dark" => 2,
        _ => 0,
    };
    let _ = w.with_webview(move |pv| unsafe {
        let webview = pv.inner() as *mut AnyObject;
        let window: *mut AnyObject = msg_send![webview, window];
        if !window.is_null() {
            let _: () = msg_send![window, setOverrideUserInterfaceStyle: style];
        }
    });
}

/* ---------- Now playing: lock screen, Control Center, Dynamic Island ---------- */

/// What the system shows for the current track. The whole entry is sent on every change, with the
/// playback state and the rate (1 playing, 0 paused): without them the system counts the app as paused.
#[derive(Clone, Default)]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: f64,
    pub elapsed: f64,
    pub playing: bool,
    /// Cover saved in the cache folder (the system takes artwork as an image, not as an address)
    pub artwork: Option<PathBuf>,
}

#[link(name = "MediaPlayer", kind = "framework")]
extern "C" {
    static MPMediaItemPropertyTitle: &'static NSString;
    static MPMediaItemPropertyArtist: &'static NSString;
    static MPMediaItemPropertyAlbumTitle: &'static NSString;
    static MPMediaItemPropertyPlaybackDuration: &'static NSString;
    static MPMediaItemPropertyArtwork: &'static NSString;
    static MPNowPlayingInfoPropertyElapsedPlaybackTime: &'static NSString;
    static MPNowPlayingInfoPropertyPlaybackRate: &'static NSString;
    static MPNowPlayingInfoPropertyDefaultPlaybackRate: &'static NSString;
    static MPNowPlayingInfoPropertyMediaType: &'static NSString;
}

thread_local! {
    /// Artwork made from the cover file last shown (main thread only)
    static ARTWORK: RefCell<Option<(PathBuf, Retained<AnyObject>)>> = const { RefCell::new(None) };
}

/// Show `np` on the lock screen and in Control Center, or clear the entry. Main thread only.
pub fn set_now_playing(np: Option<&NowPlaying>) {
    autoreleasepool(|_| unsafe {
        let (Some(center_class), Some(dict_class)) = (AnyClass::get(c"MPNowPlayingInfoCenter"), AnyClass::get(c"NSMutableDictionary")) else { return };
        let center: *mut AnyObject = msg_send![center_class, defaultCenter];
        let Some(np) = np else {
            let _: () = msg_send![center, setNowPlayingInfo: std::ptr::null_mut::<AnyObject>()];
            // MPNowPlayingPlaybackStateStopped
            let _: () = msg_send![center, setPlaybackState: 3usize];
            return;
        };
        let dict: *mut AnyObject = msg_send![dict_class, dictionary];
        macro_rules! put {
            ($key:expr, $value:expr) => {{
                let _: () = msg_send![dict, setObject: &*$value, forKey: $key];
            }};
        }
        put!(MPMediaItemPropertyTitle, NSString::from_str(&np.title));
        put!(MPMediaItemPropertyArtist, NSString::from_str(&np.artist));
        put!(MPMediaItemPropertyAlbumTitle, NSString::from_str(&np.album));
        put!(MPMediaItemPropertyPlaybackDuration, NSNumber::numberWithDouble(np.duration));
        put!(MPNowPlayingInfoPropertyElapsedPlaybackTime, NSNumber::numberWithDouble(np.elapsed));
        put!(MPNowPlayingInfoPropertyPlaybackRate, NSNumber::numberWithDouble(if np.playing { 1.0 } else { 0.0 }));
        put!(MPNowPlayingInfoPropertyDefaultPlaybackRate, NSNumber::numberWithDouble(1.0));
        // MPNowPlayingInfoMediaTypeAudio
        put!(MPNowPlayingInfoPropertyMediaType, NSNumber::numberWithUnsignedInteger(1));
        if let Some(art) = np.artwork.as_deref().and_then(|p| artwork(p)) {
            put!(MPMediaItemPropertyArtwork, art);
        }
        let _: () = msg_send![center, setNowPlayingInfo: dict];
        // MPNowPlayingPlaybackStatePlaying or Paused (settable on iOS since 13; without it the system infers the state)
        let _: () = msg_send![center, setPlaybackState: if np.playing { 1usize } else { 2usize }];
    });
}

/// MPMediaItemArtwork for a cover file, kept while the same cover is showing.
unsafe fn artwork(path: &Path) -> Option<Retained<AnyObject>> {
    ARTWORK.with(|cell| {
        let mut slot = cell.borrow_mut();
        if let Some((p, art)) = slot.as_ref() {
            if p == path {
                return Some(art.clone());
            }
        }
        let image: *mut AnyObject = msg_send![AnyClass::get(c"UIImage")?, imageWithContentsOfFile: &*NSString::from_str(path.to_str()?)];
        let image = Retained::retain(image)?;
        let size: CGSize = msg_send![&*image, size];
        // The system asks for the image at a size of its choosing, possibly from another thread
        let handler = RcBlock::new(move |_: CGSize| -> *mut AnyObject { Retained::as_ptr(&image) as *mut AnyObject });
        let art: *mut AnyObject = msg_send![AnyClass::get(c"MPMediaItemArtwork")?, alloc];
        let art: *mut AnyObject = msg_send![art, initWithBoundsSize: size, requestHandler: &*handler];
        let art = Retained::from_raw(art)?;
        *slot = Some((path.to_path_buf(), art.clone()));
        Some(art)
    })
}

/// Commands from the lock screen, Control Center, headphones and the car.
pub enum Remote {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Seek(f64),
}

/// Register the remote command handlers. Main thread only, once.
pub fn attach_remote_commands(handler: impl Fn(Remote) + Clone + 'static) {
    unsafe {
        let Some(class) = AnyClass::get(c"MPRemoteCommandCenter") else { return };
        let center: *mut AnyObject = msg_send![class, sharedCommandCenter];
        let add = |command: *mut AnyObject, f: Box<dyn Fn(*mut AnyObject) -> Option<Remote>>| {
            let handler = handler.clone();
            // MPRemoteCommandHandlerStatusSuccess (0) or CommandFailed (200)
            let block = RcBlock::new(move |event: *mut AnyObject| -> isize {
                match f(event) {
                    Some(r) => {
                        handler(r);
                        0
                    }
                    None => 200,
                }
            });
            let _: () = msg_send![command, setEnabled: true];
            let _: *mut AnyObject = msg_send![command, addTargetWithHandler: &*block];
        };
        add(msg_send![center, playCommand], Box::new(|_| Some(Remote::Play)));
        add(msg_send![center, pauseCommand], Box::new(|_| Some(Remote::Pause)));
        add(msg_send![center, togglePlayPauseCommand], Box::new(|_| Some(Remote::Toggle)));
        add(msg_send![center, nextTrackCommand], Box::new(|_| Some(Remote::Next)));
        add(msg_send![center, previousTrackCommand], Box::new(|_| Some(Remote::Previous)));
        add(
            msg_send![center, changePlaybackPositionCommand],
            Box::new(|event| {
                if event.is_null() {
                    return None;
                }
                let at: f64 = msg_send![event, positionTime];
                Some(Remote::Seek(at))
            }),
        );
    }
}
