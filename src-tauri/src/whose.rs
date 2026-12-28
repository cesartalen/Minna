//! Which history belongs to a folder.

use crate::{
    files, names, pictures, repair,
    store::{connect, is_id, new_id, odd, read_id, version},
    types::{Code, CoreError, R},
};
use rusqlite::Connection;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Default)]
pub struct Choice {
    pub id: String,
    /// What the folder itself said.
    pub seen: Option<String>,
    /// The history that a new one begins as a copy of.
    pub from: Option<PathBuf>,
    /// Another history from this path. The texts that wait for the person there are offered here too.
    pub waiting: Option<PathBuf>,
    /// There is one that this folder does not get: the last one here, or that of its id, which this computer does not have.
    pub denied: bool,
}

impl Choice {
    /// The history with this id, or a new one.
    fn of(id: String) -> Choice {
        Choice {
            id,
            ..Choice::default()
        }
    }
}

/// Which history belongs to this folder?
///
/// - The id in `.minna/id` says it, if this is where that history was last open, or if the folder holds half of its notes:
///   it was renamed or moved. A folder with fewer has been given somebody else's `.minna`, or has changed a lot on the way.
///   It gets its own id and a copy of the history.
/// - If another folder that is there has the same id, one of them is a copy. This one goes on with the last history from its
///   own path if it holds half of those notes. Otherwise it gets its own id, and a copy if it has any note from there.
/// - Without an id, or with one that has no history here: the last history from this path, if the folder still holds half of
///   its notes. Then `.minna` was removed. If it holds fewer it is a new folder in an old one's place, and begins empty. The
///   person is told so, as when the id has no history here.
///
/// Nothing is taken from anybody. A folder that comes back finds its history by its id, and gets a copy if another has it.
pub fn choose(data: &Path, root: &Path) -> R<Choice> {
    let seen = read_id(root)?;
    Ok(Choice {
        seen: seen.clone(),
        ..choose_for(data, root, seen)?
    })
}

fn choose_for(data: &Path, root: &Path, mine: Option<String>) -> R<Choice> {
    let dir = |id: &str| data.join("folders").join(id);
    let last = last_here(data, root);
    let taken = mine
        .as_ref()
        .is_some_and(|id| elsewhere(&dir(id), root, id));

    // The first case: the id says it.
    if let Some(id) = &mine
        && !taken
        && begun(&dir(id))
        && (last.contains(id) || is_of(&dir(id), root)?)
    {
        return Ok(Choice::of(id.clone()));
    }

    // Else a history from this path that fits.
    let others: Vec<&String> = last.iter().filter(|l| mine.as_ref() != Some(l)).collect();
    for last in &others {
        if !holds(&dir(last), root)?.is_some_and(|h| h.half) {
            continue;
        }
        return Ok(match mine.filter(|_| !taken) {
            // Somebody who shares the folder has given it a new id, which must stay.
            Some(id) if !dir(&id).exists() => Choice {
                from: Some(dir(last)),
                ..Choice::of(id)
            },
            mine => Choice {
                waiting: mine.map(|id| dir(&id)),
                ..Choice::of(last.to_string())
            },
        });
    }

    // Else a new one, which begins with what there is to copy.
    let copy = |from: Option<PathBuf>| Choice {
        from,
        ..Choice::of(new_id())
    };
    Ok(match mine {
        Some(id) if taken => {
            let any = holds(&dir(&id), root)?.is_some_and(|h| h.any);
            copy(any.then(|| dir(&id)))
        }
        Some(id) if begun(&dir(&id)) => copy(Some(dir(&id))),
        Some(id) => Choice {
            denied: !dir(&id).exists(),
            ..Choice::of(id)
        },
        None => {
            let not_ours = others.iter().map(|l| dir(l)).find(|d| begun(d));
            Choice {
                denied: not_ours.is_some(),
                waiting: not_ours,
                ..copy(None)
            }
        }
    })
}

/// Is the folder that this history was last open for still there, in another place?
fn elsewhere(dir: &Path, root: &Path, id: &str) -> bool {
    let other = fs::read_to_string(dir.join("folder")).ok();
    let other = other.and_then(|o| fs::canonicalize(o).ok());
    // One that is there and does not answer may have it.
    other.is_some_and(|o| o != root && read_id(&o).map_or(true, |i| i.as_deref() == Some(id)))
}

