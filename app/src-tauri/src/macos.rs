//! macOS integration, the counterpart of the Windows taskbar strip and thumbnail buttons:
//! - the menu bar item shows the app's note icon and the current title; a click opens a small
//!   player panel below it, a right-click a menu with the play controls;
//! - the Dock icon's menu lists the current track and the play controls;
//! - the borderless mini player gets rounded corners and can go to the Dock.

use crate::i18n::tr;
use crate::player::Cmd;
use crate::{test_builder, AppState};
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSColor, NSWindow, NSWindowStyleMask};
use muda::ContextMenu;
use std::cell::RefCell;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Listener, LogicalPosition, Manager, Rect, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

const PANEL_W: f64 = 300.0;
const PANEL_H: f64 = 134.0;
/// Longest title shown in the menu bar, in characters.
const TITLE_MAX: usize = 22;

struct Tray {
    icon: TrayIcon<Wry>,
    toggle: MenuItem<Wry>,
    /// Next, previous, show and quit: relabelled when the language changes
    fixed: [MenuItem<Wry>; 4],
    last: Option<(Option<String>, bool)>,
}

static TRAY: Mutex<Option<Tray>> = Mutex::new(None);
static PANEL_HIDDEN_AT: Mutex<Option<Instant>> = Mutex::new(None);

thread_local! {
    /// Dock menu, its two changing items (now playing, play or pause) and next and previous; AppKit objects, kept on the main thread.
    static DOCK: RefCell<Option<(muda::Menu, muda::MenuItem, muda::MenuItem, [muda::MenuItem; 2])>> = const { RefCell::new(None) };
}

/// Menu bar item, panel and Dock menu. Called from setup (main thread).
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    build_panel(app)?;
    menubar(app)?;
    dock_menu();
    let h = app.clone();
    app.listen_any("player:state", move |_| refresh(&h));
    refresh(app);
    Ok(())
}

/// Settings switch: menu bar item shown or hidden.
pub fn set_menubar(app: &AppHandle, on: bool) {
    if let Some(t) = TRAY.lock().unwrap().as_ref() {
        let _ = t.icon.set_visible(on);
    }
    if !on {
        hide_panel(app);
    }
}

pub fn on_menu(app: &AppHandle, id: &str) {
    let Some(state) = app.try_state::<AppState>() else { return };
    match id {
        "zm-toggle" => state.player.send(Cmd::Toggle),
        "zm-next" => state.player.send(Cmd::Next),
        "zm-prev" => state.player.send(Cmd::Prev),
        "zm-show" => crate::bring_forward(app),
        "zm-quit" => crate::quit(app),
        _ => {}
    }
}

/* ---------- Menu bar item ---------- */

const PLAY: (&str, &str) = ("播放", "Play");
const PAUSE: (&str, &str) = ("暂停", "Pause");
const NEXT: (&str, &str) = ("下一首", "Next");
const PREV: (&str, &str) = ("上一首", "Previous");
const SHOW: (&str, &str) = ("显示 ZEUS MUSiC", "Show ZEUS MUSiC");
const QUIT: (&str, &str) = ("退出 ZEUS MUSiC", "Quit ZEUS MUSiC");
const IDLE: (&str, &str) = ("尚未播放", "Not Playing");

fn t((zh, en): (&'static str, &'static str)) -> &'static str {
    tr(zh, en)
}

fn menubar(app: &AppHandle) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "zm-toggle", t(PLAY), true, None::<&str>)?;
    let next = MenuItem::with_id(app, "zm-next", t(NEXT), true, None::<&str>)?;
    let prev = MenuItem::with_id(app, "zm-prev", t(PREV), true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let show = MenuItem::with_id(app, "zm-show", t(SHOW), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "zm-quit", t(QUIT), true, None::<&str>)?;
    let items: [&dyn tauri::menu::IsMenuItem<Wry>; 6] = [&toggle, &next, &prev, &sep, &show, &quit];
    let menu = Menu::with_items(app, &items)?;
    let icon = TrayIconBuilder::with_id("menubar")
        .icon(Image::from_bytes(include_bytes!("../icons/menubar.png"))?)
        .icon_as_template(true)
        .tooltip("ZEUS MUSiC")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = e {
                toggle_panel(tray.app_handle(), rect);
            }
        })
        .build(app)?;
    *TRAY.lock().unwrap() = Some(Tray { icon, toggle, fixed: [next, prev, show, quit], last: None });
    Ok(())
}

