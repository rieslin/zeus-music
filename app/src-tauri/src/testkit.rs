//! Hidden checks on macOS (tests only). WKWebView has no remote debugging port, so in test mode
//! the program drives itself: it runs the steps listed in the file named by ZEUS_TEST_STEPS,
//! evaluates JavaScript in its windows, saves snapshots of the web content, prints the results
//! and quits. Test windows are fully transparent, click-through and far off-screen; the program
//! has no Dock icon and never takes the focus. Run it through tools/run-hidden-test.sh, whose
//! guard terminates the program if any of its windows becomes visible.
//!
//! steps: [{ "target": "main" | "mini" | "menubar" }, { "size": [w, h] }, { "wait": ms },
//!         { "eval": "js", "label": "..." }, { "shot": "/absolute/path.png" },
//!         { "buttons": true }  (frames of the window buttons, top-left origin, in points),
//!         { "reveal": true }, { "capture": "/absolute/path.png" }]
//!
//! `reveal` and `capture` show the real window on the screen and take the focus, for screenshots with
//! the title bar buttons; run the program directly for them, not through run-hidden-test.sh.

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSWindow, NSWindowButton};
use objc2_foundation::{NSDictionary, NSError};
use objc2_web_kit::WKWebView;
use serde::Deserialize;
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, LogicalSize, Manager, WebviewWindow};

#[derive(Deserialize, Default)]
#[serde(default)]
struct Step {
    target: Option<String>,
    size: Option<(f64, f64)>,
    wait: Option<u64>,
    eval: Option<String>,
    label: Option<String>,
    shot: Option<String>,
    buttons: bool,
    reveal: bool,
    capture: Option<String>,
}

static REPORT: Mutex<Option<Sender<(u64, String)>>> = Mutex::new(None);

/// Page errors reach the test output from the first line of every page.
pub const INIT_SCRIPT: &str = r#"(() => {
  const log = text => { try { window.__TAURI__.core.invoke('test_log', { text: String(text).slice(0, 800) }); } catch (e) { /* bridge not ready */ } };
  addEventListener('error', e => log('PAGE EXCEPTION: ' + (e.error && e.error.stack || e.message)));
  addEventListener('unhandledrejection', e => log('PAGE REJECTION: ' + (e.reason && e.reason.stack || e.reason)));
  for (const k of ['error', 'warn']) { const f = console[k]; console[k] = (...a) => { log('PAGE ' + k + ': ' + a.join(' ')); f.apply(console, a); }; }
})();"#;

/// Result of an evaluation (from the `test_report` command).
pub fn report(id: u64, value: String) {
    if let Some(tx) = REPORT.lock().unwrap().as_ref() {
        let _ = tx.send((id, value));
    }
}

/// Page error or warning (from the `test_log` command).
pub fn log(text: String) {
    println!("{text}");
}

/// Make a test window invisible before it is shown: transparent, click-through, no shadow,
/// and keep WebKit rendering although the window is off-screen.
pub fn conceal(w: &WebviewWindow) {
    let (tx, rx) = mpsc::channel();
    let ns = w.ns_window().map(|p| p as usize).unwrap_or(0);
    let _ = w.with_webview(move |pv| unsafe {
        if ns != 0 {
            let window = &*(ns as *const NSWindow);
            window.setAlphaValue(0.0);
            window.setIgnoresMouseEvents(true);
            window.setHasShadow(false);
        }
        let wv = pv.inner() as *mut AnyObject;
        let responds: bool = msg_send![wv, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
        if responds {
            let _: () = msg_send![wv, _setWindowOcclusionDetectionEnabled: false];
        }
        let _ = tx.send(());
    });
    // with_webview runs on the main thread; wait unless this is the main thread (it would never run).
    if MainThreadMarker::new().is_none() {
        let _ = rx.recv_timeout(Duration::from_secs(5));
    }
}

pub fn start(app: &AppHandle) {
    let Some(path) = std::env::var_os("ZEUS_TEST_STEPS") else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let code = match run(&app, &path) {
            Ok(()) => 0,
            Err(e) => {
                println!("TEST ERROR: {e}");
                1
            }
        };
        println!("test finished");
        app.exit(code);
    });
}

