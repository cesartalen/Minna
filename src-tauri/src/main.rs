#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ask;
#[cfg(windows)]
mod browser;
mod calls;
mod changes;
mod commands;
#[cfg(windows)]
mod console;
mod desktop;
mod drafts;
mod edit;
mod elsewhere;
mod encoding;
mod fallen;
mod files;
mod folder;
mod format;
mod listen;
mod look;
mod meant;
mod names;
mod notes;
mod others;
mod pictures;
mod plugins;
mod powers;
mod programs;
mod repair;
mod save;
mod search;
mod secrets;
#[cfg(windows)]
mod session;
mod shot;
mod store;
mod terminal;
mod types;
mod underway;
mod wait;
mod watch;
#[cfg(windows)]
mod web;
#[cfg(not(windows))]
#[path = "web_none.rs"]
mod web;
mod when;
mod whose;

use commands::App;
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    thread,
    time::Duration,
};
use tauri::{
    Assets, Manager, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry,
    http::header::{CONTENT_SECURITY_POLICY, HeaderValue},
    utils::assets::{AssetKey, AssetsIter, CspHash},
    webview::{PermissionKind, PermissionResponse},
    window::Color,
};

/// Paper and ink per theme, until the page has said what it wants. The same values are in `src/app.css`.
fn colours(theme: Theme) -> (Color, Color) {
    match theme {
        Theme::Dark => (Color(0x14, 0x18, 0x20, 255), Color(0xe8, 0xec, 0xf2, 255)),
        _ => (Color(0xf5, 0xf7, 0xfa, 255), Color(0x0b, 0x11, 0x18, 255)),
    }
}

/// "#rrggbb"
fn colour(text: &str) -> Option<Color> {
    let hex = text.strip_prefix('#').filter(|h| h.len() == 6)?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let [_, r, g, b] = u32::from_str_radix(hex, 16).ok()?.to_be_bytes();
    Some(Color(r, g, b, 255))
}

/// Colours the window, and makes the native title bar look like part of the page.
fn paint(window: &WebviewWindow, paper: Color, ink: Color) {
    let _ = window.set_background_color(Some(paper));
    paint_bar(window, paper, ink);
}

/// Windows 10 ignores this.
#[cfg(windows)]
fn paint_bar(window: &WebviewWindow, paper: Color, ink: Color) {
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmSetWindowAttribute(
            window: *mut std::ffi::c_void,
            attribute: u32,
            value: *const u32,
            size: u32,
        ) -> i32;
    }
    const BORDER: u32 = 34;
    const CAPTION: u32 = 35;
    const TEXT: u32 = 36;
    let bgr = |c: Color| u32::from(c.0) | u32::from(c.1) << 8 | u32::from(c.2) << 16;
    if let Ok(handle) = window.hwnd() {
        for (attribute, value) in [
            (BORDER, bgr(paper)),
            (CAPTION, bgr(paper)),
            (TEXT, bgr(ink)),
        ] {
            // SAFETY: the handle belongs to a live window and the value is a u32, as documented.
            unsafe { DwmSetWindowAttribute(handle.0, attribute, &value, 4) };
        }
    }
}

#[cfg(not(windows))]
fn paint_bar(_: &WebviewWindow, _: Color, _: Color) {}

/// The person's own colours if there are any, else the theme's.
fn paint_as_kept(window: &WebviewWindow, app: &App, theme: Theme) {
    let kept = app.kept();
    let (paper, ink) = match (colour(&kept.paper), colour(&kept.ink)) {
        (Some(paper), Some(ink)) => (paper, ink),
        _ => colours(theme),
    };
    paint(window, paper, ink);
}

