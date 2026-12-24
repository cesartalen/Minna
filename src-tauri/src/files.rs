//! The disk: listing, reading, encodings, swapping files, the bin, pictures.

use crate::{
    format,
    names::{self, key},
    types::{Code, R, fail},
    watch::lock,
};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// A larger text is listed but not read.
pub const LIMIT: u64 = 4 << 20;
pub const PICTURE_LIMIT: u64 = 10 << 20;

// ---- files that never open

/// How long anybody waits for one file. A virus scanner, or a drive that went, can keep an open from ever coming back.
const PATIENCE: Duration = Duration::from_secs(5);
/// The same when the window has been closed and only has a few seconds left.
const HURRY: Duration = Duration::from_secs(1);
static LEAVING: AtomicBool = AtomicBool::new(false);
/// Work on files that nobody waits for any more, and that has not come back. Until it has, everybody else who asks for the
/// same file is refused at once, so nothing old can happen to it after something new.
static LATE: Mutex<Vec<(PathBuf, Arc<AtomicU8>)>> = Mutex::new(vec![]);

/// Asked just before the first change to a file. After a yes the work is done to its end, however long that takes. A no
/// means that somebody has been told that nothing was changed.
#[derive(Clone, Default)]
pub struct Go(Arc<AtomicU8>);
const WAITING: u8 = 0;
const GONE_ON: u8 = 1;
const GIVEN_UP: u8 = 2;

impl Go {
    pub fn on(&self) -> io::Result<()> {
        match self.become_(GONE_ON) {
            true => Ok(()),
            false => Err(late()),
        }
    }
    fn become_(&self, what: u8) -> bool {
        let was = self
            .0
            .compare_exchange(WAITING, what, Ordering::SeqCst, Ordering::SeqCst);
        was.map_or_else(|was| was == what, |_| true)
    }
}

pub enum Work<T> {
    Done(io::Result<T>),
    /// It had begun to change files when nobody could wait any longer. What became of it comes here.
    Late(Receiver<io::Result<T>>),
}

type Job = Box<dyn FnOnce() + Send>;
/// Threads that have nothing to do. A new one for every file would cost more than most of the work.
static IDLE: Mutex<Vec<Sender<Job>>> = Mutex::new(vec![]);

fn on_a_thread(mut job: Job) -> io::Result<()> {
    let idle = lock(&IDLE).pop();
    if let Some(idle) = idle {
        match idle.send(job) {
            Ok(()) => return Ok(()),
            Err(back) => job = back.0,
        }
    }
    let run = move || {
        let (tell, told) = mpsc::channel();
        loop {
            job();
            lock(&IDLE).push(tell.clone());
            let Ok(next) = told.recv() else { return };
            job = next;
        }
    };
    let thread = thread::Builder::new().name("file".into()).spawn(run);
    thread.map(|_| ())
}

/// Runs something on another thread, since a call to the system cannot be taken back, and waits only so long. For all that
/// opens a file: to ask what is there, as `is_there` does, waits for nobody.
pub fn work<T: Send + 'static>(
    path: &Path,
    run: impl FnOnce(&Go) -> io::Result<T> + Send + 'static,
) -> Work<T> {
    if is_late(path) {
        return Work::Done(Err(late()));
    }
    let go = Go::default();
    let (tell, told) = mpsc::channel();
    let theirs = go.clone();
    let job = move || {
        let run = std::panic::AssertUnwindSafe(|| run(&theirs));
        let result = std::panic::catch_unwind(run);
        // Both at once: whoever sees that it is over also gets the answer.
        let mut all = lock(&LATE);
        all.retain(|x| !Arc::ptr_eq(&x.1, &theirs.0));
        let _ = tell.send(result.unwrap_or_else(|_| Err(io::Error::other("panicked"))));
    };
    if let Err(e) = on_a_thread(Box::new(job)) {
        return Work::Done(Err(e));
    }
    let mut result = wait(&told);
    let given_up = result.is_none() && go.become_(GIVEN_UP);
    if result.is_none() && !given_up {
        // Between two moves, most likely. It is better to know.
        result = wait(&told);
    }
    let mut all = lock(&LATE);
    if let Some(result) = result.or_else(|| told.try_recv().ok()) {
        return Work::Done(result);
    }
    all.push((path.into(), go.0));
    match given_up {
        true => Work::Done(Err(late())),
        false => Work::Late(told),
    }
}

