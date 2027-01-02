//! The page lives in a process of its own, which can go down. Then its window is dead until somebody starts the page again.
//! What was written is with the core, or in the browser's own storage, and the page takes it up when it begins.
//! See learn.microsoft.com/microsoft-edge/webview2/concepts/process-related-events

use crate::App;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;

/// All of Minna is started again, and somebody sees to that.
pub static AGAIN: AtomicBool = AtomicBool::new(false);

/// Falls that are longer ago than this have nothing to do with each other.
const TOGETHER: u64 = 10 * 60;

#[derive(Debug, PartialEq)]
pub enum Then {
    Again,
    /// Without plugins, since one of them may be what does it.
    Safe,
    /// Plugins were not to blame, and it would only go on.
    Stop,
}

/// `falls`: when it has gone down, in seconds. `starting`: the page had not been up for long.
pub fn then(falls: &mut Vec<u64>, now: u64, starting: bool) -> Then {
    falls.retain(|at| now.abs_diff(*at) < TOGETHER);
    falls.push(now);
    match falls.len() {
        5.. => Then::Stop,
        3.. => Then::Safe,
        _ if starting => Then::Safe,
        _ => Then::Again,
    }
}

/// Until the first frame nobody may hear that the browser has gone: it is told to the window, and there may be none yet. Whoever waits
/// for one then waits for ever. So the processes are looked at from outside, from before the window is made.
pub struct Guard {
    began: Instant,
    /// The browser has been there, and since when it is not.
    seen: bool,
    gone: Option<Instant>,
}
impl Guard {
    /// `watch` hears of most of them sooner.
    const GONE: Duration = Duration::from_secs(2);
    /// A slow computer that has just been started may need long to make a window. One that has none after this never gets it.
    const LONGEST: Duration = Duration::from_secs(60);

    fn new(began: Instant) -> Guard {
        Guard {
            began,
            seen: false,
            gone: None,
        }
    }
    /// Is it over? `browser`: whether it is there, `made`: whether there is a window.
    fn is_over(&mut self, now: Instant, browser: bool, made: bool) -> bool {
        self.seen |= browser;
        self.gone = match self.seen && !browser {
            true => self.gone.or(Some(now)),
            false => None,
        };
        let long = |since: Instant, most| now.duration_since(since) >= most;
        self.gone.is_some_and(|since| long(since, Guard::GONE))
            || !made && long(self.began, Guard::LONGEST)
    }
}
/// There is a window, and `watch` hears of its browser.
static MADE: AtomicBool = AtomicBool::new(false);

pub fn guard(app: Arc<App>) {
    let mut guard = Guard::new(Instant::now());
    thread::spawn(move || {
        while !app.is_painted() {
            thread::sleep(Duration::from_millis(250));
            if AGAIN.load(Ordering::SeqCst) || crate::wait::is_leaving() {
                return;
            }
            let made = MADE.load(Ordering::SeqCst);
            if guard.is_over(Instant::now(), has_browser(), made)
                && !AGAIN.swap(true, Ordering::SeqCst)
            {
                eprintln!("the browser went before there was anything to see");
                if app.fell("") == Then::Stop {
                    crate::tell(AND_AGAIN);
                    std::process::exit(0);
                }
                by_force(&app);
            }
        }
    });
}

/// Not by way of the window, which may be what does not answer.
fn by_force(app: &App) -> ! {
    app.no_window();
    let again = std::env::current_exe().and_then(|me| {
        std::process::Command::new(me)
            // A link has been followed, and may be why it fell.
            .args(
                (std::env::args_os().skip(1))
                    .filter(|a| !crate::meant::is_link(&a.to_string_lossy())),
            )
            .spawn()
    });
    if let Err(e) = again {
        crate::tell(&format!(
            "Minna went down and could not start again. Your notes are in their folder as before.\n\n{e}"
        ));
    }
    std::process::exit(1)
}

/// The browser that this program has started. Its own parts are not ours.
#[cfg(windows)]
fn has_browser() -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::*,
    };
    let me = std::process::id();
    let name: Vec<u16> = "msedgewebview2.exe".encode_utf16().chain([0]).collect();
    // SAFETY: the entry has its size, and the list is closed when it has been read.
    unsafe {
        let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if all == INVALID_HANDLE_VALUE {
            return true; // nobody knows
        }
        let mut one = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(all, &mut one);
        let mut found = false;
        while more != 0 && !found {
            found = one.th32ParentProcessID == me && one.szExeFile.starts_with(&name);
            more = Process32NextW(all, &mut one);
        }
        CloseHandle(all);
        found
    }
}
#[cfg(not(windows))]
fn has_browser() -> bool {
    true
}