fn show(window: &WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

/// The page has nothing to do on the internet: all that goes there goes through the core. The content policy says so too, but does not
/// stop a page that sends itself elsewhere, nor WebRTC. So no name leads anywhere, and all else goes to a proxy that is not there. The
/// first part is what `wry` has when nothing is said. The last: a page that is hidden or covered would else get the lowest priority. When
/// the computer is busy it then stands still for seconds, with a small window half made, or with what was just written not saved.
const BROWSER: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --host-resolver-rules=\"MAP * ~NOTFOUND\" --proxy-server=socks5://127.0.0.1:9 --proxy-bypass-list=<-loopback> \
    --webrtc-ip-handling-policy=disable_non_proxied_udp --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
    --disable-renderer-backgrounding";

/// Is it the one page of a window? The same name with another port, or with https, is somebody else's server.
fn is_page(to: &Url, page: &str, developing: Option<&Url>) -> bool {
    let own = match cfg!(any(windows, target_os = "android")) {
        true => "http://tauri.localhost/",
        false => "tauri://localhost/",
    };
    let mut to = to.clone();
    to.set_query(None);
    to.set_fragment(None);
    let own = Url::parse(own).ok();
    own.iter().chain(developing).any(|own| {
        let first = page == "index.html" && to == *own;
        first || own.join(page).is_ok_and(|own| to == own)
    })
}

/// The camera, the microphone, the place and the like are no powers, and Settings has said nothing of them. So nobody is asked. What is
/// left as it was: to paste, and to play a sound.
fn may_ask(what: &PermissionKind) -> PermissionResponse {
    match what {
        PermissionKind::ClipboardRead | PermissionKind::Autoplay => PermissionResponse::Default,
        _ => PermissionResponse::Deny,
    }
}

/// A window with a page of Minna's own in it, or of a plugin's, which it never leaves. Not shown yet.
fn own_window<'a, M: Manager<Wry>>(
    app: &'a M,
    label: &str,
    page: &str,
    data: &Path,
) -> WebviewWindowBuilder<'a, Wry, M> {
    let developing = app.config().build.dev_url.clone();
    let developing = developing.filter(|_| cfg!(debug_assertions));
    let own = page.to_string();
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .visible(false)
        .data_directory(data.into())
        // Else Tauri takes what is dragged in from another program, and the page never hears of it.
        .disable_drag_drop_handler()
        // Else the browser keeps what is typed in fields in a file of its own, also a private address in Settings.
        .general_autofill_enabled(false)
        // Minna fetches no files this way. A plugin could, with a press of its own, and put any program among the person's downloads.
        .on_download(|_, _| false)
        .on_permission_request(|_, what| may_ask(&what))
        .on_navigation(move |to| is_page(to, &own, developing.as_ref()))
        // Only pages have the policy from Tauri. Without one a script that is started as a worker would have none.
        .on_web_resource_request(|_, answer| {
            let none = HeaderValue::from_static("default-src 'none'");
            answer
                .headers_mut()
                .entry(CONTENT_SECURITY_POLICY)
                .or_insert(none);
        });
    match cfg!(debug_assertions) {
        true => window, // the page is on a server while one develops
        // Print, load again, find and the like belong to a browser. What edits text still works.
        false => window
            .browser_accelerator_keys(false)
            .additional_browser_args(BROWSER),
    }
}

/// Plugins' files come from the app's own address, so the content policy needs no exception.
struct Files {
    own: Option<Box<dyn Assets<Wry>>>,
    app: Arc<App>,
}

impl Assets<Wry> for Files {
    fn setup(&self, app: &tauri::App) {
        if let Some(own) = &self.own {
            own.setup(app);
        }
    }
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        if key.as_ref().starts_with("/plugins/") {
            return self.app.plugin_file(key.as_ref()).map(Cow::Owned);
        }
        self.own.as_ref()?.get(key)
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        match &self.own {
            Some(own) => own.iter(),
            None => Box::new(std::iter::empty()),
        }
    }
    fn csp_hashes(&self, path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        match &self.own {
            Some(own) => own.csp_hashes(path),
            None => Box::new(std::iter::empty()),
        }
    }
}

/// A page may be busy with something long. What was typed last is saved only if it is waited for.
const CLOSING: Duration = Duration::from_secs(10);

/// One running app for each place where data is kept. None: another one has it, and has been brought to the front.
fn first(data: &Path) -> Option<fs::File> {
    fs::create_dir_all(data).ok()?;
    // Without a window to be seen it is on its way in, or out: whoever closes Minna and opens it again gets it again.
    // Longer than `CLOSING`.
    for _ in 0..150 {
        // Something else may hold the file for a moment, too.
        let lock = fs::File::create(data.join("app.lock")).ok();
        if let Some(lock) = lock.filter(|lock| lock.try_lock().is_ok()) {
            return Some(lock);
        }
        let window = fs::read_to_string(data.join("window")).ok();
        if window
            .and_then(|w| w.trim().parse::<isize>().ok())
            .is_some_and(bring_forward)
        {
            return None;
        }
        thread::sleep(Duration::from_millis(100));
    }
    tell(
        "Minna is running already, but does not show its window. It may be busy with closing. Wait a minute and start it again, and if that does not help, start the computer again. Your notes are in their folder as before.",
    );
    None
}