/// `work` that nobody needs to hear of when it is late.
pub fn timed<T: Send + 'static>(
    path: &Path,
    run: impl FnOnce(&Go) -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    match work(path, run) {
        Work::Done(result) => result,
        Work::Late(_) => Err(late()),
    }
}

fn wait<T>(told: &Receiver<T>) -> Option<T> {
    let start = Instant::now();
    loop {
        let most = match LEAVING.load(Ordering::Relaxed) {
            true => HURRY,
            false => PATIENCE,
        };
        let left = most.saturating_sub(start.elapsed());
        let got = told.recv_timeout(left.min(Duration::from_millis(100)));
        if got.is_ok() || left.is_zero() {
            return got.ok();
        }
    }
}

pub fn late() -> io::Error {
    let why = "the file does not answer, since another program or the drive holds it";
    io::Error::new(io::ErrorKind::TimedOut, why)
}

/// Is there work on this file, or on any in this folder, that has not come back?
pub fn is_late(path: &Path) -> bool {
    lock(&LATE).iter().any(|x| x.0.starts_with(path))
}

/// The window is closed: from now on nobody waits for long.
pub fn hurry() {
    LEAVING.store(true, Ordering::Relaxed);
}

/// Is there a file, or anything else?
pub fn is_there(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

// ---- listing and reading

/// Nanoseconds since 1970.
pub fn nanos(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(since) => since.as_nanos() as i64,
        Err(before) => -(before.duration().as_nanos() as i64),
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub path: String,
    pub mtime: i64,
    pub size: u64,
    /// The oldest of the file's own dates, in seconds.
    pub born: i64,
    /// Only its name is on this computer. Reading it would fetch it.
    pub cloud: bool,
}

#[derive(Default, Debug)]
pub struct Listing {
    pub files: Vec<Entry>,
    /// Keys of files, or of folders with a last "/", that could not be looked at. Nothing is known about what is there.
    pub unknown: Vec<String>,
}

impl Listing {
    pub fn is_unknown(&self, key: &str) -> bool {
        let covers = |u: &String| key == u || (u.ends_with('/') && key.starts_with(&**u));
        self.unknown.iter().any(covers)
    }
}

/// Every text in the folder. Error `folder` if the folder itself cannot be listed.
pub fn list(root: &Path) -> R<Listing> {
    let mut all = Listing::default();
    let mut todo = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, at)) = todo.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if at.is_empty() => {
                return Err(fail(Code::Folder, format!("cannot list the folder: {e}")));
            }
            Err(_) => {
                all.unknown.push(key(&at));
                continue;
            }
        };
        for entry in entries {
            // Without a name there is no telling what was missed.
            let Ok(entry) = entry else {
                all.unknown.push(key(&at));
                continue;
            };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let path = format!("{at}{name}");
            let Ok(kind) = entry.file_type() else {
                all.unknown.push(key(&path));
                all.unknown.push(key(&path) + "/");
                continue;
            };
            // Links and junctions are neither, so they are not followed.
            if kind.is_dir() {
                if enter(&at, &key(&name)) {
                    todo.push((entry.path(), path + "/"));
                }
            } else if kind.is_file() && wanted(&at, &key(&name)) {
                match entry.metadata() {
                    Ok(meta) => all.files.push(describe(path, &meta)),
                    Err(_) => all.unknown.push(key(&path)),
                }
            }
        }
    }
    all.files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(all)
}

fn enter(at: &str, name: &str) -> bool {
    match &*key(at) {
        "" => name == ".minna" || !(name.starts_with('.') || name == "node_modules"),
        ".minna/" => matches!(name, "runs" | "data"),
        _ => !(name.starts_with('.') || name == "node_modules"),
    }
}

fn wanted(at: &str, name: &str) -> bool {
    if name.starts_with('.') {
        return false;
    }
    let text = name.ends_with(".md");
    if !key(at).starts_with(".minna/data/") {
        return text;
    }
    // "x.json.md" would have the same id as "x.json".
    let clash = name.ends_with(".json.md") || name.ends_with(".txt.md");
    (text && !clash) || name.ends_with(".json") || name.ends_with(".txt")
}

fn describe(path: String, meta: &fs::Metadata) -> Entry {
    let modified = meta.modified().map_or(0, nanos);
    let created = meta.created().map_or(modified, nanos);
    Entry {
        path,
        mtime: modified,
        size: meta.len(),
        born: modified.min(created) / 1_000_000_000,
        cloud: cloud(meta),
    }
}

