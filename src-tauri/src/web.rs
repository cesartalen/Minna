//! Pages from the internet in Minna's window, for a plugin with `web`. Each is a browser view of its own that lies over the page, made
//! with `wry` and not with Tauri, whose own way gives every site a road to the core. Here there is none: a page has nothing to call.
//! All of them live on the main thread, in `VIEWS`, and whoever holds a `Web` has one. What a page says is never heard: the wheel
//! comes from a small script in a world that no site reaches, as do words that the person asks for, and all else from the browser.
use crate::{
    App, ask, browser, files,
    powers::Thing,
    types::{Code, R, fail},
    watch::lock,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Url, WebviewWindow};
use tokio::sync::{Notify, oneshot};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::core::{HSTRING, Interface, PWSTR, Result as Done};
use windows_sys::Win32::UI::{Input::KeyboardAndMouse::GetKeyState, WindowsAndMessaging::*};
use wry::{
    NewWindowResponse, PermissionKind, PermissionResponse, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, WebViewExtWindows,
};

/// For one plugin, and for all. A page can open new ones, though only when somebody presses something in it.
const MOST: (usize, usize) = (25, 50);
/// As `wry` has it, but with SmartScreen on: these are sites that nobody knows. And without what a site can use to put a window over
/// everything, to look at the screen, or to reach devices, with questions of the browser's own that Minna knows nothing of.
const BROWSER: &str = "--disable-features=msWebOOUI,msPdfOOUI --blink-settings=pictureInPictureEnabled=false \
--disable-blink-features=DocumentPictureInPictureAPI,GetDisplayMedia,EyeDropperAPI,WebUSB,WebBluetooth,Serial,WebHID,WebNFC,\
WebShare,Presentation,RemotePlayback,PaymentRequest,FileSystemAccessLocal,FedCm";
/// In Minna's data: what the browser keeps of the sites.
pub const FOLDER: &str = "web";
/// In there: where the browser puts a file when nobody has said yes to it. It asks only as long as the view is there that the file came
/// from, and keeps it otherwise. So this is the folder for downloads that it knows, and the person's own is told only after a yes. Nothing
/// is ever opened here.
const UNASKED: &str = "unasked";
/// Longer than a browser takes to begin on a busy computer.
const STILL: Duration = Duration::from_secs(10);
/// What a page may make happen in a second.
const MOST_TOLD: u32 = 1000;
/// Between two windows that the same page opens. One press may otherwise open them all.
const APART: Duration = Duration::from_millis(300);
/// After so many noes to downloads a page may not ask again, until the plugin sends it somewhere.
const NOES: u8 = 2;
/// Of files that nobody has said yes to, in bytes, and how often that is looked at.
const MOST_UNASKED: u64 = 100 << 20;
const LOOK: Duration = Duration::from_secs(1);
const DRAWN: Duration = Duration::from_millis(300);
const PICTURE: Duration = Duration::from_secs(1);
/// For the words of a page, which may be a whole book.
const READ: Duration = Duration::from_secs(5);

fn inside(e: impl std::fmt::Display) -> crate::types::CoreError {
    fail(Code::Inside, e.to_string())
}

// ---- where a page may go

/// Only http and https, and "about:blank", without which a site cannot open a window. Never Minna's own addresses.
fn allowed(url: &str) -> bool {
    let Ok(url) = Url::parse(url) else {
        return false;
    };
    let host = url.host_str().unwrap_or("").trim_end_matches('.');
    let own = ["tauri", "ipc", "asset"].iter().any(|name| {
        let rest = host.strip_suffix(".localhost").unwrap_or("");
        rest == *name || rest.ends_with(&format!(".{name}"))
    });
    url.as_str() == "about:blank" || matches!(url.scheme(), "http" | "https") && !own
}
fn address(url: &str) -> R<String> {
    let good = url.len() <= 1 << 16 && allowed(url);
    let url = Url::parse(url).ok().filter(|_| good);
    let url = url.map(|url| bare(url.as_str()));
    url.ok_or_else(|| fail(Code::Name, "a page is an address with https: or http:"))
}

// ---- keys

const CTRL: u32 = 1;
const ALT: u32 = 2;
const SHIFT: u32 = 4;

/// "Ctrl Shift t": what is held, and the system's number of the key. Never a key that somebody writes with, or a plugin could read along.
fn key(name: &str) -> R<(u32, u32)> {
    let wrong = |why: &str| fail(Code::Name, format!("the key {name:?} {why}"));
    let mut parts: Vec<_> = name.split(' ').collect();
    let last = parts.pop().unwrap_or("");
    let mut with = 0;
    for part in parts {
        with |= match part {
            "Ctrl" => CTRL,
            "Alt" => ALT,
            "Shift" => SHIFT,
            _ => return Err(wrong("is not written as \"Ctrl Shift t\"")),
        };
    }
    let number = || last.strip_prefix('F')?.parse::<u32>().ok();
    let code = match (last, last.as_bytes()) {
        (_, [c @ (b'a'..=b'z' | b'0'..=b'9')]) => u32::from(c.to_ascii_uppercase()),
        ("Backspace", _) => 8,
        ("Tab", _) => 9,
        ("Enter", _) => 13,
        ("Escape", _) => 27,
        ("Space", _) => 32,
        ("PageUp", _) => 33,
        ("PageDown", _) => 34,
        ("End", _) => 35,
        ("Home", _) => 36,
        ("ArrowLeft", _) => 37,
        ("ArrowUp", _) => 38,
        ("ArrowRight", _) => 39,
        ("ArrowDown", _) => 40,
        ("Delete", _) => 46,
        ("+", _) => 0xbb,
        (",", _) => 0xbc,
        ("-", _) => 0xbd,
        (".", _) => 0xbe,
        _ => match number() {
            Some(n @ 1..=24) => 0x6f + n,
            _ => return Err(wrong("is not known")),
        },
    };
    let own = code == 27 || (0x70..=0x87).contains(&code);
    // Both together are the AltGr of many keyboards, which writes signs.
    if !own && (with & (CTRL | ALT) == 0 || with & (CTRL | ALT) == CTRL | ALT) {
        return Err(wrong("needs one of Ctrl and Alt"));
    }
    Ok((with, code))
}

type Keys = HashMap<(u32, u32), String>;

/// First in every page and frame of the same site, before the site's own.
const SCRIPT: &str = include_str!("web.js");
/// Where it runs.
const WORLD: &str = "minna-web";

/// Without the name and password that may stand before an @. They hide where an address leads, and are nobody's to keep.
fn bare(url: &str) -> String {
    let Ok(mut to) = Url::parse(url) else {
        return url.into();
    };
    if to.username().is_empty() && to.password().is_none() {
        return url.into();
    }
    let _ = (to.set_username(""), to.set_password(None));
    to.into()
}

/// What the script may say: how much the wheel turned, and where in the page, across and down, from 0 to 1.
fn wheel(text: &str) -> Option<Value> {
    if text.len() > 200 {
        return None;
    }
    let n: Option<Vec<f64>> = text.split(' ').map(|n| n.parse().ok()).collect();
    let [by, x, y] = n?[..] else { return None };
    let good = [by, x, y].iter().all(|n| n.is_finite());
    let part = |n: f64| n.clamp(0.0, 1.0);
    good.then(|| json!({ "by": by.clamp(-1000.0, 1000.0), "x": part(x), "y": part(y) }))
}

/// Where in a page somebody reads, in the numbers of the script: a sign for the text at the top, which of those that are alike it is, the
/// letter in it, how far down that was seen, and how far down the page was.
fn reads_at(text: &str, between: char) -> Option<[f64; 5]> {
    if text.len() > 200 {
        return None;
    }
    let n: Option<Vec<f64>> = text.split(between).map(|n| n.parse().ok()).collect();
    let n: [f64; 5] = n?.try_into().ok()?;
    n.iter().all(|n| n.abs() < 1e16).then_some(n)
}

// ---- what the plugin is told

