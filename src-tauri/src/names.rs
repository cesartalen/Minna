//! Names: what a note may be called, how ids and paths belong together, where a reference leads, and staying inside the folder.

use crate::{
    types::{Code, CoreError, R, fail},
    wait,
};
use rusqlite::Connection;
use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

/// The same in every version of Minna, since it is kept. It need not withstand somebody who tries to make two alike.
#[allow(deprecated)]
pub fn hash(bytes: &[u8]) -> u64 {
    let mut hash = std::hash::SipHasher::new();
    std::hash::Hasher::write(&mut hash, bytes);
    std::hash::Hasher::finish(&hash)
}

/// Two names are the same when their keys are, since the disk does not tell capital letters apart.
pub fn key(path: &str) -> String {
    if path.is_ascii() {
        return path.to_ascii_lowercase();
    }
    path.chars().map(small).collect()
}

/// The small letter, but only where the disk takes the two for the same: `ẞ` and `ß` are two names, and so are `K` and the
/// sign for kelvin.
fn small(letter: char) -> char {
    let mut small = letter.to_lowercase();
    match (small.next(), small.next()) {
        (Some(small), None) if same(small, letter) => small,
        _ => letter,
    }
}

#[cfg(windows)]
fn same(small: char, large: char) -> bool {
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlUpcaseUnicodeChar(letter: u16) -> u16;
    }
    // SAFETY: it takes and gives a number, and works for all of them.
    let upper = |c: char| u16::try_from(c as u32).map(|c| unsafe { RtlUpcaseUnicodeChar(c) });
    upper(small).is_ok_and(|s| upper(large) == Ok(s))
}
#[cfg(not(windows))]
fn same(small: char, large: char) -> bool {
    small.to_uppercase().eq([large])
}

/// "The house/Boiler service.md" to "The house/Boiler service". Data files keep their ending.
pub fn id(path: &str) -> &str {
    let cut = path.len().saturating_sub(3);
    match path.get(cut..) {
        Some(end) if end.eq_ignore_ascii_case(".md") => &path[..cut],
        _ => path,
    }
}

/// "The house" of "The house/Boiler service.md". Nothing for what is at the top.
pub fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |p| p.0)
}