/// OneDrive and the like: the file is a name until somebody reads it.
#[cfg(windows)]
pub fn cloud(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const RECALL_ON_OPEN: u32 = 0x40000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x400000;
    meta.file_attributes() & (RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
}

#[cfg(not(windows))]
pub fn cloud(_: &fs::Metadata) -> bool {
    false
}

#[derive(Debug)]
pub struct OnDisk {
    pub bytes: Vec<u8>,
    pub mtime: i64,
    pub size: u64,
}

/// Time and size come from the open file: a listing can be old while somebody is writing.
pub fn read(path: &Path) -> io::Result<OnDisk> {
    let file = path.to_path_buf();
    timed(path, move |_| read_now(&file))
}

fn read_now(path: &Path) -> io::Result<OnDisk> {
    let file = File::open(path)?;
    let meta = file.metadata()?;
    let mut bytes = Vec::with_capacity(meta.len().min(LIMIT) as usize);
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    Ok(OnDisk {
        size: meta.len().max(bytes.len() as u64),
        mtime: meta.modified().map_or(0, nanos),
        bytes,
    })
}

/// In the order asked for. Many at a time, since a virus scanner may look at each file for a long while.
pub fn read_all(paths: &[PathBuf]) -> Vec<io::Result<OnDisk>> {
    let next = AtomicUsize::new(0);
    let work = || {
        let mut mine = vec![];
        loop {
            let i = next.fetch_add(1, Ordering::Relaxed);
            let Some(path) = paths.get(i) else {
                return mine;
            };
            mine.push((i, read(path)));
        }
    };
    let count = if paths.len() < 8 { 1 } else { 16 };
    let mut all: Vec<_> = thread::scope(|s| {
        let threads: Vec<_> = (1..count).map(|_| s.spawn(work)).collect();
        let mut all = work();
        for thread in threads {
            all.extend(thread.join().unwrap_or_default());
        }
        all
    });
    all.sort_by_key(|x| x.0);
    all.into_iter().map(|x| x.1).collect()
}

// ---- encodings

/// How a text is written on disk, so it can be saved the same way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Windows1252,
}
use Encoding::*;

/// None: not a text, since it could not be written back as it was.
pub fn decode(bytes: &[u8]) -> Option<(String, Encoding)> {
    let wide = |rest: &[u8], unit: fn([u8; 2]) -> u16| {
        let (pairs, odd) = rest.as_chunks::<2>();
        let units: Vec<u16> = pairs.iter().map(|c| unit(*c)).collect();
        odd.is_empty().then_some(())?;
        String::from_utf16(&units).ok()
    };
    match bytes {
        [0xff, 0xfe, rest @ ..] => return Some((wide(rest, u16::from_le_bytes)?, Utf16Le)),
        [0xfe, 0xff, rest @ ..] => return Some((wide(rest, u16::from_be_bytes)?, Utf16Be)),
        _ => {}
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some(match text.strip_prefix('\u{feff}') {
            Some(text) => (text.into(), Utf8Bom),
            None => (text.into(), Utf8),
        });
    }
    // Every byte means something in Windows-1252, so this is where files that are no text have to be told apart.
    if bytes.contains(&0) {
        return None;
    }
    let text: Option<String> = bytes.iter().map(|b| from_1252(*b)).collect();
    Some((text?, Windows1252))
}

/// For showing: nothing if it is not a text.
pub fn text(bytes: &[u8]) -> String {
    decode(bytes).map_or(String::new(), |d| d.0)
}

/// What somebody has typed: all that can be read of it.
pub fn typed(bytes: &[u8]) -> String {
    decode(bytes).map_or_else(|| String::from_utf8_lossy(bytes).into_owned(), |d| d.0)
}

/// The bytes for a text, in the way asked for if every letter fits and it reads back the same, else as UTF-8.
pub fn encode(text: &str, how: Encoding) -> Vec<u8> {
    let bytes = match how {
        Utf8 => Some(text.as_bytes().to_vec()),
        Utf8Bom => Some(["\u{feff}", text].concat().into_bytes()),
        Utf16Le => Some(
            [0xff, 0xfe]
                .into_iter()
                .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
                .collect(),
        ),
        Utf16Be => Some(
            [0xfe, 0xff]
                .into_iter()
                .chain(text.encode_utf16().flat_map(u16::to_be_bytes))
                .collect(),
        ),
        Windows1252 => text.chars().map(to_1252).collect(),
    };
    match bytes {
        Some(bytes) if decode(&bytes).is_some_and(|x| x.0 == text) => bytes,
        // A text that itself begins with a mark needs one more.
        _ if text.starts_with('\u{feff}') => encode(text, Utf8Bom),
        _ => text.as_bytes().to_vec(),
    }
}