const AND_AGAIN: &str = "The part of Windows that shows Minna's window goes down again and again, so Minna closes. Your notes are in their folder as before. It may help to start the computer again.";

/// Of all that can fail only these two do not mend themselves. A page that does not answer may just be busy, and has words
/// in it: it is left alone.
#[cfg(windows)]
pub fn watch(window: &WebviewWindow) {
    use tauri::Manager;
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    let _ = window.with_webview(move |view| {
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, failed| {
            let Some(failed) = failed else { return Ok(()) };
            let mut kind = Default::default();
            // SAFETY: it lives through the call.
            unsafe { failed.ProcessFailedKind(&mut kind)? };
            let whole = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
            // Every window is told that the browser has gone. One of them is enough.
            if whole && label == "main"
                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
            {
                let (app, label) = (app.clone(), label.clone());
                std::thread::spawn(move || up(&app, &label, whole)); // the window waits for this
            }
            Ok(())
        }));
        // SAFETY: called on the thread of the window, as here.
        let _ = unsafe {
            view.controller()
                .CoreWebView2()
                .and_then(|page| page.add_ProcessFailed(&handler, &mut Default::default()))
        };
        MADE.store(true, Ordering::SeqCst);
    });
}
/// Only Windows' browser is asked yet.
#[cfg(not(windows))]
pub fn watch(_: &WebviewWindow) {
    MADE.store(true, Ordering::SeqCst);
}

#[cfg(windows)]
fn up(app: &tauri::AppHandle, label: &str, whole: bool) {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    if crate::wait::is_leaving() {
        return app.exit(0);
    }
    if whole && AGAIN.swap(true, Ordering::SeqCst) {
        return;
    }
    let kept = main.state::<Arc<App>>().inner().clone();
    let then = kept.fell(if whole { "" } else { label });
    if then == Then::Stop {
        app.dialog()
            .message(AND_AGAIN)
            .title("Minna")
            .blocking_show();
        return app.exit(0);
    }
    if whole {
        // Its windows have gone with it. The new Minna waits until this one, which is not to be seen, has let go.
        let _ = main.hide();
        kept.no_window();
        app.request_restart();
        thread::sleep(Duration::from_secs(15)); // then this has ended long ago
        by_force(&kept);
    }
    // A small window of a plugin's goes with the page when the plugin has to.
    let window = app.get_webview_window(label);
    let window = window.filter(|_| then == Then::Again).unwrap_or(main);
    let _ = window.reload();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_that_never_comes_is_not_waited_for() {
        let start = Instant::now();
        // What is there at each second, and when it is over.
        let over = |browser: fn(u64) -> bool, made: fn(u64) -> bool| {
            let mut guard = Guard::new(start);
            let at = |s| start + Duration::from_secs(s);
            (0..200).find(|s| guard.is_over(at(*s), browser(*s), made(*s)))
        };
        assert_eq!(over(|s| s > 3, |s| s > 5), None, "slow, but there");
        assert_eq!(over(|s| s > 40, |s| s > 50), None, "very slow");
        assert_eq!(over(|s| s != 4, |s| s > 5), None, "one look that missed it");
        assert_eq!(over(|s| (1..4).contains(&s), |_| false), Some(6));
        assert_eq!(over(|s| (1..9).contains(&s), |s| s > 5), Some(11));
        assert_eq!(over(|_| false, |_| false), Some(60), "it never began");
        assert_eq!(over(|_| true, |_| false), Some(60), "it does not answer");
    }

    #[cfg(windows)]
    #[test]
    fn only_a_browser_that_we_have_started_is_ours() {
        assert!(!has_browser(), "that of another program");
    }

    #[test]
    fn a_page_that_goes_down_each_time_is_not_started_for_ever() {
        let mut falls = vec![];
        let mut at = |now, starting| then(&mut falls, now, starting);
        assert_eq!(at(1000, false), Then::Again);
        assert_eq!(at(1000 + TOGETHER, false), Then::Again, "long ago");
        assert_eq!(at(1700, false), Then::Again);
        assert_eq!(at(1710, false), Then::Safe);
        assert_eq!(at(1720, true), Then::Safe);
        assert_eq!(at(1730, false), Then::Stop);
        assert_eq!(then(&mut vec![], 5, true), Then::Safe, "at its start");
    }
}
