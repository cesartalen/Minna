//! Choosing a folder: what is there, may it be used, and the first files in it.

use crate::{
    files, names,
    types::{Code, Look, Made, R, fail},
};
use std::{
    ffi::OsString,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

/// What an agent needs to know. Ours to replace in new versions.
const AGENTS: &str = include_str!("agents.txt");
/// And to make a plugin.
const PLUGINS: &str = include_str!("plugins.txt");
const MORE: &str = include_str!("plugins-more.txt");
/// For `AGENTS.md` at the top, where agents look first. The person's own if there is one.
pub const POINTER: &str =
    "These are notes for the app Minna. Read `.minna/AGENTS.md` before you change anything here.\n";

const ENOUGH: usize = 20_000;

/// Why a folder cannot hold notes: "drive", "home", "readonly", "missing", or "".
pub fn refused(path: &Path) -> &'static str {
    let Ok(real) = fs::canonicalize(path) else {
        return "missing";
    };
    if !real.is_dir() {
        return "missing";
    }
    if real.parent().is_none() {
        return "drive";
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
    let home = home.and_then(|h| fs::canonicalize(h).ok());
    // The folder above holds everybody's homes.
    if home.is_some_and(|h| h.starts_with(&real)) {
        return "home";
    }
    if writable(&real) { "" } else { "readonly" }
}

/// Asks the system for the right to make files, without making one.
#[cfg(windows)]
fn writable(dir: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const ADD_FILE_AND_FOLDER: u32 = 2 | 4;
    const OPENS_FOLDERS: u32 = 0x0200_0000;
    let mut how = fs::OpenOptions::new();
    how.access_mode(ADD_FILE_AND_FOLDER)
        .custom_flags(OPENS_FOLDERS);
    how.open(dir).is_ok()
}
#[cfg(not(windows))]
fn writable(dir: &Path) -> bool {
    fs::metadata(dir).is_ok_and(|m| !m.permissions().readonly())
}

/// A path as people write it, without `\\?\`.
pub fn shown(path: &Path) -> String {
    let path = path.to_string_lossy();
    match path.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(&path).into(),
    }
}

/// Does it lie in one of the folders that OneDrive keeps? A new one has no files yet that could tell.
fn synced(real: &Path, kept: [Option<OsString>; 3]) -> bool {
    let kept = kept.into_iter().flatten().filter(|k| !k.is_empty());
    kept.filter_map(|k| fs::canonicalize(k).ok())
        .any(|k| real.starts_with(k))
}

/// Changes nothing, and stops counting at 20,000 notes, or 200,000 files of any kind.
pub fn inspect(path: &Path) -> Look {
    let real = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut look = Look {
        path: shown(&real),
        cloud: synced(
            &real,
            ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"].map(std::env::var_os),
        ),
        refused: refused(path).into(),
        ..Look::default()
    };
    let mut seen = 0;
    let mut open: Vec<(PathBuf, bool)> = vec![];
    if matches!(&*look.refused, "" | "readonly") {
        open.push((real, true));
    }
    while let Some((dir, top)) = open.pop() {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            seen += 1;
            if look.notes >= ENOUGH || seen > 10 * ENOUGH {
                look.more = true;
                return look;
            }
            let (Ok(kind), Ok(name)) = (entry.file_type(), entry.file_name().into_string()) else {
                continue;
            };
            let name = name.to_lowercase();
            if name.starts_with('.') || name == "node_modules" || kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                open.push((entry.path(), false));
            } else if name.ends_with(".md") && !(top && names::own(&name)) {
                look.notes += 1;
                look.cloud |= entry.metadata().is_ok_and(|m| files::cloud(&m));
            }
        }
    }
    look
}

/// "Minna" among the person's documents. One that is there is not touched.
pub fn make(documents: &Path) -> R<Made> {
    if !documents.is_dir() {
        return Err(fail(Code::Folder, "there is no folder for documents"));
    }
    let path = documents.join("Minna");
    fs::create_dir_all(&path)?;
    let path = fs::canonicalize(&path)?;
    Ok(Made {
        made: fs::read_dir(&path)?.next().is_none(),
        path: shown(&path),
    })
}