/// 0x80 to 0x9f. '\0' is not in use.
const WINDOWS_1252: [char; 32] = [
    '€', '\0', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\0', 'Ž', '\0', '\0', '‘',
    '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\0', 'ž', 'Ÿ',
];

fn from_1252(byte: u8) -> Option<char> {
    match byte {
        0x80..=0x9f => Some(WINDOWS_1252[byte as usize - 0x80]).filter(|c| *c != '\0'),
        _ => Some(byte as char),
    }
}

fn to_1252(letter: char) -> Option<u8> {
    match letter as u32 {
        code @ (0x01..=0x7f | 0xa0..=0xff) => Some(code as u8),
        0 => None,
        _ => {
            let at = WINDOWS_1252.iter().position(|c| *c == letter)?;
            Some(0x80 + at as u8)
        }
    }
}

// ---- changing files

/// Writes a new file and does not return before it is on the disk. Gives its time and size.
pub fn write_flushed(path: &Path, bytes: &[u8]) -> io::Result<(i64, u64)> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    #[cfg(not(test))]
    file.sync_all()?;
    let meta = file.metadata()?;
    Ok((nanos(meta.modified()?), meta.len()))
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::{
        ffi::c_void,
        mem::offset_of,
        os::windows::{
            ffi::OsStrExt,
            fs::{FileTimesExt, MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        ptr::null_mut,
    };

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
        fn SetFileInformationByHandle(
            file: *mut c_void,
            class: i32,
            info: *const c_void,
            size: u32,
        ) -> i32;
        fn SetFileAttributesW(path: *const u16, attributes: u32) -> i32;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn GetFileSecurityW(
            path: *const u16,
            what: u32,
            to: *mut c_void,
            size: u32,
            needed: *mut u32,
        ) -> i32;
        fn SetFileSecurityW(path: *const u16, what: u32, from: *const c_void) -> i32;
    }

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain([0]).collect()
    }

    fn done(result: i32) -> io::Result<()> {
        if result == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub fn move_new(from: &Path, to: &Path) -> io::Result<()> {
        let (from, to) = (wide(from), wide(to));
        // SAFETY: both end with a zero and live through the call.
        done(unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) })
    }

    /// While this is open nobody else can write to the file, and with `alone` not move, remove or replace it either.
    /// Error 32 as long as somebody has it open for writing.
    pub fn hold(path: &Path, alone: bool) -> io::Result<File> {
        const READ: u32 = 0x8000_0000;
        const DELETE: u32 = 0x1_0000;
        const SHARE_READ: u32 = 1;
        const SHARE_DELETE: u32 = 4;
        let mut how = fs::OpenOptions::new();
        match alone {
            true => how.access_mode(READ | DELETE).share_mode(SHARE_READ),
            false => how.access_mode(READ).share_mode(SHARE_READ | SHARE_DELETE),
        };
        how.open(path)
    }

    /// Moves the file that is held, whatever has its name now.
    pub fn move_held(file: &File, _: &Path, to: &Path) -> io::Result<()> {
        #[repr(C)]
        struct Rename {
            replace: u32,
            root: *mut c_void,
            length: u32,
            name: [u16; 1],
        }
        const RENAME: i32 = 3;
        let name = wide(to);
        let at = offset_of!(Rename, name);
        let size = at + name.len() * 2;
        let mut info = vec![0u64; size.div_ceil(8).max(size_of::<Rename>().div_ceil(8))];
        let start = info.as_mut_ptr().cast::<u8>();
        // SAFETY: `info` is aligned for `Rename`, and long enough for it and the whole name. `replace` and `root` stay zero.
        unsafe {
            let length = start.add(offset_of!(Rename, length)).cast::<u32>();
            length.write((name.len() as u32 - 1) * 2);
            start
                .add(at)
                .cast::<u16>()
                .copy_from_nonoverlapping(name.as_ptr(), name.len());
            done(SetFileInformationByHandle(
                file.as_raw_handle(),
                RENAME,
                start.cast(),
                size as u32,
            ))
        }
    }

    const PERMISSIONS: u32 = 4;

    /// Who may do what with a file, as Windows writes it.
    fn permissions(path: &[u16]) -> io::Result<Vec<u32>> {
        let mut size = 0;
        // SAFETY: with room for nothing it only tells how much it needs.
        unsafe { GetFileSecurityW(path.as_ptr(), PERMISSIONS, null_mut(), 0, &mut size) };
        let mut all = vec![0u32; (size as usize).div_ceil(4)];
        // SAFETY: `all` holds `size` bytes, aligned as asked for.
        done(unsafe {
            GetFileSecurityW(
                path.as_ptr(),
                PERMISSIONS,
                all.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        })?;
        Ok(all)
    }

    /// Gives `new` what belongs to the file and not to its text: permissions, attributes and the day it was made.
    pub fn carry_over(file: &File, path: &Path, new: &Path) -> io::Result<()> {
        // Hidden, system, archive, not indexed, always kept here, only in the cloud when possible.
        const SETTABLE: u32 = 0x2 | 0x4 | 0x20 | 0x2000 | 0x8_0000 | 0x10_0000;
        let meta = file.metadata()?;
        let made = File::options().write(true).open(new)?;
        made.set_times(fs::FileTimes::new().set_created(meta.created()?))?;
        let attributes = meta.file_attributes() & SETTABLE;
        let has = made.metadata()?.file_attributes();
        drop(made);
        let (path, new) = (wide(path), wide(new));
        if attributes != has & SETTABLE {
            // SAFETY: the path ends with a zero and lives through the call.
            done(unsafe { SetFileAttributesW(new.as_ptr(), attributes) })?;
        }
        let mut wanted = permissions(&path)?;
        if wanted != permissions(&new)? {
            // Bit 0x400 of the second half of the first word says that they follow the folder's. It is set only if 0x100 asks.
            if let Some(first) = wanted.first_mut() {
                *first |= (*first & 0x400_0000) >> 2;
            }
            // SAFETY: `wanted` is what the system itself wrote, and lives through the call.
            done(unsafe { SetFileSecurityW(new.as_ptr(), PERMISSIONS, wanted.as_ptr().cast()) })?;
        }
        Ok(())
    }
}