#[cfg(windows)]
fn bring_forward(window: isize) -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn IsWindowVisible(window: isize) -> i32;
        fn IsIconic(window: isize) -> i32;
        fn ShowWindow(window: isize, how: i32) -> i32;
        fn SetForegroundWindow(window: isize) -> i32;
    }
    const RESTORE: i32 = 9;
    // SAFETY: all of them accept a number that is not a window (any more).
    unsafe {
        let there = IsWindowVisible(window) != 0;
        if there {
            if IsIconic(window) != 0 {
                ShowWindow(window, RESTORE);
            }
            SetForegroundWindow(window);
        }
        there
    }
}

#[cfg(not(windows))]
fn bring_forward(_: isize) -> bool {
    true
}

/// How many times Minna has started itself because it got no window.
const TRIES: &str = "MINNA_TRIES";
static TRIED: std::sync::OnceLock<u32> = std::sync::OnceLock::new();

/// Whatever is started later must not have it: it is only about this start, and another fall begins from nothing.
/// Called before anything else runs.
fn take_tries() -> u32 {
    let tries = std::env::var(TRIES).ok().and_then(|n| n.parse().ok());
    // SAFETY: there is no other thread yet.
    unsafe { std::env::remove_var(TRIES) };
    tries.unwrap_or(0)
}

/// The browser that shows the window may not begin, such as when the one before it has just gone down and not let go of
/// everything. Nothing would be seen of that, so Minna starts itself again a few times, and then says it.
fn once_more(why: &str) -> ! {
    while fallen::AGAIN.swap(true, std::sync::atomic::Ordering::SeqCst) {
        thread::park(); // somebody else sees to it, and ends this
    }
    let tries = *TRIED.get().unwrap_or(&0);
    eprintln!("no window, try {tries}: {why}");
    thread::sleep(Duration::from_millis(400 * u64::from(tries + 1)));
    let again = || {
        let mut me = std::process::Command::new(std::env::current_exe()?);
        me.args(std::env::args_os().skip(1));
        me.env(TRIES, (tries + 1).to_string()).spawn()
    };
    if tries >= 5 || again().is_err() {
        tell(&format!(
            "Minna could not open its window. Your notes are in their folder as before. It may help to start the computer again, or to install Microsoft Edge WebView2.\n\n{why}"
        ));
    }
    std::process::exit(1)
}

/// In a window of the system's own, since Minna has none.
#[cfg(windows)]
fn tell(words: &str) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(owner: isize, text: *const u16, title: *const u16, how: u32) -> i32;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    // SAFETY: both texts end with a zero and live through the call.
    unsafe { MessageBoxW(0, wide(words).as_ptr(), wide("Minna").as_ptr(), 0x10) };
}

#[cfg(not(windows))]
fn tell(words: &str) {
    eprintln!("{words}");
}

/// `%LOCALAPPDATA%\app.minna.desktop`, or `MINNA_DATA`: tests keep their data apart from the user's.
fn data_folder(identifier: &str) -> Option<PathBuf> {
    if let Some(data) = std::env::var_os("MINNA_DATA") {
        return Some(data.into());
    }
    let base = if cfg!(windows) {
        "LOCALAPPDATA"
    } else {
        "HOME"
    };
    Some(PathBuf::from(std::env::var_os(base)?).join(identifier))
}