/// In the order it happens. A page may make things happen as fast as it likes, so of most of them only the newest is kept.
#[derive(Default)]
pub struct Told {
    all: Mutex<Vec<(&'static str, Value)>>,
    some: Notify,
    /// In the last second, also what came to nothing.
    lately: Mutex<Option<(Instant, u32)>>,
    /// The last has been told.
    over: AtomicBool,
}
impl Told {
    fn tell(&self, what: &'static str, value: Value) {
        if self.over.load(Ordering::SeqCst) {
            return;
        }
        let mut all = lock(&self.all);
        let count = all.iter().filter(|(one, _)| *one == what).count();
        let last = all.last_mut();
        match what {
            "wheel" if last.as_ref().is_some_and(|l| l.0 == "wheel") => {
                if let Some((_, was)) = last {
                    let by =
                        was["by"].as_f64().unwrap_or(0.0) + value["by"].as_f64().unwrap_or(0.0);
                    *was = value;
                    was["by"] = json!(by);
                }
            }
            // Each of them counts, and there is an end to them elsewhere.
            "new" => all.push((what, value)),
            "key" | "wheel" | "refused" | "download" => {
                if count < 20 {
                    all.push((what, value));
                }
            }
            _ => {
                all.retain(|(one, _)| *one != what);
                all.push((what, value));
            }
        }
        self.some.notify_one();
    }
    /// A page that makes more happen than anybody could would keep Minna's window from doing anything else.
    fn too_much(&self) -> bool {
        let mut lately = lock(&self.lately);
        let (since, count) = lately.get_or_insert((Instant::now(), 0));
        if since.elapsed() > Duration::from_secs(1) {
            (*since, *count) = (Instant::now(), 0);
        }
        *count += 1;
        *count > MOST_TOLD
    }
    pub async fn read(&self) -> Vec<(&'static str, Value)> {
        loop {
            self.some.notified().await;
            tokio::time::sleep(Duration::from_millis(10)).await;
            let all = std::mem::take(&mut *lock(&self.all));
            if !all.is_empty() {
                return all;
            }
        }
    }
}
/// Words from a page: short, on one line, and none that turn the others around.
fn plain(text: &str, most: usize) -> String {
    let good = |c: &char| !c.is_control() && !crate::format::turns(*c);
    text.chars().filter(good).take(most).collect()
}
/// For a question. A long one is shortened in the middle, since it is the end that tells what kind of file it is and whose site.
fn asked(text: &str, most: usize) -> String {
    // Some signs look like nothing, or like a space that would not be counted as one.
    let sign = |c: char| match c {
        '\u{ad}' | '\u{34f}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{2800}'
        | '\u{3164}' | '\u{ffa0}' => ' ',
        '\u{180b}'..='\u{180f}'
        | '\u{200b}'..='\u{200d}'
        | '\u{2060}'..='\u{206f}'
        | '\u{fe00}'..='\u{fe0f}'
        | '\u{feff}'
        | '\u{fff0}'..='\u{fffb}'
        | '\u{e0000}'..='\u{e0fff}' => ' ',
        c if c.is_whitespace() => ' ',
        c => c,
    };
    let text = plain(&text.chars().map(sign).collect::<String>(), usize::MAX);
    let all: Vec<char> = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .collect();
    if all.len() <= most {
        return all.into_iter().collect();
    }
    let end = most / 2;
    let start = all[..most - end - 1].iter().collect::<String>();
    start + "…" + &all[all.len() - end..].iter().collect::<String>()
}

// ---- the views

/// Whose a view is, and what the windows that its page opens get too.
#[derive(Clone)]
struct Of {
    app: AppHandle,
    plugin: String,
    /// "<run of the plugin>/<number>"
    id: String,
    key: u64,
    told: Arc<Told>,
    keys: Arc<Keys>,
    /// Whose page has opened it.
    from: Option<Arc<Of>>,
}
struct View {
    of: Of,
    web: WebView,
    /// The plugin wants it to be seen.
    shown: Cell<bool>,
    focused: Cell<bool>,
    noes: Cell<u8>,
    /// Where a pressed link opens: "beside", "here", or as it is when nothing has been said.
    links: Cell<&'static str>,
    /// The number of the page's own world, once its script is there.
    world: Cell<Option<i64>>,
    /// The number of what it goes to.
    going: Cell<u64>,
    /// It has never shown anything.
    empty: Cell<bool>,
    find: RefCell<Option<(String, ICoreWebView2Find)>>,
}
/// One that a page wants to give, from the question until it has come or not.
struct File {
    of: Of,
    /// Who hears of it: the page that opened the window, when there is nothing else in that.
    asks: Of,
    file: String,
    /// As it is shown.
    name: String,
    args: ICoreWebView2DownloadStartingEventArgs,
    wait: ICoreWebView2Deferral,
    going: ICoreWebView2DownloadOperation,
    /// Where it goes, after a yes.
    to: RefCell<Option<PathBuf>>,
    /// Its browser has ended.
    lost: Cell<bool>,
    /// It became large before the answer.
    paused: Cell<bool>,
}
thread_local! {
    static VIEWS: RefCell<HashMap<u64, Rc<View>>> = RefCell::default();
    /// Those that are over but have a file that is asked about or on its way, which would go with them.
    static KEPT: RefCell<HashMap<u64, Rc<View>>> = RefCell::default();
    static FILES: RefCell<HashMap<u64, Rc<File>>> = RefCell::default();
    static BROWSERS: RefCell<Option<ICoreWebView2Environment>> = RefCell::default();
}
/// Something of Minna's own is open, such as Settings, and no view may lie over it.
static COVERED: AtomicBool = AtomicBool::new(false);

/// A view, for as long as this is held.
pub struct Web {
    app: AppHandle,
    key: u64,
    pub plugin: String,
    pub told: Arc<Told>,
}
impl Drop for Web {
    fn drop(&mut self) {
        let key = self.key;
        self.told.over.store(true, Ordering::SeqCst);
        let _ = self.app.run_on_main_thread(move || let_go(key));
    }
}
/// The view is over. What still comes from it goes to `UNASKED`.
fn let_go(key: u64) {
    let Some(gone) = VIEWS.with_borrow_mut(|all| all.remove(&key)) else {
        return;
    };
    if gives(key) {
        // Out of sight, and without its page, which could go on playing something.
        gone.shown.set(false);
        let _ = gone.turn(true);
        if gone.focused.get() {
            leave(&gone.of.app);
        }
        if !gone.empty.get() {
            let _ = gone.web.load_url("about:blank");
        }
        KEPT.with_borrow_mut(|all| all.insert(key, gone));
    } // or it goes here, which calls the system, which may call us
}

/// When the browser of these pages stands still, so does the main thread as soon as it moves or hides one, and with it all of Minna. Then
/// that browser is ended, and the plugin is told that its pages are gone.
async fn on_main<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce() -> R<T> + Send + 'static,
) -> R<T> {
    let (tell, mut hear) = oneshot::channel();
    let run = move || drop(tell.send(work()));
    app.run_on_main_thread(run).map_err(inside)?;
    if let Ok(done) = tokio::time::timeout(STILL, &mut hear).await {
        return done.map_err(inside)?;
    }
    let data = app.state::<Arc<App>>().data.join(FOLDER);
    thread::spawn(move || browser::end(&data, Duration::ZERO));
    hear.await.map_err(inside)?
}
/// The browser may call us in the middle of `work`, so nothing is held but the view.
fn with<T>(key: u64, work: impl FnOnce(&View) -> R<T>) -> R<T> {
    let view = VIEWS.with_borrow(|all| all.get(&key).cloned());
    work(&*view.ok_or_else(|| fail(Code::Missing, "the page has been closed"))?)
}
/// Every one that the plugin wants to be seen.
fn shown() -> Vec<Rc<View>> {
    let shown = |v: &&Rc<View>| v.shown.get();
    VIEWS.with_borrow(|all| all.values().filter(shown).cloned().collect())
}
fn text(get: impl FnOnce(*mut PWSTR) -> Done<()>) -> Done<String> {
    let mut text = PWSTR::null();
    get(&mut text)?;
    Ok(take_pwstr(text))
}
fn main_window(app: &AppHandle) -> R<WebviewWindow> {
    app.get_webview_window("main")
        .ok_or_else(|| inside("there is no window"))
}
/// The keyboard to Minna's own page.
fn leave(app: &AppHandle) {
    if let Ok(window) = main_window(app) {
        let _ = window.with_webview(|page| {
            // SAFETY: called on the thread of the window.
            let _ = unsafe {
                page.controller()
                    .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
            };
        });
    }
}