/// The interface language changed: menu items in the new language.
pub fn relabel(app: &AppHandle) {
    if let Some(tray) = TRAY.lock().unwrap().as_mut() {
        for (item, text) in tray.fixed.iter().zip([NEXT, PREV, SHOW, QUIT]) {
            let _ = item.set_text(t(text));
        }
        tray.last = None;
    }
    let _ = app.run_on_main_thread(|| {
        DOCK.with(|d| {
            if let Some((_, _, _, [next, prev])) = d.borrow().as_ref() {
                next.set_text(t(NEXT));
                prev.set_text(t(PREV));
            }
        })
    });
    refresh(app);
}

/// Follow the player: title in the menu bar, Play or Pause in both menus, current track in the Dock menu.
fn refresh(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let snap = state.player.snapshot();
    let track = snap.index.and_then(|i| snap.queue.get(i));
    let title = track.map(|t| t.title.clone());
    let playing = snap.playing;
    {
        let mut tray = TRAY.lock().unwrap();
        let Some(tray) = tray.as_mut() else { return };
        if tray.last.as_ref() == Some(&(title.clone(), playing)) {
            return;
        }
        tray.last = Some((title.clone(), playing));
        let _ = tray.icon.set_title(title.as_deref().map(short));
        let tip = track.map(|t| format!("{} · {}", t.title, t.artist)).unwrap_or_else(|| "ZEUS MUSiC".into());
        let _ = tray.icon.set_tooltip(Some(tip));
        let _ = tray.toggle.set_text(t(if playing { PAUSE } else { PLAY }));
    }
    let now = track.map(|t| format!("{} · {}", t.title, t.artist)).unwrap_or_else(|| t(IDLE).into());
    let _ = app.run_on_main_thread(move || {
        DOCK.with(|d| {
            if let Some((_, now_item, toggle, _)) = d.borrow().as_ref() {
                now_item.set_text(&now);
                toggle.set_text(t(if playing { PAUSE } else { PLAY }));
            }
        })
    });
}

fn short(title: &str) -> String {
    if title.chars().count() <= TITLE_MAX {
        title.to_string()
    } else {
        format!("{}…", title.chars().take(TITLE_MAX - 1).collect::<String>().trim_end())
    }
}

/* ---------- Panel below the menu bar item ---------- */

pub fn build_panel(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let b = WebviewWindowBuilder::new(app, "menubar", WebviewUrl::App("menubar.html".into()))
        .title("ZEUS MUSiC")
        .inner_size(PANEL_W, PANEL_H)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .focused(false)
        .initialization_script(crate::i18n::init_script())
        .background_color(tauri::window::Color(24, 24, 24, 255));
    let w = test_builder(app, b).build()?;
    round(&w, 10.0, false);
    Ok(w)
}

fn toggle_panel(app: &AppHandle, rect: Rect) {
    let Some(w) = app.get_webview_window("menubar") else { return };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    // The click that closed the panel (by taking the focus away) must not open it again.
    if PANEL_HIDDEN_AT.lock().unwrap().is_some_and(|t| t.elapsed() < Duration::from_millis(300)) {
        return;
    }
    let scale = w.scale_factor().unwrap_or(2.0);
    let pos = rect.position.to_logical::<f64>(scale);
    let size = rect.size.to_logical::<f64>(scale);
    let mut x = pos.x + size.width / 2.0 - PANEL_W / 2.0;
    let y = pos.y + size.height + 6.0;
    if let Ok(Some(m)) = app.monitor_from_point(pos.x * scale, pos.y * scale) {
        let mp = m.position().to_logical::<f64>(m.scale_factor());
        let ms = m.size().to_logical::<f64>(m.scale_factor());
        x = x.clamp(mp.x + 8.0, mp.x + ms.width - PANEL_W - 8.0);
    }
    let _ = w.set_position(LogicalPosition::new(x, y));
    let _ = w.show();
    let _ = w.set_focus();
}

pub fn panel_blurred(w: &tauri::Window) {
    if crate::test_offscreen() {
        return;
    }
    let _ = w.hide();
    *PANEL_HIDDEN_AT.lock().unwrap() = Some(Instant::now());
}

pub fn hide_panel(app: &AppHandle) {
    if !crate::test_offscreen() {
        if let Some(w) = app.get_webview_window("menubar") {
            let _ = w.hide();
        }
    }
}

/* ---------- Dock menu ---------- */

