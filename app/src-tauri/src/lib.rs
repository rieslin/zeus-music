mod api;
mod appconfig;
mod config;
#[cfg(windows)]
mod dock;
mod i18n;
#[cfg(target_os = "ios")]
mod ios;
mod lyrics;
#[cfg(target_os = "macos")]
mod macos;
mod player;
mod stream;
#[cfg(windows)]
mod taskbar;
#[cfg(target_os = "macos")]
mod testkit;
#[cfg(windows)]
mod tray;

use api::{Session, SessionInfo};
use player::{Cmd, PlayerHandle, Snapshot};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
#[cfg(desktop)]
use tauri::WebviewWindow;

pub(crate) struct AppState {
    session: Mutex<Option<Session>>,
    pub(crate) player: PlayerHandle,
    config_dir: PathBuf,
    cache_dir: PathBuf,
    /// One address check at a time; when the last one finished, and the address that set off the
    /// last check after a failure
    checked: Mutex<Checked>,
}

#[derive(Default)]
struct Checked {
    at: Option<Instant>,
    failure: Option<(String, Instant)>,
}

/// Use another address of the same server: the player, the open windows and later requests follow.
fn use_session(app: &AppHandle, session: Session) {
    let state = app.state::<AppState>();
    *state.session.lock().unwrap() = Some(session.clone());
    state.player.send(Cmd::Session(Some(session.clone())));
    let _ = app.emit("session:changed", session.info());
}

/// Check which address of the server answers and switch to it. `failed` names the address a request
/// just failed at: when another caller has already moved away from it, or has checked it a moment
/// ago, no new check runs (requests that fail together share one check). Returns the session in use.
pub(crate) fn reconnect(app: &AppHandle, failed: Option<&str>) -> Option<Session> {
    let state = app.state::<AppState>();
    let mut checked = state.checked.lock().unwrap();
    let cooldown = appconfig::seconds(appconfig::get().network.recheck_cooldown_seconds);
    let current = state.session.lock().unwrap().clone()?;
    let settled = failed.is_some_and(|f| {
        f != current.server || checked.failure.as_ref().is_some_and(|(addr, t)| addr == f && t.elapsed() < cooldown)
    });
    if current.servers.len() < 2 || settled {
        checked.at = checked.at.or(Some(Instant::now()));
        return Some(current);
    }
    let chosen = current.choose();
    checked.at = Some(Instant::now());
    if let Some(f) = failed {
        checked.failure = Some((f.to_string(), Instant::now()));
    }
    match chosen {
        Ok(server) if server != current.server => {
            let next = current.at(&server);
            use_session(app, next.clone());
            Some(next)
        }
        _ => Some(current),
    }
}

/// While an address other than the preferred one is in use, try the preferred one again now and then.
fn watch_preferred(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(appconfig::seconds(appconfig::get().network.preferred_recheck_seconds).max(std::time::Duration::from_secs(5)));
        let state = app.state::<AppState>();
        let away = state.session.lock().unwrap().as_ref().is_some_and(|s| s.server != s.primary());
        if away {
            reconnect(&app, None);
        }
    });
}

/// Script for every window, run before the page: interface language, configuration, product details.
pub(crate) fn init_script() -> String {
    i18n::init_script() + &appconfig::page_script()
}

pub(crate) fn test_offscreen() -> bool {
    std::env::var_os("ZEUS_TEST_OFFSCREEN").is_some()
}

/// Automated checks keep their own web storage, separate from the regular settings.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn test_webview_dir(app: &AppHandle) -> Option<PathBuf> {
    if !test_offscreen() {
        return None;
    }
    app.path().app_local_data_dir().ok().map(|d| d.join("test-webview"))
}

/// Web storage of test runs on macOS (WKWebView keeps data stores by identifier, not by folder).
#[cfg(target_os = "macos")]
const TEST_STORE: [u8; 16] = *b"zeus-music-tests";

