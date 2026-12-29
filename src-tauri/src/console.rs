//! A program in a terminal of its own: Windows makes a console that nobody sees (ConPTY), and what would be on it comes through a pipe
//! as text with escape codes. The standard library cannot start a program in one, so it is done by hand here.

use crate::{programs::tree::Tree, watch::lock};
use std::{
    collections::BTreeMap,
    ffi::{OsStr, OsString},
    fs::File,
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    process::Command,
    ptr,
    sync::{Arc, Mutex},
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    System::{
        Console::{
            COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole,
            SetConsoleCtrlHandler,
        },
        Pipes::CreatePipe,
        Threading::{
            CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
            EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, INFINITE,
            InitializeProcThreadAttributeList, PROC_THREAD_ATTRIBUTE_JOB_LIST,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROCESS_INFORMATION, STARTF_USESTDHANDLES,
            STARTUPINFOEXW, UpdateProcThreadAttribute, WaitForSingleObject,
        },
    },
};

/// None when it has been closed.
#[derive(Clone)]
pub struct Console(Arc<Mutex<Option<HPCON>>>);

/// Columns and rows.
pub type Size = (u16, u16);
fn coord((columns, rows): Size) -> COORD {
    let least = |n: u16| n.clamp(1, 1000) as i16;
    COORD {
        X: least(columns),
        Y: least(rows),
    }
}
fn hr(answer: i32) -> io::Result<()> {
    match answer {
        0.. => Ok(()),
        _ => Err(io::Error::from_raw_os_error(answer & 0xFFFF)),
    }
}
fn ok(answer: i32) -> io::Result<()> {
    match answer {
        0 => Err(io::Error::last_os_error()),
        _ => Ok(()),
    }
}

impl Console {
    pub fn resize(&self, size: Size) {
        if let Some(it) = *lock(&self.0) {
            // SAFETY: it is not closed as long as we hold the lock.
            unsafe { ResizePseudoConsole(it, coord(size)) };
        }
    }
    /// Whatever is left in it is ended. It may wait until all has been read, or until nobody can read it any more.
    pub fn close(&self) {
        let it = lock(&self.0).take();
        if let Some(it) = it {
            // SAFETY: only we had it, and it is closed once.
            unsafe { ClosePseudoConsole(it) };
        }
    }
}

pub struct Started {
    pub pid: u32,
    pub out: File,
    pub input: File,
    pub console: Console,
    process: OwnedHandle,
}
impl Started {
    /// Waits until the program has ended, and gives its number.
    pub fn wait(process: &OwnedHandle) -> Option<i32> {
        let mut code = 0;
        // SAFETY: the handle is ours.
        let known = unsafe {
            WaitForSingleObject(process.as_raw_handle(), INFINITE);
            GetExitCodeProcess(process.as_raw_handle(), &mut code)
        };
        (known != 0).then_some(code as i32)
    }
    pub fn split(self) -> (u32, File, File, Console, OwnedHandle) {
        (self.pid, self.out, self.input, self.console, self.process)
    }
}

fn pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let (mut read, mut write): (HANDLE, HANDLE) = (ptr::null_mut(), ptr::null_mut());
    // SAFETY: both are ours when it says yes.
    unsafe {
        ok(CreatePipe(&mut read, &mut write, ptr::null(), 0))?;
        Ok((
            OwnedHandle::from_raw_handle(read),
            OwnedHandle::from_raw_handle(write),
        ))
    }
}

/// As the C library and `CommandLineToArgvW` take it apart again.
fn quoted(line: &mut Vec<u16>, one: &OsStr) {
    let all: Vec<u16> = one.encode_wide().collect();
    let (quote, slash) = (b'"' as u16, b'\\' as u16);
    if !line.is_empty() {
        line.push(b' ' as u16);
    }
    let bare = !all.is_empty() && !all.iter().any(|c| matches!(*c, 9 | 10 | 11 | 32 | 34));
    if bare {
        return line.extend(all);
    }
    line.push(quote);
    let mut slashes = 0;
    for c in all {
        if c == quote {
            line.extend(std::iter::repeat_n(slash, slashes + 1));
        }
        slashes = if c == slash { slashes + 1 } else { 0 };
        line.push(c);
    }
    line.extend(std::iter::repeat_n(slash, slashes));
    line.push(quote);
}

/// Windows makes no difference between capital and small letters in these names, and wants them sorted.
fn environment(run: &Command) -> BTreeMap<String, (OsString, OsString)> {
    let key = |name: &OsStr| name.to_string_lossy().to_uppercase();
    let mut all: BTreeMap<_, _> = std::env::vars_os()
        .map(|(name, value)| (key(&name), (name, value)))
        .collect();
    for (name, value) in run.get_envs() {
        match value {
            Some(value) => all.insert(key(name), (name.into(), value.into())),
            None => all.remove(&key(name)),
        };
    }
    all
}

/// Only in whole folders of PATH, and never where it works.
fn find(file: &Path, path: Option<&OsStr>) -> io::Result<PathBuf> {
    let missing = || io::Error::from(io::ErrorKind::NotFound);
    let whole = |at: PathBuf| match at.extension() {
        Some(_) => vec![at],
        None => vec![at.with_extension("exe"), at.with_extension("com")],
    };
    let mut places = match file.is_absolute() {
        true => whole(file.into()),
        false => std::env::split_paths(path.ok_or_else(missing)?)
            .filter(|folder| folder.is_absolute())
            .flat_map(|folder| whole(folder.join(file)))
            .collect(),
    };
    places.retain(|at| at.is_file());
    let at = places.into_iter().next().ok_or_else(missing)?;
    // Others are run by cmd, which takes its line apart in a way of its own.
    let kind = at.extension().unwrap_or_default().to_ascii_lowercase();
    match kind == "exe" || kind == "com" {
        true => Ok(at),
        false => Err(io::Error::other(
            "only an .exe can be started in a terminal. Start cmd or powershell, and run it there",
        )),
    }
}

