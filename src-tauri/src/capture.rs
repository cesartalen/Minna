//! The key and the small window of the plugin `quick-capture`, over any program. The page in it may call nothing here.

use crate::types::{Code, R, fail};
use std::{path::Path, sync::Mutex, thread::JoinHandle};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub const WINDOW: &str = "capture";
const SIZE: (f64, f64) = (620.0, 96.0);

/// The thread that waits for the key, with its number.
static KEY: Mutex<Option<(u32, JoinHandle<()>)>> = Mutex::new(None);

pub fn on(app: &AppHandle, data: &Path) -> R<()> {
    let mut key = crate::watch::lock(&KEY);
    // The page was loaded again.
    if key.is_some() {
        return Ok(());
    }
    let pressed = app.clone();
    let taken = || fail(Code::Taken, "another program uses Alt Shift N");
    *key = Some(wait_for_key(move || open(&pressed)).ok_or_else(taken)?);
    // Made now and hidden, so that it is there at once when it is wanted.
    let made = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("capture.html".into()))
        .title("Quick capture")
        .inner_size(SIZE.0, SIZE.1)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .data_directory(data.into())
        .build();
    made.map_err(|e| {
        stop(key.take());
        fail(Code::Inside, e.to_string())
    })?;
    Ok(())
}

pub fn off(app: &AppHandle) {
    stop(crate::watch::lock(&KEY).take());
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.destroy();
    }
}

pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.hide();
    }
}

/// On the screen where the mouse is, a little above the middle. The key closes it again too.
fn open(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW) else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        return hide(app);
    }
    let at = app.cursor_position().ok();
    let screen = at.and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten());
    if let Some(screen) = screen.or_else(|| app.primary_monitor().ok().flatten()) {
        let (place, size, scale) = (screen.position(), screen.size(), screen.scale_factor());
        let x = f64::from(place.x) + (f64::from(size.width) - SIZE.0 * scale) / 2.0;
        let y = f64::from(place.y) + f64::from(size.height) * 0.28;
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
    crate::show(&window);
}

#[cfg(windows)]
mod system {
    #[repr(C)]
    #[derive(Default)]
    pub struct Message {
        pub window: isize,
        pub kind: u32,
        pub a: usize,
        pub b: isize,
        pub time: u32,
        pub at: [i32; 2],
        pub more: u32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn RegisterHotKey(window: isize, id: i32, with: u32, key: u32) -> i32;
        pub fn UnregisterHotKey(window: isize, id: i32) -> i32;
        pub fn GetMessageW(message: *mut Message, window: isize, from: u32, to: u32) -> i32;
        pub fn PostThreadMessageW(thread: u32, kind: u32, a: usize, b: isize) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        pub fn GetCurrentThreadId() -> u32;
    }
    pub const ALT_SHIFT_ONCE: u32 = 0x4005;
    pub const PRESSED: u32 = 0x312;
    pub const QUIT: u32 = 0x12;
}

/// None: another program has the key.
#[cfg(windows)]
fn wait_for_key(run: impl Fn() + Send + 'static) -> Option<(u32, JoinHandle<()>)> {
    use system::*;
    let (tell, told) = std::sync::mpsc::channel();
    let thread = std::thread::spawn(move || {
        // SAFETY: the key belongs to this thread, and `message` lives as long as the calls that fill it.
        unsafe {
            let ours = RegisterHotKey(0, 1, ALT_SHIFT_ONCE, u32::from(b'N')) != 0;
            let _ = tell.send(ours.then(|| GetCurrentThreadId()));
            let mut message = Message::default();
            while ours && GetMessageW(&mut message, 0, 0, 0) > 0 {
                if message.kind == PRESSED {
                    run();
                }
            }
            UnregisterHotKey(0, 1);
        }
    });
    Some((told.recv().ok()??, thread))
}

#[cfg(windows)]
fn stop(key: Option<(u32, JoinHandle<()>)>) {
    let Some((id, thread)) = key else { return };
    // SAFETY: a thread that has ended is told nothing.
    while !thread.is_finished()
        && unsafe { system::PostThreadMessageW(id, system::QUIT, 0, 0) } == 0
    {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let _ = thread.join(); // so that the key is free when this is done
}

#[cfg(not(windows))]
fn wait_for_key(_: impl Fn() + Send + 'static) -> Option<(u32, JoinHandle<()>)> {
    None
}
#[cfg(not(windows))]
fn stop(_: Option<(u32, JoinHandle<()>)>) {}
