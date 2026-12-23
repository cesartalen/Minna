//! The disk: listing, reading, encodings, swapping files, the bin, pictures.

use crate::{
    names::{self, key},
    types::{Code, R, fail},
};
use std::{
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
    use std::{os::windows::ffi::OsStrExt, ptr::null};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
        fn ReplaceFileW(
            to: *const u16,
            from: *const u16,
            old: *const u16,
            flags: u32,
            _: *const u8,
            _: *const u8,
        ) -> i32;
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

    pub fn replace(to: &Path, from: &Path, old: &Path) -> io::Result<()> {
        let (to, from, old) = (wide(to), wide(from), wide(old));
        // SAFETY: all end with a zero and live through the call; the last two are reserved and must be null.
        done(unsafe { ReplaceFileW(to.as_ptr(), from.as_ptr(), old.as_ptr(), 0, null(), null()) })
    }
}

#[cfg(not(windows))]
mod system {
    use super::*;

    pub fn move_new(from: &Path, to: &Path) -> io::Result<()> {
        fs::hard_link(from, to)?;
        fs::remove_file(from)
    }

    pub fn replace(to: &Path, from: &Path, old: &Path) -> io::Result<()> {
        let _ = fs::remove_file(old);
        fs::hard_link(to, old)?;
        fs::rename(from, to)
    }
}

/// Moves a file. Never overwrites: an error if `to` exists.
pub use system::move_new;
/// Puts `from` in the place of `to`, and what was there in `old`.
pub use system::replace;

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

/// Sharing violation, lock violation, "cannot remove the file to be replaced", and access denied, which is also what a file
/// that is just being deleted gives.
fn held(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33 | 1175))
}

/// To the system's bin. The one place that knows the `trash` crate, which nobody maintains.
pub fn bin(path: &Path) -> R<()> {
    trash::delete(path).map_err(|e| fail(Code::Inside, format!("the bin: {e}")))
}

// ---- pictures

/// A picture in the folder as a data: address. None: missing, too big, not a picture, or outside the folder.
/// `link` is as written in the note: from the note's folder, else from the top.
pub fn picture(root: &Path, note: &str, link: &str) -> Option<String> {
    let link = unescape(link.split(['?', '#']).next()?);
    let ending = key(link.rsplit_once('.')?.1);
    let kind = match &*ending {
        "png" | "gif" | "webp" | "avif" => &*ending,
        "jpg" | "jpeg" => "jpeg",
        "svg" => "svg+xml",
        _ => return None,
    };
    let folder = note.rsplit_once('/').map_or("", |x| x.0);
    let near = join(folder, &link);
    let top = join("", link.trim_start_matches('/'));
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

/// A link as seen from a folder, as a path from the top. None if it leads out.
pub fn join(folder: &str, link: &str) -> Option<String> {
    let mut parts: Vec<&str> = folder.split('/').filter(|p| !p.is_empty()).collect();
    if link.starts_with('/') || link.contains(['\\', ':']) {
        return None;
    }
    for part in link.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// %20 and the like. Left as it is where it is not valid.
pub fn unescape(link: &str) -> String {
    let bytes = link.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |at: usize| (*bytes.get(at)? as char).to_digit(16);
        match (bytes[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(a), Some(b)) => {
                out.push((a * 16 + b) as u8);
                i += 3;
            }
            (byte, ..) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| link.into())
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
        replace(&to, &new, &old).unwrap();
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
        let error = patiently(|| replace(&at("a"), &at("new"), &at("old"))).unwrap_err();
        assert_eq!(crate::types::CoreError::from(error).code, Code::Busy);
        assert!(start.elapsed() >= Duration::from_secs(2));
        assert_eq!(bench.read("a").unwrap(), "old");
        drop(held);

        let held = hold();
        let letting_go = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            drop(held);
        });
        patiently(|| replace(&at("a"), &at("new"), &at("old"))).unwrap();
        letting_go.join().unwrap();
        assert_eq!(bench.read("a").unwrap(), "new");
    }

    #[test]
    fn the_real_bin_takes_a_file() {
        let bench = Bench::new("bin");
        bench.write("made by a Minna test.md", "x");
        bin(&fs::canonicalize(bench.root())
            .unwrap()
            .join("made by a Minna test.md"))
        .unwrap();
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
        assert_eq!(unescape("50%25 %zz å%C3%A5"), "50% %zz åå");
    }
}
