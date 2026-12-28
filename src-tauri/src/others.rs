//! Files that are neither notes nor pictures, but that a plugin shows, such as ".canvas" and ".pdf". Only those with an ending
//! that a plugin which is on has asked for. What others do to them is seen, listed and undone as for pictures, see `pictures.rs`.
//! What a plugin saves goes the same careful way: whole or not at all, and never over what somebody else has written since.

use crate::{
    files::{self, PICTURE_LIMIT},
    names::{self, key},
    pictures::{self, Seen, Side},
    store::Core,
    types::{Code, CoreError, File, R, Wrote, fail},
    wait,
};
use rusqlite::Connection;
use std::{collections::BTreeSet, fs, io::Read, path::Path};

/// Read when it is to be shown. Those that are changed here may be as large as a picture, since each change needs a copy.
const LIMIT: u64 = 100 << 20;
const MOST: &str = "a file may be 100 MB to be shown, and 10 MB to be changed";

/// Between them they name a file's bytes: `copy` when it is known, else its time and size.
fn mark(copy: &str, mtime: i64, size: u64) -> String {
    match copy {
        "" => format!("{mtime}-{size}"),
        copy => copy.into(),
    }
}

/// All that have been met, also with endings that nobody asks for now.
pub fn list(db: &Connection) -> R<Vec<File>> {
    let mut query = db.prepare_cached("SELECT path,size,copy,mtime FROM picture ORDER BY key")?;
    let all = query.query_map([], |r| {
        let size = r.get::<_, i64>(1)? as u64;
        Ok(File {
            id: r.get(0)?,
            size,
            mark: mark(&r.get::<_, String>(2)?, r.get(3)?, size),
        })
    })?;
    let all: Vec<File> = all.collect::<Result<_, _>>()?;
    Ok(all
        .into_iter()
        .filter(|f| !files::is_picture(&f.id))
        .collect())
}

/// Only what is in `list`.
pub fn may_read(db: &Connection, id: &str) -> R<()> {
    let known = "SELECT 1 FROM picture WHERE key=?";
    match files::is_picture(id) || !db.prepare_cached(known)?.exists([key(id)])? {
        true => Err(fail(Code::Missing, "no such file").about(id)),
        false => Ok(()),
    }
}

/// Its mark, a line end, and its bytes.
pub fn read(root: &Path, id: &str) -> R<Vec<u8>> {
    let full = names::inside(root, id)?;
    let path = full.clone();
    let read = wait::timed(&full, move |_| {
        let file = fs::File::open(&path)?;
        let meta = file.metadata()?;
        let mut bytes = vec![];
        file.take(LIMIT + 1).read_to_end(&mut bytes)?;
        Ok((bytes, meta.modified().map_or(0, files::nanos)))
    });
    let (bytes, mtime) = read.map_err(|e| CoreError::from(e).about(id))?;
    let size = bytes.len() as u64;
    if size > LIMIT {
        return Err(fail(Code::Big, MOST).about(id));
    }
    let copy = match size <= PICTURE_LIMIT {
        true => pictures::name(&bytes),
        false => String::new(),
    };
    let mut out = mark(&copy, mtime, size).into_bytes();
    out.push(b'\n');
    out.extend(bytes);
    Ok(out)
}

impl Core {
    /// What the plugins that are on show now. The next look meets their files.
    pub fn show_endings(&mut self, endings: Vec<String>) -> R<()> {
        let good = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_';
        for one in &endings {
            let ours = one == "md" || files::is_picture(&format!("x.{one}"));
            if ours || one.is_empty() || one.len() > 20 || !one.chars().all(good) {
                return Err(fail(
                    Code::Name,
                    format!("not an ending for a plugin: {one:?}"),
                ));
            }
        }
        self.pictures.endings = BTreeSet::from_iter(endings);
        // When they are asked for again, what has come meanwhile is nobody's change of that moment.
        let asked = self.pictures.endings.clone();
        self.pictures.met.retain(|e| asked.contains(e));
        self.keep_met()
    }

    /// `base`: the mark of what it was made from, "" for a new file.
    pub fn write_file(&mut self, id: &str, base: &str, bytes: &[u8]) -> R<Wrote> {
        self.here()?;
        names::check(id)?;
        if id.starts_with('.') || !self.pictures.endings.contains(&files::ending(id)) {
            return Err(fail(Code::Name, "no plugin that is on shows such files").about(id));
        }
        let size = bytes.len() as u64;
        let big = || Err(fail(Code::Big, MOST).about(id));
        if size > PICTURE_LIMIT {
            return big();
        }
        let known = self.pictures.known.get(&key(id)).cloned();
        let path = known.as_ref().map_or(id.to_string(), |k| k.path.clone());
        let full = names::inside(&self.root, &path)?;
        let there = files::patiently(|| {
            let path = full.clone();
            wait::timed(&full, move |_| pictures::bytes(&path))
        });
        let now = match there {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            there => match there? {
                (None, _) => return big(),
                (Some(bytes), mark) => Some((bytes, mark)),
            },
        };
        let is = now.as_ref().map_or(String::new(), |n| pictures::name(&n.0));
        let name = pictures::name(bytes);
        let answer = |ok, change| Wrote {
            seq: 0,
            ok,
            mark: if ok { name.clone() } else { is.clone() },
            change,
        };
        if is == name {
            return Ok(answer(true, String::new()));
        }
        if is != base {
            return Ok(answer(false, String::new()));
        }
        // The way back must be there before anything is changed.
        self.make_room(size + now.as_ref().map_or(0, |n| n.1.1))?;
        let copies = pictures::dir(&self.dir);
        pictures::put_copy(&copies, &name, bytes)?;
        if let Some((old, _)) = &now {
            pictures::put_copy(&copies, &is, old)?;
        }
        self.within(|c| {
            c.has_copy(&name, size)?;
            let Some((_, mark)) = &now else {
                return Ok(());
            };
            c.has_copy(&is, mark.1)?;
            // What somebody else did just before this is a change of theirs.
            if known.as_ref().is_none_or(|k| k.copy != is) {
                let seen = Seen {
                    mark: *mark,
                    copy: is.clone(),
                    kept: true,
                };
                c.changed(known.map(|k| k.side()), Some((path.clone(), seen)))?;
            }
            Ok(())
        })?;
        let old = now.as_ref().map(|(_, mark)| Side {
            path: path.clone(),
            size: mark.1,
            copy: is.clone(),
        });
        let new = Some(Side {
            path,
            size,
            copy: name.clone(),
        });
        let from = now.map(|n| (full.clone(), n.0));
        let to = Some((full, bytes.to_vec()));
        let done = pictures::replace(self, None, [&old, &new], from, to);
        Ok(match done.map_err(|e| e.about(id))? {
            Ok(change) => answer(true, change.to_string()),
            // The page reads it again.
            Err(_) => answer(false, String::new()),
        })
    }
}

#[cfg(test)]
#[path = "others_test.rs"]
mod tests;
