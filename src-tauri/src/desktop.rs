//! What a plugin with `desktop` can do outside Minna's own window: the clipboard, a message from the system, a key that works in every
//! program, a small window, and opening something with its usual program. What lasts ends when it is dropped, see `powers.rs`.

use crate::{
    powers::News,
    types::{Code, R, fail},
    watch::lock,
};
use serde::Deserialize;
#[cfg(windows)]
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicUsize, Ordering},
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::{Semaphore, SemaphorePermit};

fn outside(what: &str) -> crate::types::CoreError {
    let why = std::io::Error::last_os_error();
    fail(Code::Outside, format!("{what}: {why}"))
}

// ---- a small window

/// Is there while the system asks the person something: the small windows that come back afterwards.
static ASKS: Mutex<Option<Vec<WebviewWindow>>> = Mutex::new(None);

/// While this is held no small window is seen, since one could cover what is asked and leave the answer. Those that stay come back.
pub struct Alone(());
impl Alone {
    pub fn new(app: &AppHandle) -> Alone {
        let mut asks = lock(&ASKS); // held to the end, so that none is hidden or shown in between
        let all = app.webview_windows().into_iter();
        let small = all.filter(|w| w.0 != "main" && w.1.is_visible().unwrap_or(true));
        let small: Vec<_> = small.collect();
        for (_, window) in &small {
            let _ = window.hide();
            let _ = window.is_visible(); // answered when it is hidden
        }
        let stays = small.into_iter().filter(|w| w.0.starts_with(STAYS));
        *asks = Some(stays.map(|w| w.1).collect());
        Alone(())
    }
}
impl Drop for Alone {
    fn drop(&mut self) {
        let mut asks = lock(&ASKS);
        for window in asks.take().into_iter().flatten() {
            let _ = window.show();
        }
    }
}
/// A window may be shown for as long as what is given is held.
fn may_show() -> R<MutexGuard<'static, Option<Vec<WebviewWindow>>>> {
    let asks = lock(&ASKS);
    match *asks {
        Some(_) => Err(fail(Code::Busy, "the person is asked something just now")),
        None => Ok(asks),
    }
}

/// Its name begins with one of these: it goes away when one goes on with something else, or it stays.
pub const LEAVES: &str = "leaves-";
const STAYS: &str = "stays-";
/// Each is a page of its own in memory.
static WINDOWS: Semaphore = Semaphore::const_new(20);

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct How {
    width: f64,
    height: f64,
    title: String,
    /// With the system's bar and border, so that it can be moved, made larger and closed.
    frame: bool,
    /// Over all others.
    top: bool,
    stay: bool,
}
impl Default for How {
    fn default() -> How {
        How {
            width: 400.0,
            height: 300.0,
            title: String::new(),
            frame: false,
            top: true,
            stay: false,
        }
    }
}

