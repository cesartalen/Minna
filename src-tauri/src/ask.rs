//! A question that no plugin can answer, since it is the system's own and not in the page.
use crate::desktop;
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewWindow};

const YES: &str = "Yes, let it";
const NO: &str = "No";

/// None: it went away without an answer.
pub async fn ask(window: &WebviewWindow, question: String) -> Option<bool> {
    if !window.is_visible().unwrap_or(false) {
        return None;
    }
    let _alone = desktop::Alone::new(window.app_handle());
    system::ask(window, question).await
}

/// Can the person have read it and meant the answer? It counts when the question has been seen in front for a second, and not from
/// somebody who is writing: a key counts when no other came in the second before it.
#[cfg_attr(not(windows), expect(dead_code))]
#[derive(Default)]
struct Reader {
    front: Option<Instant>,
    key: Option<Instant>,
    /// The last key came in the middle of others.
    writes: bool,
}
/// The first button is the one that Enter presses. Neither has a letter that presses it.
const FIRST: i32 = 1000;
const SECOND: i32 = 1001;
/// The cross, Escape and Alt F4: the system's IDCANCEL.
const CLOSED: i32 = 2;
#[cfg_attr(not(windows), expect(dead_code))]
impl Reader {
    const ENOUGH: Duration = Duration::from_secs(1);

    fn long_ago(at: Option<Instant>, now: Instant) -> bool {
        at.is_none_or(|at| now.duration_since(at) >= Reader::ENOUGH)
    }
    fn sees(&mut self, front: bool, now: Instant) {
        self.front = front.then(|| self.front.unwrap_or(now));
    }
    fn presses(&mut self, now: Instant) {
        self.writes = !Reader::long_ago(self.key, now);
        self.key = Some(now);
    }
    fn means_it(&self, now: Instant) -> bool {
        self.front.is_some()
            && Reader::long_ago(self.front, now)
            && (!self.writes || Reader::long_ago(self.key, now))
    }
    /// What a press on `button` says, and None if it says nothing yet and the question stays. It can always be closed, as with Alt F4,
    /// where Alt is a key just before: that is a no, or no answer when it came so soon that nobody can have read it.
    fn answer(&self, button: i32, now: Instant) -> Option<Option<bool>> {
        let seen = self.front.is_some() && Reader::long_ago(self.front, now);
        match button {
            CLOSED => Some(seen.then_some(false)),
            _ => self.means_it(now).then_some(Some(button == SECOND)),
        }
    }
}

/// The system's dialog, which tells of each press before it takes it as an answer.
#[cfg(windows)]
mod system {
    use super::*;
    use std::{cell::RefCell, ptr::null_mut};
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, S_FALSE, S_OK, WPARAM},
        System::Threading::GetCurrentThreadId,
        UI::{Controls::*, Input::KeyboardAndMouse::GetActiveWindow, WindowsAndMessaging::*},
    };

    thread_local! {
        /// Of the one question that this thread asks, and what was answered.
        static NOW: RefCell<(Reader, Option<bool>)> = RefCell::default();
    }

    pub async fn ask(window: &WebviewWindow, question: String) -> Option<bool> {
        let over = window.hwnd().ok()?.0 as isize;
        let (told, heard) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || told.send(show(over, &question)));
        heard.await.ok().flatten()
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    fn show(over: isize, question: &str) -> Option<bool> {
        let (title, question) = (wide("Minna"), wide(question));
        let (no, yes) = (wide(NO), wide(YES));
        let button = |id, text: &[u16]| TASKDIALOG_BUTTON {
            nButtonID: id,
            pszButtonText: text.as_ptr(),
        };
        let buttons = [button(FIRST, &no), button(SECOND, &yes)];
        let how = TASKDIALOGCONFIG {
            cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
            hwndParent: over as HWND,
            dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT | TDF_CALLBACK_TIMER,
            pszWindowTitle: title.as_ptr(),
            Anonymous1: TASKDIALOGCONFIG_0 {
                pszMainIcon: TD_WARNING_ICON,
            },
            pszContent: question.as_ptr(),
            cButtons: buttons.len() as u32,
            pButtons: buttons.as_ptr(),
            nDefaultButton: FIRST,
            pfCallback: Some(told),
            ..Default::default()
        };
        // SAFETY: the texts end with a zero, and all that `how` leads to lives until the dialog has gone. The hook is this thread's.
        unsafe {
            let hook =
                SetWindowsHookExW(WH_GETMESSAGE, Some(key), null_mut(), GetCurrentThreadId());
            if hook.is_null() {
                return None; // or nobody could tell who is writing
            }
            TaskDialogIndirect(&how, null_mut(), null_mut(), null_mut());
            UnhookWindowsHookEx(hook);
        }
        NOW.take().1
    }

    /// Each message that this thread takes.
    unsafe extern "system" fn key(code: i32, taken: WPARAM, message: LPARAM) -> LRESULT {
        if code >= 0 && taken == PM_REMOVE as usize {
            // SAFETY: the system says that a message is there.
            let kind = unsafe { (*(message as *const MSG)).message };
            if matches!(kind, WM_KEYDOWN | WM_SYSKEYDOWN) {
                NOW.with_borrow_mut(|n| n.0.presses(Instant::now()));
            }
        }
        // SAFETY: what came goes on as it is.
        unsafe { CallNextHookEx(null_mut(), code, taken, message) }
    }

    /// The dialog tells of a press, and five times a second that it is there. That comes when it has been drawn.
    unsafe extern "system" fn told(it: HWND, what: u32, which: WPARAM, _: LPARAM, _: isize) -> i32 {
        let pressed = what == TDN_BUTTON_CLICKED as u32;
        if !pressed && what != TDN_TIMER as u32 {
            return S_OK;
        }
        // SAFETY: they take no pointer. The first is empty where nobody sits, as on another desktop.
        let front = unsafe {
            let first = GetForegroundWindow();
            let first = if first.is_null() {
                GetActiveWindow()
            } else {
                first
            };
            first == it && IsWindowVisible(it) != 0
        };
        NOW.with_borrow_mut(|(reader, said)| {
            let now = Instant::now();
            reader.sees(front, now);
            if !pressed {
                return S_OK;
            }
            match reader.answer(which as i32, now) {
                Some(answer) => *said = answer,
                None => return S_FALSE, // it stays
            }
            S_OK
        })
    }
}