/// Not seen yet. It goes to `url` when it is there.
pub async fn open(
    app: &AppHandle,
    data: PathBuf,
    (plugin, id): (String, String),
    url: &str,
    keys: Vec<String>,
) -> R<Thing> {
    let url = address(url)?;
    if keys.len() > 100 {
        return Err(fail(Code::Big, "at most 100 keys"));
    }
    let keys: R<Keys> = keys
        .into_iter()
        .map(|name| Ok((key(&name)?, name)))
        .collect();
    let of = Of {
        app: app.clone(),
        plugin,
        id,
        key: 0,
        told: Arc::default(),
        keys: Arc::new(keys?),
        from: None,
    };
    let web = on_main(app, move || {
        let known = BROWSERS.with_borrow(Clone::clone);
        let (data, new) = (data.join(FOLDER), known.is_none());
        let mut context = WebContext::new(Some(data.clone()));
        let builder = match known {
            Some(browser) => WebViewBuilder::new().with_environment(browser),
            None => WebViewBuilder::new_with_web_context(&mut context),
        };
        let (web, page) = make(of, builder)?;
        let mut pid = 0;
        // SAFETY: called on the thread of the view, and the number lives through the call.
        if new && unsafe { page.BrowserProcessId(&mut pid) }.is_ok() {
            browser::note(&data, pid);
        }
        // SAFETY: called on the thread of the view, and the text lives through the call.
        unsafe { page.Navigate(&HSTRING::from(url)) }.map_err(inside)?;
        Ok(web)
    })
    .await?;
    Ok(Thing::Web(web))
}

/// All that sites remember of the person in the pages of a plugin, which may be off.
pub async fn forget(app: &AppHandle, data: PathBuf, plugin: String) -> R<()> {
    let of = (plugin, "forget".to_string());
    match open(app, data, of, "about:blank", vec![]).await? {
        Thing::Web(web) => web.act("forget", String::new()).await.map(drop),
        _ => Ok(()),
    }
}

/// Minna ends, and no page lives on. Most browsers are gone in a second, and one that a page has choked is ended.
pub fn end(data: &Path) {
    let data = data.join(FOLDER);
    let unasked = data.join(UNASKED);
    // Beside, since to let go of a view may wait for its browser.
    let gone = thread::spawn(move || browser::end(&data, Duration::from_secs(3)));
    drop((FILES.take(), VIEWS.take(), KEPT.take()));
    BROWSERS.set(None);
    let _ = gone.join();
    clear(&unasked, true);
}
/// None if the folder is a link, which leads to files that are not ours.
fn within(unasked: &Path) -> Vec<PathBuf> {
    let link = fs::symlink_metadata(unasked).is_ok_and(|m| m.is_symlink());
    let all = fs::read_dir(unasked).ok().filter(|_| !link);
    let all = all.into_iter().flatten().flatten();
    all.map(|file| file.path()).collect()
}
/// Nothing of what nobody said yes to is left when Minna starts and when it stops. Without `all`, what is still on its way stays: the person
/// may be reading the question about it.
fn clear(unasked: &Path, all: bool) {
    for path in within(unasked) {
        let going = path
            .extension()
            .is_some_and(|end| end == "tmp" || end == "crdownload");
        if all || !going {
            let _ = fs::remove_file(path); // one that is held goes the next time
        }
    }
}

/// What of a file comes before the person has said yes lies in `unasked`, and one whose window is gone can go on for ever there, with nothing
/// that stops it alone. So somebody looks at how much there is, for as long as Minna runs. A file with a question waits for the answer when
/// it has become large. If there is still more after that, the browser is ended, and its pages with it.
fn guard(app: AppHandle, unasked: PathBuf) {
    static ON: AtomicBool = AtomicBool::new(false);
    if ON.swap(true, Ordering::SeqCst) {
        return;
    }
    thread::spawn(move || {
        let mut waits = 0; // what the files with a question have taken
        loop {
            clear(&unasked, false);
            let now = size(&unasked);
            waits = now.min(waits);
            if now - waits > MOST_UNASKED {
                if pause(&app) {
                    thread::sleep(LOOK); // for what was on its way to the disk
                    waits = size(&unasked);
                } else {
                    browser::end(unasked.parent().unwrap_or(&unasked), Duration::ZERO);
                    clear(&unasked, true);
                    waits = size(&unasked); // one that cannot be taken away is no reason to end the next browser
                    let why = "a web page went on with a large file that nobody had asked for, so all web pages were closed";
                    let app = app.state::<Arc<App>>();
                    app.events.trouble(fail(Code::Big, why));
                }
            }
            thread::sleep(LOOK);
        }
    });
}
fn size(unasked: &Path) -> u64 {
    // Not from the list of the folder, which knows an open file only as it was.
    let size = |path: PathBuf| fs::metadata(path).map_or(0, |m| m.len());
    within(unasked).into_iter().map(size).sum()
}
/// Whether there was a file that waits for an answer and had not been stopped already.
fn pause(app: &AppHandle) -> bool {
    let (tell, hear) = std::sync::mpsc::channel();
    let stop = move || {
        let all = FILES.with_borrow(|all| all.values().cloned().collect::<Vec<_>>());
        let some = all.iter().filter(|it| it.to.borrow().is_none());
        let some = some.filter(|it| !it.lost.get() && !it.paused.replace(true));
        // SAFETY: on the thread of the view.
        let _ = tell.send(
            some.filter(|it| unsafe { it.going.Pause() }.is_ok())
                .count(),
        );
    };
    let _ = app.run_on_main_thread(stop);
    hear.recv_timeout(STILL).is_ok_and(|n| n > 0)
}

/// What sites may have without anybody being asked: nothing. Several downloads are let through, since each is asked about anyway, and a
/// no would be kept for the site and stop later ones without a word.
fn may(what: PermissionKind) -> bool {
    matches!(what, PermissionKind::AutomaticDownloads)
}