fn run(app: &AppHandle, path: &std::ffi::OsStr) -> Result<(), String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("steps: {e}"))?;
    let steps: Vec<Step> = serde_json::from_str(&text).map_err(|e| format!("steps: {e}"))?;
    let (tx, rx) = mpsc::channel();
    *REPORT.lock().unwrap() = Some(tx);
    let mut seq = 0u64;
    let mut eval = |w: &WebviewWindow, js: &str, timeout: Duration| -> Result<String, String> {
        seq += 1;
        let src = serde_json::to_string(js).unwrap();
        let wrapped = format!(
            "(async () => {{ let v; try {{ v = await (0, eval)({src}); v = v === undefined ? 'undefined' : JSON.stringify(v); }} \
             catch (e) {{ v = 'EXCEPTION ' + (e && e.stack || e); }} window.__TAURI__.core.invoke('test_report', {{ id: {seq}, value: String(v) }}); }})();"
        );
        w.eval(&wrapped).map_err(|e| e.to_string())?;
        let until = Instant::now() + timeout;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match rx.recv_timeout(left) {
                Ok((id, v)) if id == seq => return Ok(v),
                Ok(_) => continue,
                Err(_) => return Err(format!("no answer within {} s", timeout.as_secs())),
            }
        }
    };
    let ready = |label: &str, eval: &mut dyn FnMut(&WebviewWindow, &str, Duration) -> Result<String, String>| -> Result<WebviewWindow, String> {
        let until = Instant::now() + Duration::from_secs(30);
        while Instant::now() < until {
            if let Some(w) = app.get_webview_window(label) {
                if eval(&w, "document.readyState", Duration::from_secs(1)).as_deref() == Ok("\"complete\"") {
                    return Ok(w);
                }
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        Err(format!("window not ready: {label}"))
    };

    let mut w = ready("main", &mut eval)?;
    for s in steps {
        if let Some(t) = &s.target {
            w = ready(t, &mut eval)?;
        }
        if let Some((width, height)) = s.size {
            w.set_size(LogicalSize::new(width, height)).map_err(|e| e.to_string())?;
        }
        if let Some(ms) = s.wait {
            std::thread::sleep(Duration::from_millis(ms));
        }
        if let Some(js) = &s.eval {
            let v = eval(&w, js, Duration::from_secs(25))?;
            let label = s.label.clone().unwrap_or_else(|| js.chars().take(60).collect());
            println!("eval: {label} => {}", v.chars().take(600).collect::<String>());
        }
        if s.buttons {
            println!("buttons: {}", window_buttons(&w));
        }
        if s.reveal {
            reveal(&w)?;
            println!("revealed");
        }
        if let Some(p) = &s.capture {
            capture(&w, p)?;
            println!("capture: {p}");
        }
        if let Some(p) = &s.shot {
            snapshot(&w, p)?;
            println!("shot: {p}");
        }
    }
    Ok(())
}

/// Make the window opaque, centred on the main screen and key, with the program active, so the
/// system draws the window and its title bar buttons as they look in use.
fn reveal(w: &WebviewWindow) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    let ns = w.ns_window().map(|p| p as usize).map_err(|e| e.to_string())?;
    w.run_on_main_thread(move || unsafe {
        let window = &*(ns as *const NSWindow);
        window.setAlphaValue(1.0);
        window.setIgnoresMouseEvents(false);
        window.setHasShadow(true);
        let _: () = msg_send![window, center];
        if let Some(mtm) = MainThreadMarker::new() {
            let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
            let _: () = msg_send![&*app, activateIgnoringOtherApps: true];
        }
        window.makeKeyAndOrderFront(None);
        let _ = tx.send(());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "reveal timeout".to_string())
}

/// The window as the system shows it (title bar buttons included, no shadow), via screencapture.
fn capture(w: &WebviewWindow, path: &str) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    let ns = w.ns_window().map(|p| p as usize).map_err(|e| e.to_string())?;
    w.run_on_main_thread(move || unsafe {
        let _ = tx.send((&*(ns as *const NSWindow)).windowNumber());
    })
    .map_err(|e| e.to_string())?;
    let id = rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "window number timeout".to_string())?;
    let status = std::process::Command::new("/usr/sbin/screencapture")
        .args(["-x", "-o", &format!("-l{id}"), path])
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err(format!("screencapture failed: {status}")) }
}

/// Close, minimize and zoom button frames as "x,y wxh" with the origin at the window's top left.
fn window_buttons(w: &WebviewWindow) -> String {
    let (tx, rx) = mpsc::channel();
    let ns = w.ns_window().map(|p| p as usize).unwrap_or(0);
    let _ = w.run_on_main_thread(move || unsafe {
        let window = &*(ns as *const NSWindow);
        let height = window.frame().size.height;
        let list: Vec<String> = [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
            .into_iter()
            .filter_map(|b| window.standardWindowButton(b))
            .map(|b| {
                let f = b.convertRect_toView(b.bounds(), None);
                format!("{:.1},{:.1} {:.1}x{:.1}", f.origin.x, height - f.origin.y - f.size.height, f.size.width, f.size.height)
            })
            .collect();
        let _ = tx.send(if list.is_empty() { "none".to_string() } else { list.join(" | ") });
    });
    rx.recv_timeout(Duration::from_secs(5)).unwrap_or_else(|_| "timeout".into())
}

/// Save the web content of a window as PNG (WKWebView snapshot; native window parts are not included).
fn snapshot(w: &WebviewWindow, path: &str) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let path = path.to_string();
    w.with_webview(move |pv| unsafe {
        let wv = &*(pv.inner() as *const WKWebView);
        let tx = tx.clone();
        let path = path.clone();
        let done = RcBlock::new(move |img: *mut NSImage, _err: *mut NSError| {
            let r = if img.is_null() { Err("snapshot failed".to_string()) } else { save_png(&*img, &path) };
            let _ = tx.send(r);
        });
        wv.takeSnapshotWithConfiguration_completionHandler(None, &done);
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(20)).map_err(|_| "snapshot timeout".to_string())?
}

fn save_png(img: &NSImage, path: &str) -> Result<(), String> {
    let tiff = img.TIFFRepresentation().ok_or("no image data")?;
    let rep: Retained<NSBitmapImageRep> = NSBitmapImageRep::imageRepWithData(&tiff).ok_or("no bitmap")?;
    let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }.ok_or("png encoding failed")?;
    std::fs::write(path, png.to_vec()).map_err(|e| e.to_string())
}