/// Here nobody can be kept from writing, so a program that writes in the very same moment may lose its text.
#[cfg(not(windows))]
mod system {
    use super::*;

    pub fn move_new(from: &Path, to: &Path) -> io::Result<()> {
        fs::hard_link(from, to)?;
        fs::remove_file(from)
    }

    pub fn hold(path: &Path, _: bool) -> io::Result<File> {
        File::open(path)
    }

    pub fn move_held(_: &File, from: &Path, to: &Path) -> io::Result<()> {
        move_new(from, to)
    }

    pub fn carry_over(file: &File, _: &Path, new: &Path) -> io::Result<()> {
        fs::set_permissions(new, file.metadata()?.permissions())
    }
}

/// Moves a file. Never overwrites: an error if `to` exists.
pub use system::move_new;

/// The file, if its bytes are these. Nobody can write to it until it is let go, see `hold`.
pub fn still(path: &Path, bytes: &[u8], alone: bool) -> io::Result<Option<File>> {
    let mut file = match system::hold(path, alone) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        file => file?,
    };
    if file.metadata()?.len() != bytes.len() as u64 {
        return Ok(None);
    }
    let mut now = Vec::with_capacity(bytes.len() + 1);
    file.read_to_end(&mut now)?;
    Ok((now == bytes).then_some(file))
}

/// Puts `new` in the place of `to`, if the bytes there are `base`. What was there is then in `old`. False: somebody else has
/// written there or taken it away, and nothing of theirs is touched.
///
/// Two moves that never overwrite, since a swap in one call overwrites what others write during it. For the moment between
/// them the name is free. `between` is called then, and its error is the end, as if the program had died.
pub fn swap(
    to: &Path,
    new: &Path,
    old: &Path,
    base: &[u8],
    go: &Go,
    mut between: impl FnMut() -> io::Result<()>,
) -> io::Result<bool> {
    let Some(file) = still(to, base, true)? else {
        return Ok(false);
    };
    if file.metadata()?.permissions().readonly() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    system::carry_over(&file, to, new)?;
    go.on()?;
    system::move_held(&file, to, old)?;
    between()?;
    let Err(error) = move_new(new, to) else {
        return Ok(true);
    };
    // Back at once, and not after trying for a while: a note must have a file.
    match system::move_held(&file, old, to) {
        Ok(()) => Err(error),
        // Somebody has made the file again.
        Err(_) if is_there(to) => Ok(false),
        Err(e) => Err(e),
    }
}

/// Tries for 2 seconds while another program holds the file.
pub fn patiently<T>(mut run: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let start = Instant::now();
    loop {
        match run() {
            Err(e) if held(&e) && start.elapsed() < Duration::from_secs(2) => {
                thread::sleep(Duration::from_millis(25));
            }
            result => return result,
        }
    }
}

