#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod changes;
mod edit;
mod files;
mod folder;
mod format;
mod look;
mod names;
mod notes;
mod plugins;
mod repair;
mod search;
mod store;
mod types;

use std::{path::PathBuf, thread, time::Duration};
use tauri::{Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, window::Color};

/// Paper and ink per theme. The same values are --col and --ink in `src/app.css`.
fn colours(theme: Theme) -> (Color, Color) {
    match theme {
        Theme::Dark => (Color(0x0f, 0x13, 0x17, 255), Color(0xed, 0xf0, 0xf4, 255)),
        _ => (Color(0xf5, 0xf7, 0xf9, 255), Color(0x0c, 0x11, 0x17, 255)),
    }
}

/// Makes the native title bar look like part of the page. Windows 10 ignores this.
#[cfg(windows)]
fn paint_bar(window: &WebviewWindow, theme: Theme) {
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
    let (paper, ink) = colours(theme);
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
fn paint_bar(_: &WebviewWindow, _: Theme) {}

fn show(window: &WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

/// The page calls this when its first frame is ready, so the window never flashes white.
#[tauri::command]
fn painted(window: WebviewWindow) {
    show(&window);
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![painted])
        .setup(|app| {
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Minna")
                .inner_size(1280.0, 800.0)
                .min_inner_size(360.0, 480.0)
                .visible(false);
            // Tests keep their data apart from the user's.
            if let Some(data) = std::env::var_os("MINNA_DATA") {
                builder = builder.data_directory(PathBuf::from(data));
            }
            let window = builder.build()?;
            let theme = window.theme()?;
            window.set_background_color(Some(colours(theme).0))?;
            paint_bar(&window, theme);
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
            if let tauri::WindowEvent::ThemeChanged(theme) = event
                && let Some(window) = window.get_webview_window("main")
            {
                let _ = window.set_background_color(Some(colours(*theme).0));
                paint_bar(&window, *theme);
            }
        })
        .run(tauri::generate_context!())
        .expect("Minna could not start");
}