/// Made hidden, so that it is there at once when it is wanted. The page in it may call nothing here.
pub struct Small(WebviewWindow, #[expect(dead_code)] SemaphorePermit<'static>);

impl Small {
    pub fn new(app: &AppHandle, data: &Path, page: &str, how: How) -> R<Small> {
        static COUNT: AtomicUsize = AtomicUsize::new(0);
        let room = WINDOWS
            .try_acquire()
            .map_err(|_| fail(Code::Big, "there are too many small windows"))?;
        let kind = if how.stay { STAYS } else { LEAVES };
        let label = format!("{kind}{}", COUNT.fetch_add(1, Ordering::Relaxed));
        let within = |n: f64| {
            if n.is_finite() {
                n.clamp(40.0, 4000.0)
            } else {
                40.0
            }
        };
        let made = crate::own_window(app, &label, page, data)
            .title(how.title)
            .inner_size(within(how.width), within(how.height))
            .decorations(how.frame)
            .resizable(how.frame)
            .always_on_top(how.top)
            .skip_taskbar(!how.frame)
            .build()
            .map_err(|e| fail(Code::Inside, e.to_string()))?;
        crate::fallen::watch(&made);
        Ok(Small(made, room))
    }

    /// `how`: "show", "hide" or "toggle".
    pub fn turn(&self, how: &str) -> R<()> {
        let there = || self.0.is_visible().unwrap_or(false);
        match how {
            "show" => self.show()?,
            "toggle" if !there() => self.show()?,
            "toggle" | "hide" => {
                if let Some(back) = &mut *lock(&ASKS) {
                    back.retain(|w| w.label() != self.0.label());
                }
                let _ = self.0.hide();
            }
            _ => return Err(fail(Code::Name, format!("a window cannot {how}"))),
        }
        Ok(())
    }

    /// On the screen where the mouse is, a little above the middle.
    fn show(&self) -> R<()> {
        let _free = may_show()?;
        let window = &self.0;
        let at = window.cursor_position().ok();
        let screen = at.and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten());
        let screen = screen.or_else(|| window.primary_monitor().ok().flatten());
        if let (Some(screen), Ok(own), false) = (
            screen,
            window.outer_size(),
            window.is_visible().unwrap_or(false),
        ) {
            let (place, size) = (screen.position(), screen.size());
            let free = |all: u32, own: u32| (f64::from(all) - f64::from(own)).max(0.0);
            let x = f64::from(place.x) + free(size.width, own.width) * 0.5;
            let y = f64::from(place.y) + free(size.height, own.height) * 0.3;
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        }
        crate::show(window);
        Ok(())
    }
}
impl Drop for Small {
    fn drop(&mut self) {
        let _ = self.0.destroy();
    }
}

// ---- a key

/// "Alt Shift N": which of Alt 1, Ctrl 2, Shift 4 and Win 8, and the system's number of the key. At least two of them, or it could be a
/// key that somebody writes with, or copies with.
fn key(name: &str) -> R<(u32, u32)> {
    let wrong = |why: &str| fail(Code::Name, format!("the key {name:?} {why}"));
    let (mut with, mut key) = (0u32, None);
    for part in name.split([' ', '+']).filter(|p| !p.is_empty()) {
        let small = part.to_ascii_lowercase();
        let bit = match &*small {
            "alt" => 1,
            "ctrl" => 2,
            "shift" => 4,
            "win" => 8,
            _ => 0,
        };
        let number = || small.strip_prefix('f')?.parse().ok();
        let code = match (&*small, small.as_bytes()) {
            _ if bit > 0 => None,
            (_, [c @ (b'a'..=b'z' | b'0'..=b'9')]) => Some(u32::from(c.to_ascii_uppercase())),
            ("space", _) => Some(0x20),
            ("arrowleft", _) => Some(0x25),
            ("arrowup", _) => Some(0x26),
            ("arrowright", _) => Some(0x27),
            ("arrowdown", _) => Some(0x28),
            _ => match number() {
                Some(n @ 1..=24) => Some(0x6f + n),
                _ => return Err(wrong("has a part that is not known")),
            },
        };
        if with & bit != 0 || (code.is_some() && key.is_some()) {
            return Err(wrong("has more than one key"));
        }
        with |= bit;
        key = key.or(code);
    }
    if with.count_ones() < 2 {
        return Err(wrong(
            "needs two of Ctrl, Alt, Shift and Win, since it is taken from all programs",
        ));
    }
    Ok((
        with,
        key.ok_or_else(|| wrong("has only Ctrl, Alt, Shift or Win"))?,
    ))
}

/// The key tells "pressed" each time, until what is given back is dropped.
pub fn take(name: &str, news: Arc<News>) -> R<Waiting> {
    let (with, key) = key(name)?;
    let taken = format!("another program uses {name}");
    system::take(with, key, news).ok_or_else(|| fail(Code::Taken, taken))
}

/// A thread that hears what the system says to it, with its number.
pub struct Waiting(u32, Option<JoinHandle<()>>);
impl Drop for Waiting {
    fn drop(&mut self) {
        if let Some(thread) = self.1.take() {
            system::end(self.0, &thread);
            let _ = thread.join(); // so that the key is free when this is done
        }
    }
}

// ---- a message from the system