/// Test-mode options for every window: built hidden and far off-screen, without a taskbar or
/// Dock entry and without focus, with web storage of its own.
#[cfg(desktop)]
pub(crate) fn test_builder<'a, M: Manager<tauri::Wry>>(app: &AppHandle, mut b: WebviewWindowBuilder<'a, tauri::Wry, M>) -> WebviewWindowBuilder<'a, tauri::Wry, M> {
    if !test_offscreen() {
        return b;
    }
    b = b.visible(false).position(-32000.0, -32000.0).skip_taskbar(true).focused(false);
    #[cfg(not(target_os = "macos"))]
    if let Some(dir) = test_webview_dir(app) {
        b = b.data_directory(dir);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        b = b.profile_identifier(TEST_STORE).initialization_script(testkit::INIT_SCRIPT);
    }
    b
}

/// Show a test window. It stays invisible: off-screen, and on macOS also fully transparent.
#[cfg(desktop)]
pub(crate) fn test_show(w: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    testkit::conceal(w);
    let _ = w.set_position(tauri::LogicalPosition::new(-32000.0, -32000.0));
    let _ = w.show();
}

/// The stored connection. The first call checks which address answers (the window shows its connecting state meanwhile).
#[tauri::command]
async fn get_session(app: AppHandle) -> Option<SessionInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let first = state.checked.lock().unwrap().at.is_none();
        let session = if first { reconnect(&app, None) } else { state.session.lock().unwrap().clone() };
        session.map(|s| s.info())
    })
    .await
    .ok()
    .flatten()
}

/// After a request failed at `failed` (or the app came back to the foreground, without it):
/// check the addresses again and return the session in use.
#[tauri::command]
async fn recheck_server(app: AppHandle, failed: Option<String>) -> Option<SessionInfo> {
    tauri::async_runtime::spawn_blocking(move || reconnect(&app, failed.as_deref()).map(|s| s.info())).await.ok().flatten()
}

#[tauri::command]
async fn login(state: State<'_, AppState>, servers: Vec<String>, user: String, password: String) -> Result<SessionInfo, String> {
    if api::normalize_servers(&servers).is_empty() || user.trim().is_empty() {
        return Err(i18n::tr("error.enter-the-server-address-and-username").into());
    }
    let dir = state.config_dir.clone();
    let session = tauri::async_runtime::spawn_blocking(move || {
        let s = Session::from_password(&servers, &user, &password);
        let server = s.choose().map_err(|f| f.message)?;
        config::save(&dir, &s)?;
        Ok::<Session, String>(s.at(&server))
    })
    .await
    .map_err(|e| e.to_string())??;
    let info = session.info();
    *state.session.lock().unwrap() = Some(session.clone());
    state.checked.lock().unwrap().at = Some(Instant::now());
    state.player.send(Cmd::Session(Some(session)));
    Ok(info)
}

