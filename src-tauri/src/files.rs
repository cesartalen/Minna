//! The disk: listing, reading, swapping files, the bin, pictures.

use crate::{
    format,
    names::{self, key},
    types::{Code, R, fail},
    wait::{Go, timed},
};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// A larger text is listed but not read.
pub const LIMIT: u64 = 4 << 20;
pub const PICTURE_LIMIT: u64 = 10 << 20;

/// Is there a file, or anything else?
pub fn is_there(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// A file that was here is not any more, also when a folder has its name now. Unknown is not gone.
pub fn is_gone(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => meta.is_dir(),
        Err(e) => e.kind() == io::ErrorKind::NotFound,
    }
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
    pub pictures: Vec<Entry>,
    /// Keys of files, or of folders with a last "/", that could not be looked at. Nothing is known about what is there.
    pub unknown: Vec<String>,
}

impl Listing {
    pub fn is_unknown(&self, key: &str) -> bool {
        let covers = |u: &String| key == u || (u.ends_with('/') && key.starts_with(&**u));
        self.unknown.iter().any(covers)
    }
}

/// How a name ends, in small letters: "canvas". "": it has no ending.
pub fn ending(name: &str) -> String {
    let last = names::leaf(name).rsplit_once('.');
    last.map_or(String::new(), |n| key(n.1))
}

