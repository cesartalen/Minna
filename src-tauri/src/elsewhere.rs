//! Files outside the notes, for plugins with the power `disk`. The notes have a way of their own, with history and undo, and Minna's
//! own data holds what a person has said yes to, so neither can be reached from here, however the path is written.

use crate::{
    files, folder,
    names::{self, key},
    powers::News,
    types::{Code, CoreError, R, fail},
};
use notify::{RecursiveMode, Watcher};
use same_file::Handle;
use serde::Serialize;
use std::{
    fs, io,
    path::{Component, Path, PathBuf, Prefix},
    sync::Arc,
    thread,
    time::Duration,
};

/// All of it is sent to the page at once.
const MOST: u64 = 100 << 20;

/// What cannot be reached: the notes and Minna's own data.
pub struct Closed(Vec<PathBuf>);

#[derive(Debug, Serialize)]
pub struct Listed {
    name: String,
    path: String,
    folder: bool,
    size: u64,
    /// Milliseconds since 1970.
    changed: i64,
}

fn not(path: &Path, why: &str) -> CoreError {
    fail(Code::Name, format!("{}: {why}", folder::shown(path)))
}

fn told(path: &Path, e: io::Error) -> CoreError {
    let e = CoreError::from(e);
    let code = if e.code == Code::Inside {
        Code::Outside
    } else {
        e.code
    };
    fail(code, format!("{}: {}", folder::shown(path), e.message))
}

/// Is `path` this folder, or in it? By name, for what is not on the disk.
fn within(path: &Path, folder: &Path) -> bool {
    let key = |p: &Path| key(&folder::shown(p));
    Path::new(&key(path)).starts_with(key(folder))
}

/// `\\wsl$` and `\\wsl.localhost`: this computer's own disks are in there too, and Linux does not say that a file is the same.
fn in_linux(path: &Path) -> bool {
    let Some(Component::Prefix(p)) = path.components().next() else {
        return false;
    };
    let (Prefix::UNC(server, _) | Prefix::VerbatimUNC(server, _)) = p.kind() else {
        return false;
    };
    let server = server.to_string_lossy().to_lowercase();
    matches!(server.trim_end_matches('.'), "wsl$" | "wsl.localhost")
}