/// Change the addresses of the server in use, keeping the account. Saved when at least one address
/// answers; `unreachable` lists the addresses that did not.
#[tauri::command]
async fn set_servers(app: AppHandle, servers: Vec<String>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let current = state.session.lock().unwrap().clone().ok_or(i18n::tr("error.not-connected-to-a-music-server"))?;
        let servers = api::normalize_servers(&servers);
        if servers.is_empty() {
            return Err(i18n::tr("error.enter-the-server-address").to_string());
        }
        let mut next = Session { servers: servers.clone(), ..current.clone() };
        let results = next.check_all();
        let Some(k) = results.iter().position(Result::is_ok) else {
            let f = results.iter().filter_map(|r| r.as_ref().err()).find(|f| f.answered).or_else(|| results[0].as_ref().err());
            return Err(f.map(|f| f.message.clone()).unwrap_or_default());
        };
        next.server = servers[k].clone();
        config::replace(&state.config_dir, &current, &next)?;
        state.checked.lock().unwrap().at = Some(Instant::now());
        use_session(&app, next.clone());
        let unreachable: Vec<&String> = servers.iter().zip(&results).filter(|(_, r)| r.is_err()).map(|(s, _)| s).collect();
        Ok(serde_json::json!({ "session": next.info(), "unreachable": unreachable }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn logout(state: State<AppState>) -> Result<(), String> {
    let mut s = state.session.lock().unwrap();
    config::clear(&state.config_dir, s.as_ref())?;
    *s = None;
    state.player.send(Cmd::Session(None));
    Ok(())
}

#[tauri::command]
fn player(state: State<AppState>, cmd: Cmd) {
    state.player.send(cmd);
}

#[tauri::command]
fn player_snapshot(state: State<AppState>) -> Snapshot {
    state.player.snapshot()
}

#[tauri::command]
async fn lyrics(state: State<'_, AppState>, query: lyrics::Query) -> Result<Option<lyrics::Lyrics>, String> {
    let session = state.session.lock().unwrap().clone().ok_or(i18n::tr("error.not-connected-to-a-music-server"))?;
    let dir = state.cache_dir.join("lyrics");
    tauri::async_runtime::spawn_blocking(move || lyrics::fetch(&session, &dir, &query)).await.map_err(|e| e.to_string())?
}

/// The interface language (the pages decide it): native messages, menus and taskbar buttons follow.
#[tauri::command]
fn set_language(app: AppHandle, english: bool) {
    if i18n::english() == english {
        return;
    }
    i18n::set_english(english);
    #[cfg(target_os = "macos")]
    if !test_offscreen() {
        macos::relabel(&app);
    }
    #[cfg(windows)]
    {
        let _ = app.run_on_main_thread(taskbar::relabel);
        if !test_offscreen() {
            tray::relabel(&app);
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = app;
}

/// Desktop: the output devices the system offers now, the system's current one, and the one chosen in the app.
#[cfg(desktop)]
#[tauri::command]
async fn audio_devices(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let chosen = state.player.snapshot().output;
    let (devices, system) = tauri::async_runtime::spawn_blocking(player::output_devices).await.map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "devices": devices, "system": system, "chosen": chosen }))
}

/// Desktop: open the system's Bluetooth or Sound settings (pairing, AirPlay speakers on the Mac).
#[cfg(desktop)]
#[tauri::command]
fn open_system_settings(page: String) {
    #[cfg(target_os = "macos")]
    let url = match page.as_str() {
        "bluetooth" => "x-apple.systempreferences:com.apple.BluetoothSettings",
        _ => "x-apple.systempreferences:com.apple.Sound-Settings.extension",
    };
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(url).spawn();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let url = if page == "bluetooth" { "ms-settings:bluetooth" } else { "ms-settings:sound" };
        // CREATE_NO_WINDOW: no console window
        let _ = std::process::Command::new("explorer").arg(url).creation_flags(0x0800_0000).spawn();
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = page;
}

/// Phone: the output the audio plays through now (name and kind).
#[cfg(mobile)]
#[tauri::command]
fn audio_route() -> serde_json::Value {
    #[cfg(target_os = "ios")]
    return serde_json::to_value(ios::current_route()).unwrap_or_default();
    #[cfg(not(target_os = "ios"))]
    serde_json::json!({ "name": "", "kind": "phone" })
}

/// Phone: open the system's Bluetooth and AirPlay device sheet.
#[cfg(mobile)]
#[tauri::command]
fn show_route_picker(app: AppHandle) {
    #[cfg(target_os = "ios")]
    if let Some(w) = app.get_webview_window("main") {
        ios::show_route_picker(&w);
    }
    #[cfg(not(target_os = "ios"))]
    let _ = app;
}

/// Phone: lay the system Bluetooth and AirPlay button over the page's button (frame in points), or hide it.
#[cfg(mobile)]
#[tauri::command]
fn place_route_picker(app: AppHandle, x: f64, y: f64, w: f64, h: f64, show: bool) {
    #[cfg(target_os = "ios")]
    if let Some(win) = app.get_webview_window("main") {
        ios::place_route_picker(&win, show.then_some((x, y, w, h)));
    }
    #[cfg(not(target_os = "ios"))]
    let _ = (app, x, y, w, h, show);
}

/// Phone: window appearance follows the app theme ("dark", "light" or "system"), so the status bar stays readable.
#[cfg(mobile)]
#[tauri::command]
fn set_appearance(app: AppHandle, mode: String) {
    #[cfg(target_os = "ios")]
    if let Some(w) = app.get_webview_window("main") {
        ios::set_appearance(&w, &mode);
    }
    #[cfg(not(target_os = "ios"))]
    let _ = (app, mode);
}

/// Phone: a haptic tap ("light", "medium" or "rigid").
#[cfg(mobile)]
#[tauri::command]
fn haptic(app: AppHandle, kind: String) {
    #[cfg(target_os = "ios")]
    if let Some(w) = app.get_webview_window("main") {
        ios::haptic(&w, &kind);
    }
    #[cfg(not(target_os = "ios"))]
    let _ = (app, kind);
}

/// Hidden checks report their results through these two commands (macOS; no effect elsewhere).
#[tauri::command]
fn test_report(id: u64, value: String) {
    #[cfg(target_os = "macos")]
    testkit::report(id, value);
    #[cfg(not(target_os = "macos"))]
    let _ = (id, value);
}

#[tauri::command]
fn test_log(text: String) {
    #[cfg(target_os = "macos")]
    testkit::log(text);
    #[cfg(not(target_os = "macos"))]
    let _ = text;
}

#[cfg(desktop)]
fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}

/// Bring the player forward: the mini player if it is open, otherwise the main window.
#[cfg(desktop)]
pub(crate) fn bring_forward(app: &AppHandle) {
    let target = app.get_webview_window("mini").filter(|w| w.is_visible().unwrap_or(false)).or_else(|| main_window(app));
    if let Some(w) = target {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Mini player sizes in logical pixels; the window keeps them at any display scale.
#[cfg(desktop)]
fn mini_size(layout: &str) -> (f64, f64) {
    if layout == "square" { (300.0, 300.0) } else { (400.0, 120.0) }
}

// Window-creating commands must be async: a synchronous command runs on the main thread,
// and building a WebView2 window there deadlocks on Windows.
#[cfg(desktop)]
#[tauri::command]
async fn open_mini(app: AppHandle, on_top: bool, layout: String) -> Result<(), String> {
    let (mw, mh) = mini_size(&layout);
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.set_size(tauri::LogicalSize::new(mw, mh));
        let _ = w.show();
        let _ = w.unminimize();
        if !test_offscreen() {
            let _ = w.set_focus();
        }
    } else {
        let b = WebviewWindowBuilder::new(&app, "mini", WebviewUrl::App(format!("mini.html#{layout}").into()))
            .title(i18n::tr("product.zeus-music-mini-player"))
            .inner_size(mw, mh)
            .decorations(false)
            .resizable(false)
            .maximizable(false)
            .always_on_top(on_top)
            .initialization_script(init_script())
            .background_color(appconfig::window_color("panel"));
        let w = test_builder(&app, b).build().map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        macos::style_mini(&w);
        if test_offscreen() {
            test_show(&w);
        }
        #[cfg(windows)]
        {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || taskbar::install(&handle, &w));
        }
    }
    if let Some(m) = main_window(&app) {
        let _ = m.hide();
    }
    Ok(())
}

/// Taskbar player strip (Windows) or menu bar item (macOS) on or off.
#[tauri::command]
async fn set_dock(app: AppHandle, state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let has_track = state.player.snapshot().index.is_some();
    #[cfg(windows)]
    return dock::set_enabled(&app, enabled, has_track);
    #[cfg(target_os = "macos")]
    {
        let _ = has_track;
        macos::set_menubar(&app, enabled);
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, enabled, has_track);
        Ok(())
    }
}

