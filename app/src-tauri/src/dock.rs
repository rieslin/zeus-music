//! Taskbar player strip (Windows). Windows 11 offers no API for putting controls into the taskbar,
//! so, like other taskbar lyric and media widgets, this places a small transparent, always-on-top
//! tool window over the empty left part of the taskbar. That part is free when the taskbar icons
//! are centred (the Windows 11 default). The strip hides while a full-screen program is in front,
//! while the taskbar is auto-hidden or left-aligned, and when nothing is queued.

use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Listener, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GetClassNameW, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, SetWindowLongPtrW, SetWindowPos,
    EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WINEVENT_OUTOFCONTEXT,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

const WIDTH: f64 = 340.0; // logical pixels
const MARGIN: f64 = 12.0;

static ENABLED: AtomicBool = AtomicBool::new(false);
static HAS_TRACK: AtomicBool = AtomicBool::new(false);
static DOCK_HWND: AtomicIsize = AtomicIsize::new(0);
static SHOWN: AtomicBool = AtomicBool::new(false);
static LAST_RECT: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);
static LAST_LIGHT: Mutex<Option<bool>> = Mutex::new(None);
static STARTED: OnceLock<()> = OnceLock::new();

fn test_offscreen() -> bool {
    std::env::var_os("ZEUS_TEST_OFFSCREEN").is_some()
}

/// Turn the strip on or off. Must be called from an async command (it may build a window).
pub fn set_enabled(app: &AppHandle, on: bool, has_track: bool) -> Result<(), String> {
    ENABLED.store(on, Ordering::SeqCst);
    HAS_TRACK.store(has_track, Ordering::SeqCst);
    if on && app.get_webview_window("dock").is_none() {
        create(app)?;
    }
    start(app);
    let h = app.clone();
    let _ = app.run_on_main_thread(move || update(&h));
    Ok(())
}

pub fn taskbar_is_light() -> bool {
    reg_dword(w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"), w!("SystemUsesLightTheme")) == Some(1)
}

fn create(app: &AppHandle) -> Result<(), String> {
    let mut b = WebviewWindowBuilder::new(app, "dock", WebviewUrl::App("dock.html".into()))
        .title(crate::i18n::tr("ZEUS MUSiC 任务栏播放条", "ZEUS MUSiC Taskbar Player"))
        .inner_size(WIDTH, 48.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focusable(false)
        .initialization_script(crate::i18n::init_script())
        .visible(false);
    if test_offscreen() {
        b = b.position(-32000.0, -32000.0);
    }
    if let Some(dir) = crate::test_webview_dir(app) {
        b = b.data_directory(dir);
    }
    let w = b.build().map_err(|e| e.to_string())?;
    if let Ok(h) = w.hwnd() {
        let hwnd = HWND(h.0 as _);
        DOCK_HWND.store(h.0 as isize, Ordering::SeqCst);
        unsafe {
            // A tool window: excluded from Alt+Tab and never activated
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) as isize);
        }
    }
    Ok(())
}

fn start(app: &AppHandle) {
    if STARTED.set(()).is_err() {
        return;
    }
    app.listen("player:state", |e| {
        if let Ok(v) = serde_json::from_str::<Value>(e.payload()) {
            HAS_TRACK.store(v["index"].is_number(), Ordering::SeqCst);
        }
    });
    // Clicking the taskbar raises it above the strip; put the strip back on top right away.
    let _ = app.run_on_main_thread(|| unsafe {
        let _ = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(on_foreground), 0, 0, WINEVENT_OUTOFCONTEXT);
    });
    let handle = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(400));
        let h = handle.clone();
        if handle.run_on_main_thread(move || update(&h)).is_err() {
            break;
        }
    });
}

unsafe extern "system" fn on_foreground(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
    raise();
}

fn raise() {
    let h = DOCK_HWND.load(Ordering::SeqCst);
    if h != 0 && SHOWN.load(Ordering::SeqCst) && !test_offscreen() {
        unsafe {
            let _ = SetWindowPos(HWND(h as _), Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}

fn update(app: &AppHandle) {
    let Some(w) = app.get_webview_window("dock") else { return };
    let want = ENABLED.load(Ordering::SeqCst) && HAS_TRACK.load(Ordering::SeqCst);

    let light = taskbar_is_light();
    let mut last = LAST_LIGHT.lock().unwrap();
    if *last != Some(light) {
        *last = Some(light);
        let _ = app.emit_to("dock", "dock:theme", light);
    }
    drop(last);

    if test_offscreen() {
        if want {
            let _ = w.set_position(PhysicalPosition::new(-32000, -32000));
            if !SHOWN.swap(true, Ordering::SeqCst) {
                let _ = w.show();
            }
        } else if SHOWN.swap(false, Ordering::SeqCst) {
            let _ = w.hide();
        }
        return;
    }

    match (want, placement()) {
        (true, Some(rect)) => {
            let mut last = LAST_RECT.lock().unwrap();
            if *last != Some(rect) {
                *last = Some(rect);
                let _ = w.set_size(PhysicalSize::new(rect.2 as u32, rect.3 as u32));
                let _ = w.set_position(PhysicalPosition::new(rect.0, rect.1));
            }
            drop(last);
            if !SHOWN.swap(true, Ordering::SeqCst) {
                let _ = w.show();
            }
            raise();
        }
        _ => {
            if SHOWN.swap(false, Ordering::SeqCst) {
                let _ = w.hide();
            }
        }
    }
}

/// Where the strip goes, in physical pixels: the left end of the primary taskbar.
fn placement() -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let tb = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()).ok()?;
        let mut r = RECT::default();
        GetWindowRect(tb, &mut r).ok()?;
        let mon = MonitorFromWindow(tb, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(mon, &mut mi).as_bool() {
            return None;
        }
        let m = mi.rcMonitor;
        let height = r.bottom - r.top;
        // Only a visible taskbar along the bottom edge with centred icons leaves room on the left.
        if r.right - r.left < height * 4 || r.top >= m.bottom - 2 || r.bottom < m.bottom - 2 {
            return None;
        }
        if reg_dword(w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced"), w!("TaskbarAl")) == Some(0) {
            return None;
        }
        if fullscreen_in_front(m) {
            return None;
        }
        let scale = GetDpiForWindow(tb).max(96) as f64 / 96.0;
        Some((r.left + (MARGIN * scale).round() as i32, r.top, (WIDTH * scale).round() as i32, height))
    }
}

fn fullscreen_in_front(m: RECT) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return false;
        }
        let mut name = [0u16; 64];
        let n = GetClassNameW(fg, &mut name) as usize;
        let class = String::from_utf16_lossy(&name[..n.min(64)]);
        if matches!(class.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") {
            return false;
        }
        let mut r = RECT::default();
        if GetWindowRect(fg, &mut r).is_err() {
            return false;
        }
        r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom
    }
}

#[cfg(test)]
mod tests {
    /// Prints where the strip would go on this machine, without creating any window.
    #[test]
    fn placement_on_this_machine() {
        println!("placement (physical x, y, w, h): {:?}", super::placement());
        println!("taskbar light: {}", super::taskbar_is_light());
    }
}

fn reg_dword(path: PCWSTR, name: PCWSTR) -> Option<u32> {
    let mut data: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let rc = unsafe { RegGetValueW(HKEY_CURRENT_USER, path, name, RRF_RT_REG_DWORD, None, Some(&mut data as *mut u32 as *mut _), Some(&mut size)) };
    if rc.is_ok() { Some(data) } else { None }
}