fn main() {
    let _ = TRIED.set(take_tries());
    let mut context = tauri::generate_context!();
    let data = data_folder(&context.config().identifier).expect("no place to keep data");
    let words: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|w| w.to_string_lossy().into())
        .collect();
    if meant::is_meant(&words) {
        use std::io::Write;
        let answer = terminal::run(&data, words, std::env::current_dir().unwrap_or_default());
        let _ = std::io::stdout().write_all(answer.text.as_bytes());
        std::process::exit(answer.code);
    }
    let link = words.first().filter(|w| meant::is_link(w)).cloned();
    let Some(only) = first(&data) else {
        // It goes to the Minna that is open.
        if let Some(no) = link.and_then(|link| terminal::open(&data, link)) {
            tell(&no);
        }
        return;
    };
    // The Minna that had it has ended, and its browser should have too.
    #[cfg(windows)]
    browser::end(&data, Duration::from_secs(5));
    web::end(&data);
    let own = PathBuf::from(folder::shown(&data));
    thread::spawn(move || programs::clear(&own));
    let app = Arc::new(App::new(
        data.clone(),
        link.is_none() && words.iter().any(|w| w == "--safe"),
    ));
    if let Some(link) = link {
        app.calls.link(link);
    }

    let nothing = Files {
        own: None,
        app: app.clone(),
    };
    let own = context.set_assets(Box::new(nothing));
    context.set_assets(Box::new(Files {
        own: Some(own),
        app: app.clone(),
    }));

    // While the window is being made. `start` waits for it if it has to, and tells what went wrong.
    let early = app.clone();
    thread::spawn(move || early.prepare().is_ok());

    fallen::guard(app.clone());

    let kept = app.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app.clone())
        .invoke_handler(tauri::generate_handler![
            commands::start,
            commands::started,
            commands::asked,
            commands::answered,
            commands::painted,
            commands::closed,
            commands::saved,
            commands::colours,
            commands::pick_folder,
            commands::inspect_folder,
            commands::open_folder,
            commands::make_folder,
            commands::show_folder,
            commands::read,
            commands::pictures,
            commands::save_picture,
            commands::show_endings,
            commands::others,
            commands::read_other,
            commands::write_other,
            commands::move_other,
            commands::new_folder,
            commands::questions,
            commands::index,
            commands::gather,
            commands::search,
            commands::related,
            commands::write,
            commands::create,
            commands::rename,
            commands::remove,
            commands::set_parts,
            commands::forget,
            commands::draft,
            commands::changes,
            commands::picture_sides,
            commands::undo,
            commands::history,
            commands::version_text,
            commands::settings,
            commands::set_setting,
            commands::log_append,
            commands::log_read,
            commands::plugins,
            commands::plugin_allow,
            commands::plugin_deny,
            commands::plugin_make,
            commands::plugin_shot,
            commands::plugin_report,
            commands::http,
            commands::socket,
            commands::program,
            commands::listen,
            commands::file_read,
            commands::file_write,
            commands::file_list,
            commands::file_bin,
            commands::file_watch,
            commands::file_choose,
            commands::desktop_window,
            commands::desktop_key,
            commands::desktop_notify,
            commands::desktop_copy,
            commands::desktop_copied,
            commands::desktop_open,
            commands::web_open,
            commands::web_place,
            commands::web_act,
            commands::web_cover,
            commands::web_forget,
            commands::secret_get,
            commands::secret_set,
            commands::power_read,
            commands::power_write,
            commands::power_wait,
            commands::power_stop,
        ])
        .setup(move |tauri| {
            let window = own_window(tauri, "main", "index.html", &data)
                .title("Minna")
                .inner_size(1280.0, 800.0)
                .min_inner_size(360.0, 480.0)
                .build()
                .unwrap_or_else(|e| once_more(&e.to_string()));
            paint_as_kept(&window, &kept, window.theme()?);
            desktop::links(&window);
            fallen::watch(&window);
            #[cfg(windows)]
            session::watch(&window);
            #[cfg(windows)]
            browser::noted(&window, &data);
            #[cfg(windows)]
            fs::write(data.join("window"), (window.hwnd()?.0 as isize).to_string())?;
            let (seen, told) = (window.clone(), window.clone());
            let take = move || shot::take(&seen);
            let tell = move |what: &str| {
                let done = told.eval(format!("dispatchEvent(new Event('{what}'))"));
                done.map_err(store::odd)
            };
            if let Err(e) = terminal::listen(&data, kept.clone(), take, tell) {
                eprintln!("nothing can be asked from a terminal: {}", e.message);
            }
            // Never leave the user without a window if the page fails.
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(3));
                if !window.is_visible().unwrap_or(true) {
                    show(&window);
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                // A small one of a plugin's. What is written in it stays, until the plugin has done with it.
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                }
                let left = matches!(event, tauri::WindowEvent::Focused(false));
                if left && window.label().starts_with(desktop::LEAVES)
                    || matches!(event, tauri::WindowEvent::CloseRequested { .. })
                {
                    let _ = window.hide();
                }
                return;
            }
            // Small windows would keep the program going.
            if let tauri::WindowEvent::Destroyed = event {
                window.app_handle().exit(0);
            }
            let Some(window) = window.get_webview_window("main") else {
                return;
            };
            match event {
                tauri::WindowEvent::Moved(_) => web::moved(),
                tauri::WindowEvent::ThemeChanged(theme) => {
                    paint_as_kept(&window, &window.state::<Arc<App>>(), *theme);
                }
                // What was typed in the last second is saved first. The page answers with `closed`.
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    wait::hurry();
                    // First, since a browser that has hung holds up what comes after it here too.
                    let held = window.clone();
                    #[cfg(windows)]
                    let data = window.state::<Arc<App>>().data.clone();
                    thread::spawn(move || {
                        thread::sleep(CLOSING);
                        // The page has hung, and then the browser that it is in would live on.
                        #[cfg(windows)]
                        browser::end(&data, Duration::ZERO);
                        #[cfg(windows)]
                        browser::end(&data.join(web::FOLDER), Duration::ZERO);
                        let _ = held.destroy();
                    });
                    let _ = window.hide();
                    window.state::<Arc<App>>().closing();
                    let _ = window.eval("dispatchEvent(new Event('closing'))");
                }
                _ => {}
            }
        })
        .build(context)
        .expect("Minna could not start")
        .run(move |_, event| {
            if let tauri::RunEvent::Exit = event {
                app.end();
                // One that is to take over waits until this has ended, which lets go of it too.
                if !fallen::AGAIN.load(std::sync::atomic::Ordering::SeqCst) {
                    let _ = only.unlock();
                }
                web::end(&app.data);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nobody_is_asked_about_what_settings_says_nothing_of() {
        use PermissionKind::*;
        for kind in [Microphone, Camera, Geolocation, Notifications, Other] {
            assert_eq!(may_ask(&kind), PermissionResponse::Deny, "{kind:?}");
        }
        assert_eq!(may_ask(&ClipboardRead), PermissionResponse::Default);
    }

    #[cfg(windows)] // where another thread may read it meanwhile
    #[test]
    fn a_later_start_does_not_hear_of_the_tries_of_this_one() {
        // SAFETY: always so on Windows.
        unsafe { std::env::set_var(TRIES, "4") };
        assert_eq!([take_tries(), take_tries()], [4, 0]);
        assert_eq!(std::env::var_os(TRIES), None);
    }

    #[test]
    fn a_window_stays_on_its_one_page() {
        let url = |u: &str| Url::parse(u).unwrap();
        let own = match cfg!(windows) {
            true => "http://tauri.localhost",
            false => "tauri://localhost",
        };
        let stays = |to: &str, page: &str| is_page(&url(to), page, None);
        for to in ["", "/", "/index.html", "/?a#b"] {
            assert!(stays(&format!("{own}{to}"), "index.html"), "{to}");
        }
        assert!(stays(&format!("{own}/capture.html"), "capture.html"));
        let small = "plugins/a/1/a b/\u{e5}.html";
        assert!(stays(&format!("{own}/{small}"), small));
        for to in [
            "http://tauri.localhost:8080/",
            "https://tauri.localhost/",
            "http://me@tauri.localhost/",
            "http://tauri.localhost./",
            "http://tauri.localhost.minna.test/",
            "http://localhost:5199/",
            "http://minna.test/",
            "about:blank",
            "data:text/html,x",
            &format!("{own}/capture.html"),
            &format!("{own}/{small}"),
        ] {
            assert!(!stays(to, "index.html"), "{to}");
        }
        assert!(!stays(&format!("{own}/"), "capture.html"));
        let server = url("http://localhost:5199");
        for (to, page, may) in [
            ("http://localhost:5199/", "index.html", true),
            ("http://localhost:5199/capture.html", "capture.html", true),
            ("http://localhost:5199/capture.html", "index.html", false),
            ("http://localhost:5200/", "index.html", false),
        ] {
            assert_eq!(is_page(&url(to), page, Some(&server)), may, "{to}");
        }
    }
}
