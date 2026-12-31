#![windows_subsystem = "windows"]
// Time Log for Windows: the web app in a window, plus a tray icon, a global shortcut and a quick box.
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_KEYUP, VK_MENU};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow, SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE,
};

// The defaults Tauri normally passes, plus: keep timers running while the window is hidden.
const BASE_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-background-timer-throttling --disable-renderer-backgrounding";
// The automatic tests look inside the windows through a debugging port; it is closed unless they ask for it.
fn browser_args() -> String {
    match std::env::var("TIMELOG_TEST_PORT").ok().and_then(|p| p.parse::<u16>().ok()) {
        Some(p) => format!("{BASE_ARGS} --remote-debugging-port={p} --remote-allow-origins=*"),
        None => BASE_ARGS.into(),
    }
}
const DEFAULT_SHORTCUT: &str = "Ctrl+Alt+L";

#[derive(Serialize, Deserialize, Clone)]
struct Settings { shortcut: String }

struct Quick { asking: bool, height: f64, before: isize }   // before: the window to go back to
struct App { quick: Mutex<Quick>, settings: Mutex<Settings>, shortcut_ok: Mutex<bool> }

fn settings_file(app: &AppHandle) -> std::path::PathBuf { app.path().app_config_dir().unwrap().join("settings.json") }
fn save_settings(app: &AppHandle, s: &Settings) {
    let f = settings_file(app);
    let _ = std::fs::create_dir_all(f.parent().unwrap());
    let _ = std::fs::write(f, serde_json::to_string(s).unwrap());
}

fn quick(app: &AppHandle) -> Option<WebviewWindow> { app.get_webview_window("quick") }
fn hwnd(w: &WebviewWindow) -> *mut core::ffi::c_void { w.hwnd().map(|h| h.0 as _).unwrap_or(std::ptr::null_mut()) }
fn quick_visible(app: &AppHandle) -> bool { quick(app).is_some_and(|w| unsafe { IsWindowVisible(hwnd(&w)) != 0 }) }

// The quick box is shown and hidden with Win32 calls because a reminder must appear without taking the keyboard.
fn place_quick(app: &AppHandle) {
    let Some(w) = quick(app) else { return };
    let state: State<App> = app.state();
    let (asking, height) = { let q = state.quick.lock().unwrap(); (q.asking, q.height) };
    let at_cursor = || app.cursor_position().ok().and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten());
    let Some(m) = (if asking { None } else { at_cursor() }).or_else(|| app.primary_monitor().ok().flatten()) else { return };
    let (s, area) = (m.scale_factor(), m.work_area());
    let (pw, ph) = (((if asking { 440.0 } else { 620.0 }) * s) as i32, (height * s).ceil() as i32);
    let (aw, ah) = (area.size.width as i32, area.size.height as i32);
    let PhysicalPosition { x: ax, y: ay } = area.position;
    let (x, y) = if asking { let gap = (16.0 * s) as i32; (ax + aw - pw - gap, ay + ah - ph - gap) } else { (ax + (aw - pw) / 2, ay + ah / 4) };
    // Twice: crossing to a monitor with another scale makes Windows resize it after the first move.
    for _ in 0..2 { unsafe { SetWindowPos(hwnd(&w), HWND_TOPMOST, x, y, pw, ph, SWP_NOACTIVATE | SWP_SHOWWINDOW) }; }
}

// Windows can refuse to hand the keyboard to a program that is not in front, so ask in three ways.
fn take_keyboard(app: &AppHandle, w: &WebviewWindow) {
    let me = hwnd(w);
    unsafe {
        let front = GetForegroundWindow();
        if front != me { app.state::<App>().quick.lock().unwrap().before = front as isize; }
        SetForegroundWindow(me);
        if GetForegroundWindow() != me {
            let (theirs, mine) = (GetWindowThreadProcessId(front, std::ptr::null_mut()), GetCurrentThreadId());
            AttachThreadInput(mine, theirs, 1);
            SetForegroundWindow(me);
            AttachThreadInput(mine, theirs, 0);
        }
        if GetForegroundWindow() != me {
            keybd_event(VK_MENU as u8, 0, 0, 0);
            SetForegroundWindow(me);
            keybd_event(VK_MENU as u8, 0, KEYEVENTF_KEYUP, 0);
        }
    }
    let _ = w.as_ref().set_focus();
}

fn open_quick(app: &AppHandle) {
    let state: State<App> = app.state();
    let asking = state.quick.lock().unwrap().asking;
    let Some(w) = quick(app) else { return };
    // A question already on screen: the shortcut puts the cursor in it.
    if !(asking && quick_visible(app)) {
        state.quick.lock().unwrap().asking = false;
        let _ = app.emit_to("quick", "quick-open", serde_json::Value::Null);
        place_quick(app);
    }
    take_keyboard(app, &w);
}

fn toggle_quick(app: &AppHandle) {
    let asking = app.state::<App>().quick.lock().unwrap().asking;
    if quick_visible(app) && !asking { quick_hide(app.clone()) } else { open_quick(app) }
}

fn open_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.unminimize(); let _ = w.set_focus(); }
}