#[cfg(not(windows))]
mod system {
    use super::*;
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};

    pub async fn ask(window: &WebviewWindow, question: String) -> Option<bool> {
        let dialog = AsyncMessageDialog::new()
            .set_title("Minna")
            .set_description(&question)
            .set_level(MessageLevel::Warning)
            .set_buttons(MessageButtons::OkCancelCustom(NO.into(), YES.into()))
            .set_parent(window);
        // Where the system gives the buttons in its own words, no is no.
        Some(dialog.show().await == MessageDialogResult::Custom(YES.into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What an answer is after these: "s" it is seen in front, "h" it is hidden or behind, "k" a key. The last is the answer: a key, or
    /// "m" for the mouse.
    fn counts(what: &[(char, u64)]) -> bool {
        let (start, mut reader) = (Instant::now(), Reader::default());
        let mut now = start;
        for (kind, at) in what {
            now = start + Duration::from_millis(*at);
            match kind {
                's' | 'h' => reader.sees(*kind == 's', now),
                'k' => reader.presses(now),
                _ => {}
            }
        }
        reader.means_it(now)
    }

    #[test]
    fn it_can_always_be_closed_and_that_is_never_a_yes() {
        let now = Instant::now();
        let ago = |ms| Some(now - Duration::from_millis(ms));
        let reader = |front, key, writes| Reader { front, key, writes };
        // Alt and then F4, by somebody who has read it, and by somebody who has not.
        for (one, said) in [
            (reader(ago(5000), ago(100), true), Some(false)),
            (reader(ago(10), None, false), None),
            (reader(None, None, false), None),
        ] {
            assert_eq!(one.answer(CLOSED, now), Some(said));
            assert_eq!(one.answer(SECOND, now), None);
            assert_eq!(one.answer(FIRST, now), None);
        }
        let read = reader(ago(5000), None, false);
        assert_eq!(read.answer(CLOSED, now), Some(Some(false)));
        assert_eq!(read.answer(FIRST, now), Some(Some(false)));
        assert_eq!(read.answer(SECOND, now), Some(Some(true)));
    }

    #[test]
    fn only_an_answer_from_somebody_who_can_have_read_counts() {
        for good in [
            &[('s', 5000), ('m', 6000)][..],
            &[('s', 0), ('k', 1000)],
            &[('s', 0), ('s', 900), ('k', 1500), ('k', 2500)],
            // From somebody who wrote when it came, and then stopped.
            &[('k', 0), ('k', 100), ('s', 200), ('k', 300), ('m', 1300)],
        ] {
            assert!(counts(good), "{good:?}");
        }
        for bad in [
            &[('m', 5000)][..],
            &[('k', 5000)],
            &[('s', 5000), ('m', 5999)],
            &[('s', 5000), ('k', 5010), ('k', 5020)],
            &[('s', 0), ('k', 2000), ('k', 2999)],
            &[('s', 0), ('k', 2000), ('k', 2100), ('m', 3000)],
            &[('s', 0), ('h', 2000), ('s', 2200), ('m', 3000)],
            &[('s', 0), ('h', 2000), ('m', 3000)],
        ] {
            assert!(!counts(bad), "{bad:?}");
        }
    }
}