fn make(mut of: Of, builder: WebViewBuilder) -> R<(Web, ICoreWebView2)> {
    static COUNT: AtomicU64 = AtomicU64::new(1);
    of.key = COUNT.fetch_add(1, Ordering::Relaxed);
    let (all, own) = VIEWS.with_borrow(|all| {
        let own = all.values().filter(|v| v.of.plugin == of.plugin).count();
        (all.len(), own)
    });
    if own >= MOST.0 || all >= MOST.1 {
        return Err(fail(Code::Big, "there are too many web pages"));
    }
    let (at, asks, opens) = (of.clone(), of.clone(), of.clone());
    // Whether somebody pressed something for each window that the page has asked for, which `wry` does not say.
    let pressed: Rc<RefCell<VecDeque<bool>>> = Rc::default();
    let was_pressed = pressed.clone();
    let last: Cell<Option<Instant>> = Cell::default();
    let view = builder
        // Each plugin has cookies and logins of its own. A name is at most 64 letters.
        .with_profile_name(format!("p-{}", of.plugin))
        .with_additional_browser_args(BROWSER)
        .with_visible(false)
        .with_focused(false)
        .with_devtools(false)
        .with_browser_accelerator_keys(false)
        .with_general_autofill_enabled(false)
        .with_navigation_handler(move |url| {
            let good = allowed(&url);
            if !good {
                at.refuse("address", &url);
            }
            good
        })
        .with_permission_handler(move |what| match may(what) {
            true => PermissionResponse::Allow,
            false => {
                asks.refuse("permission", &format!("{what:?}"));
                PermissionResponse::Deny
            }
        })
        .with_new_window_req_handler(move |url, how| {
            let url = if url.is_empty() {
                "about:blank".into()
            } else {
                url
            };
            let pressed = was_pressed.borrow_mut().pop_front().unwrap_or(false);
            let soon = last.get().is_some_and(|at| at.elapsed() < APART);
            let new = match pressed && !soon && allowed(&url) {
                true => opens.beside(&url, how.opener.environment).ok(),
                false => None,
            };
            match new {
                Some(webview) => {
                    last.set(Some(Instant::now()));
                    NewWindowResponse::Create { webview }
                }
                None => {
                    opens.refuse("window", &url);
                    NewWindowResponse::Deny
                }
            }
        })
        .build_as_child(&main_window(&of.app)?)
        .map_err(inside)?;
    let page = view.webview();
    let unasked = of.app.state::<Arc<App>>().data.join(FOLDER).join(UNASKED);
    fs::create_dir_all(&unasked).map_err(inside)?;
    // SAFETY: called on the thread of the view, before it has gone anywhere, and the text lives through the call. Without this there is no
    // view.
    unsafe {
        let page: ICoreWebView2_13 = page.cast().map_err(inside)?;
        let profile = page.Profile().map_err(inside)?;
        let to = HSTRING::from(unasked.as_path());
        profile.SetDefaultDownloadFolderPath(&to).map_err(inside)?;
    }
    guard(of.app.clone(), unasked);
    listen(&of, &view, pressed).map_err(inside)?;
    BROWSERS.set(Some(view.environment()));
    let web = Web {
        app: of.app.clone(),
        key: of.key,
        plugin: of.plugin.clone(),
        told: of.told.clone(),
    };
    let view = View {
        of,
        web: view,
        shown: Cell::default(),
        focused: Cell::default(),
        noes: Cell::default(),
        links: Cell::default(),
        world: Cell::default(),
        going: Cell::default(),
        empty: Cell::new(true),
        find: RefCell::default(),
    };
    VIEWS.with_borrow_mut(|all| all.insert(web.key, Rc::new(view)));
    Ok((web, page))
}

impl Of {
    fn tell(&self, what: &'static str, value: impl Into<Value>) {
        self.told.tell(what, value.into());
    }
    fn focus(&self, on: bool) {
        let _ = with(self.key, |view| {
            view.focused.set(on);
            Ok(())
        });
        self.tell("focus", on);
    }
    fn refuse(&self, what: &str, which: &str) {
        self.tell(
            "refused",
            json!({ "what": what, "which": plain(&bare(which), 2000) }),
        );
    }
    /// A window that the page has opened: a view with the same plugin, cookies and keys, which goes when the plugin does.
    fn beside(&self, url: &str, browser: ICoreWebView2Environment) -> R<ICoreWebView2> {
        static COUNT: AtomicU64 = AtomicU64::new(1);
        let run = self.id.split('/').next().unwrap_or("");
        let id = format!("{run}/web{}", COUNT.fetch_add(1, Ordering::Relaxed));
        let of = Of {
            id: id.clone(),
            told: Arc::default(),
            from: Some(Arc::new(Of {
                from: None,
                ..self.clone()
            })),
            ..self.clone()
        };
        let (web, page) = make(of, WebViewBuilder::new().with_environment(browser))?;
        let app = self.app.state::<Arc<App>>();
        app.powers.beside(&self.id, &id, Thing::Web(web))?;
        self.tell(
            "new",
            json!({ "id": id, "url": plain(&bare(url), 1 << 16) }),
        );
        Ok(page)
    }
    /// It is over for this view, also if the plugin does nothing about it. Not at once, since the browser is in the middle of telling us.
    fn end(&self, what: &'static str, why: &str) {
        self.tell(what, why);
        self.told.over.store(true, Ordering::SeqCst);
        self.soon(let_go);
    }
    /// Not inside what the browser is telling us, since it may take the view with it.
    fn soon(&self, what: fn(u64)) {
        let (app, key) = (self.app.clone(), self.key);
        tauri::async_runtime::spawn(async move {
            let _ = app.run_on_main_thread(move || what(key));
        });
    }
}

