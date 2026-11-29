//! Windows taskbar: previous, play/pause and next buttons in the thumbnail toolbar of the
//! app's taskbar button, for both the main window and the mini player, so playback stays
//! controllable when either is minimised.

use crate::i18n::tr;
use crate::player::{Cmd, PlayerHandle};
use std::cell::RefCell;
use std::sync::OnceLock;
use tauri::{AppHandle, Listener, Manager, WebviewWindow};
use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{DefSubclassProc, ITaskbarList3, SetWindowSubclass, TaskbarList, THBF_ENABLED, THBN_CLICKED, THB_FLAGS, THB_ICON, THB_TOOLTIP, THUMBBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{CreateIconIndirect, RegisterWindowMessageW, HICON, ICONINFO, WM_COMMAND};

const ID_PREV: u32 = 1;
const ID_TOGGLE: u32 = 2;
const ID_NEXT: u32 = 3;

static PLAYER: OnceLock<PlayerHandle> = OnceLock::new();
static BUTTON_CREATED: OnceLock<u32> = OnceLock::new();
static LISTENING: OnceLock<()> = OnceLock::new();

#[derive(Clone, Copy)]
enum Glyph {
    Prev,
    Play,
    Pause,
    Next,
}

struct Taskbar {
    list: ITaskbarList3,
    windows: Vec<(isize, bool)>, // hwnd, buttons added
    playing: bool,
}

thread_local! {
    static TASKBAR: RefCell<Option<Taskbar>> = const { RefCell::new(None) };
}

/// Call on the main thread right after a window is built.
pub fn install(app: &AppHandle, win: &WebviewWindow) {
    let Ok(h) = win.hwnd() else { return };
    let hwnd = h.0 as isize;
    if let Some(state) = app.try_state::<crate::AppState>() {
        let _ = PLAYER.set(state.player.clone());
    }
    let msg = *BUTTON_CREATED.get_or_init(|| unsafe { RegisterWindowMessageW(w!("TaskbarButtonCreated")) });
    let _ = msg;
    TASKBAR.with(|tb| {
        let mut tb = tb.borrow_mut();
        if tb.is_none() {
            let list: Option<ITaskbarList3> = unsafe { CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER).ok() };
            if let Some(list) = list {
                unsafe {
                    let _ = list.HrInit();
                }
                *tb = Some(Taskbar { list, windows: Vec::new(), playing: false });
            }
        }
        if let Some(t) = tb.as_mut() {
            t.windows.retain(|(w, _)| *w != hwnd);
            t.windows.push((hwnd, false));
        }
    });
    unsafe {
        let _ = SetWindowSubclass(HWND(hwnd as *mut _), Some(subclass), 0x5a45, 0);
    }
    // The taskbar button may already exist; try now, and again when Windows says it is ready.
    add_buttons(hwnd);

    if LISTENING.set(()).is_ok() {
        let handle = app.clone();
        app.listen("player:state", move |event| {
            let playing = serde_json::from_str::<serde_json::Value>(event.payload())
                .ok()
                .and_then(|v| v["playing"].as_bool())
                .unwrap_or(false);
            let _ = handle.run_on_main_thread(move || set_playing(playing));
        });
    }
}

fn add_buttons(hwnd: isize) {
    TASKBAR.with(|tb| {
        let mut tb = tb.borrow_mut();
        let Some(t) = tb.as_mut() else { return };
        let playing = t.playing;
        let Some(entry) = t.windows.iter_mut().find(|(w, _)| *w == hwnd) else { return };
        if entry.1 {
            return;
        }
        let buttons = buttons(hwnd, playing);
        if unsafe { t.list.ThumbBarAddButtons(HWND(hwnd as *mut _), &buttons) }.is_ok() {
            entry.1 = true;
        }
    });
}

fn set_playing(playing: bool) {
    TASKBAR.with(|tb| {
        let mut tb = tb.borrow_mut();
        let Some(t) = tb.as_mut() else { return };
        if t.playing == playing {
            return;
        }
        t.playing = playing;
        for (hwnd, added) in &t.windows {
            if *added {
                let toggle = [toggle_button(*hwnd, playing)];
                unsafe {
                    let _ = t.list.ThumbBarUpdateButtons(HWND(*hwnd as *mut _), &toggle);
                }
            }
        }
    });
}

/// The interface language changed: tooltips in the new language. Main thread.
pub fn relabel() {
    TASKBAR.with(|tb| {
        let tb = tb.borrow();
        let Some(t) = tb.as_ref() else { return };
        for (hwnd, added) in &t.windows {
            if *added {
                unsafe {
                    let _ = t.list.ThumbBarUpdateButtons(HWND(*hwnd as *mut _), &buttons(*hwnd, t.playing));
                }
            }
        }
    });
}

fn buttons(hwnd: isize, playing: bool) -> [THUMBBUTTON; 3] {
    [
        button(hwnd, ID_PREV, Glyph::Prev, tr("playback.previous")),
        toggle_button(hwnd, playing),
        button(hwnd, ID_NEXT, Glyph::Next, tr("playback.next")),
    ]
}