/// Where it is, without links. One that is replaced in the same moment is for the system a file among the deleted ones, or one that
/// nobody may open.
fn real(path: &Path) -> io::Result<PathBuf> {
    let mut tries = 0;
    loop {
        match fs::canonicalize(path) {
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied && tries < 20 => {}
            Ok(real) if real.to_string_lossy().contains(r":\$Extend\$Deleted\") && tries < 100 => {}
            real => return real,
        }
        tries += 1;
        thread::sleep(Duration::from_millis(5));
    }
}

impl Closed {
    /// The folders' real paths, also when one of them is away just now.
    pub fn new(folders: &[&Path]) -> Closed {
        let real = |p: &&Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        Closed(folders.iter().map(real).collect())
    }

    /// The same folder has many names: another drive letter, a share on this computer, a short name. So the system is asked
    /// whether they are one. What cannot be opened is no folder of ours.
    fn has(&self, real: &Path) -> bool {
        let ours: Vec<Handle> = self
            .0
            .iter()
            .filter_map(|f| Handle::from_path(f).ok())
            .collect();
        self.0.iter().any(|f| within(real, f))
            || real
                .ancestors()
                .filter_map(|p| Handle::from_path(p).ok())
                .any(|h| ours.contains(&h))
    }

    /// Where a path really leads, with no link left in it, so that no other program's link can come in between. What is not there
    /// yet has only names that the system takes as they are.
    fn place(&self, path: &str) -> R<PathBuf> {
        // A file that is replaced in the same moment is away when it is looked for, and there when that is checked.
        for _ in 0..20 {
            if let Some(real) = self.place_now(Path::new(path))? {
                return Ok(real);
            }
            thread::sleep(Duration::from_millis(5));
        }
        Err(not(Path::new(path), "a link that leads nowhere"))
    }

    /// None: something is there that leads nowhere, just now or always.
    fn place_now(&self, given: &Path) -> R<Option<PathBuf>> {
        let whole = match given.components().next() {
            Some(Component::Prefix(p)) => {
                let kind = matches!(
                    p.kind(),
                    Prefix::Disk(_)
                        | Prefix::UNC(..)
                        | Prefix::VerbatimDisk(_)
                        | Prefix::VerbatimUNC(..)
                );
                kind && given.has_root()
            }
            _ => cfg!(not(windows)) && given.is_absolute(),
        };
        if !whole || given.to_string_lossy().contains('\0') {
            return Err(not(
                given,
                "not a whole path, such as C:/Users/me/Documents/list.txt",
            ));
        }
        let full = std::path::absolute(given).map_err(|e| told(given, e))?;
        let linux = "Linux on this computer, which has other names for the same files";
        if in_linux(&full) {
            return Err(not(given, linux));
        }
        let stream =
            |c: Component| matches!(c, Component::Normal(n) if n.to_string_lossy().contains(':'));
        if full.components().any(stream) {
            return Err(not(given, "a name that files cannot have"));
        }
        let mut rest = vec![];
        for at in full.ancestors() {
            match real(at) {
                Ok(mut real) => {
                    if in_linux(&real) {
                        return Err(not(given, linux)); // by way of a drive's letter or a link
                    }
                    if fs::symlink_metadata(&real).is_ok_and(|m| !m.is_dir() && !m.is_file()) {
                        return Err(not(given, "neither a file nor a folder"));
                    }
                    for part in rest.into_iter().rev() {
                        real.push(part);
                        if fs::symlink_metadata(&real).is_ok() {
                            return Ok(None);
                        }
                    }
                    if self.has(&real) {
                        return Err(not(
                            given,
                            "in the notes folder or Minna's own data, which cannot be reached this way. Use minna.notes",
                        ));
                    }
                    return Ok(Some(real));
                }
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                    ) =>
                {
                    let Some(part) = at.file_name() else { break };
                    let part = part.to_str().filter(|p| names::plain(p));
                    let odd = || not(given, "a name that files cannot have");
                    rest.push(part.ok_or_else(odd)?);
                }
                Err(e) => return Err(told(given, e)),
            }
        }
        Err(not(given, "there is no such drive"))
    }

    pub fn read(&self, path: &str) -> R<Vec<u8>> {
        let real = self.place(path)?;
        let about = fs::metadata(&real).map_err(|e| told(&real, e))?;
        if about.is_dir() {
            return Err(not(&real, "it is a folder"));
        }
        if about.len() > MOST {
            return Err(fail(Code::Big, "it is larger than 100 MB"));
        }
        fs::read(&real).map_err(|e| told(&real, e))
    }

    pub fn write(&self, path: &str, bytes: &[u8]) -> R<()> {
        let real = self.place(path)?;
        files::replace(&real, bytes).map_err(|e| told(&real, e))
    }

    pub fn list(&self, path: &str) -> R<Vec<Listed>> {
        let real = self.place(path)?;
        let mut all = vec![];
        for entry in fs::read_dir(&real).map_err(|e| told(&real, e))?.flatten() {
            // Of what a link leads to, or of the link when it leads nowhere.
            let about = fs::metadata(entry.path()).or_else(|_| entry.metadata());
            let Ok(about) = about else { continue };
            let changed = about.modified().map_or(0, files::nanos) / 1_000_000;
            all.push(Listed {
                name: entry.file_name().to_string_lossy().into(),
                path: folder::shown(&entry.path()),
                folder: about.is_dir(),
                size: if about.is_dir() { 0 } else { about.len() },
                changed,
            });
        }
        all.sort_by(|a, b| names::order(&a.name, &b.name));
        Ok(all)
    }

    /// A link goes to the bin itself, and not what it leads to.
    pub fn bin(&self, path: &str) -> R<()> {
        let given = std::path::absolute(path).map_err(|e| told(Path::new(path), e))?;
        let mut real = self.place(path);
        if fs::symlink_metadata(&given).is_ok_and(|m| m.is_symlink()) {
            let (Some(up), Some(name)) = (given.parent(), given.file_name()) else {
                return Err(not(&given, "a whole drive"));
            };
            real = self
                .place(&up.to_string_lossy())
                .map(|folder| folder.join(name));
        }
        let real = real?;
        if real.parent().is_none() {
            return Err(not(&real, "a whole drive"));
        }
        let it = Handle::from_path(&real).ok();
        let ours = self.0.iter().flat_map(|f| f.ancestors());
        let mut above = ours.map(|p| (p, Handle::from_path(p).ok()));
        if above.any(|(p, h)| p == real || (h.is_some() && h == it)) {
            return Err(not(&real, "the notes or Minna's own data are in it"));
        }
        fs::symlink_metadata(&real).map_err(|e| told(&real, e))?;
        files::bin(&real).map_err(|e| told(&real, e))
    }

    /// Tells the paths of what changes, until what is given back is dropped. `deep`: also in the folders below.
    pub fn watch(self, path: &str, deep: bool, news: Arc<News>) -> R<Box<dyn Send + Sync>> {
        let real = self.place(path)?;
        let about = fs::metadata(&real).map_err(|e| told(&real, e))?;
        let wrong = |e: notify::Error| fail(Code::Outside, format!("it cannot be watched: {e}"));
        // A file is watched by way of its folder, since most programs save by putting a new file in its place.
        let (folder, only) = match (about.is_dir(), real.parent()) {
            (false, Some(up)) => (up.to_path_buf(), Some(key(&real.to_string_lossy()))),
            _ => (real.clone(), None),
        };
        // What is closed may have another name from here, as in `\\localhost\c$`.
        let mut closed = self.0.clone();
        if let Ok(here) = Handle::from_path(&folder) {
            for ours in &self.0 {
                let same = |up: &&Path| Handle::from_path(up).is_ok_and(|h| h == here);
                let up = ours.ancestors().find(same);
                if let Some(rest) = up.and_then(|up| ours.strip_prefix(up).ok()) {
                    closed.push(folder.join(rest));
                }
            }
        }
        let at = folder.clone();
        let heard = move |event: notify::Result<notify::Event>| {
            let Ok(event) = event else {
                return news.tell(folder::shown(&at));
            };
            if event.need_rescan() {
                news.tell(folder::shown(&at)); // too much at once for the system to say what
            }
            if event.kind.is_access() {
                return;
            }
            for path in event.paths {
                let other = |o: &String| *o != key(&path.to_string_lossy());
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                if only.as_ref().is_some_and(other)
                    || files::half_written(&name)
                    || closed.iter().any(|f| within(&path, f))
                    // The system may tell a short name.
                    || path.to_string_lossy().contains('~') && self.has(&path)
                {
                    continue;
                }
                news.tell(folder::shown(&path));
            }
        };
        let mut watcher = notify::recommended_watcher(heard).map_err(wrong)?;
        let deep = match deep && about.is_dir() {
            true => RecursiveMode::Recursive,
            false => RecursiveMode::NonRecursive,
        };
        watcher.watch(&folder, deep).map_err(wrong)?;
        Ok(Box::new(std::sync::Mutex::new(watcher)))
    }
}

#[cfg(test)]
#[path = "elsewhere_test.rs"]
mod tests;