/// Everything that the browser tells of a view. SAFETY for all of it: the arguments live through the calls, on the thread of the view.
fn listen(of: &Of, view: &WebView, pressed: Rc<RefCell<VecDeque<bool>>>) -> Done<()> {
    let (page, controller) = (view.webview(), view.controller());
    let token = &mut 0;
    macro_rules! hear {
        ($on:expr, $add:ident, $handler:ident, |$sender:pat_param, $args:pat_param, $of:ident| $do:expr) => {{
            let $of = of.clone();
            let handler = $handler::create(Box::new(move |$sender, $args| {
                if $of.told.too_much() {
                    $of.end("crashed", "it did too much at once");
                }
                $do // also then, or what is refused here would be let through
            }));
            // SAFETY: as above.
            unsafe { $on.$add(&handler, token)? };
        }};
    }

    hear!(
        page,
        add_DocumentTitleChanged,
        DocumentTitleChangedEventHandler,
        |page, _, of| {
            if let Some(page) = page {
                // SAFETY: as above.
                let title = text(|to| unsafe { page.DocumentTitle(to) })?;
                of.tell("title", plain(&title, 500));
            }
            Ok(())
        }
    );
    hear!(
        page,
        add_SourceChanged,
        SourceChangedEventHandler,
        |page, _, of| tell_address(&of, page)
    );
    hear!(
        page,
        add_HistoryChanged,
        HistoryChangedEventHandler,
        |page, _, of| tell_address(&of, page)
    );
    hear!(
        page,
        add_NavigationStarting,
        NavigationStartingEventHandler,
        |_, args, of| {
            let Some(args) = args else { return Ok(()) };
            let mut number = 0;
            // SAFETY: as above.
            let to = unsafe {
                args.NavigationId(&mut number)?;
                text(|to| args.Uri(to))?
            };
            let _ = with(of.key, |view| {
                view.going.set(number);
                Ok(())
            });
            if allowed(&to) {
                of.tell("loading", json!({ "on": true }));
            }
            Ok(())
        }
    );
    hear!(
        page,
        add_NavigationCompleted,
        NavigationCompletedEventHandler,
        |page, args, of| {
            let (mut good, mut number) = Default::default();
            if let Some(args) = args {
                // SAFETY: as above.
                unsafe {
                    args.IsSuccess(&mut good)?;
                    args.NavigationId(&mut number)?;
                }
            }
            of.tell("loading", json!({ "on": false, "ok": good.as_bool() }));
            // Where it is now, which is where it was if nothing came. Not when it is on its way somewhere else already.
            if with(of.key, |view| Ok(view.going.get() == number)).unwrap_or(false) {
                // A window that a page has opened, and nothing came: nobody has anything to see in it. A link to a file ends here too, and
                // the file begins right after, with this view to ask for it. So it is over only if it is still empty in a while.
                if !good.as_bool() && of.from.is_some() {
                    let of = of.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        let app = of.app.clone();
                        let _ = app.run_on_main_thread(move || {
                            let nothing =
                                |view: &View| Ok(view.empty.get() && view.going.get() == number);
                            if with(of.key, nothing).unwrap_or(false) {
                                of.end("closed", "");
                            }
                        });
                    });
                }
                tell_address(&of, page.clone())?;
            }
            page.map_or(Ok(()), |page| find_script(&of, page))
        }
    );
    hear!(
        page,
        add_ContentLoading,
        ContentLoadingEventHandler,
        |page, _, of| {
            let Some(page) = page else { return Ok(()) };
            // SAFETY: as above.
            if text(|to| unsafe { page.Source(to) })? != "about:blank" {
                let _ = with(of.key, |view| {
                    view.empty.set(false);
                    Ok(())
                });
            }
            find_script(&of, page)
        }
    );
    let page2: ICoreWebView2_2 = page.cast()?;
    hear!(
        page2,
        add_DOMContentLoaded,
        DOMContentLoadedEventHandler,
        |page, _, of| page.map_or(Ok(()), |page| find_script(&of, page))
    );
    for (what, how) in [
        ("Page.enable", json!({})),
        (
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": SCRIPT, "worldName": WORLD, "runImmediately": true }),
        ),
    ] {
        ask_tools(&page, what, &how, |_| ())?;
    }
    hear!(
        page,
        add_WindowCloseRequested,
        WindowCloseRequestedEventHandler,
        |_, _, of| {
            of.end("closed", "");
            Ok(())
        }
    );
    hear!(
        page,
        add_ProcessFailed,
        ProcessFailedEventHandler,
        |_, args, of| {
            let mut kind = Default::default();
            if let Some(args) = args {
                // SAFETY: as above.
                unsafe { args.ProcessFailedKind(&mut kind)? };
            }
            match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                    BROWSERS.set(None); // the next one gets a new browser
                    lost();
                    of.end("crashed", "the browser has ended");
                }
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => of.tell("crashed", ""),
                _ => {}
            }
            Ok(())
        }
    );
    hear!(
        page,
        add_NewWindowRequested,
        NewWindowRequestedEventHandler,
        |_, args, of| {
            let mut own = Default::default();
            if let Some(args) = args {
                // SAFETY: as above.
                unsafe { args.IsUserInitiated(&mut own)? };
            }
            pressed.borrow_mut().push_back(own.as_bool());
            Ok(())
        }
    );
    // The browser's own questions lie over whatever Minna shows, and a page may ask for ever. So there are none: a page that asks
    // whether it may be left is left, a name and password are not asked for, and nobody is told which certificates there are.
    // SAFETY: as above.
    unsafe { page.Settings()?.SetAreDefaultScriptDialogsEnabled(false)? };
    hear!(
        page,
        add_ScriptDialogOpening,
        ScriptDialogOpeningEventHandler,
        |_, args, of| {
            if let Some(args) = args {
                let mut kind = Default::default();
                // SAFETY: as above.
                unsafe { args.Kind(&mut kind)? };
                if kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD {
                    // SAFETY: as above.
                    return unsafe { args.Accept() };
                }
                // SAFETY: as above.
                of.refuse("question", &text(|to| unsafe { args.Message(to) })?);
            }
            Ok(())
        }
    );
    let page10: ICoreWebView2_10 = page.cast()?;
    hear!(
        page10,
        add_BasicAuthenticationRequested,
        BasicAuthenticationRequestedEventHandler,
        |_, args, of| {
            if let Some(args) = args {
                // SAFETY: as above.
                unsafe { args.SetCancel(true)? };
                // SAFETY: as above.
                of.refuse("password", &text(|to| unsafe { args.Uri(to) })?);
            }
            Ok(())
        }
    );
    let page5: ICoreWebView2_5 = page.cast()?;
    hear!(
        page5,
        add_ClientCertificateRequested,
        ClientCertificateRequestedEventHandler,
        |_, args, of| {
            if let Some(args) = args {
                of.refuse("certificate", "");
                // SAFETY: as above.
                unsafe {
                    args.SetHandled(true)?; // without one, and it goes on
                }
            }
            Ok(())
        }
    );
    let page4: ICoreWebView2_4 = page.cast()?;
    hear!(
        page4,
        add_DownloadStarting,
        DownloadStartingEventHandler,
        |page, args, of| {
            match (page, args) {
                (Some(page), Some(args)) => download(&of, &page, args),
                _ => Ok(()),
            }
        }
    );
    let page15: ICoreWebView2_15 = page.cast()?;
    hear!(
        page15,
        add_FaviconChanged,
        FaviconChangedEventHandler,
        |page, _, of| {
            let Some(page) = page else { return Ok(()) };
            let page: ICoreWebView2_15 = page.cast()?;
            let of = of.clone();
            let got = GetFaviconCompletedHandler::create(Box::new(move |_, stream| {
                let mut bytes = vec![0; 1 << 17];
                let mut size = 0;
                if let Some(stream) = stream {
                    // SAFETY: the room is as large as it is said to be.
                    let _ =
                        unsafe { stream.Read(bytes.as_mut_ptr().cast(), 1 << 17, Some(&mut size)) };
                }
                let icon = match size as usize {
                    0 => Value::Null,
                    n if n == bytes.len() => Value::Null, // it goes on, and is no icon
                    n => format!("data:image/png;base64,{}", files::base64(&bytes[..n])).into(),
                };
                of.tell("icon", icon);
                Ok(())
            }));
            // SAFETY: as above.
            unsafe { page.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &got) }
        }
    );
    // "mailto:" and all others that start a program. The browser would ask the person about them, over whatever Minna shows.
    let page18: ICoreWebView2_18 = page.cast()?;
    hear!(
        page18,
        add_LaunchingExternalUriScheme,
        LaunchingExternalUriSchemeEventHandler,
        |_, args, of| {
            if let Some(args) = args {
                // SAFETY: as above.
                unsafe { args.SetCancel(true)? };
                // SAFETY: as above.
                of.refuse("address", &text(|to| unsafe { args.Uri(to) })?);
            }
            Ok(())
        }
    );
    // To see the screen is no permission, but a question of its own.
    let page27: ICoreWebView2_27 = page.cast()?;
    hear!(
        page27,
        add_ScreenCaptureStarting,
        ScreenCaptureStartingEventHandler,
        |_, args, of| {
            if let Some(args) = args {
                of.refuse("permission", "Screen");
                // SAFETY: as above.
                unsafe { args.SetCancel(true)? };
            }
            Ok(())
        }
    );

    hear!(
        controller,
        add_GotFocus,
        FocusChangedEventHandler,
        |_, _, of| {
            match with(of.key, |view| Ok(view.is_seen())) {
                Ok(true) => of.focus(true),
                // A new one gets it from the browser. What somebody types is not to go where they do not see it.
                _ => leave(&of.app),
            }
            Ok(())
        }
    );
    hear!(
        controller,
        add_LostFocus,
        FocusChangedEventHandler,
        |_, _, of| {
            of.focus(false);
            Ok(())
        }
    );
    // Tab, past the last thing in the page or before the first.
    hear!(
        controller,
        add_MoveFocusRequested,
        MoveFocusRequestedEventHandler,
        |_, args, of| {
            let mut why = Default::default();
            if let Some(args) = args {
                // SAFETY: as above.
                unsafe {
                    args.Reason(&mut why)?;
                    args.SetHandled(true)?;
                }
            }
            leave(&of.app);
            of.tell("tabbed", why != COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS);
            Ok(())
        }
    );
    // From the browser itself, before the page has it. What is taken here the page and its script never see.
    hear!(
        controller,
        add_AcceleratorKeyPressed,
        AcceleratorKeyPressedEventHandler,
        |_, args, of| {
            let Some(args) = args else { return Ok(()) };
            let (mut kind, mut code) = Default::default();
            // SAFETY: as above.
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut code)?;
            }
            let down = kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
            // SAFETY: it only looks.
            let held = |key, bit| {
                if unsafe { GetKeyState(key) } < 0 {
                    bit
                } else {
                    0
                }
            };
            let with = held(0x11, CTRL) | held(0x12, ALT) | held(0x10, SHIFT);
            if let Some(name) = of.keys.get(&(with, code)).filter(|_| down) {
                // SAFETY: as above.
                unsafe { args.SetHandled(true)? };
                of.tell("key", name.clone());
            }
            Ok(())
        }
    );
    Ok(())
}

fn tell_address(of: &Of, page: Option<ICoreWebView2>) -> Done<()> {
    let Some(page) = page else { return Ok(()) };
    let (mut back, mut forward) = Default::default();
    // SAFETY: called on the thread of the view.
    let url = unsafe {
        page.CanGoBack(&mut back)?;
        page.CanGoForward(&mut forward)?;
        text(|to| page.Source(to))?
    };
    let (back, forward) = (back.as_bool(), forward.as_bool());
    let url = plain(&bare(&url), 1 << 16);
    of.tell(
        "address",
        json!({ "url": url, "back": back, "forward": forward }),
    );
    Ok(())
}

// ---- a download