/// In the system's file manager: a folder, or a file in its folder.
pub fn show(path: &Path) -> R<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let system = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        // In quotation marks, or a comma in the path would end it.
        std::process::Command::new(Path::new(&system).join("explorer.exe"))
            .raw_arg(match path.is_dir() {
                true => format!("\"{}\"", shown(path)),
                false => format!("/select,\"{}\"", shown(path)),
            })
            .spawn()?;
    }
    #[cfg(not(windows))]
    {
        let program = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let folder = path.parent().filter(|_| !path.is_dir());
        let folder = folder.unwrap_or(path);
        std::process::Command::new(program).arg(folder).spawn()?;
    }
    Ok(())
}

/// The app's own texts, written anew at each start. What looks like links in them are examples.
pub const GUIDES: [(&str, &str); 3] = [
    (".minna/AGENTS.md", AGENTS),
    (".minna/PLUGINS.md", PLUGINS),
    (".minna/PLUGINS-MORE.md", MORE),
];

/// Called with the folder's real path when a folder is opened, before the database. `.minna` and `.minna/id` exist by then.
/// Writes the app's own texts in `.minna`, and `AGENTS.md` at the top if there is none.
pub fn welcome(root: &Path) -> R<()> {
    for (name, text) in GUIDES {
        let ours = names::inside(root, name)?;
        if fs::read(&ours).ok().as_deref() != Some(text.as_bytes()) {
            fs::write(&ours, text)?;
        }
    }
    // Also not over a link, which `create_new` refuses.
    match fs::File::create_new(root.join("AGENTS.md")) {
        Ok(mut file) => Ok(file.write_all(POINTER.as_bytes())?),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{format, notes::tests::Bench, types::Kind};

    #[test]
    fn a_folder_is_made_but_never_over_another() {
        let bench = Bench::new("make");
        let documents = bench.root().join("Doc, uments");
        assert_eq!(make(&documents).unwrap_err().code, Code::Folder);
        fs::create_dir_all(&documents).unwrap();
        let one = make(&documents).unwrap();
        assert!(one.made && Path::new(&one.path).is_dir() && one.path.ends_with("Minna"));
        assert!(make(&documents).unwrap().made, "still empty");
        bench.write("Doc, uments/Minna/a.md", "mine");
        let two = make(&documents).unwrap();
        assert_eq!((two.path, two.made), (one.path, false));
        assert_eq!(bench.read("Doc, uments/Minna/a.md").unwrap(), "mine");
        let real = fs::canonicalize(&documents).unwrap();
        assert!(synced(
            &real.join("Minna"),
            [None, Some("".into()), Some(documents.into())]
        ));
        assert!(!synced(
            &real,
            [Some(real.join("Minna").into()), None, None]
        ));
    }

    #[test]
    fn looking_changes_nothing() {
        let bench = Bench::new("inspect");
        for name in [
            "a.md",
            "b/c.MD",
            "b/d.txt",
            ".git/e.md",
            "node_modules/f.md",
            "AGENTS.md",
            "b/AGENTS.md",
        ] {
            bench.write(name, "x");
        }
        fs::create_dir_all(bench.base.join("out")).unwrap();
        fs::write(bench.base.join("out/g.md"), "x").unwrap();
        bench.junction("link", &bench.base.join("out"));
        let count = || fs::read_dir(bench.root()).unwrap().count();
        let before = count();
        let look = inspect(&bench.root());
        assert_eq!(
            (look.notes, look.more, look.cloud, &*look.refused),
            (3, false, false, "")
        );
        assert!(
            !look.path.contains('?') && Path::new(&look.path).is_dir(),
            "{}",
            look.path
        );
        assert_eq!(count(), before);
    }

    #[test]
    fn folders_that_are_refused() {
        let bench = Bench::new("refused");
        let of = |p: &Path| inspect(p).refused;
        assert_eq!(of(&bench.root().join("none")), "missing");
        bench.write("file.md", "x");
        assert_eq!(of(&bench.root().join("file.md")), "missing");
        let top = bench.base.ancestors().last().unwrap();
        assert_eq!(of(top), "drive");
        let home = PathBuf::from(
            std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .unwrap(),
        );
        assert_eq!(of(&home), "home");
        assert_eq!(
            of(home.parent().unwrap()),
            if home.parent().unwrap().parent().is_none() {
                "drive"
            } else {
                "home"
            }
        );
        #[cfg(windows)]
        assert_eq!(of(Path::new(r"C:\Windows\System32")), "readonly");
    }

    #[test]
    fn the_text_for_agents() {
        let bench = Bench::new("welcome");
        fs::create_dir_all(bench.root().join(".minna")).unwrap();
        let root = fs::canonicalize(bench.root()).unwrap();
        welcome(&root).unwrap();
        assert_eq!(bench.read("AGENTS.md").unwrap(), POINTER);
        assert_eq!(bench.read(".minna/AGENTS.md").unwrap(), AGENTS);
        assert_eq!(bench.read(".minna/PLUGINS.md").unwrap(), PLUGINS);
        assert_eq!(bench.read(".minna/PLUGINS-MORE.md").unwrap(), MORE);
        bench.write("AGENTS.md", "my own");
        bench.write(".minna/AGENTS.md", "an older one");
        welcome(&root).unwrap();
        assert_eq!(bench.read("AGENTS.md").unwrap(), "my own");
        assert_eq!(bench.read(".minna/AGENTS.md").unwrap(), AGENTS);
    }

    /// What we tell agents to write is what we read. The ones of a page, blocks[5], and the one for a wall, blocks[6], are in `tests/unit/offers.test.mjs`.
    #[test]
    fn its_examples_are_right() {
        let blocks: Vec<&str> = AGENTS.split("```\n").skip(1).step_by(2).collect();
        assert_eq!(blocks.len(), 8);
        let boiler = format::parse("The house/Boiler service", blocks[0], "2020-01-01");
        assert_eq!(
            (boiler.note.date.as_str(), boiler.note.near.len()),
            ("2026-10-14", 2)
        );
        assert_eq!(
            (boiler.note.title.as_str(), boiler.questions.len()),
            ("Boiler service", 2)
        );
        let phrases = format::parse("a", blocks[1], "").questions;
        assert_eq!(
            (phrases[0].when.as_str(), phrases[0].near.len()),
            ("At the café", 1)
        );
        let news = format::parse("News/2026-12-22 x", &format!("---\n{}---\n", blocks[2]), "").note;
        assert_eq!((news.kind, news.because.is_empty()), (Kind::News, false));
        let (words, bad) = format::index(blocks[3]);
        assert_eq!(
            (
                words.len(),
                words[0].see.len(),
                words[1].see.len(),
                bad.len()
            ),
            (2, 1, 2, 0)
        );
        assert!(
            format::Finder::new(blocks[0])
                .find(&words[0].refs[0].quote)
                .is_some()
        );
        let parts = format::parts(Some(blocks[4]), &["The house".into()]);
        assert_eq!((parts.list.len(), parts.bad.len()), (1, 0));
        assert_eq!(format::reasons(blocks[7]).len(), 1);
    }
}

/// The sample folder in `tests/folder.txt`, by path.
#[cfg(test)]
pub mod sample {
    use std::collections::BTreeMap;

    type Files = BTreeMap<String, String>;

    fn read(mark: &str) -> Files {
        let all = include_str!("../../tests/folder.txt")
            .split("\n==== ")
            .skip(1);
        let files = all.filter_map(|f| f.split_once('\n').or(Some((f, ""))));
        let ours = files.filter_map(|(name, text)| {
            let name = match name.strip_prefix("before: ") {
                Some(name) => (mark == "before").then_some(name),
                None => (mark == "now").then_some(name),
            };
            let end = if text.is_empty() || text.ends_with('\n') {
                ""
            } else {
                "\n"
            };
            Some((name?.to_string(), format!("{text}{end}")))
        });
        ours.collect()
    }
    pub fn now() -> Files {
        read("now")
    }
    /// As it was before the agent's night.
    pub fn before() -> Files {
        let mut all = now();
        for (name, text) in read("before") {
            match text.is_empty() {
                true => all.remove(&name),
                false => all.insert(name, text),
            };
        }
        all
    }
}

#[cfg(test)]
#[path = "demo_test.rs"]
mod demo;
