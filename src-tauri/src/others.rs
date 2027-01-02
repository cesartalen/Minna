//! Files that are neither notes nor pictures, but that a plugin shows, such as ".canvas" and ".pdf". Only those with an ending
//! that a plugin which is on has asked for. What others do to them is seen, listed and undone as for pictures, see `pictures.rs`.
//! What a plugin saves goes the same careful way: whole or not at all, and never over what somebody else has written since.

use crate::{
    files::{self, PICTURE_LIMIT},
    names::{self, key},
    pictures::{self, Seen, Side},
    plugins,
    store::Core,
    types::{Code, CoreError, File, R, Wrote, fail},
    wait,
};
use rusqlite::Connection;
use std::{fs, io::Read, path::Path};

/// Read when it is to be shown. Those that are changed here may be as large as a picture, since each change needs a copy.
const LIMIT: u64 = 100 << 20;
const MOST: &str = "a file may be 100 MB to be shown, and 10 MB to be changed";

/// Files that do something when they are opened, or that programs load as code. A plugin may show them, but not save them: that
/// would be a way around the power to start programs. Texts with macros are among them, web pages are not.
const RUN: &str = " ade adp ahk apk app appimage application appref-ms appx appxbundle bas bash bat cab chm cjs cmd com command \
    cpl crx dll diagcab docm dotm drv elf exe fish fon gadget hlp hta img inf ins iso isp jar jnlp js jse jsx ksh lnk mam mjs msc \
    msh msi msix msixbundle msp mst ocx odc osax pif pl potm ppam ppsm pptm prg ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psm1 py pyc \
    pyd pyw pyz pyzw rb reg rdp scf scpt scr sct search-ms settingcontent-ms library-ms sh shb shs sldm slk so sys theme themepack \
    ts url vb vbe vbs vhd vhdx vxd webloc website workflow ws wsc wsf wsh xbap xlam xll xlm xlsm xltm zsh ";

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

/// An ending, without its dot, that is neither a note's nor a picture's.
pub fn may_show(ending: &str) -> bool {
    let good = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_';
    let ours = ending == "md" || files::is_picture(&format!("x.{ending}"));
    !ours && !ending.is_empty() && ending.len() <= 20 && ending.chars().all(good)
}

impl Core {
    /// What the plugins that are on have told the person that they show. The next look meets their files. The page only says when:
    /// everything in it can call this, also a plugin.
    pub fn show_endings(&mut self) -> R<()> {
        self.pictures.endings = plugins::all_shown(&self.db)?;
        // When they are asked for again, what has come meanwhile is nobody's change of that moment.
        let asked = self.pictures.endings.clone();
        self.pictures.met.retain(|e| asked.contains(e));
        self.keep_met()
    }

    /// May a plugin have this file made, changed, moved or removed? Of pictures only the last two.
    fn may_change(&self, id: &str, picture: bool) -> R<()> {
        names::check(id)?;
        let ending = files::ending(id);
        let shown = self.pictures.endings.contains(&ending) || (picture && files::is_picture(id));
        if id.starts_with('.') || !shown {
            return Err(fail(Code::Name, "no plugin that is on shows such files").about(id));
        }
        if RUN.contains(&format!(" {ending} ")) {
            let why = "a plugin may show files that run, but not make or change them";
            return Err(fail(Code::Name, why).about(id));
        }
        Ok(())
    }

    /// Another name or folder, which is made if needed, or None: to the bin. Gives the change, for `undo`.
    pub fn move_file(&mut self, id: &str, to: Option<&str>) -> R<String> {
        self.here()?;
        self.may_change(id, true)?;
        let known = self.pictures.known.get(&key(id)).cloned();
        let known = known.ok_or_else(|| fail(Code::Missing, "no such file").about(id))?;
        let full = names::inside(&self.root, &known.path)?;
        let goal = match to {
            None => None,
            Some(to) if to == known.path => return Ok(String::new()),
            Some(to) => {
                self.may_change(to, true)?;
                if files::ending(to) != files::ending(id) {
                    return Err(fail(Code::Name, "it must keep its ending").about(to));
                }
                let goal = names::inside(&self.root, to)?;
                if files::is_there(&goal) {
                    return Err(fail(Code::Taken, "another file has this name").about(to));
                }
                Some((to, goal))
            }
        };
        let read = files::patiently(|| {
            let path = full.clone();
            wait::timed(&full, move |_| pictures::bytes(&path))
        });
        let (bytes, mark) = read.map_err(|e| CoreError::from(e).about(id))?;
        let bytes = bytes.ok_or_else(|| fail(Code::Big, MOST).about(id))?;
        let copy = pictures::name(&bytes);
        // The way back must be there before anything is changed.
        self.make_room(mark.1)?;
        pictures::put_copy(&pictures::dir(&self.dir), &copy, &bytes)?;
        self.within(|c| {
            c.has_copy(&copy, mark.1)?;
            // What somebody else did just before this is a change of theirs.
            if known.copy != copy {
                let seen = Seen {
                    mark,
                    copy: copy.clone(),
                    kept: true,
                };
                c.changed(Some(known.side()), Some((known.path.clone(), seen)))?;
            }
            Ok(())
        })?;
        let side = |path: &str| Side {
            path: path.into(),
            size: mark.1,
            copy: copy.clone(),
        };
        let sides = [
            &Some(side(&known.path)),
            &goal.as_ref().map(|(to, _)| side(to)),
        ];
        let to = goal.as_ref().map(|(_, goal)| (goal.clone(), bytes.clone()));
        let done = pictures::replace(self, None, sides, Some((full, bytes)), to);
        match done.map_err(|e| e.about(id))? {
            Ok(change) => Ok(change.to_string()),
            Err(_) => Err(fail(Code::Busy, "somebody is changing the file").about(id)),
        }
    }

    /// An empty folder, and those it lies in. It is there already: nothing is done.
    pub fn new_folder(&self, path: &str) -> R<()> {
        self.here()?;
        names::check(path)?;
        if path.starts_with('.') {
            return Err(fail(Code::Name, "this name is Minna's own").about(path));
        }
        let full = names::inside(&self.root, path)?;
        if full.is_file() {
            return Err(fail(Code::Taken, "a file has this name").about(path));
        }
        let at = full.clone();
        let made = wait::timed(&full, move |_| fs::create_dir_all(&at));
        made.map_err(|e| CoreError::from(e).about(path))
    }

    /// `base`: the mark of what it was made from, "" for a new file.
    pub fn write_file(&mut self, id: &str, base: &str, bytes: &[u8]) -> R<Wrote> {
        self.here()?;
        self.may_change(id, false)?;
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