fn bind(app: &AppHandle, shortcut: &str) -> bool {
    app.global_shortcut().on_shortcut(shortcut, |app, _, ev| if ev.state() == ShortcutState::Pressed { toggle_quick(app) }).is_ok()
}

#[tauri::command]
fn quick_hide(app: AppHandle) {
    let before = { let state = app.state::<App>(); let mut q = state.quick.lock().unwrap(); q.asking = false; std::mem::take(&mut q.before) };
    let Some(w) = quick(&app) else { return };
    unsafe {
        let had_keyboard = GetForegroundWindow() == hwnd(&w);
        if had_keyboard && before != 0 { SetForegroundWindow(before as _); }   // back to what he was doing
        ShowWindow(hwnd(&w), SW_HIDE);
    }
}
// The page also loses focus for a moment while the box opens, so hide only if another window is really in front.
#[tauri::command]
fn quick_left(app: AppHandle) {
    if quick(&app).is_some_and(|w| unsafe { GetForegroundWindow() } != hwnd(&w)) { quick_hide(app) }
}
#[tauri::command]
fn quick_ask(app: AppHandle, question: serde_json::Value) -> bool {
    if quick_visible(&app) && !app.state::<App>().quick.lock().unwrap().asking { return false; }
    app.state::<App>().quick.lock().unwrap().asking = true;
    let _ = app.emit_to("quick", "quick-open", question);
    place_quick(&app);
    true
}
#[tauri::command]
fn quick_height(app: AppHandle, h: f64) {
    app.state::<App>().quick.lock().unwrap().height = h.clamp(60.0, 600.0);
    if quick_visible(&app) { place_quick(&app); }
}
#[tauri::command]
fn show_main(app: AppHandle) { open_main(&app) }
#[tauri::command]
fn get_settings(app: AppHandle, state: State<App>) -> serde_json::Value {
    serde_json::json!({ "shortcut": state.settings.lock().unwrap().shortcut, "shortcut_ok": *state.shortcut_ok.lock().unwrap(),
        "autostart": app.autolaunch().is_enabled().unwrap_or(false) })
}
#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) {
    let _ = if on { app.autolaunch().enable() } else { app.autolaunch().disable() };
}
#[tauri::command]
fn set_shortcut(app: AppHandle, state: State<App>, shortcut: String) -> bool {
    let old = state.settings.lock().unwrap().shortcut.clone();
    if shortcut != old || !*state.shortcut_ok.lock().unwrap() {
        if !bind(&app, &shortcut) { return false; }
        if shortcut != old { let _ = app.global_shortcut().unregister(old.as_str()); }
    }
    *state.shortcut_ok.lock().unwrap() = true;
    let s = Settings { shortcut };
    save_settings(&app, &s);
    *state.settings.lock().unwrap() = s;
    true
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| open_main(app)))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .invoke_handler(tauri::generate_handler![quick_hide, quick_left, quick_ask, quick_height, show_main, get_settings, set_autostart, set_shortcut])
        .setup(|app| {
            let h = app.handle().clone();
            let saved = std::fs::read_to_string(settings_file(&h)).ok().and_then(|s| serde_json::from_str::<Settings>(&s).ok());
            let first_run = saved.is_none();
            let settings = saved.unwrap_or(Settings { shortcut: DEFAULT_SHORTCUT.into() });
            let ok = bind(&h, &settings.shortcut);
            if first_run {
                save_settings(&h, &settings);
                let _ = h.autolaunch().enable();   // can be turned off in the menu
            }
            app.manage(App { quick: Mutex::new(Quick { asking: false, height: 120.0, before: 0 }), settings: Mutex::new(settings), shortcut_ok: Mutex::new(ok) });

            let hidden = std::env::args().any(|a| a == "--hidden");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Time Log").inner_size(1100.0, 720.0).min_inner_size(360.0, 480.0).visible(!hidden)
                .additional_browser_args(&browser_args()).build()?;
            WebviewWindowBuilder::new(app, "quick", WebviewUrl::App("quick.html".into()))
                .title("Log").inner_size(620.0, 120.0).visible(false).focused(false).decorations(false).shadow(true)
                .resizable(false).skip_taskbar(true).always_on_top(true).additional_browser_args(&browser_args()).build()?;

            let menu = Menu::with_items(app, &[
                &MenuItem::with_id(app, "open", "Open Time Log", true, None::<&str>)?,
                &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
            ])?;
            TrayIconBuilder::new().icon(app.default_window_icon().unwrap().clone()).tooltip("Time Log")
                .menu(&menu).show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() { "open" => open_main(app), "quit" => app.exit(0), _ => {} })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev { open_quick(tray.app_handle()) }
                })
                .build(app)?;

            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(20));
                let _ = h.emit_to("main", "tick", ());
            });
            Ok(())
        })
        // Closing a window keeps the app by the clock; Quit is in the tray menu.
        .on_window_event(|w, ev| if let WindowEvent::CloseRequested { api, .. } = ev {
            api.prevent_close();
            if w.label() == "quick" { quick_hide(w.app_handle().clone()) } else { let _ = w.hide(); }
        })
        .run(tauri::generate_context!())
        .expect("could not start Time Log");
}