#[tauri::command]
fn dock_theme() -> bool {
    #[cfg(windows)]
    return dock::taskbar_is_light();
    #[cfg(not(windows))]
    false
}

#[cfg(desktop)]
#[tauri::command]
fn taskbar_left_aligned() -> bool {
    #[cfg(windows)]
    return dock::icons_left_aligned();
    #[cfg(not(windows))]
    false
}

/// Bring the full player forward (from the taskbar strip or the menu bar panel).
#[cfg(desktop)]
#[tauri::command]
async fn show_main(app: AppHandle) {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.close();
    }
    #[cfg(target_os = "macos")]
    macos::hide_panel(&app);
    if let Some(m) = main_window(&app) {
        let _ = m.show();
        let _ = m.unminimize();
        if !test_offscreen() {
            let _ = m.set_focus();
        }
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn set_mini_layout(app: AppHandle, layout: String) {
    if let Some(w) = app.get_webview_window("mini") {
        let (mw, mh) = mini_size(&layout);
        let _ = w.set_size(tauri::LogicalSize::new(mw, mh));
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn close_mini(app: AppHandle) {
    if let Some(m) = main_window(&app) {
        let _ = m.show();
        let _ = m.unminimize();
        if !test_offscreen() {
            let _ = m.set_focus();
        }
    }
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.close();
    }
}

/// Save the play queue and position, then quit.
pub(crate) fn quit(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.player.send(Cmd::Shutdown);
    }
    std::thread::sleep(std::time::Duration::from_millis(150));
    app.exit(0);
}

/// Main window of the desktop versions: sized to the screen, with the page's own title bar.
#[cfg(desktop)]
fn main_window_desktop(app: &tauri::App, handle: &AppHandle) -> tauri::Result<WebviewWindow> {
    let (w, h) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let s = m.size().to_logical::<f64>(m.scale_factor());
            ((s.width * 0.86).clamp(1000.0, 1600.0), (s.height * 0.86).clamp(640.0, 1000.0))
        })
        .unwrap_or((1360.0, 860.0));
    let mut b = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("ZEUS MUSiC")
        .inner_size(w, h)
        .initialization_script(init_script())
        .decorations(false)
        .background_color(appconfig::window_color("bg"));
    // macOS: the system window buttons over the page's own title bar (48 px high, buttons centred)
    #[cfg(target_os = "macos")]
    {
        b = b
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(20.0, 26.0));
    }
    // Automated checks must never appear on the screen: build hidden, move far off-screen, then show.
    // They may also size the window like a phone to check the phone pages.
    b = if test_offscreen() { test_builder(handle, b) } else { b.center().min_inner_size(1000.0, 640.0) };
    let win = b.build()?;
    if test_offscreen() {
        test_show(&win);
    }
    Ok(win)
}