/// Tells "pressed", or "gone" when it has gone by itself.
pub fn notify(
    title: &str,
    text: &str,
    news: Arc<News>,
    pressed: impl Fn() + Send + 'static,
) -> R<Waiting> {
    let done = system::notify(title, text, news, pressed);
    done.ok_or_else(|| fail(Code::Outside, "the system does not show messages now"))
}

// ---- the clipboard

/// The text on it, with the ends of its lines as in a note. "" when there is none.
pub fn copied() -> R<String> {
    Ok(system::copied()?.replace("\r\n", "\n"))
}
pub fn copy(text: &str) -> R<()> {
    let text = text.replace("\r\n", "\n");
    system::copy(&match cfg!(windows) {
        true => text.replace('\n', "\r\n"),
        false => text,
    })
}

// ---- opening something

/// What is opened with its usual program. All else could be a program, or make one start, and is shown in its folder: a list of what is
/// dangerous would never be whole. Without the old kinds of Office, which can have macros, and `svg` and `html`, which have scripts.
const KNOWN: &[&str] = &[
    "txt", "md", "csv", "tsv", "log", "pdf", "epub", "rtf", "docx", "xlsx", "pptx", "odt", "ods",
    "odp", // documents
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "avif", // pictures
    "mp3", "wav", "flac", "ogg", "opus", "m4a", "aac", // sound
    "mp4", "m4v", "mov", "mkv", "webm", "avi", // film
];

#[derive(Debug, PartialEq)]
enum Way {
    /// An address or a file, with its usual program.
    Open(String),
    /// A folder, or a file in its folder.
    Show(PathBuf),
}

pub fn open(what: &str) -> R<()> {
    match way(what)? {
        way if crate::commands::is_test() => noted(way),
        Way::Open(what) => system::open(&what),
        Way::Show(path) => crate::folder::show(&path),
    }
}

/// A test opens nothing. In its own data it can see what would have been.
fn noted(way: Way) -> R<()> {
    use std::io::Write;
    if let (Way::Open(what), Some(data)) = (way, std::env::var_os("MINNA_DATA")) {
        let to = Path::new(&data).join("opened.txt");
        let mut to = std::fs::File::options()
            .create(true)
            .append(true)
            .open(to)?;
        writeln!(to, "{what}")?;
    }
    Ok(())
}

/// Where a link in a note leads, if it is on the web. Not one with a name before the address, "https://bank.test@else.test", which
/// looks like another place, and not one that is long enough to carry a note.
#[cfg_attr(not(windows), expect(dead_code))]
fn web(link: &str) -> Option<String> {
    let url = reqwest::Url::parse(link).ok()?;
    let plain = url.username().is_empty() && url.password().is_none();
    let good = plain && matches!(url.scheme(), "http" | "https") && url.as_str().len() <= 2000;
    good.then(|| url.into())
}

/// The core's own promise, whatever the page's script says: one press opens one link, and nobody opens them faster than this.
#[derive(Default)]
struct Presses {
    last: String,
    opened: Option<Instant>,
}
impl Presses {
    const APART: Duration = Duration::from_millis(300);

    /// `press`: when it was, which is its name.
    fn opens(&mut self, press: &str, now: Instant) -> bool {
        let new = self.last != press;
        self.last = press.into();
        let soon = |at| now.duration_since(at) < Presses::APART;
        let opens = new && !self.opened.is_some_and(soon);
        if opens {
            self.opened = Some(now);
        }
        opens
    }
}