/// Where a file goes after a yes: never over another, nor over one that is on its way there.
fn free(folder: &Path, name: &str, going: &[PathBuf]) -> PathBuf {
    let (start, end) = match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    };
    let names = (1..).map(|n| folder.join(format!("{start} ({n}){end}")));
    let mut all = std::iter::once(folder.join(name)).chain(names);
    let good = |path: &PathBuf| !going.contains(path) && fs::symlink_metadata(path).is_err();
    all.find(good).expect("there is always a next number")
}

/// The person is asked, in the system's own question, and only about a page that they see. Without a yes no byte is kept.
/// A link to a file that opens beside begins in a view that shows nothing and never will: it is the page with the link that asks, and the
/// view is over at once. It came from a press, and is good for one question.
fn download(
    of: &Of,
    page: &ICoreWebView2,
    args: ICoreWebView2DownloadStartingEventArgs,
) -> Done<()> {
    // It is over, and a file that was asked about before is all that it is still there for.
    if of.told.over.load(Ordering::SeqCst) {
        // SAFETY: called on the thread of the view.
        unsafe {
            args.SetHandled(true)?;
            return args.SetCancel(true);
        }
    }
    let empty = with(of.key, |view| Ok(view.empty.get())).unwrap_or(false);
    let opener = of.from.as_ref().filter(|_| empty).and_then(|from| {
        let view = VIEWS.with_borrow(|all| all.get(&from.key).cloned())?;
        Some((view.of.clone(), view.web.webview()))
    });
    // SAFETY: called on the thread of the view, as is all that happens to the file.
    let (path, from, wait, going) = unsafe {
        args.SetHandled(true)?; // the browser shows nothing of its own
        let path = text(|to| args.ResultFilePath(to))?;
        let from = text(|to| opener.as_ref().map_or(page, |(_, page)| page).Source(to))?;
        (path, from, args.GetDeferral()?, args.DownloadOperation()?)
    };
    let file = path.rsplit(['\\', '/']).next().unwrap_or("").to_string();
    let name = asked(&file, 80);
    let host = Url::parse(&from).ok();
    let host = asked(
        host.as_ref().and_then(Url::host_str).unwrap_or("A page"),
        80,
    );
    let question = format!(
        "Keep a file from a web page?\n\n{host} wants to put “{name}” in your folder for downloads. Say yes only if you asked for it. A file from a page can be a program."
    );
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let number = COUNT.fetch_add(1, Ordering::Relaxed);
    let alone = opener.is_some();
    let asks = opener.map_or_else(|| of.clone(), |(asks, _)| asks);
    let seen = with(
        asks.key,
        |view| Ok(view.is_seen() && view.noes.get() < NOES),
    );
    let it = File {
        of: of.clone(),
        asks,
        file,
        name,
        args,
        wait,
        going,
        to: RefCell::default(),
        lost: Cell::default(),
        paused: Cell::default(),
    };
    FILES.with_borrow_mut(|all| all.insert(number, Rc::new(it)));
    if alone {
        of.end("closed", "");
    }
    if !seen.unwrap_or(false) {
        answered(number, false);
        return Ok(());
    }
    let app = of.app.clone();
    tauri::async_runtime::spawn(async move {
        let yes = match main_window(&app) {
            Ok(window) => {
                let core = app.state::<Arc<App>>().inner().clone();
                core.asks_too(ask::ask(&window, question)).await
            }
            Err(_) => false,
        };
        let _ = app.run_on_main_thread(move || answered(number, yes));
    });
    Ok(())
}
/// The person has said whether the file may come.
fn answered(number: u64, yes: bool) {
    let Some(it) = FILES.with_borrow(|all| all.get(&number).cloned()) else {
        return;
    };
    let _ = with(it.asks.key, |view| {
        let noes = view.noes.get().saturating_add(1);
        view.noes.set(if yes { 0 } else { noes });
        Ok(())
    });
    it.tell(if yes { "yes" } else { "no" });
    let begun = yes && !it.lost.get() && it.begin(number).is_ok();
    // SAFETY: on the thread of the view.
    let told = unsafe { it.args.SetCancel(!begun).and(it.wait.Complete()) };
    if begun && it.paused.get() {
        // SAFETY: as above.
        let _ = unsafe { it.going.Resume() };
    }
    if !begun || told.is_err() {
        if yes {
            it.tell("broken");
        }
        it.over(number);
    }
}
/// The browser has ended, and all files that were on their way with it.
fn lost() {
    for (number, it) in FILES.with_borrow(Clone::clone) {
        it.lost.set(true); // a yes that comes now is too late
        if it.to.borrow().is_some() {
            it.tell("broken");
            it.over(number);
        }
    }
}
impl File {
    /// Only now does the browser get to know the person's folder.
    fn begin(&self, number: u64) -> R<()> {
        let folder = self.of.app.path().download_dir().map_err(inside)?;
        let going: Vec<_> = FILES.with_borrow(|all| {
            let to = all.values().filter_map(|it| it.to.borrow().clone());
            to.collect()
        });
        let to = free(&folder, &self.file, &going);
        let ended = StateChangedEventHandler::create(Box::new(move |going, _| {
            let mut state = Default::default();
            if let Some(going) = going {
                // SAFETY: on the thread of the view.
                unsafe { going.State(&mut state)? };
            }
            let how = match state {
                COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED => "done",
                COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED => "broken",
                _ => return Ok(()),
            };
            if let Some(it) = FILES.with_borrow(|all| all.get(&number).cloned()) {
                it.tell(how);
                it.over(number);
            }
            Ok(())
        }));
        // SAFETY: on the thread of the view, and the text lives through the call.
        unsafe {
            let path = HSTRING::from(to.as_path());
            self.args.SetResultFilePath(&path).map_err(inside)?;
            let hear = self.going.add_StateChanged(&ended, &mut 0);
            hear.map_err(inside)?;
        }
        self.to.replace(Some(to));
        Ok(())
    }
    /// A file that does not come after a yes is spoken of, also when the page it came from is gone and nobody listens there.
    fn tell(&self, how: &str) {
        if how == "broken" && self.asks.told.over.load(Ordering::SeqCst) {
            let why = format!(
                "{} broke off on its way, and is not among your downloads.",
                self.name
            );
            let app = self.of.app.state::<Arc<App>>();
            return app.events.trouble(fail(Code::Missing, why));
        }
        self.asks
            .tell("download", json!({ "name": self.name, "how": how }));
    }
    fn over(&self, number: u64) {
        drop(FILES.with_borrow_mut(|all| all.remove(&number)));
        self.of.soon(|key| {
            if !gives(key) {
                drop(KEPT.with_borrow_mut(|all| all.remove(&key)));
            }
        });
    }
}
/// Whether a file of that view is asked about or on its way.
fn gives(key: u64) -> bool {
    FILES.with_borrow(|all| all.values().any(|it| it.of.key == key))
}

// ---- what a plugin does with a view

#[derive(Debug, Deserialize)]
pub struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
/// In the units of CSS in Minna's window. Only what is inside `cut` is seen.
#[derive(Debug, Deserialize)]
pub struct Spot {
    #[serde(flatten)]
    at: Rect,
    zoom: Option<f64>,
    cut: Option<Rect>,
}

type Edges = [i32; 4];
/// The sides on the screen: left, top, right and bottom.
fn edges(rect: &Rect, scale: f64) -> Edges {
    let on = |n: f64| (n * scale).round().clamp(-1e6, 1e6) as i32; // no number at all is 0
    let (x, y) = (on(rect.x), on(rect.y));
    let to = |from: f64, size: f64| on(from + size.max(0.0));
    [
        x,
        y,
        to(rect.x, rect.width).max(x),
        to(rect.y, rect.height).max(y),
    ]
}
/// The frame is the part that is seen, and the page inside it begins outside it.
fn frame(at: Edges, cut: Option<Edges>) -> (Edges, Edges) {
    let c = cut.unwrap_or(at);
    let (x, y) = (at[0].max(c[0]), at[1].max(c[1]));
    let (right, bottom) = (at[2].min(c[2]).max(x), at[3].min(c[3]).max(y));
    let inside = [at[0] - x, at[1] - y, at[2] - x, at[3] - y];
    ([x, y, right, bottom], inside)
}