/// The ids this path has had, the last one first.
fn last_here(data: &Path, root: &Path) -> Vec<String> {
    let all = fs::read_dir(data.join("folders")).into_iter().flatten();
    let mut same: Vec<_> = all
        .flatten()
        .filter_map(|entry| {
            let file = entry.path().join("folder");
            let at = fs::metadata(&file).and_then(|m| m.modified()).ok()?;
            let same = Path::new(&fs::read_to_string(&file).ok()?) == root;
            let id = entry.file_name().into_string().ok()?;
            (same && is_id(&id)).then_some((at, id))
        })
        .collect();
    same.sort();
    same.into_iter().rev().map(|x| x.1).collect()
}

struct Holds {
    /// Its notes, without those that are gone.
    known: usize,
    /// The folder has at least half of them.
    half: bool,
    /// The folder has at least one note, also of those that are gone.
    any: bool,
}

/// Is this the folder of that history, going by its notes?
pub fn is_of(dir: &Path, root: &Path) -> R<bool> {
    Ok(holds(dir, root)?.is_none_or(|h| h.half || h.known == 0))
}

/// How much of a history is in this folder: files with the same path and size. None if it cannot be read.
fn holds(dir: &Path, root: &Path) -> R<Option<Holds>> {
    let files = files::list(root, &Default::default())?.files.into_iter();
    let sizes: HashMap<String, u64> = files.map(|f| (names::key(&f.path), f.size)).collect();
    let count = |file: &Path| -> R<Holds> {
        let db = Connection::open(file)?;
        version(&db)?;
        let mut query = db.prepare("SELECT path,content,gone FROM note")?;
        let mut rows = query.query([])?;
        let (mut any, mut known, mut there) = (false, 0, 0);
        while let Some(row) = rows.next()? {
            let (path, gone): (String, bool) = (row.get(0)?, row.get(2)?);
            if names::own(&path) {
                continue;
            }
            let content = row.get_ref(1)?.as_bytes().map_err(odd)?;
            let same = sizes
                .get(&names::key(&path))
                .is_some_and(|size| fits(content, *size as usize));
            any |= same;
            known += usize::from(!gone);
            there += usize::from(!gone && same);
        }
        Ok(Holds {
            known,
            half: known > 0 && there * 2 >= known,
            any,
        })
    };
    for file in repair::both(dir) {
        match count(&file) {
            Err(e) if e.code == Code::Newer => return Err(e),
            Err(_) => {}
            found => return found.map(Some),
        }
    }
    Ok(None)
}

/// Can a file of this size be this text? Also with other line ends, as when a program has changed them in the whole folder.
fn fits(content: &[u8], size: usize) -> bool {
    let lines = content.iter().filter(|b| **b == b'\n').count();
    let returns = content.windows(2).filter(|w| w == b"\r\n").count();
    let least = content.len() - returns;
    size == content.len() || size == least || size == least + lines
}

/// Has anything happened in this history that cannot be read from the folder again? Texts that wait are for `Choice`.
fn begun(dir: &Path) -> bool {
    let file = dir.join("minna.db");
    let ask = || {
        Connection::open(&file)?.query_row(
            "SELECT EXISTS(SELECT 1 FROM log) OR EXISTS(SELECT 1 FROM version
               WHERE author IN ('user','undo') OR (author='outside' AND old_gone=0))",
            [],
            |r| r.get(0),
        )
    };
    // One that cannot be read is for `repair`.
    dir.exists() && (!file.exists() || ask().unwrap_or(true))
}

/// The history in `from`, for a folder that has none.
pub fn copy(from: &Path, dir: &Path) -> R<()> {
    let new = dir.join("minna-copy.db");
    for file in repair::both(from) {
        let _ = fs::remove_file(&new);
        let made = Connection::open(&file)
            .and_then(|db| db.execute("VACUUM INTO ?", [new.to_string_lossy()]));
        match made.map_err(CoreError::from) {
            Err(e) if repair::is_damage(&e) => continue,
            made => made?,
        };
        let db = connect(&new)?;
        // What waits is for the person to decide about here, and what differs is nobody's change.
        db.execute_batch(
            "UPDATE unsaved SET stuck=1; DELETE FROM doing; DELETE FROM setting WHERE owner='core'",
        )?;
        drop(db);
        pictures::share(from, dir);
        return Ok(fs::rename(&new, dir.join("minna.db"))?);
    }
    Ok(())
}