/// "Boiler service.md" of "The house/Boiler service.md".
pub fn leaf(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// As people sort: 1, 2, 10, and capital letters make no difference.
pub fn order(a: &str, b: &str) -> Ordering {
    let (ka, kb) = (key(a), key(b));
    let (mut x, mut y) = (&*ka, &*kb);
    loop {
        // What is the same in both, up to a number or a letter that differs.
        let digits = |s: &str| s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        let (n, m) = (digits(x), digits(y));
        let (one, two, by) = if n > 0 && m > 0 {
            let number = |s: &str| {
                let s = s.trim_start_matches('0');
                (s.len(), s.to_string())
            };
            let by = number(&x[..n]).cmp(&number(&y[..m]));
            (n, m, by)
        } else {
            let (Some(c), Some(d)) = (x.chars().next(), y.chars().next()) else {
                return x.len().cmp(&y.len()).then_with(|| a.cmp(b));
            };
            (c.len_utf8(), d.len_utf8(), c.cmp(&d))
        };
        if by.is_ne() {
            return by;
        }
        (x, y) = (&x[one..], &y[two..]);
    }
}

/// Where a file we know is on the disk. For a name from anywhere else: `inside`.
pub fn full(root: &Path, path: &str) -> PathBuf {
    root.join(path.replace('/', std::path::MAIN_SEPARATOR_STR))
}

pub fn path(id: &str) -> String {
    let lower = key(id);
    let data = lower.starts_with(".minna/data/");
    if data && (lower.ends_with(".json") || lower.ends_with(".txt")) {
        return id.into();
    }
    format!("{id}.md")
}

/// Minna's own files have history and undo, but are not notes: not in lists and not in search.
pub fn own(path: &str) -> bool {
    path.starts_with('.') || matches!(&*key(path), "agents.md" | "claude.md")
}

/// `own` for a query: these are the notes, when `note` is called `n`.
pub const NOT_OWN: &str = "n.key NOT LIKE '.%' AND n.key NOT IN ('agents.md','claude.md')";

/// Is this an id the core works with? Checked before anything touches the disk.
pub fn check(id: &str) -> R<()> {
    let bad = |why: &str| Err(fail(Code::Name, format!("{why}: {id:?}")).about(id));
    let rest = match id.get(..7) {
        Some(start) if start.eq_ignore_ascii_case(".minna/") => {
            let rest = &id[7..];
            let top = key(rest.split('/').next().unwrap_or(""));
            let deep = rest.contains('/');
            if deep && !matches!(&*top, "runs" | "data") {
                return bad("not a place for texts");
            }
            rest
        }
        _ => id,
    };
    if id.encode_utf16().count() > 1000 {
        return bad("too long");
    }
    for part in rest.split('/') {
        if part.trim().is_empty() {
            return bad("empty");
        }
        if part.encode_utf16().count() > 120 {
            return bad("too long");
        }
        if part.contains(odd) {
            return bad("a letter that names cannot have");
        }
        // Folders beginning with a dot are not read.
        if part.starts_with('.') || part.ends_with(['.', ' ']) {
            return bad("begins with a dot, or ends with a dot or a space");
        }
        if key(part) == "node_modules" || device(part) {
            return bad("a name with another meaning");
        }
    }
    Ok(())
}

fn odd(c: char) -> bool {
    c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
}

/// Can a file have this name, exactly as it is? Windows takes a last dot or space away without a word.
pub fn plain(name: &str) -> bool {
    !name.is_empty() && !name.contains(odd) && !name.ends_with(['.', ' ']) && !device(name)
}

/// CON, NUL.md, COM1, LPT¹: devices, not files, whatever the ending and folder.
fn device(part: &str) -> bool {
    let stem = part
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_uppercase();
    if matches!(&*stem, "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let number = stem.strip_prefix("COM").or(stem.strip_prefix("LPT"));
    let mut rest = number.unwrap_or("").chars();
    matches!(rest.next(), Some('0'..='9' | '¹' | '²' | '³')) && rest.next().is_none()
}

/// Is this the name it has? Windows gives long names a short one too: `OBSIDI~1` is `.obsidian`, and does not begin with a dot.
/// A link or junction has the name that was asked for, wherever it leads.
fn has_name(full: &Path) -> std::io::Result<bool> {
    if fs::symlink_metadata(full)?.is_symlink() {
        return Ok(true);
    }
    let real = fs::canonicalize(full)?;
    let name = |p: &Path| p.file_name().map(|n| key(&n.to_string_lossy()));
    Ok(name(&real) == name(full))
}

/// The full path of a file in the folder. Refused if a link or junction on the way leads out, the file itself is a link, or
/// anything on the way is asked for by another name than its own.
/// `root` is the folder's real path.
pub fn inside(root: &Path, path: &str) -> R<PathBuf> {
    let mut full = root.to_path_buf();
    // One part at a time: `\\?\` paths are not tidied by the system, so no "/", "." or ".." may get in.
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':']) {
            return Err(
                fail(Code::Name, format!("not inside the folder: {path:?}")).about(id(path))
            );
        }
        full.push(part);
    }
    if wait::is_late(&full) {
        return Err(CoreError::from(wait::late()).about(id(path)));
    }
    if fs::symlink_metadata(&full).is_ok_and(|m| m.is_symlink()) {
        return Err(fail(Code::Name, format!("a link: {path:?}")).about(id(path)));
    }
    let real = full
        .ancestors()
        .skip(1)
        .find_map(|p| Some((p, fs::canonicalize(p).ok()?)));
    // All of them have their own names when the whole is as it was asked for, and that is nearly always.
    let by_name = |at: &Path, real: &Path| {
        let same = |p: &Path| key(&p.to_string_lossy());
        let folders = || at.ancestors().take_while(|p| *p != root);
        same(at) == same(real) || folders().all(|p| has_name(p).unwrap_or(false))
    };
    let other = || Err(fail(Code::Name, format!("another name: {path:?}")).about(id(path)));
    match real {
        Some((at, real)) if real.starts_with(root) => {
            if !by_name(at, &real) {
                return other();
            }
            // Only short names have the sign, and to ask for the name opens the file, which may not answer.
            if leaf(path).contains('~') && fs::symlink_metadata(&full).is_ok() {
                let file = full.clone();
                match wait::timed(&full, move |_| has_name(&file)) {
                    Ok(true) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Ok(false) => return other(),
                    Err(e) => return Err(CoreError::from(e).about(id(path))),
                }
            }
            Ok(full)
        }
        // Not when the folder itself was away for a moment, and what was found is above it.
        Some((at, _)) if at.starts_with(root) && root.exists() => {
            Err(fail(Code::Name, format!("leads out of the folder: {path:?}")).about(id(path)))
        }
        _ => Err(fail(Code::Folder, "the folder is away")),
    }
}