impl View {
    /// Asks the page's small script what happens there, and tells it where links open. The answer comes when there is one, and then it is
    /// asked again. By way of the browser's tools: a message to the page would count as a press in it, and then it could open windows. And
    /// without the part of them that sends all that a page writes in its console, which can be made to choke the browser.
    fn ask_script(&self) -> Done<()> {
        let Some(world) = self.world.get() else {
            return Ok(());
        };
        let next = format!("minnaNext({:?})", self.links.get());
        let how = json!({ "expression": next, "contextId": world, "awaitPromise": true });
        let of = self.of.clone();
        ask_tools(
            &self.web.webview(),
            "Runtime.evaluate",
            &how,
            move |answer| {
                let answer: Value = answer
                    .ok()
                    .and_then(|text| serde_json::from_str(&text).ok())
                    .unwrap_or_default();
                // Nothing: another has asked since, or the page is gone.
                let said = answer["result"]["value"].as_str().unwrap_or("");
                if let Some(on) = said.strip_prefix("chosen ") {
                    of.tell("chosen", on == "1");
                } else if let Some(again) = said.strip_prefix("here ") {
                    let _ = with(of.key, |view| {
                        of.tell(
                            "here",
                            json!({ "url": view.address(), "again": again == "1" }),
                        );
                        Ok(())
                    });
                } else if let Some(at) = said.strip_prefix("place ") {
                    let _ = with(of.key, |view| {
                        let at = reads_at(at, ' ').filter(|at| at[4] > 1.0 || at[0] > 0.0);
                        of.tell("place", json!({ "url": view.address(), "at": at }));
                        Ok(())
                    });
                } else if said == "written" {
                    of.tell("written", Value::Null);
                } else if said == "there" {
                    of.tell("there", Value::Null);
                } else if let Some(turned) = wheel(said) {
                    of.tell("wheel", turned);
                } else {
                    return;
                }
                if of.told.too_much() {
                    return of.end("crashed", "it did too much at once");
                }
                let _ = with(of.key, |view| match view.world.get() == Some(world) {
                    true => view.ask_script().map_err(inside),
                    false => Ok(()),
                });
            },
        )
    }
    fn address(&self) -> String {
        // SAFETY: this is the thread of the view.
        let url = text(|to| unsafe { self.web.webview().Source(to) }).unwrap_or_default();
        plain(&bare(&url), 1 << 16)
    }
    fn is_seen(&self) -> bool {
        self.shown.get() && !COVERED.load(Ordering::SeqCst)
    }
    /// Shows it, or hides it, as `shown` and `COVERED` say. `low`: with as little memory as it can.
    fn turn(&self, low: bool) -> R<()> {
        let (seen, frame) = (self.is_seen(), self.web.hwnd().0.cast());
        let level = match low {
            true => wry::MemoryUsageLevel::Low,
            false => wry::MemoryUsageLevel::Normal,
        };
        let _ = self.web.set_memory_usage_level(level);
        // SAFETY: the window is there as long as the view, and this is its thread.
        unsafe {
            self.web.controller().SetIsVisible(seen).map_err(inside)?;
            ShowWindow(frame, if seen { SW_SHOWNA } else { SW_HIDE });
        }
        Ok(())
    }
    fn place(&self, spot: &Spot, scale: f64) -> R<()> {
        let cut = spot.cut.as_ref().map(|cut| edges(cut, scale));
        let ([x, y, right, bottom], inner) = frame(edges(&spot.at, scale), cut);
        let controller = self.web.controller();
        let mut bounds = Default::default();
        // SAFETY: the window is there as long as the view, and this is its thread.
        unsafe {
            controller.Bounds(&mut bounds).map_err(inside)?;
            [bounds.left, bounds.top, bounds.right, bounds.bottom] = inner;
            controller.SetBounds(bounds).map_err(inside)?;
            if let Some(zoom) = spot.zoom.filter(|z| z.is_finite()) {
                let zoom = zoom.clamp(0.25, 5.0);
                controller.SetZoomFactor(zoom).map_err(inside)?;
            }
            let _ = controller.NotifyParentWindowPositionChanged();
            let how = SWP_NOACTIVATE | SWP_NOZORDER;
            let frame = self.web.hwnd().0.cast();
            SetWindowPos(
                frame,
                std::ptr::null_mut(),
                x,
                y,
                right - x,
                bottom - y,
                how,
            );
        }
        Ok(())
    }
    /// The same text again goes to the next. What is found comes as "found".
    fn find(&self, words: &str, back: bool) -> R<()> {
        // SAFETY: this is the thread of the view, and the texts live through the calls.
        unsafe {
            let mut open = self.find.borrow_mut();
            if let Some((now, find)) = &*open
                && now == words
            {
                let next = if back {
                    find.FindPrevious()
                } else {
                    find.FindNext()
                };
                return next.map_err(inside);
            }
            if let Some((_, find)) = open.take() {
                find.Stop().map_err(inside)?;
            }
            if words.is_empty() {
                return Ok(());
            }
            let find = (|| {
                let find = self.web.webview().cast::<ICoreWebView2_28>()?.Find()?;
                let browser: ICoreWebView2Environment15 = self.web.environment().cast()?;
                let how = browser.CreateFindOptions()?;
                how.SetFindTerm(&HSTRING::from(words))?;
                how.SetShouldHighlightAllMatches(true)?;
                how.SetSuppressDefaultFindDialog(true)?;
                let tell = |of: &Of, find: &ICoreWebView2Find| {
                    let (mut at, mut count) = (0, 0);
                    find.ActiveMatchIndex(&mut at)?;
                    find.MatchCount(&mut count)?;
                    of.tell("found", json!({ "at": at.max(0), "count": count.max(0) }));
                    Done::Ok(())
                };
                let (one, two, first) = (self.of.clone(), self.of.clone(), self.of.clone());
                let moved =
                    FindActiveMatchIndexChangedEventHandler::create(Box::new(move |find, _| {
                        find.map_or(Ok(()), |find| tell(&one, &find))
                    }));
                let counted =
                    FindMatchCountChangedEventHandler::create(Box::new(move |find, _| {
                        find.map_or(Ok(()), |find| tell(&two, &find))
                    }));
                find.add_ActiveMatchIndexChanged(&moved, &mut 0)?;
                find.add_MatchCountChanged(&counted, &mut 0)?;
                let begun = find.clone();
                let begun =
                    FindStartCompletedHandler::create(Box::new(move |_| tell(&first, &begun)));
                find.Start(&how, &begun)?;
                Done::Ok(find)
            })();
            *open = Some((words.into(), find.map_err(inside)?));
        }
        Ok(())
    }
}

