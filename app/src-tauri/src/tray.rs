//! Windows notification area icon: a click brings the player forward, a right-click opens the
//! play controls; the tooltip names the current track. The counterpart of the macOS menu bar item.

use crate::i18n::tr;
use crate::player::Cmd;
use crate::AppState;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Listener, Manager, Wry};

const PLAY: &str = "playback.play";
const PAUSE: &str = "playback.pause";
const NEXT: &str = "playback.next";
const PREV: &str = "playback.previous";
const SHOW: &str = "menu.show-zeus-music";
const QUIT: &str = "menu.quit-zeus-music";
/// Windows cuts notification area tooltips at 127 characters.
const TIP_MAX: usize = 120;

struct Tray {
    icon: TrayIcon<Wry>,
    toggle: MenuItem<Wry>,
    /// Next, previous, show and quit: relabelled when the language changes
    fixed: [MenuItem<Wry>; 4],
    last: Option<(Option<String>, bool)>,
}

static TRAY: Mutex<Option<Tray>> = Mutex::new(None);

/// Called from setup (main thread).
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "zm-toggle", tr(PLAY), true, None::<&str>)?;
    let next = MenuItem::with_id(app, "zm-next", tr(NEXT), true, None::<&str>)?;
    let prev = MenuItem::with_id(app, "zm-prev", tr(PREV), true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let show = MenuItem::with_id(app, "zm-show", tr(SHOW), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "zm-quit", tr(QUIT), true, None::<&str>)?;
    let items: [&dyn tauri::menu::IsMenuItem<Wry>; 6] = [&toggle, &next, &prev, &sep, &show, &quit];
    let menu = Menu::with_items(app, &items)?;
    let mut b = TrayIconBuilder::with_id("tray")
        .tooltip("ZEUS MUSiC")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| on_menu(app, e.id().as_ref()))
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                crate::bring_forward(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    let icon = b.build(app)?;
    *TRAY.lock().unwrap() = Some(Tray { icon, toggle, fixed: [next, prev, show, quit], last: None });
    let h = app.clone();
    app.listen_any("player:state", move |_| refresh(&h));
    refresh(app);
    Ok(())
}

fn on_menu(app: &AppHandle, id: &str) {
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

/// The interface language changed: menu items in the new language.
pub fn relabel(app: &AppHandle) {
    if let Some(tray) = TRAY.lock().unwrap().as_mut() {
        for (item, key) in tray.fixed.iter().zip([NEXT, PREV, SHOW, QUIT]) {
            let _ = item.set_text(tr(key));
        }
        tray.last = None;
    }
    refresh(app);
}

/// Follow the player: current track in the tooltip, Play or Pause in the menu.
fn refresh(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let snap = state.player.snapshot();
    let track = snap.index.and_then(|i| snap.queue.get(i));
    let title = track.map(|t| t.title.clone());
    let playing = snap.playing;
    let mut tray = TRAY.lock().unwrap();
    let Some(tray) = tray.as_mut() else { return };
    if tray.last.as_ref() == Some(&(title.clone(), playing)) {
        return;
    }
    tray.last = Some((title, playing));
    let tip = track.map(|t| format!("{} · {}", t.title, t.artist)).unwrap_or_else(|| "ZEUS MUSiC".into());
    let tip = if tip.chars().count() > TIP_MAX { format!("{}…", tip.chars().take(TIP_MAX - 1).collect::<String>()) } else { tip };
    let _ = tray.icon.set_tooltip(Some(tip));
    let _ = tray.toggle.set_text(tr(if playing { PAUSE } else { PLAY }));
}