fn toggle_button(hwnd: isize, playing: bool) -> THUMBBUTTON {
    if playing { button(hwnd, ID_TOGGLE, Glyph::Pause, tr("playback.pause")) } else { button(hwnd, ID_TOGGLE, Glyph::Play, tr("playback.play")) }
}

fn button(hwnd: isize, id: u32, glyph: Glyph, tip: &str) -> THUMBBUTTON {
    let mut sz = [0u16; 260];
    for (i, c) in tip.encode_utf16().take(259).enumerate() {
        sz[i] = c;
    }
    let dpi = unsafe { GetDpiForWindow(HWND(hwnd as *mut _)) }.max(96);
    THUMBBUTTON {
        dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
        iId: id,
        iBitmap: 0,
        hIcon: make_icon(glyph, (16 * dpi / 96) as i32),
        szTip: sz,
        dwFlags: THBF_ENABLED,
    }
}

unsafe extern "system" fn subclass(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
    if Some(&msg) == BUTTON_CREATED.get() {
        // Windows rebuilds the taskbar button whenever the window is shown again (for example after
        // the mini player hands back to the main window); the thumbnail buttons must be added anew.
        let h = hwnd.0 as isize;
        TASKBAR.with(|tb| {
            if let Some(t) = tb.borrow_mut().as_mut() {
                if let Some(e) = t.windows.iter_mut().find(|(w, _)| *w == h) {
                    e.1 = false;
                }
            }
        });
        add_buttons(h);
    } else if msg == WM_COMMAND && ((wparam.0 >> 16) & 0xffff) as u32 == THBN_CLICKED {
        let cmd = match (wparam.0 & 0xffff) as u32 {
            ID_PREV => Some(Cmd::Prev),
            ID_TOGGLE => Some(Cmd::Toggle),
            ID_NEXT => Some(Cmd::Next),
            _ => None,
        };
        if let (Some(cmd), Some(p)) = (cmd, PLAYER.get()) {
            p.send(cmd);
            return LRESULT(0);
        }
    }
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

/// Draw a white glyph with 4x4 supersampling into a 32-bit icon.
fn make_icon(glyph: Glyph, size: i32) -> HICON {
    let n = size.max(16) as usize;
    let mut px = vec![0u8; n * n * 4];
    let inside = |x: f32, y: f32| -> bool {
        let tri = |a: (f32, f32), b: (f32, f32), c: (f32, f32)| {
            let s = |p: (f32, f32), q: (f32, f32)| (x - q.0) * (p.1 - q.1) - (p.0 - q.0) * (y - q.1);
            let (d1, d2, d3) = (s(a, b), s(b, c), s(c, a));
            !((d1 < 0.0 || d2 < 0.0 || d3 < 0.0) && (d1 > 0.0 || d2 > 0.0 || d3 > 0.0))
        };
        let rect = |x0: f32, x1: f32, y0: f32, y1: f32| x >= x0 && x <= x1 && y >= y0 && y <= y1;
        match glyph {
            Glyph::Play => tri((0.30, 0.18), (0.30, 0.82), (0.84, 0.5)),
            Glyph::Pause => rect(0.24, 0.42, 0.18, 0.82) || rect(0.58, 0.76, 0.18, 0.82),
            Glyph::Next => tri((0.16, 0.2), (0.16, 0.8), (0.64, 0.5)) || rect(0.68, 0.82, 0.2, 0.8),
            Glyph::Prev => tri((0.84, 0.2), (0.84, 0.8), (0.36, 0.5)) || rect(0.18, 0.32, 0.2, 0.8),
        }
    };
    for py in 0..n {
        for pxl in 0..n {
            let mut hits = 0;
            for sy in 0..4 {
                for sx in 0..4 {
                    let x = (pxl as f32 + (sx as f32 + 0.5) / 4.0) / n as f32;
                    let y = (py as f32 + (sy as f32 + 0.5) / 4.0) / n as f32;
                    if inside(x, y) {
                        hits += 1;
                    }
                }
            }
            let a = (hits * 255 / 16) as u8;
            let i = (py * n + pxl) * 4;
            px[i..i + 4].copy_from_slice(&[a, a, a, a]); // premultiplied white, BGRA
        }
    }
    unsafe {
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: n as i32,
            biHeight: -(n as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let Ok(color) = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) else { return HICON::default() };
        std::ptr::copy_nonoverlapping(px.as_ptr(), bits as *mut u8, px.len());
        let mask_bits = vec![0u8; n.div_ceil(16) * 2 * n];
        let mask = CreateBitmap(n as i32, n as i32, 1, 1, Some(mask_bits.as_ptr() as *const _));
        let ii = ICONINFO { fIcon: true.into(), xHotspot: 0, yHotspot: 0, hbmMask: mask, hbmColor: color };
        let icon = CreateIconIndirect(&ii).unwrap_or_default();
        let _ = DeleteObject(HGDIOBJ(color.0));
        let _ = DeleteObject(HGDIOBJ(mask.0));
        icon
    }
}