/// Asks the browser's own tools for something in the page. Called on the thread of the view.
fn ask_tools(
    page: &ICoreWebView2,
    what: &str,
    how: &Value,
    then: impl FnOnce(Done<String>) + 'static,
) -> Done<()> {
    let mut then = Some(then);
    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |how, answer| {
        if let Some(then) = then.take() {
            then(how.map(|()| answer));
        }
        Ok(())
    }));
    let (what, how) = (HSTRING::from(what), HSTRING::from(how.to_string()));
    // SAFETY: this is the thread of the view, and the texts live through the call.
    unsafe { page.CallDevToolsProtocolMethod(&what, &how, &done) }
}
/// A page that has come has a world of its own for the small script, and it is asked there.
fn find_script(of: &Of, page: ICoreWebView2) -> Done<()> {
    let (of, at) = (of.clone(), page.clone());
    let read = |answer: Done<String>| -> Value {
        answer
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    };
    ask_tools(&page, "Page.getFrameTree", &json!({}), move |answer| {
        let frame = &read(answer)["frameTree"]["frame"]["id"];
        let how = json!({ "frameId": frame, "worldName": WORLD });
        let _ = ask_tools(&at, "Page.createIsolatedWorld", &how, move |answer| {
            let world = read(answer)["executionContextId"].as_i64();
            let _ = with(of.key, |view| {
                view.world.set(world);
                view.ask_script().map_err(inside)
            });
        });
    })
}
/// Asks the browser's own tools for something in the page, for as long as `most`.
async fn tool(
    app: &AppHandle,
    key: u64,
    what: &'static str,
    how: Value,
    most: Duration,
) -> R<Value> {
    let (tell, hear) = oneshot::channel();
    on_main(app, move || {
        let page = with(key, |view| Ok(view.web.webview()))?;
        let then = move |answer: Done<String>| drop(tell.send(answer.map_err(inside)));
        ask_tools(&page, what, &how, then).map_err(inside)
    })
    .await?;
    let answer = tokio::time::timeout(most, hear).await;
    let answer = answer.map_err(|_| fail(Code::Late, "the page does not answer"))?;
    Ok(serde_json::from_str(&answer.map_err(inside)??)?)
}
/// As an address for `<img src>`. A page that is not seen has none to give.
async fn picture(app: &AppHandle, key: u64) -> R<String> {
    let how = json!({ "format": "jpeg", "quality": 80, "optimizeForSpeed": true });
    let answer = tool(app, key, "Page.captureScreenshot", how, PICTURE).await?;
    let picture = answer["data"].as_str().unwrap_or("");
    Ok(format!("data:image/jpeg;base64,{picture}"))
}

impl Web {
    pub async fn act(&self, what: &str, arg: String) -> R<Value> {
        let (app, key) = (&self.app, self.key);
        let page = async |work: fn(&WebView) -> wry::Result<()>| {
            on_main(app, move || {
                with(key, |view| work(&view.web).map_err(inside))
            })
            .await
        };
        match what {
            "go" => {
                let url = address(&arg)?;
                on_main(app, move || {
                    with(key, |view| {
                        view.noes.set(0);
                        view.web.load_url(&url).map_err(inside)
                    })
                })
                .await?;
            }
            "back" => page(|web| web.go_back()).await?,
            "forward" => page(|web| web.go_forward()).await?,
            "reload" => page(|web| web.reload()).await?,
            // SAFETY: `page` runs it on the thread of the view.
            "stop" => {
                page(|web| Ok(unsafe { web.webview().Stop() }.map_err(webview2_com::Error::from)?))
                    .await?
            }
            "forget" => page(|web| web.clear_all_browsing_data()).await?,
            "focus" => page(|web| web.focus()).await?,
            "leave" => {
                let of = app.clone();
                on_main(app, move || {
                    leave(&of);
                    Ok(())
                })
                .await?;
            }
            "links" => {
                let way = match arg.as_str() {
                    "beside" => "beside",
                    "here" => "here",
                    _ => "",
                };
                on_main(app, move || {
                    with(key, |view| {
                        view.links.set(way);
                        view.ask_script().map_err(inside)
                    })
                })
                .await?;
            }
            "place" => {
                let at = reads_at(&arg, ',').ok_or_else(|| fail(Code::Name, "that is no place"))?;
                on_main(app, move || {
                    with(key, |view| {
                        let world = view.world.get();
                        let world = world.ok_or_else(|| fail(Code::Missing, "there is no page"))?;
                        let go = format!("minnaPlace({})", json!(at));
                        let how = json!({ "expression": go, "contextId": world });
                        let page = view.web.webview();
                        ask_tools(&page, "Runtime.evaluate", &how, |_| ()).map_err(inside)
                    })
                })
                .await?;
            }
            "find" | "find back" => {
                let back = what == "find back";
                on_main(app, move || with(key, |view| view.find(&arg, back))).await?;
            }
            "picture" => return Ok(picture(app, key).await?.into()),
            "read" => {
                let world = on_main(app, move || {
                    with(key, |view| Ok(view.world.get().filter(|_| view.is_seen())))
                });
                let world = world
                    .await?
                    .ok_or_else(|| fail(Code::Missing, "only a page that is seen can be read"))?;
                let read = format!(
                    "minnaRead({:?})",
                    if arg == "chosen" { "chosen" } else { "page" }
                );
                let how = json!({ "expression": read, "contextId": world, "returnByValue": true });
                let mut answer = tool(app, key, "Runtime.evaluate", how, READ).await?;
                return Ok(answer["result"]["value"].take());
            }
            "show" => {
                on_main(app, move || {
                    with(key, |view| {
                        view.shown.set(true);
                        if COVERED.load(Ordering::SeqCst) {
                            view.of.tell("covered", true);
                        }
                        view.turn(false)
                    })
                })
                .await?;
                // Until it has drawn itself, so that a picture in its place can go. The site can lie, and then this only takes longer.
                let drawn = "new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(1))))";
                let how = json!({ "expression": drawn, "awaitPromise": true });
                let _ = tool(app, key, "Runtime.evaluate", how, DRAWN).await;
            }
            "hide" | "rest" => {
                let seen = on_main(app, move || with(key, |view| Ok(view.is_seen()))).await?;
                let last = match seen {
                    true => picture(app, key).await.ok(),
                    false => None,
                };
                let (of, low) = (app.clone(), what == "rest");
                on_main(app, move || {
                    let focused = with(key, |view| {
                        view.shown.set(false);
                        view.turn(low)?;
                        Ok(view.focused.get())
                    })?;
                    if focused {
                        leave(&of);
                    }
                    Ok(())
                })
                .await?;
                return Ok(last.into());
            }
            _ => return Err(fail(Code::Name, format!("a page cannot {what}"))),
        }
        Ok(Value::Null)
    }
}

/// All at once, so that they move together. One that has been closed meanwhile is passed over.
pub async fn place(app: &AppHandle, spots: Vec<(Arc<Thing>, Spot)>) -> R<()> {
    let spots: Vec<_> = spots
        .into_iter()
        .filter_map(|(thing, spot)| match &*thing {
            Thing::Web(web) => Some((web.key, spot)),
            _ => None,
        })
        .collect();
    let of = app.clone();
    on_main(app, move || {
        let scale = main_window(&of)?.scale_factor().map_err(inside)?;
        for (key, spot) in spots {
            match with(key, |view| view.place(&spot, scale)) {
                Err(e) if e.code != Code::Missing => return Err(e),
                _ => {}
            }
        }
        Ok(())
    })
    .await
}

/// Something of Minna's own opens over the page, or has closed. Each view gives the plugin a picture to put in its place, and goes.
pub async fn cover(app: &AppHandle, on: bool) -> R<()> {
    // One at a time, or the last would not be the one that counts.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    if COVERED.load(Ordering::SeqCst) == on {
        return Ok(());
    }
    let told = |v: Rc<View>| (v.of.key, v.of.told.clone());
    let seen: Vec<_> = on_main(app, move || Ok(shown().into_iter().map(told).collect())).await?;
    if on {
        let pictures = seen.iter().map(|(key, told)| async move {
            let most = tokio::time::timeout(DRAWN, picture(app, *key)).await;
            let picture = most.ok().and_then(|p| p.ok());
            told.tell("covered", picture.map_or(json!(true), Value::from));
        });
        futures_util::future::join_all(pictures).await;
        // Time for the plugin to draw it.
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    let of = app.clone();
    on_main(app, move || {
        COVERED.store(on, Ordering::SeqCst);
        let mut focused = false;
        for view in shown() {
            let _ = view.turn(false);
            focused |= view.focused.get();
        }
        if on && focused {
            leave(&of);
        }
        Ok(())
    })
    .await?;
    if !on {
        for (_, told) in seen {
            told.tell("covered", json!(false));
        }
    }
    Ok(())
}

/// The window has been moved. What a page opens outside itself, such as a list of choices, would else open where it was.
pub fn moved() {
    for view in shown() {
        // SAFETY: this is the thread of the view.
        let _ = unsafe { view.web.controller().NotifyParentWindowPositionChanged() };
    }
}

#[cfg(test)]
#[path = "web_test.rs"]
mod tests;
