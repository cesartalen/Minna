//! The window's page lives in Windows' browser, a process of its own that holds a folder in Minna's data. One that a page has choked can
//! live on when Minna has ended, for many minutes, and as long as it does no other Minna gets a window. So the one we started is noted, and
//! ended when it does not end by itself. The web pages of plugins have another one, noted in a folder of its own.
#![cfg(windows)]
use std::{fs, path::Path, time::Duration};
use tauri::WebviewWindow;
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, HANDLE, WAIT_TIMEOUT},
    System::Threading::*,
};

const NOTED: &str = "browser";

/// A process, until this goes.
struct Process(HANDLE);
impl Process {
    fn open(pid: u32) -> Option<Process> {
        let may = PROCESS_SYNCHRONIZE | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION;
        // SAFETY: it takes any number, and gives nothing when there is no such process.
        let it = unsafe { OpenProcess(may, 0, pid) };
        (!it.is_null()).then_some(Process(it))
    }
    /// When it began. Windows gives the number of one that has ended to another, and never with the same time.
    fn began(&self) -> Option<u64> {
        let mut times = [FILETIME::default(); 4];
        let [began, ended, inside, outside] = &mut times;
        // SAFETY: the process is held open, and the four live through the call.
        let told = unsafe { GetProcessTimes(self.0, began, ended, inside, outside) };
        (told != 0).then(|| u64::from(began.dwHighDateTime) << 32 | u64::from(began.dwLowDateTime))
    }
    fn lives_after(&self, wait: Duration) -> bool {
        // SAFETY: the process is held open.
        unsafe { WaitForSingleObject(self.0, wait.as_millis() as u32) == WAIT_TIMEOUT }
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: it was opened here, and is closed once.
        unsafe { CloseHandle(self.0) };
    }
}

pub fn note(data: &Path, pid: u32) -> Option<()> {
    let began = Process::open(pid)?.began()?;
    fs::write(data.join(NOTED), format!("{pid} {began}")).ok()
}

/// Writes down which one shows this window.
pub fn noted(window: &WebviewWindow, data: &Path) {
    let data = data.to_path_buf();
    let _ = window.with_webview(move |view| {
        let mut pid = 0;
        // SAFETY: called on the thread of the window, as here, and the number lives through the call.
        let told = unsafe {
            let page = view.controller().CoreWebView2();
            page.and_then(|page| page.BrowserProcessId(&mut pid))
        };
        if told.is_ok() {
            note(&data, pid);
        }
    });
}

/// Ends the one that was noted last, if it is still there after `wait`. No other is touched.
pub fn end(data: &Path, wait: Duration) {
    let Ok(noted) = fs::read_to_string(data.join(NOTED)) else {
        return;
    };
    let Some((pid, began)) = noted.split_once(' ') else {
        return;
    };
    let ours = |it: &Process| it.began().is_some_and(|at| at.to_string() == began);
    let it = pid.parse().ok().and_then(Process::open).filter(ours);
    if let Some(it) = it
        && it.lives_after(wait)
    {
        // SAFETY: the process is held open, so it is the one that was looked at.
        unsafe { TerminateProcess(it.0, 1) };
        it.lives_after(Duration::from_secs(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::tests::Bench;
    use std::process::{Child, Command, Stdio};

    #[test]
    fn only_the_browser_that_was_noted_is_ended_and_only_if_it_does_not_end_itself() {
        let bench = Bench::new("browser");
        let data = bench.data();
        fs::create_dir_all(&data).unwrap();
        let ping = |times| {
            let mut ping = Command::new("ping");
            ping.args(["-n", times, "127.0.0.1"]).stdout(Stdio::null());
            ping.spawn().unwrap()
        };
        let lives = |it: &mut Child| it.try_wait().unwrap().is_none();
        end(&data, Duration::ZERO); // nothing is noted
        let (mut ours, mut other) = (ping("60"), ping("60"));
        // The number is somebody else's now.
        note(&data, ours.id()).unwrap();
        let noted = fs::read_to_string(data.join(NOTED)).unwrap();
        fs::write(data.join(NOTED), format!("{noted}0")).unwrap();
        end(&data, Duration::ZERO);
        assert!(lives(&mut ours));
        fs::write(data.join(NOTED), noted).unwrap();
        end(&data, Duration::from_millis(100));
        assert!(!lives(&mut ours) && lives(&mut other));
        end(&data, Duration::ZERO); // it has gone
        // One that is on its way out gets the time.
        let mut short = ping("2");
        note(&data, short.id()).unwrap();
        end(&data, Duration::from_secs(20));
        assert_eq!(short.wait().unwrap().code(), Some(0));
        other.kill().unwrap();
    }
}