/// Sharing violation, lock violation, and access denied, which is also what a file that is just being deleted gives.
fn held(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

/// To the system's bin. The one place that knows the `trash` crate, which nobody maintains.
pub fn bin(path: &Path) -> io::Result<()> {
    trash::delete(path).map_err(|e| io::Error::other(format!("the bin: {e}")))
}

// ---- pictures

/// A picture in the folder as a data: address. None: missing, too big, not a picture, or outside the folder.
/// `link` is as written in the note: from the note's folder, else from the top.
pub fn picture(root: &Path, note: &str, link: &str) -> Option<String> {
    let (top, note, link) = (root.to_path_buf(), note.to_string(), link.to_string());
    // Not a path, but a name for the one thing that may never come back.
    let name = root.join(format!("{note}|{link}"));
    timed(&name, move |_| Ok(picture_now(&top, &note, &link))).ok()?
}

fn picture_now(root: &Path, note: &str, link: &str) -> Option<String> {
    let link = format::unescape(link.split(['?', '#']).next()?);
    let ending = key(link.rsplit_once('.')?.1);
    let kind = match &*ending {
        "png" | "gif" | "webp" | "avif" => &*ending,
        "jpg" | "jpeg" => "jpeg",
        "svg" => "svg+xml",
        _ => return None,
    };
    let folder = names::folder(note);
    let (near, top) = (format::join(folder, &link), format::join("", &link));
    let bytes = [near, top].into_iter().flatten().find_map(|path| {
        let file = File::open(names::inside(root, &path).ok()?).ok()?;
        if file.metadata().ok()?.len() > PICTURE_LIMIT {
            return None;
        }
        let mut bytes = vec![];
        file.take(PICTURE_LIMIT).read_to_end(&mut bytes).ok()?;
        Some(bytes)
    })?;
    Some(format!("data:image/{kind};base64,{}", base64(&bytes)))
}

/// What a picture really is, by its first bytes: the ending for its name. None: not one we save.
pub fn picture_kind(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some("png"),
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("webp"),
        _ => None,
    }
}

fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for three in bytes.chunks(3) {
        let at = |i: usize| u32::from(three.get(i).copied().unwrap_or(0));
        let all = at(0) << 16 | at(1) << 8 | at(2);
        for i in 0..4 {
            let letter = LETTERS[(all >> (18 - 6 * i)) as usize & 63] as char;
            out.push(if i <= three.len() { letter } else { '=' });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::tests::Bench;

    fn paths(listing: &Listing) -> Vec<&str> {
        listing.files.iter().map(|f| &*f.path).collect()
    }

    #[test]
    fn lists_what_is_ours_and_nothing_else() {
        let bench = Bench::new("list");
        for path in [
            "a.md",
            "B/c.MD",
            "B/å ä.md",
            "inbox/x.md",
            ".minna/index.md",
            ".minna/runs/1.md",
            ".minna/data/p/x.json",
            ".minna/data/p/y.txt",
            ".minna/data/p/deep/z.md",
            "AGENTS.md",
            // Not these:
            "a.txt",
            ".hidden.md",
            ".git/x.md",
            "B/.obsidian/x.md",
            "node_modules/x.md",
            "B/node_modules/x/readme.md",
            ".minna/tmp/1.md",
            ".minna/plugins/p/readme.md",
            ".minna/x.json",
            ".minna/data/p/x.json.md",
            ".minna/data/p/x.png",
        ] {
            bench.write(path, "x");
        }
        let out = bench.base.join("elsewhere");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("secret.md"), "x").unwrap();
        bench.junction("junction", &out);
        let listing = list(&bench.root()).unwrap();
        assert_eq!(
            paths(&listing),
            [
                ".minna/data/p/deep/z.md",
                ".minna/data/p/x.json",
                ".minna/data/p/y.txt",
                ".minna/index.md",
                ".minna/runs/1.md",
                "AGENTS.md",
                "B/c.MD",
                "B/å ä.md",
                "a.md",
                "inbox/x.md",
            ]
        );
        assert!(listing.unknown.is_empty());
        assert_eq!(
            list(&bench.root().join("gone")).unwrap_err().code,
            Code::Folder
        );
    }

    #[test]
    fn unknown_covers_what_is_below() {
        let listing = Listing {
            files: vec![],
            unknown: vec!["the house/".into(), "a.md".into()],
        };
        assert!(listing.is_unknown("the house/x/y.md") && listing.is_unknown("a.md"));
        assert!(!listing.is_unknown("the houses.md") && !listing.is_unknown("a.md.md"));
    }

    #[test]
    fn encodings_there_and_back() {
        let text = "# Påsk\r\n\nmåndag – 5 € …\n";
        for how in [Utf8, Utf8Bom, Utf16Le, Utf16Be, Windows1252] {
            let bytes = encode(text, how);
            assert_eq!(decode(&bytes), Some((text.into(), how)));
            // A letter that does not fit: as UTF-8, nothing lost.
            let more = format!("{text}日本 😀");
            let bytes = encode(&more, how);
            let expect = if how == Windows1252 { Utf8 } else { how };
            assert_eq!(decode(&bytes), Some((more, expect)));
        }
        assert_eq!(decode(b"p\xe5sk"), Some(("påsk".into(), Windows1252)));
        // These letters, written as Windows-1252, would be read as UTF-8 and turn into something else.
        assert_eq!(decode(&encode("Ã¥", Windows1252)).unwrap().0, "Ã¥");
        // A text beginning with a mark keeps it.
        assert_eq!(decode(&encode("\u{feff}a", Utf8)).unwrap().0, "\u{feff}a");
        assert_eq!(decode(b""), Some((String::new(), Utf8)));
    }

    #[test]
    fn every_byte_pair_reads_back_or_is_no_text() {
        for a in 0..=255u8 {
            for b in 0..=255u8 {
                for bytes in [
                    vec![a, b],
                    vec![b'x', a, b, b'y'],
                    vec![0xff, 0xfe, a, b],
                    vec![0xfe, 0xff, a, b, 0],
                ] {
                    if let Some((text, how)) = decode(&bytes) {
                        assert_eq!(encode(&text, how), bytes);
                    }
                }
            }
        }
        for bad in [
            &b"\xff\xfe\x00"[..],
            b"\xff\xfe\x00\xd8",
            b"\x89PNG\0\0",
            b"a\x81",
        ] {
            assert_eq!(decode(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn swaps_with_a_long_path() {
        let bench = Bench::new("long");
        let root = fs::canonicalize(bench.root()).unwrap();
        let long = format!("{0}/{0}/{0}/{0}.md", "x".repeat(100));
        let to = names::inside(&root, &long).unwrap();
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::write(&to, "old").unwrap();
        let (new, old) = (root.join("new"), root.join("old"));
        write_flushed(&new, b"new").unwrap();
        assert!(!swap(&to, &new, &old, b"odd", &Go::default(), || Ok(())).unwrap());
        assert!(swap(&to, &new, &old, b"old", &Go::default(), || Ok(())).unwrap());
        assert_eq!(
            (fs::read(&to).unwrap(), fs::read(&old).unwrap()),
            (b"new".into(), b"old".into())
        );
        assert_eq!(paths(&list(&root).unwrap()), [&long]);
        // Never over a file that is there.
        assert!(move_new(&old, &to).is_err());
        assert_eq!(fs::read(&to).unwrap(), b"new");
    }

    #[cfg(windows)]
    #[test]
    fn a_held_file_is_tried_for_two_seconds() {
        use std::os::windows::fs::OpenOptionsExt;
        let bench = Bench::new("held");
        bench.write("a", "old");
        bench.write("new", "new");
        let at = |n: &str| bench.root().join(n);
        let hold = || {
            fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(at("a"))
                .unwrap()
        };
        let held = hold();
        let start = Instant::now();
        let error = patiently(|| {
            swap(
                &at("a"),
                &at("new"),
                &at("old"),
                b"old",
                &Go::default(),
                || Ok(()),
            )
        })
        .unwrap_err();
        assert_eq!(crate::types::CoreError::from(error).code, Code::Busy);
        assert!(start.elapsed() >= Duration::from_secs(2));
        assert_eq!(bench.read("a").unwrap(), "old");
        drop(held);

        let held = hold();
        let letting_go = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            drop(held);
        });
        patiently(|| {
            swap(
                &at("a"),
                &at("new"),
                &at("old"),
                b"old",
                &Go::default(),
                || Ok(()),
            )
        })
        .unwrap();
        letting_go.join().unwrap();
        assert_eq!(bench.read("a").unwrap(), "new");
    }

    /// As `ReplaceFileW` did it.
    #[cfg(windows)]
    #[test]
    fn a_swap_keeps_what_belongs_to_the_file() {
        use std::os::windows::fs::{FileTimesExt, MetadataExt};
        let bench = Bench::new("belongs");
        let at = |n: &str| bench.root().join(n);
        let run = |program: &str, args: &[&str]| {
            let out = std::process::Command::new(program)
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "{out:?}");
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        let long_ago = UNIX_EPOCH + Duration::from_secs(1_500_000_000);
        // Its folder's permissions, one more, and only its own.
        for more in [&[][..], &["/grant", "*S-1-5-32-546:R"], &["/inheritance:d"]] {
            bench.write("a", "old");
            let path = at("a").to_string_lossy().replace('/', "\\");
            if !more.is_empty() {
                run("icacls", &[&[&*path], more].concat());
            }
            run("attrib", &["+h", "-a", &path]);
            let file = File::options().write(true).open(at("a")).unwrap();
            file.set_times(fs::FileTimes::new().set_created(long_ago))
                .unwrap();
            drop(file);
            let before = run("icacls", &[&path]);
            write_flushed(&at("new"), b"new").unwrap();
            assert!(
                swap(
                    &at("a"),
                    &at("new"),
                    &at("old"),
                    b"old",
                    &Go::default(),
                    || Ok(())
                )
                .unwrap()
            );
            assert_eq!(bench.read("a").unwrap(), "new");
            assert_eq!(run("icacls", &[&path]), before, "{more:?}");
            let meta = fs::metadata(at("a")).unwrap();
            assert_eq!(meta.created().unwrap(), long_ago);
            assert_eq!(meta.file_attributes() & 6, 2);
            run("attrib", &["-h", &path]);
            fs::remove_file(at("a")).unwrap();
            fs::remove_file(at("old")).unwrap();
        }
    }

    #[test]
    fn a_file_made_again_inside_the_swap_stays() {
        let bench = Bench::new("made-again");
        let at = |n: &str| bench.root().join(n);
        bench.write("a", "old");
        bench.write("new", "new");
        let theirs = || fs::write(at("a"), "theirs");
        assert!(
            !swap(
                &at("a"),
                &at("new"),
                &at("old"),
                b"old",
                &Go::default(),
                theirs
            )
            .unwrap()
        );
        assert_eq!(bench.read("a").unwrap(), "theirs");
        assert_eq!(bench.read("old").unwrap(), "old");
        // When the second move cannot be made, the old file is back at once.
        fs::remove_file(at("new")).unwrap();
        fs::remove_file(at("old")).unwrap();
        bench.write("new", "new");
        let gone = || fs::remove_file(at("new"));
        assert!(
            swap(
                &at("a"),
                &at("new"),
                &at("old"),
                b"theirs",
                &Go::default(),
                gone
            )
            .is_err()
        );
        assert_eq!(bench.read("a").unwrap(), "theirs");
    }

    #[test]
    fn the_real_bin_takes_a_file() {
        let bench = Bench::new("bin");
        bench.write("made by a Minna test.md", "x");
        let path = fs::canonicalize(bench.root()).unwrap();
        let path = path.join("made by a Minna test.md");
        // Also while we keep others from writing to it.
        let held = still(&path, b"x", false).unwrap().unwrap();
        assert!(fs::write(&path, "y").is_err());
        bin(&path).unwrap();
        drop(held);
        assert_eq!(bench.read("made by a Minna test.md"), None);
    }

    #[test]
    fn pictures_stay_inside() {
        let bench = Bench::new("pictures");
        bench.write("a/drawings/my tides.svg", "<svg/>");
        bench.write("top.png", "p");
        fs::write(bench.base.join("secret.png"), "x").unwrap();
        let root = fs::canonicalize(bench.root()).unwrap();
        let get = |note, link| picture(&root, note, link);
        assert_eq!(
            get("a/n", "drawings/my%20tides.svg").unwrap(),
            "data:image/svg+xml;base64,PHN2Zy8+"
        );
        assert_eq!(
            get("a/n", "../top.png").unwrap(),
            "data:image/png;base64,cA=="
        );
        assert_eq!(get("a/n", "top.png").unwrap(), "data:image/png;base64,cA==");
        for bad in [
            "../../secret.png",
            "..\\..\\secret.png",
            "C:/x.png",
            "https://x.y/z.png",
            "",
            ".png",
            "a/n.md",
            "%2e%2e/%2e%2e/secret.png",
        ] {
            assert_eq!(get("a/n", bad), None, "{bad:?}");
        }
        assert_eq!(base64(b"ab"), "YWI=");
    }
}