/// A pressed link opens in the person's browser. `pressed.js` sees the press in a world of its own, where no plugin reaches, and only
/// that world can call `minnaPressed`. A page that asks for a new window gets none, whoever asks.
#[cfg(windows)]
pub fn links(window: &WebviewWindow) {
    use webview2_com::{
        CallDevToolsProtocolMethodCompletedHandler as Done, CoTaskMemPWSTR,
        DevToolsProtocolEventReceivedEventHandler as Heard, take_pwstr,
    };
    const WORLD: &str = "minna-pressed";
    const TELL: &str = "minnaPressed";
    let _ = window.with_webview(|view| {
        let mut presses = Presses::default();
        let heard = Heard::create(Box::new(move |_, told| {
            let Some(told) = told else { return Ok(()) };
            let mut text = Default::default();
            // SAFETY: it lives through the call, and is given back to the system by `take_pwstr`.
            let text = unsafe {
                told.ParameterObjectAsJson(&mut text)?;
                take_pwstr(text)
            };
            let told: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            if let (true, Some(told)) = (told["name"] == TELL, told["payload"].as_str())
                && let Some((press, link)) = told.split_once(' ')
                && let Some(link) = web(link)
                && presses.opens(press, Instant::now())
            {
                std::thread::spawn(move || open(&link)); // the page waits for this
            }
            Ok(())
        }));
        let text = |t: &str| CoTaskMemPWSTR::from(t);
        // SAFETY: called on the thread of the window, as here, and the texts live through the calls.
        let _ = unsafe {
            view.controller().CoreWebView2().and_then(|page| {
                let event = text("Runtime.bindingCalled");
                page.GetDevToolsProtocolEventReceiver(*event.as_ref().as_pcwstr())?
                    .add_DevToolsProtocolEventReceived(&heard, &mut Default::default())?;
                let binding = json!({ "name": TELL, "executionContextName": WORLD });
                let script = json!({ "source": include_str!("pressed.js"), "worldName": WORLD, "runImmediately": true });
                for (what, how) in [
                    ("Runtime.enable", json!({})),
                    ("Page.enable", json!({})),
                    ("Runtime.addBinding", binding),
                    ("Page.addScriptToEvaluateOnNewDocument", script),
                ] {
                    let (what, how) = (text(what), text(&how.to_string()));
                    let done = Done::create(Box::new(|_, _| Ok(())));
                    let (what, how) = (what.as_ref(), how.as_ref());
                    page.CallDevToolsProtocolMethod(*what.as_pcwstr(), *how.as_pcwstr(), &done)?;
                }
                Ok(())
            })
        };
    });
}
/// Only Windows' browser is asked yet.
#[cfg(not(windows))]
pub fn links(_: &WebviewWindow) {}