/// Every text in the folder, and every picture and other file that ends like one of `endings`. Error `folder` if the folder
/// itself cannot be listed.
pub fn list(root: &Path, endings: &BTreeSet<String>) -> R<Listing> {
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
            } else if kind.is_file() {
                let to = match key(&name) {
                    name if wanted(&at, &name) => &mut all.files,
                    // Minna's own places have none.
                    name if !at.starts_with('.')
                        && !name.starts_with('.')
                        && (is_picture(&name) || endings.contains(&ending(&name))) =>
                    {
                        &mut all.pictures
                    }
                    _ => continue,
                };
                match entry.metadata() {
                    Ok(meta) => to.push(describe(path, &meta)),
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

/// Time and size of a file. When they are the same, so is the text.
pub type Mark = (i64, u64);

#[derive(Debug)]
pub struct OnDisk {
    pub bytes: Vec<u8>,
    pub mtime: i64,
    pub size: u64,
}

impl OnDisk {
    pub fn mark(&self) -> Mark {
        (self.mtime, self.size)
    }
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

// ---- changing files

/// Writes a new file and does not return before it is on the disk. Gives its time and size.
pub fn write_flushed(path: &Path, bytes: &[u8]) -> io::Result<Mark> {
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

    /// A file, and not what a link leads to.
    pub fn remove_unless_open(path: &Path) {
        const DELETE: u32 = 0x1_0000;
        const GOES_WHEN_CLOSED: u32 = 0x400_0000;
        const THE_LINK_ITSELF: u32 = 0x20_0000;
        // With nobody else: it cannot be opened so while another has it.
        let mut alone = File::options();
        alone.access_mode(DELETE).share_mode(0);
        let _ = alone
            .custom_flags(GOES_WHEN_CLOSED | THE_LINK_ITSELF)
            .open(path);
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

    pub fn remove_unless_open(_: &Path) {}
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

/// The file that `replace` writes first. The end is made of the rest, so that nobody else's file has such a name.
pub fn half_name(program: u32, count: usize) -> String {
    let start = format!("minna-{program}-{count}");
    let sum = |sum: u32, b: u8| (sum ^ u32::from(b)).wrapping_mul(0x0100_0193);
    let end = start.bytes().fold(0x811c_9dc5, sum);
    format!("{start}-{end:08x}.tmp")
}

/// Is it such a file?
pub fn half_written(name: &str) -> bool {
    let mut parts = name.split('-').skip(1);
    let mut number = || parts.next()?.parse::<usize>().ok();
    let (Some(program), Some(count)) = (number(), number()) else {
        return false;
    };
    u32::try_from(program).is_ok_and(|p| half_name(p, count) == name)
}

/// Takes away what a program that ended in the middle has left in a folder. One that is still being written is open there.
fn clear_half_written(folder: &Path) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if half_written(&entry.file_name().to_string_lossy()) {
            system::remove_unless_open(&entry.path());
        }
    }
}

/// Puts a file where another may be, all of it or nothing: the old one is there until the new one is on the disk. For files that are
/// not notes. What others write in the same moment is lost, as with most programs.
pub fn replace(to: &Path, bytes: &[u8]) -> io::Result<()> {
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    let old = match fs::metadata(to) {
        Ok(old) if old.is_dir() => return Err(io::ErrorKind::IsADirectory.into()),
        Ok(old) if old.permissions().readonly() => {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        old => old.is_ok(),
    };
    if let Some(folder) = to.parent() {
        fs::create_dir_all(folder)?;
        clear_half_written(folder);
    }
    let count = COUNT.fetch_add(1, Ordering::Relaxed);
    let new = to.with_file_name(half_name(std::process::id(), count));
    // Another may be putting one there too, and then it cannot be opened just now, or is away for a moment.
    let carry = || patiently(|| system::carry_over(&File::open(to)?, to, &new));
    let gone = |e: &io::Error| e.kind() == io::ErrorKind::NotFound;
    // It is open from its first moment until it is in its place, see `clear_half_written`.
    let mut open = File::create(&new)?;
    let done = write_flushed(&new, bytes)
        .and_then(|_| {
            // Not for writing any more, or others could not read it when it is there.
            open = File::open(&new)?;
            Ok(())
        })
        .and_then(|()| match old {
            true => carry()
                .or_else(|e| if gone(&e) { carry() } else { Err(e) })
                .or_else(|e| if gone(&e) { Ok(()) } else { Err(e) }),
            false => Ok(()),
        })
        .and_then(|()| patiently(|| fs::rename(&new, to)));
    drop(open);
    if done.is_err() {
        let _ = fs::remove_file(&new);
    }
    done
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
    address_of(&link)?;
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
    address(&link, &bytes)
}

pub fn address(name: &str, bytes: &[u8]) -> Option<String> {
    Some(format!("{}{}", address_of(name)?, base64(bytes)))
}

pub fn is_picture(name: &str) -> bool {
    address_of(name).is_some()
}

/// How the address of a picture with this name begins. None: it is not one that we show.
fn address_of(name: &str) -> Option<String> {
    let ending = key(name.rsplit_once('.')?.1);
    let kind = match &*ending {
        "png" | "gif" | "webp" | "avif" => &*ending,
        "jpg" | "jpeg" => "jpeg",
        "svg" => "svg+xml",
        _ => return None,
    };
    Some(format!("data:image/{kind};base64,"))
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

pub fn base64(bytes: &[u8]) -> String {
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
        let listing = list(&bench.root(), &BTreeSet::new()).unwrap();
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
            list(&bench.root().join("gone"), &BTreeSet::new())
                .unwrap_err()
                .code,
            Code::Folder
        );
    }

    #[test]
    fn unknown_covers_what_is_below() {
        let listing = Listing {
            unknown: vec!["the house/".into(), "a.md".into()],
            ..Listing::default()
        };
        assert!(listing.is_unknown("the house/x/y.md") && listing.is_unknown("a.md"));
        assert!(!listing.is_unknown("the houses.md") && !listing.is_unknown("a.md.md"));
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
        assert_eq!(paths(&list(&root, &BTreeSet::new()).unwrap()), [&long]);
        // Never over a file that is there.
        assert!(move_new(&old, &to).is_err());
        assert_eq!(fs::read(&to).unwrap(), b"new");
    }

    #[cfg(windows)]
    #[test]
    fn a_held_file_is_tried_for_two_seconds() {
        let bench = Bench::new("held");
        bench.write("a", "old");
        bench.write("new", "new");
        let at = |n: &str| bench.root().join(n);
        let (a, new, old) = (at("a"), at("new"), at("old"));
        let save = || patiently(|| swap(&a, &new, &old, b"old", &Go::default(), || Ok(())));
        let held = bench.hold("a", 1);
        let start = Instant::now();
        let error = save().unwrap_err();
        assert_eq!(crate::types::CoreError::from(error).code, Code::Busy);
        assert!(start.elapsed() >= Duration::from_secs(2));
        assert_eq!(bench.read("a").unwrap(), "old");
        drop(held);

        let held = bench.hold("a", 1);
        let letting_go = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            drop(held);
        });
        save().unwrap();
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
        #[cfg(windows)]
        assert_eq!(bench.empty_bin(), 1);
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
