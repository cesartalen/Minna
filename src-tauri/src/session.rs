//! When Windows ends, because somebody shuts down or signs out, it asks every window and then ends every program, without the cross. What was
//! typed or moved in the last moment waits in the page, so the page is asked to save it before Windows gets its yes.
#![cfg(windows)]
use crate::App;
use std::{
    ptr::null_mut,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::Threading::SetProcessShutdownParameters,
    UI::{Shell::*, WindowsAndMessaging::*},
};

/// The page has answered.
pub static SAVED: AtomicBool = AtomicBool::new(false);
/// After five seconds Windows tells the person that Minna holds it up.
const MOST: Duration = Duration::from_secs(3);

/// For as long as the program runs.
pub fn watch(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else { return };
    let mine = Box::into_raw(Box::new(window.clone()));
    // SAFETY: on the thread of the window, and what is given to `asked` is never taken back.
    unsafe {
        SetWindowSubclass(hwnd.0 as HWND, Some(asked), 1, mine as usize);
        // Before the browser that the page is in, which has the usual 0x280.
        SetProcessShutdownParameters(0x300, 0);
    }
}

unsafe extern "system" fn asked(
    hwnd: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    window: usize,
) -> LRESULT {
    if message == WM_QUERYENDSESSION {
        // SAFETY: see `watch`.
        save(unsafe { &*(window as *const WebviewWindow) });
    }
    // SAFETY: just as it came.
    unsafe { DefSubclassProc(hwnd, message, w, l) }
}

/// The page saves through this very thread, so its messages are seen to meanwhile.
fn save(window: &WebviewWindow) {
    SAVED.store(false, Ordering::SeqCst);
    if window.eval("dispatchEvent(new Event('ending'))").is_err() {
        return;
    }
    let start = Instant::now();
    while !SAVED.load(Ordering::SeqCst) && start.elapsed() < MOST {
        // SAFETY: an ordinary loop of messages, on the thread of the window.
        unsafe {
            MsgWaitForMultipleObjects(0, null_mut(), 0, 10, QS_ALLINPUT);
            let mut message = MSG::default();
            while PeekMessageW(&mut message, null_mut(), 0, 0, PM_REMOVE) != 0 {
                if message.message == WM_QUIT {
                    return PostQuitMessage(message.wParam as i32);
                }
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
    }
    // It may have hung, and would do so again at each start if nobody knew.
    if !SAVED.load(Ordering::SeqCst) {
        window.state::<Arc<App>>().closing();
    }
}