/// Dock icon menu. Tauri has no API for it, so the app delegate gets `applicationDockMenu:`.
fn dock_menu() {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let menu = muda::Menu::new();
    let now = muda::MenuItem::with_id("zm-now", t(IDLE), false, None);
    let toggle = muda::MenuItem::with_id("zm-toggle", t(PLAY), true, None);
    let next = muda::MenuItem::with_id("zm-next", t(NEXT), true, None);
    let prev = muda::MenuItem::with_id("zm-prev", t(PREV), true, None);
    let sep = muda::PredefinedMenuItem::separator();
    let items: [&dyn muda::IsMenuItem; 5] = [&now, &sep, &toggle, &next, &prev];
    let _ = menu.append_items(&items);
    DOCK.with(|d| *d.borrow_mut() = Some((menu, now, toggle, [next, prev])));
    unsafe {
        let ns_app = objc2_app_kit::NSApplication::sharedApplication(mtm);
        let delegate: *mut AnyObject = msg_send![&*ns_app, delegate];
        if delegate.is_null() {
            return;
        }
        let class = objc2::ffi::object_getClass(delegate) as *mut AnyClass;
        let imp: Imp = std::mem::transmute(dock_menu_imp as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut AnyObject);
        objc2::ffi::class_addMethod(class, sel!(applicationDockMenu:), imp, c"@@:@".as_ptr());
        // AppKit caches which delegate methods exist when the delegate is set.
        let _: () = msg_send![&*ns_app, setDelegate: delegate];
    }
}

unsafe extern "C-unwind" fn dock_menu_imp(_this: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> *mut AnyObject {
    DOCK.with(|d| d.borrow().as_ref().map(|(m, ..)| m.ns_menu() as *mut AnyObject).unwrap_or(std::ptr::null_mut()))
}

/* ---------- Window styling ---------- */

/// Mini player: rounded corners, and the minimize button sends it to the Dock.
pub fn style_mini(w: &WebviewWindow) {
    round(w, 12.0, true);
}

/// Rounded corners for a borderless window: clear window background, clipped content, shadow.
fn round(w: &WebviewWindow, radius: f64, miniaturizable: bool) {
    let Ok(ns) = w.ns_window() else { return };
    let ns = ns as usize;
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = w.run_on_main_thread(move || unsafe {
        let window = &*(ns as *const NSWindow);
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
        if let Some(view) = window.contentView() {
            view.setWantsLayer(true);
            if let Some(layer) = view.layer() {
                layer.setCornerRadius(radius);
                layer.setMasksToBounds(true);
            }
        }
        if miniaturizable {
            window.setStyleMask(window.styleMask() | NSWindowStyleMask::Miniaturizable);
        }
        // A test window stays invisible, shadow included.
        window.setHasShadow(!crate::test_offscreen());
        window.invalidateShadow();
        let _ = tx.send(());
    });
    if MainThreadMarker::new().is_none() {
        let _ = rx.recv_timeout(Duration::from_secs(5));
    }
}

/* ---------- Output devices ---------- */

#[repr(C)]
struct PropertyAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyData(object: u32, address: *const PropertyAddress, qualifier_size: u32, qualifier: *const std::ffi::c_void, size: *mut u32, data: *mut std::ffi::c_void) -> i32;
}

const fn four(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

/// Kind of output for a Core Audio device (by its UID, which is what cpal reports as the device id).
pub fn transport_kind(uid: &str) -> &'static str {
    let uid = objc2_foundation::NSString::from_str(uid);
    let uid_ref: *const objc2_foundation::NSString = &*uid;
    let mut device: u32 = 0;
    let mut size = 4u32;
    // kAudioHardwarePropertyTranslateUIDToDevice on the system object
    let address = PropertyAddress { selector: four(b"uidd"), scope: four(b"glob"), element: 0 };
    let status = unsafe {
        AudioObjectGetPropertyData(1, &address, std::mem::size_of::<*const std::ffi::c_void>() as u32, &uid_ref as *const _ as *const std::ffi::c_void, &mut size, &mut device as *mut u32 as *mut std::ffi::c_void)
    };
    if status != 0 || device == 0 {
        return "other";
    }
    let mut transport: u32 = 0;
    let mut size = 4u32;
    // kAudioDevicePropertyTransportType
    let address = PropertyAddress { selector: four(b"tran"), scope: four(b"glob"), element: 0 };
    let status = unsafe { AudioObjectGetPropertyData(device, &address, 0, std::ptr::null(), &mut size, &mut transport as *mut u32 as *mut std::ffi::c_void) };
    if status != 0 {
        return "other";
    }
    match &transport.to_be_bytes() {
        b"bltn" => "builtin",
        b"blue" | b"blea" => "bluetooth",
        b"airp" => "airplay",
        b"usb " => "usb",
        b"hdmi" | b"dprt" => "display",
        b"virt" | b"aggr" | b"auto" => "virtual",
        _ => "other",
    }
}