/// Where references lead: the id, then an earlier id, then the file name alone if only one note has it.
#[derive(Clone, Default, Debug)]
pub struct Names {
    ids: HashMap<String, String>,
    was: HashMap<String, String>,
    /// None: more than one note has this name.
    leaf: HashMap<String, Option<String>>,
}

impl Names {
    /// From (path, earlier paths) of everything that is there.
    pub fn of<'a>(all: impl Iterator<Item = (&'a str, &'a [String])>) -> Names {
        let mut names = Names::default();
        for (path, was) in all {
            let id = id(path);
            names.ids.insert(key(id), id.into());
            for old in was {
                names.was.insert(key(self::id(old)), id.into());
            }
            if !own(path) {
                let leaf = key(self::leaf(id));
                names
                    .leaf
                    .entry(leaf)
                    .and_modify(|x| *x = None)
                    .or_insert_with(|| Some(id.into()));
            }
        }
        names
    }

    /// For the reading side.
    pub fn load(db: &Connection) -> R<Names> {
        let mut query = db.prepare_cached("SELECT path,was FROM note WHERE gone=0")?;
        let mut rows = query.query([])?;
        let mut all: Vec<(String, Vec<String>)> = vec![];
        while let Some(row) = rows.next()? {
            let was: String = row.get(1)?;
            let was = if was == "[]" {
                vec![]
            } else {
                serde_json::from_str(&was)?
            };
            all.push((row.get(0)?, was));
        }
        Ok(Names::of(all.iter().map(|(p, w)| (&**p, &**w))))
    }

    /// The id, written as on disk. `link` is a path from the top or a name alone, with or without ".md".
    pub fn resolve(&self, link: &str) -> Option<&str> {
        self.find(link, true)
    }

    /// Like `resolve`, but not by way of earlier names: is the reference right as it stands?
    pub fn leads_now(&self, link: &str) -> Option<&str> {
        self.find(link, false)
    }

    fn find(&self, link: &str, earlier: bool) -> Option<&str> {
        let key = key(id(link.trim().trim_start_matches('/')));
        let was = || self.was.get(&key).filter(|_| earlier);
        let leaf = || self.leaf.get(&key).and_then(|x| x.as_ref());
        let found = self.ids.get(&key).or_else(was).or_else(leaf);
        found.map(|x| &**x)
    }

    /// Resolved, each once, without those that lead nowhere or to `me`.
    pub fn resolve_all(&self, links: &[String], me: &str) -> Vec<String> {
        let mut seen = HashSet::from([me]);
        let found = links.iter().filter_map(|l| self.resolve(l));
        found
            .filter(|id| seen.insert(id))
            .map(|id| id.to_string())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::tests::Bench;

    #[test]
    fn numbers_are_sorted_as_people_count() {
        let mut all = [
            "b",
            "Part 10",
            "part 2",
            "Part 1",
            "A",
            "part 02 b",
            "10",
            "9",
            "Älg",
            "",
        ];
        all.sort_by(|a, b| order(a, b));
        let right = [
            "",
            "9",
            "10",
            "A",
            "b",
            "Part 1",
            "part 2",
            "part 02 b",
            "Part 10",
            "Älg",
        ];
        assert_eq!(all, right);
        assert_eq!(
            order("a", "A"),
            "a".cmp("A"),
            "never the same unless they are"
        );
    }

    /// Every letter that has a small one, on the real disk.
    #[test]
    fn two_names_have_one_key_when_the_disk_has_one_file() {
        let bench = Bench::new("keys");
        let mut wrong = vec![];
        let letters = ('\u{80}'..='\u{ffff}').filter(|c| c.to_lowercase().ne([*c]));
        for (i, large) in letters.enumerate() {
            let small: String = large.to_lowercase().collect();
            bench.write(&format!("{i}/x{large}"), "");
            let one = bench.read(&format!("{i}/x{small}")).is_some();
            if one != (key(&large.to_string()) == key(&small)) {
                wrong.push(large);
            }
        }
        assert!(wrong.is_empty(), "{wrong:?}");
        assert_eq!(key("ÅÄÖ/ÉTÉ É.md"), "åäö/été é.md");
    }

    #[test]
    fn names_that_are_refused() {
        let long = "x".repeat(121);
        let bad = [
            "",
            " ",
            "/",
            "a/",
            "/a",
            "a//b",
            "..",
            "../a",
            "a/../b",
            "a/..",
            ".",
            "./a",
            ".hidden",
            "a/.git/b",
            "a\\b",
            "C:\\a",
            "C:/a",
            "a:b",
            "a:b.md",
            "dot.",
            "space ",
            "a./b",
            "a /b",
            "a\u{0}b",
            "a\nb",
            "a\u{7f}",
            "<",
            ">",
            "\"",
            "|",
            "?",
            "*",
            "CON",
            "con",
            "a/NUL",
            "NUL.md",
            "nul .txt",
            "COM1",
            "com9.x",
            "LPT¹",
            "lpt0",
            "Aux",
            "PRN.a.b",
            "CONIN$",
            "node_modules/a",
            "Node_Modules",
            ".minna",
            ".minna/",
            ".minna/../a",
            ".minna/plugins/x/main",
            ".minna/tmp/1",
            ".MINNA/tmp/1",
            ".minna/runs/../../a",
            ".minna/.x",
            "\\\\server\\share",
            "\\\\?\\C:\\a",
            &long,
        ];
        for id in bad {
            assert_eq!(check(id).err().map(|e| e.code), Some(Code::Name), "{id:?}");
        }
        let good = [
            "a",
            "The house/Boiler service",
            "Ordering at a café",
            "日本語",
            "a.b",
            "v1.2 notes",
            "COM10",
            "CONSOLE",
            "com",
            "Null",
            "2026-12-22",
            "a/b/c/d",
            "it's 100% (really) & more",
            ".minna/index",
            ".minna/parts",
            ".minna/runs/2026-12-22",
            ".minna/data/atlas/places.json",
            &long[1..],
        ];
        for id in good {
            assert!(check(id).is_ok(), "{id:?}");
        }
    }

    #[test]
    fn ids_and_paths() {
        for (i, p) in [
            ("a/b", "a/b.md"),
            (".minna/index", ".minna/index.md"),
            (".minna/data/x/y.json", ".minna/data/x/y.json"),
            (".minna/data/x/y", ".minna/data/x/y.md"),
            ("list.txt", "list.txt.md"),
        ] {
            assert_eq!((path(i), id(p)), (p.to_string(), i));
        }
        assert_eq!(id("Å.MD"), "Å");
        assert_eq!(id("å"), "å");
        assert!(own("AGENTS.md") && own(".minna/x.md") && !own("a/AGENTS.md"));
    }

    #[test]
    fn references() {
        let was = ["old/Tea.md".to_string(), "b.md".to_string()];
        let none: &[String] = &[];
        let all = [
            ("x/A.md", none),
            ("y/a.md", none),
            ("b.md", none),
            ("Kök/Té.md", &was[..]),
            (".minna/index.md", none),
        ];
        let names = Names::of(all.into_iter());
        assert_eq!(names.resolve("X/a"), Some("x/A"));
        assert_eq!(names.resolve("x/a.md"), Some("x/A"));
        assert_eq!(names.resolve("a"), None, "two have this name");
        assert_eq!(names.resolve("OLD/tea"), Some("Kök/Té"));
        assert_eq!(
            names.resolve("b"),
            Some("b"),
            "the one that is there wins over an earlier name"
        );
        assert_eq!(names.resolve(" té "), Some("Kök/Té"));
        assert_eq!(
            names.resolve("index"),
            None,
            "own files are not found by name alone"
        );
        let links = ["té", "old/tea", "nowhere", "b"].map(String::from);
        assert_eq!(names.resolve_all(&links, "b"), ["Kök/Té"]);
    }

    #[test]
    fn nothing_leads_out_of_the_folder() {
        let bench = Bench::new("inside");
        let root = fs::canonicalize(bench.root()).unwrap();
        for bad in [
            "../x",
            "a/../../x",
            "a\\..\\x",
            "C:/x",
            "a:b",
            "",
            "a//b",
            "./a",
        ] {
            assert_eq!(inside(&root, bad).unwrap_err().code, Code::Name, "{bad:?}");
        }
        assert!(inside(&root, "new/deep/er.md").is_ok());
        assert_eq!(
            inside(&root.join("gone"), "a.md").unwrap_err().code,
            Code::Folder
        );

        let out = bench.base.join("elsewhere");
        fs::create_dir_all(out.join("sub")).unwrap();
        fs::write(out.join("secret.md"), "x").unwrap();
        bench.junction("junction", &out);
        for bad in [
            "junction/new.md",
            "junction/secret.md",
            "junction/sub/x.md",
            "junction/not/yet/there.md",
        ] {
            assert_eq!(inside(&root, bad).unwrap_err().code, Code::Name, "{bad:?}");
        }
        // A junction to another place in the same folder does not lead out.
        fs::create_dir_all(root.join("real")).unwrap();
        bench.junction("alias", &bench.root().join("real"));
        assert!(inside(&root, "alias/x.md").is_ok());
    }

    /// Windows gives long names a short one too, and `.obsidian` is then `OBSIDI~1`, which does not begin with a dot.
    #[cfg(windows)]
    #[test]
    fn a_hidden_place_has_no_other_name() {
        let bench = Bench::new("short");
        bench.write(".obsidian/plugins/x/main.js", "theirs");
        bench.write(".obsidian/kept.md", "theirs");
        bench.write(".hidden note.md", "theirs");
        bench.write("A long folder/A long name.md", "ours");
        bench.write("real~1/x~1.md", "its real name");
        let mut core = bench.ready();
        let root = core.root.clone();
        if !root.join("OBSIDI~1").exists() {
            return; // this disk gives no short names
        }
        for bad in [
            "OBSIDI~1/new.md",
            "obsidi~1/kept.md",
            "OBSIDI~1/plugins/x/main.js",
            "OBSIDI~1/not/yet/there.md",
            "MINNA~1/x.md",
            "HIDDEN~1.MD",
            "ALONGF~1/new.md",
            "A long folder/ALONGN~1.MD",
        ] {
            assert_eq!(inside(&root, bad).unwrap_err().code, Code::Name, "{bad:?}");
        }
        for good in [
            "real~1/x~1.md",
            "REAL~1/new~2.md",
            "a LONG folder/new/one.md",
            ".obsidian/kept.md",
        ] {
            assert!(inside(&root, good).is_ok(), "{good:?}");
        }
        // And so for all that writes.
        assert!(core.create("OBSIDI~1", "# New\n").is_err());
        assert!(core.write("OBSIDI~1/kept", 0, "changed").is_err());
        assert!(core.write("HIDDEN~1", 0, "changed").is_err());
        assert!(core.rename("real~1/x~1", "OBSIDI~1/x").is_err());
        assert!(
            core.save_picture("OBSIDI~1/kept", b"\x89PNG\r\n\x1a\n")
                .is_err()
        );
        crate::plugins::on_with(&core.db, &["canvas"]);
        core.show_endings(vec!["canvas".into()]).unwrap();
        assert!(core.write_file("OBSIDI~1/x.canvas", "", b"x").is_err());
        assert!(!root.join(".obsidian/new.md").exists());
        assert!(!root.join(".obsidian/x.canvas").exists());
        assert_eq!(bench.read(".obsidian/kept.md").unwrap(), "theirs");
        assert_eq!(bench.read(".hidden note.md").unwrap(), "theirs");
        assert!(bench.read("real~1/x~1.md").is_some());
    }
}
