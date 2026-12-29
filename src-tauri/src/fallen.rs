//! The page lives in a process of its own, which can go down. Then its window is dead until somebody starts the page again.
//! What was written is with the core, or in the browser's own storage, and the page takes it up when it begins.
//! See learn.microsoft.com/microsoft-edge/webview2/concepts/process-related-events

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::WebviewWindow;

/// All of Minna is started again.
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
    });
}
/// Only Windows' browser is asked yet.
#[cfg(not(windows))]
pub fn watch(_: &WebviewWindow) {}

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
    let kept = main.state::<std::sync::Arc<crate::App>>();
    let then = kept.fell(if whole { "" } else { label });
    if then == Then::Stop {
        let words = "The part of Windows that shows Minna's window goes down again and again, so Minna closes. Your notes are in their folder as before. It may help to start the computer again.";
        app.dialog().message(words).title("Minna").blocking_show();
        return app.exit(0);
    }
    if whole {
        // Its windows have gone with it. The new Minna waits until this one, which is not to be seen, has let go.
        let _ = main.hide();
        kept.no_window();
        AGAIN.store(true, Ordering::SeqCst);
        return app.request_restart();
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