fn way(what: &str) -> R<Way> {
    let not = |why: &str| Err(fail(Code::Name, format!("{what}: {why}")));
    if let Ok(url) = reqwest::Url::parse(what)
        && matches!(url.scheme(), "http" | "https")
    {
        return Ok(Way::Open(url.into()));
    }
    let path = Path::new(what);
    if !path.is_absolute() || what.starts_with(r"\\.\") {
        return not("neither a whole path nor an address with https:");
    }
    // The real one: a name can end in a dot, or lead somewhere else.
    let real = std::fs::canonicalize(path)?;
    // "a.exe:b.txt" is a part of a.exe.
    let name = real.file_name().map(|n| n.to_string_lossy());
    let ending = name.as_ref().filter(|n| !n.contains(':'));
    let ending = ending.and_then(|n| Some(n.rsplit_once('.')?.1.to_lowercase()));
    let known = ending.is_some_and(|e| KNOWN.contains(&&*e));
    Ok(match known && real.is_file() {
        true => Way::Open(crate::folder::shown(&real)),
        false => Way::Show(real),
    })
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::ptr::{null, null_mut};

    pub type Handle = *mut std::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct Message {
        window: usize,
        kind: u32,
        a: usize,
        b: isize,
        time: u32,
        at: [i32; 2],
        more: u32,
    }
    /// NOTIFYICONDATAW
    #[repr(C)]
    pub struct Icon {
        size: u32,
        window: Handle,
        id: u32,
        has: u32,
        message: u32,
        icon: Handle,
        tip: [u16; 128],
        state: u32,
        state_mask: u32,
        text: [u16; 256],
        version: u32,
        title: [u16; 64],
        how: u32,
        guid: [u32; 4],
        large: Handle,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn RegisterHotKey(window: isize, id: i32, with: u32, key: u32) -> i32;
        fn UnregisterHotKey(window: isize, id: i32) -> i32;
        fn GetMessageW(message: *mut Message, window: isize, from: u32, to: u32) -> i32;
        fn PostThreadMessageW(thread: u32, kind: u32, a: usize, b: isize) -> i32;
        fn CreateWindowExW(
            more: u32,
            class: *const u16,
            name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: isize,
            menu: Handle,
            program: Handle,
            own: Handle,
        ) -> Handle;
        fn DestroyWindow(window: Handle) -> i32;
        fn SetWindowLongPtrW(window: Handle, what: i32, to: isize) -> isize;
        fn DefWindowProcW(window: Handle, kind: u32, a: usize, b: isize) -> isize;
        fn SetTimer(window: isize, id: usize, after: u32, run: *const ()) -> usize;
        fn LoadIconW(program: Handle, name: usize) -> Handle;
        fn OpenClipboard(window: isize) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn IsClipboardFormatAvailable(kind: u32) -> i32;
        fn GetClipboardData(kind: u32) -> Handle;
        fn SetClipboardData(kind: u32, what: Handle) -> Handle;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThreadId() -> u32;
        fn GetModuleHandleW(name: *const u16) -> Handle;
        fn GlobalAlloc(how: u32, size: usize) -> Handle;
        fn GlobalFree(what: Handle) -> Handle;
        fn GlobalLock(what: Handle) -> *mut u16;
        fn GlobalUnlock(what: Handle) -> i32;
        fn GlobalSize(what: Handle) -> usize;
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn Shell_NotifyIconW(what: u32, icon: *const Icon) -> i32;
        fn ShellExecuteW(
            window: isize,
            how: *const u16,
            what: *const u16,
            with: *const u16,
            folder: *const u16,
            show: i32,
        ) -> isize;
    }

    const PRESSED: u32 = 0x312;
    const QUIT: u32 = 0x12;
    const TIMER: u32 = 0x113;
    /// A message of our own.
    const ICON: u32 = 0x8000;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16()
            .map(|c| if c == 0 { 32 } else { c })
            .chain([0])
            .collect()
    }
    /// As much as there is room for, and always a zero at the end.
    fn fill<const N: usize>(text: &str) -> [u16; N] {
        let mut to = [0; N];
        let mut size = 0;
        for c in text.chars().filter(|c| *c != '\0') {
            if size + c.len_utf16() >= N {
                break;
            }
            size += c.encode_utf16(&mut to[size..]).len();
        }
        to
    }

    /// A thread of its own that begins something, hears what is said to it until `each` has had enough, and ends it.
    fn waiting<T>(
        begin: impl FnOnce() -> Option<T> + Send + 'static,
        each: impl Fn(u32, isize) -> bool + Send + 'static,
        end: impl FnOnce(T) + Send + 'static,
    ) -> Option<Waiting> {
        let (tell, told) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            let begun = begin();
            // SAFETY: it only tells a number.
            let _ = tell.send(begun.is_some().then(|| unsafe { GetCurrentThreadId() }));
            let Some(begun) = begun else { return };
            let mut message = Message::default();
            // SAFETY: `message` lives as long as the calls that fill it.
            while unsafe { GetMessageW(&mut message, 0, 0, 0) } > 0 {
                if !each(message.kind, message.b) {
                    break;
                }
            }
            end(begun);
        });
        Some(Waiting(told.recv().ok()??, Some(thread)))
    }

    pub fn end(id: u32, thread: &JoinHandle<()>) {
        // SAFETY: a thread that has ended is told nothing.
        while !thread.is_finished() && unsafe { PostThreadMessageW(id, QUIT, 0, 0) } == 0 {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    pub fn take(with: u32, key: u32, news: Arc<News>) -> Option<Waiting> {
        const ONCE: u32 = 0x4000; // not again and again while it is held
        waiting(
            // SAFETY: the key belongs to this thread, which also gives it back.
            move || (unsafe { RegisterHotKey(0, 1, with | ONCE, key) } != 0).then_some(()),
            move |kind, _| {
                if kind == PRESSED {
                    news.tell("pressed".into());
                }
                true
            },
            |()| {
                // SAFETY: as above.
                unsafe { UnregisterHotKey(0, 1) };
            },
        )
    }

    /// As when the key is pressed, without pressing any.
    #[cfg(test)]
    pub fn press(waiting: &Waiting) {
        // SAFETY: the thread is there as long as `waiting` is.
        unsafe { PostThreadMessageW(waiting.0, PRESSED, 1, 0) };
    }

    /// The system sends it here, past the thread's own list of messages, so it is put there.
    unsafe extern "system" fn pass_on(window: Handle, kind: u32, a: usize, b: isize) -> isize {
        // SAFETY: the system calls this with a window that is there, on the thread that made it.
        unsafe {
            if kind == ICON {
                PostThreadMessageW(GetCurrentThreadId(), ICON, a, b);
                return 0;
            }
            DefWindowProcW(window, kind, a, b)
        }
    }

    /// Beside the clock, for a window that nobody sees. `hidden`: only to see that the system takes it.
    pub fn icon(title: &str, text: &str, hidden: bool) -> Option<(Handle, Icon)> {
        const ONLY_MESSAGES: isize = -3;
        const PROCEDURE: i32 = -4;
        const MESSAGE_ICON_TIP_STATE_TEXT: u32 = 1 | 2 | 4 | 8 | 0x10;
        const HIDDEN: u32 = 1;
        const LARGE_ICON_OF_OURS_AND_QUIET_WHEN_ASKED: u32 = 4 | 0x20 | 0x80;
        const ADD: u32 = 0;
        // SAFETY: the texts end with a zero and live through the calls, and `Icon` has the shape and size that are documented. The window
        // belongs to this thread.
        unsafe {
            let (class, program) = (wide("STATIC"), GetModuleHandleW(null()));
            let none = null_mut();
            let window = CreateWindowExW(
                0,
                class.as_ptr(),
                null(),
                0,
                0,
                0,
                0,
                0,
                ONLY_MESSAGES,
                none,
                program,
                none,
            );
            if window.is_null() {
                return None;
            }
            SetWindowLongPtrW(window, PROCEDURE, pass_on as *const () as isize);
            let ours = LoadIconW(program, 32512);
            let ours = if ours.is_null() {
                LoadIconW(none, 32512)
            } else {
                ours
            };
            let has = MESSAGE_ICON_TIP_STATE_TEXT;
            let icon = Icon {
                size: size_of::<Icon>() as u32,
                window,
                id: 1,
                has: if hidden { has & !0x10 } else { has },
                message: ICON,
                icon: ours,
                tip: fill("Minna"),
                state: if hidden { HIDDEN } else { 0 },
                state_mask: HIDDEN,
                // Without a text nothing is shown at all.
                text: fill(if text.is_empty() { " " } else { text }),
                version: 0,
                title: fill(title),
                how: LARGE_ICON_OF_OURS_AND_QUIET_WHEN_ASKED,
                guid: [0; 4],
                large: ours,
            };
            if Shell_NotifyIconW(ADD, &icon) == 0 {
                DestroyWindow(window);
                return None;
            }
            Some((window, icon))
        }
    }
    pub fn take_away((window, icon): (Handle, Icon)) {
        const DELETE: u32 = 2;
        // SAFETY: both are ours, made on this thread.
        unsafe {
            Shell_NotifyIconW(DELETE, &icon);
            DestroyWindow(window);
        }
    }

    pub fn notify(
        title: &str,
        text: &str,
        news: Arc<News>,
        pressed: impl Fn() + Send + 'static,
    ) -> Option<Waiting> {
        const MINUTE: u32 = 60_000;
        let (title, text) = (title.to_string(), text.to_string());
        waiting(
            move || {
                let shown = icon(&title, &text, false)?;
                // SAFETY: it belongs to this thread, and nothing is called.
                unsafe { SetTimer(0, 0, MINUTE, null()) };
                Some(shown)
            },
            move |kind, what| {
                // Pressed: the message or the icon itself. Gone: hidden, or its time is out.
                match (kind, what & 0xffff) {
                    (ICON, 0x405 | 0x202) => {
                        pressed();
                        news.tell("pressed".into());
                    }
                    (ICON, 0x403 | 0x404) | (TIMER, _) => news.tell("gone".into()),
                    _ => return true,
                }
                false
            },
            take_away,
        )
    }

    const TEXT: u32 = 13;
    /// Closed again when it is dropped.
    struct Clipboard;
    impl Clipboard {
        fn open() -> R<Clipboard> {
            for _ in 0..50 {
                // SAFETY: it takes no pointer.
                if unsafe { OpenClipboard(0) } != 0 {
                    return Ok(Clipboard);
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Err(fail(Code::Busy, "another program holds the clipboard"))
        }
    }
    impl Drop for Clipboard {
        fn drop(&mut self) {
            // SAFETY: this thread has it open.
            unsafe { CloseClipboard() };
        }
    }

    pub fn copied() -> R<String> {
        let _open = Clipboard::open()?;
        // SAFETY: what is there belongs to the system as long as the clipboard is open, and no more is read than it is large.
        unsafe {
            if IsClipboardFormatAvailable(TEXT) == 0 {
                return Ok(String::new());
            }
            let it = GetClipboardData(TEXT);
            let at = if it.is_null() {
                null_mut()
            } else {
                GlobalLock(it)
            };
            if at.is_null() {
                return Err(outside("the clipboard cannot be read"));
            }
            let all = std::slice::from_raw_parts(at, GlobalSize(it) / 2);
            let size = all.iter().position(|c| *c == 0).unwrap_or(all.len());
            let text = String::from_utf16_lossy(&all[..size]);
            GlobalUnlock(it);
            Ok(text)
        }
    }

    pub fn copy(text: &str) -> R<()> {
        const MOVEABLE: u32 = 2;
        let text = wide(text);
        // SAFETY: the piece of memory has room for the text, and is the system's from the moment it takes it.
        unsafe {
            let it = GlobalAlloc(MOVEABLE, text.len() * 2);
            let at = if it.is_null() {
                null_mut()
            } else {
                GlobalLock(it)
            };
            if at.is_null() {
                return Err(outside("there is no room for the text"));
            }
            at.copy_from_nonoverlapping(text.as_ptr(), text.len());
            GlobalUnlock(it);
            let open = Clipboard::open().inspect_err(|_| {
                GlobalFree(it);
            })?;
            EmptyClipboard();
            if SetClipboardData(TEXT, it).is_null() {
                let why = outside("the clipboard did not take the text");
                GlobalFree(it);
                return Err(why);
            }
            drop(open);
        }
        Ok(())
    }

    pub fn open(what: &str) -> R<()> {
        const NORMAL: i32 = 1;
        let (how, name) = (wide("open"), wide(what));
        // SAFETY: the texts end with a zero and live through the call.
        let done = unsafe { ShellExecuteW(0, how.as_ptr(), name.as_ptr(), null(), null(), NORMAL) };
        if done <= 32 {
            return Err(outside(&format!("{what} could not be opened")));
        }
        Ok(())
    }
}

/// Only opening is there yet.
#[cfg(not(windows))]
mod system {
    use super::*;

    fn none<T>() -> R<T> {
        Err(fail(Code::Outside, "this is only made for Windows yet"))
    }
    pub fn take(_: u32, _: u32, _: Arc<News>) -> Option<Waiting> {
        None
    }
    pub fn end(_: u32, _: &JoinHandle<()>) {}
    pub fn notify(
        _: &str,
        _: &str,
        _: Arc<News>,
        _: impl Fn() + Send + 'static,
    ) -> Option<Waiting> {
        None
    }
    pub fn copied() -> R<String> {
        none()
    }
    pub fn copy(_: &str) -> R<()> {
        none()
    }
    pub fn open(what: &str) -> R<()> {
        crate::folder::show(Path::new(what))
    }
}

#[cfg(test)]
#[path = "desktop_test.rs"]
mod tests;