#[cfg(desktop)]
fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        get_session, recheck_server, login, set_servers, logout, player, player_snapshot, lyrics, set_language,
        open_mini, close_mini, set_mini_layout, set_dock, dock_theme, taskbar_left_aligned, show_main,
        audio_devices, open_system_settings, test_report, test_log
    ]
}

/// The phone has no mini player or extra windows.
#[cfg(mobile)]
fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        get_session, recheck_server, login, set_servers, logout, player, player_snapshot, lyrics, set_language, set_dock, dock_theme, test_report, test_log,
        audio_route, show_route_picker, place_route_picker, set_appearance, haptic
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg_attr(mobile, allow(unused_mut))]
    let mut builder = tauri::Builder::default();
    // A test run must not reach a regular running instance (that would bring its window forward).
    #[cfg(desktop)]
    if !test_offscreen() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| bring_forward(app)));
    }
    // A test run must not take the focus from the foreground application.
    #[cfg(target_os = "macos")]
    {
        builder = builder.activate_ignoring_other_apps(!test_offscreen()).on_menu_event(|app, e| macos::on_menu(app, e.id().as_ref()));
    }
    let app = builder
        .setup(|app| {
            let handle = app.handle().clone();
            let config_dir = app.path().app_config_dir()?;
            appconfig::init(&handle, &config_dir);
            // Test runs keep their connection apart from the regular one (see config.rs).
            let config_dir = if test_offscreen() { config_dir.join("test-run") } else { config_dir };
            let cache_dir = app.path().app_cache_dir()?;
            let data_dir = app.path().app_data_dir()?;
            // Native wording follows the system language until the pages report the chosen one
            i18n::set_english(!i18n::system_language().to_lowercase().starts_with("zh") && cfg!(target_vendor = "apple"));
            // iOS: play as a music app (background, silent switch) before the audio output opens
            #[cfg(target_os = "ios")]
            ios::audio_session();

            // `--import-dev-credentials <env file>`: store the test account for test runs, then quit.
            let args: Vec<String> = std::env::args().collect();
            if let Some(pos) = args.iter().position(|a| a == "--import-dev-credentials") {
                // Only a test run may take the test account: a regular run would replace the stored sign-in.
                if !test_offscreen() {
                    eprintln!("import failed: test runs only (ZEUS_TEST_OFFSCREEN is not set)");
                    std::process::exit(1);
                }
                let path = args.get(pos + 1).map(PathBuf::from).unwrap_or_default();
                let result = config::session_from_env_file(&path).and_then(|s| s.choose().map_err(|f| f.message).and_then(|_| config::save(&config_dir, &s)));
                match result {
                    Ok(()) => println!("credentials stored"),
                    Err(e) => eprintln!("import failed: {e}"),
                }
                std::process::exit(0);
            }

            let session = config::load(&config_dir);
            let mute = std::env::var_os("ZEUS_TEST_MUTE").is_some();
            let data_dir = if test_offscreen() { data_dir.join("test-run") } else { data_dir };
            let cache_dir = if test_offscreen() { cache_dir.join("test-run") } else { cache_dir };
            let player = player::spawn(handle.clone(), session.clone(), data_dir, mute);
            app.manage(AppState { session: Mutex::new(session), player: player.clone(), config_dir, cache_dir, checked: Mutex::new(Checked::default()) });
            watch_preferred(handle.clone());

            #[cfg(desktop)]
            let win = main_window_desktop(app, &handle)?;
            // The phone has its own interface; `--route <route>` opens a given page (used by checks in the simulator).
            #[cfg(mobile)]
            let win = {
                let route = args.iter().position(|a| a == "--route").and_then(|i| args.get(i + 1)).cloned();
                let page = route.map(|r| format!("mobile.html#{r}")).unwrap_or_else(|| "mobile.html".into());
                let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App(page.into()))
                    .initialization_script(init_script())
                    .background_color(appconfig::window_color("panel"))
                    .build()?;
                #[cfg(target_os = "ios")]
                ios::setup_webview(&w);
                w
            };
            #[cfg(windows)]
            {
                let hwnd = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
                player.send(Cmd::InitMedia(hwnd));
                taskbar::install(&handle, &win);
                // A test run leaves the notification area alone.
                if !test_offscreen() && appconfig::get().windows.tray_icon {
                    if let Err(e) = tray::install(&handle) {
                        eprintln!("notification area icon: {e}");
                    }
                }
            }
            // A test run stays out of the system's Now Playing and media keys.
            #[cfg(not(windows))]
            if !test_offscreen() {
                player.send(Cmd::InitMedia(0));
            }
            #[cfg(target_os = "macos")]
            {
                if test_offscreen() {
                    let panel = macos::build_panel(&handle)?;
                    test_show(&panel);
                    testkit::start(&handle);
                } else {
                    macos::install(&handle)?;
                }
            }
            let _ = win;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Windows: the close button keeps the player on the taskbar, thumbnail buttons included;
            // quitting goes through the notification area menu.
            #[cfg(windows)]
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" && appconfig::get().windows.close_button_minimizes => {
                api.prevent_close();
                let _ = window.minimize();
            }
            tauri::WindowEvent::CloseRequested { .. } if window.label() == "main" => quit(window.app_handle()),
            #[cfg(target_os = "macos")]
            tauri::WindowEvent::Focused(false) if window.label() == "menubar" => macos::panel_blurred(window),
            _ => {}
        })
        .invoke_handler(handlers())
        .build(tauri::generate_context!())
        .expect("error while running ZEUS MUSiC");
    // A test run has no Dock icon or menu bar of its own.
    #[cfg(target_os = "macos")]
    let mut app = app;
    #[cfg(target_os = "macos")]
    if test_offscreen() {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            // Dock icon clicked while no window is showing (closed mini player, hidden main window)
            tauri::RunEvent::Reopen { has_visible_windows: false, .. } => bring_forward(_app),
            // Quit from the menu or Cmd+Q: save the queue and position first
            tauri::RunEvent::ExitRequested { .. } => {
                if let Some(state) = _app.try_state::<AppState>() {
                    state.player.send(Cmd::Shutdown);
                }
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            _ => {}
        }
    });
}