/// `run` says what, where and with what environment. It lies in the job from its first moment.
pub fn start(run: &Command, size: Size, all: &Tree) -> io::Result<Started> {
    let env = environment(run);
    let path = env.get("PATH").map(|(_, value)| value.as_os_str());
    let file = find(Path::new(run.get_program()), path)?;
    let wide = |text: &OsStr| text.encode_wide().chain([0]).collect::<Vec<u16>>();
    let mut line = vec![];
    quoted(&mut line, file.as_os_str());
    for one in run.get_args() {
        quoted(&mut line, one);
    }
    let folder = run.get_current_dir().map(|at| wide(at.as_os_str()));
    let mut block: Vec<u16> = vec![];
    for (name, value) in env.values() {
        let parts = [name.as_os_str(), OsStr::new("="), value];
        let one: Vec<u16> = parts.iter().flat_map(|part| part.encode_wide()).collect();
        if one.contains(&0) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        block.extend(one);
        block.push(0);
    }
    block.push(0);
    if line.contains(&0) || OsString::from_wide(&line).len() > 32_000 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    line.push(0);

    let (read, theirs_out) = pipe()?;
    let (theirs_in, write) = pipe()?;
    let mut console: HPCON = 0;
    // SAFETY: the console takes copies of its two ends, and ours of them are closed below, so that the reading can end.
    hr(unsafe {
        CreatePseudoConsole(
            coord(size),
            theirs_in.as_raw_handle(),
            theirs_out.as_raw_handle(),
            0,
            &mut console,
        )
    })?;
    drop((theirs_in, theirs_out));
    let handle = console;
    let console = Console(Arc::new(Mutex::new(Some(console))));

    // Whoever started Minna may have told it to be deaf to Ctrl C, and what we start would inherit that.
    // SAFETY: with no function it only sets that mark. Minna has no console to hear it from.
    unsafe { SetConsoleCtrlHandler(None, 0) };
    // SAFETY: the list is as large as Windows asks for, and all it points at lives until it is deleted. Both handles are ours.
    let started = unsafe {
        let mut length = 0;
        InitializeProcThreadAttributeList(ptr::null_mut(), 2, 0, &mut length);
        let mut room = vec![0usize; length.div_ceil(size_of::<usize>())];
        let list = room.as_mut_ptr().cast();
        let job = all.handle();
        ok(InitializeProcThreadAttributeList(list, 2, 0, &mut length))
            .and_then(|_| {
                let kind = PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize;
                let (none, back) = (ptr::null_mut(), ptr::null());
                let size = size_of::<HPCON>();
                ok(UpdateProcThreadAttribute(
                    list,
                    0,
                    kind,
                    handle as *const _,
                    size,
                    none,
                    back,
                ))
            })
            .and_then(|_| {
                let kind = PROC_THREAD_ATTRIBUTE_JOB_LIST as usize;
                let (job, none, back) = ((&raw const job).cast(), ptr::null_mut(), ptr::null());
                let size = size_of::<HANDLE>();
                ok(UpdateProcThreadAttribute(
                    list, 0, kind, job, size, none, back,
                ))
            })
            .and_then(|_| {
                let mut how: STARTUPINFOEXW = std::mem::zeroed();
                how.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
                // Without this it would be given the pipes that Minna itself was started with, if there are any.
                how.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                how.lpAttributeList = list;
                let mut got: PROCESS_INFORMATION = std::mem::zeroed();
                let made = ok(CreateProcessW(
                    wide(file.as_os_str()).as_ptr(),
                    line.as_mut_ptr(),
                    ptr::null(),
                    ptr::null(),
                    0,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                    block.as_ptr().cast(),
                    folder.as_ref().map_or(ptr::null(), |at| at.as_ptr()),
                    &how.StartupInfo,
                    &mut got,
                ));
                DeleteProcThreadAttributeList(list);
                made?;
                drop(OwnedHandle::from_raw_handle(got.hThread));
                Ok((got.dwProcessId, OwnedHandle::from_raw_handle(got.hProcess)))
            })
    };
    match started {
        Ok((pid, process)) => Ok(Started {
            pid,
            out: read.into(),
            input: write.into(),
            console,
            process,
        }),
        Err(e) => {
            drop(read); // or closing it could wait for a reader
            console.close();
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_taken_apart_as_it_was_put_together() {
        for all in [
            &[
                "a",
                "b c",
                "",
                "\"",
                "\\",
                "a\\\\b",
                "c d\\",
                "e\\\"f g\\\\\"",
                "å ä\tö",
            ][..],
            &["%PATH%", "^&|<>", "'x'"],
        ] {
            let mut line = vec![];
            quoted(&mut line, OsStr::new("x.exe"));
            all.iter()
                .for_each(|one| quoted(&mut line, OsStr::new(one)));
            line.push(0);
            #[link(name = "shell32")]
            unsafe extern "system" {
                fn CommandLineToArgvW(line: *const u16, count: *mut i32) -> *const *const u16;
            }
            let mut count = 0;
            // SAFETY: the line ends with 0, and so does each of the texts that are given back.
            let got: Vec<String> = unsafe {
                let first = CommandLineToArgvW(line.as_ptr(), &mut count);
                (1..count as usize)
                    .map(|i| {
                        let text = *first.add(i);
                        let length = (0..).take_while(|n| *text.add(*n) != 0).count();
                        String::from_utf16_lossy(std::slice::from_raw_parts(text, length))
                    })
                    .collect()
            };
            assert_eq!(got, all);
        }
    }
}
