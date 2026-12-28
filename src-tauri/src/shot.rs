//! A picture of what the window shows, taken by the browser in it. So it is right also when something lies over the window.

use crate::types::{Code, R, fail};
use tauri::WebviewWindow;

#[cfg(windows)]
pub fn take(window: &WebviewWindow) -> R<Vec<u8>> {
    use std::{sync::mpsc, time::Duration};
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};
    let failed = |why: String| fail(Code::Outside, format!("no picture: {why}"));
    if window.is_minimized().unwrap_or(false) {
        return Err(failed("the window is minimized".into()));
    }
    let (tell, told) = mpsc::channel();
    window
        .with_webview(move |view| {
            let done = tell.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, answer: String| {
                    let _ = done.send(result.map(|_| answer).map_err(|e| e.to_string()));
                    Ok(())
                },
            ));
            let what = CoTaskMemPWSTR::from("Page.captureScreenshot");
            let how = CoTaskMemPWSTR::from("{}");
            // SAFETY: this runs on the window's own thread, and both texts live until the call has returned.
            let asked = unsafe {
                view.controller().CoreWebView2().and_then(|page| {
                    page.CallDevToolsProtocolMethod(
                        *what.as_ref().as_pcwstr(),
                        *how.as_ref().as_pcwstr(),
                        &handler,
                    )
                })
            };
            if let Err(e) = asked {
                let _ = tell.send(Err(e.to_string()));
            }
        })
        .map_err(|e| failed(e.to_string()))?;
    let answer = told
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| failed("the window did not answer".into()))?
        .map_err(failed)?;
    let answer: serde_json::Value = serde_json::from_str(&answer)?;
    let picture = decode(answer["data"].as_str().unwrap_or_default());
    match picture.starts_with(b"\x89PNG") {
        true => Ok(picture),
        false => Err(failed("the answer was none".into())),
    }
}

#[cfg(not(windows))]
pub fn take(_: &WebviewWindow) -> R<Vec<u8>> {
    Err(fail(Code::Outside, "no picture: only on Windows"))
}

/// The way back from `files::base64`. What is not base64 is passed over.
#[cfg_attr(not(windows), allow(dead_code))]
fn decode(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut bits, mut have) = (0u32, 0);
    for c in text.bytes() {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        bits = bits << 6 | u32::from(value);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn there_and_back() {
        for n in 0..40u8 {
            let bytes: Vec<u8> = (0..n).map(|i| i.wrapping_mul(37) ^ 0xa5).collect();
            assert_eq!(super::decode(&crate::files::base64(&bytes)), bytes);
        }
    }
}
