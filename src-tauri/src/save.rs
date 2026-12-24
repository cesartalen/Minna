//! Saving one text, see "Saving" in arch-core, and putting right what a stop in the middle of it has left.

use crate::{
    encoding,
    files::{self, Mark, is_there},
    names::{self, key},
    notes::{Author, Outcome, Put, State, UNSURE, read},
    repair,
    store::Core,
    types::{Code, R},
    wait::{self, Work},
};
use rusqlite::params;
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::mpsc::{Receiver, TryRecvError},
    time::Duration,
};

/// Which note a text belongs to when no file has its path.
#[derive(Clone, Copy)]
enum Whose {
    /// A new one, even if a note with this name was here before and is gone.
    New,
    Note(i64),
    /// After a crash only the path is known.
    AsPath,
}

/// One text on its way to the disk: a row in `unsaved` if somebody has typed it, and otherwise in `doing`.
struct Pending {
    row: i64,
    path: String,
    base: Option<Vec<u8>>,
    content: Vec<u8>,
    whose: Whose,
    author: Author,
    part_of: Option<i64>,
    undoes: Option<i64>,
}

impl Pending {
    /// An undo, or the references of a rename.
    fn ours(&self) -> bool {
        self.part_of.is_some() || self.undoes.is_some()
    }
}

/// A row in `doing`, see there.
pub(crate) struct Doing {
    row: i64,
    pub note: Option<i64>,
    path: String,
    content: Option<Vec<u8>>,
    part_of: Option<i64>,
    undoes: Option<i64>,
}

/// A save that had begun to change files when nobody could wait for it any longer. The caller has been told `busy`.
pub struct Late {
    save: Pending,
    told: Receiver<io::Result<Written>>,
}

/// False: somebody else has written there. And the time and size of the new file.
type Written = (bool, Mark);

/// What a stop in the middle of a save has left in `.minna/tmp`.
struct Left {
    new: PathBuf,
    old: PathBuf,
    /// Holds `size` and `path`.
    about: PathBuf,
    path: String,
    /// Of the new text. If the file is shorter, it was not written to its end.
    size: usize,
    /// By this database, which knows what to do.
    mine: bool,
    /// By this one, or one that was here before it.
    ours: bool,
    over: bool,
}

/// Longer than a save can take. Only asked about what another computer has left.
const SAVING: Duration = Duration::from_secs(10);

/// Is this row still needed?
const WAITS: &str = "SELECT 1 FROM unsaved WHERE id=?1 UNION ALL SELECT 1 FROM doing WHERE id=?1";

impl Core {
    /// Tests stop here, or let another program act.
    #[cfg(test)]
    pub(crate) fn step(&mut self, step: u8, path: &str) -> R<()> {
        self.test.step(step, &self.root, path)
    }
    #[cfg(not(test))]
    pub(crate) fn step(&mut self, _: u8, _: &str) -> R<()> {
        Ok(())
    }

    pub(crate) fn save(&mut self, path: String, base: Option<Vec<u8>>, put: Put) -> R<Outcome> {
        let row = match put.part_of.or(put.undoes) {
            Some(_) => self.begin(&path, Some(&put.to.content), &put)?,
            None => self.hold(&path, base.as_deref(), &put.to.content, false)?,
        };
        self.step(1, &path)?;
        let result = self.finish(Pending {
            row,
            path,
            base,
            content: put.to.content.clone(),
            whose: put.note.map_or(Whose::New, Whose::Note),
            author: put.author,
            part_of: put.part_of,
            undoes: put.undoes,
        });
        // With an old file set aside, the row is what recovers it.
        if result.as_ref().is_err_and(|e| e.code != Code::Inside)
            && !self.late.iter().any(|l| l.save.row == row)
            && !is_there(&self.tmp(row, "old"))
        {
            self.end(row)?;
        }
        result
    }

    /// Before the app itself changes a file, not because of what somebody has typed. Gives the row in `doing`.
    pub(crate) fn begin(&self, path: &str, content: Option<&[u8]>, put: &Put) -> R<i64> {
        // The temporary files are named by the row, so none may be one in `unsaved` too.
        self.db
            .prepare_cached(
                "INSERT INTO doing(id,note,path,content,part_of,undoes)
                 SELECT iif(EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='doing'),NULL,1<<40),?,?,?,?,?",
            )?
            .execute(params![put.note, path, content, put.part_of, put.undoes])?;
        Ok(self.db.last_insert_rowid())
    }

    /// A text that need not be kept any more: it is a note now, or nobody wants it.
    pub(crate) fn drop_kept(&self, row: i64) -> R<()> {
        self.db
            .prepare_cached("DELETE FROM unsaved WHERE id=?")?
            .execute([row])?;
        Ok(())
    }

    /// It is recorded, or came to nothing.
    pub(crate) fn end(&self, row: i64) -> R<()> {
        self.db
            .prepare_cached("DELETE FROM doing WHERE id=?")?
            .execute([row])?;
        Ok(())
    }

    /// Is the app in the middle of giving this file this text, or of removing it?
    pub(crate) fn doing(&self, path: &str, content: Option<&[u8]>) -> R<Option<Doing>> {
        let all = self.all_doing()?.into_iter();
        let mut same = all.filter(|d| d.path == path && d.content.as_deref() == content);
        Ok(same.next())
    }

    fn all_doing(&self) -> R<Vec<Doing>> {
        let mut query = self
            .db
            .prepare_cached("SELECT id,note,path,content,part_of,undoes FROM doing ORDER BY id")?;
        let all = query.query_map([], |r| {
            Ok(Doing {
                row: r.get(0)?,
                note: r.get(1)?,
                path: r.get(2)?,
                content: r.get(3)?,
                part_of: r.get(4)?,
                undoes: r.get(5)?,
            })
        })?;
        Ok(all.collect::<Result<_, _>>()?)
    }

    /// The disk says that it was done, but it was never recorded. Inside `within`.
    pub(crate) fn record_doing(&mut self, doing: Doing, mark: Mark) -> R<()> {
        self.end(doing.row)?;
        let to = State {
            path: doing.path,
            gone: doing.content.is_none(),
            content: match (doing.content, doing.note) {
                (Some(content), _) => content,
                (None, Some(note)) => self.state(note)?.0.content,
                (None, None) => vec![],
            },
        };
        let author = match doing.undoes {
            Some(_) => Author::Undo,
            None => Author::User,
        };
        let put = Put {
            part_of: doing.part_of,
            undoes: doing.undoes,
            ..Put::new(doing.note, 0, &to, author)
        };
        self.record(put, mark)?;
        Ok(())
    }

    /// Keeps a text in the database until it is safe on the disk. The page has it too, so the next one for this note replaces it;
    /// but texts from before the page was started stay until the person has said what to do.
    pub(crate) fn hold(
        &mut self,
        path: &str,
        base: Option<&[u8]>,
        content: &[u8],
        stuck: bool,
    ) -> R<i64> {
        let at = self.now();
        // A new note has sent nothing before, even if one with its name has.
        let mine = base.and_then(|_| self.told.get(&key(path)).copied());
        let changed = match mine {
            Some(row) => self
                .db
                .prepare_cached(
                    "UPDATE unsaved SET path=?,base=?,content=?,at=?,stuck=? WHERE id=?",
                )?
                .execute(params![path, base, content, at, stuck, row])?,
            None => 0,
        };
        if let (Some(row), 1) = (mine, changed) {
            return Ok(row);
        }
        let row = self.keep(path, base, content, stuck)?;
        if base.is_some() {
            self.told.insert(key(path), row);
        }
        Ok(row)
    }

    fn keep(&self, path: &str, base: Option<&[u8]>, content: &[u8], stuck: bool) -> R<i64> {
        self.db
            .prepare_cached("INSERT INTO unsaved(path,base,content,at,stuck) VALUES(?,?,?,?,?)")?
            .execute(params![path, base, content, self.now(), stuck])?;
        Ok(self.db.last_insert_rowid())
    }

    /// `row`: in `unsaved`, or 0, which none of them has. What a stop leaves there is then removed at the next start.
    pub(crate) fn tmp(&self, row: i64, kind: &str) -> PathBuf {
        let token = self.tokens.last().map_or("", |t| t);
        self.tmp_of(token, row, kind)
    }

    fn tmp_of(&self, token: &str, row: i64, kind: &str) -> PathBuf {
        let tmp = self.root.join(".minna").join("tmp");
        tmp.join(format!("{token}-{row}.{kind}.tmp"))
    }

    fn finish(&mut self, p: Pending) -> R<Outcome> {
        let to = names::inside(&self.root, &p.path)?;
        let [new, old, about] = ["new", "old", "path"].map(|kind| self.tmp(p.row, kind));
        let (path, base, content) = (p.path.clone(), p.base.clone(), p.content.clone());
        #[cfg(test)]
        let (test, root) = (self.test.clone(), self.root.clone());
        let step = move |_step: u8, _path: &str| {
            #[cfg(test)]
            test.step(_step, &root, _path)
                .map_err(|_| io::Error::other("stopped"))?;
            io::Result::Ok(())
        };
        let written = wait::work(&to.clone(), move |go| {
            // Enough to put things right without the database.
            fs::write(about, format!("{}\n{path}", content.len()))?;
            #[cfg(test)]
            fs::write(&new, &content[..content.len() / 2])?;
            step(2, &path)?;
            let mark = files::write_flushed(&new, &content)?;
            step(3, &path)?;
            let swapped = match &base {
                Some(base) => {
                    files::patiently(|| files::swap(&to, &new, &old, base, go, || step(4, &path)))?
                }
                None => {
                    go.on()?;
                    match files::patiently(|| files::move_new(&new, &to)) {
                        Err(_) if is_there(&to) => false,
                        moved => moved.map(|_| true)?,
                    }
                }
            };
            Ok((swapped, mark))
        });
        match written {
            Work::Done(written) => self.finished(&p, written?),
            Work::Late(told) => {
                // What the page sends from now on is another text, and gets a row of its own.
                self.told.retain(|_, row| *row != p.row);
                self.late.push(Late { save: p, told });
                Err(wait::late().into())
            }
        }
    }

    fn finished(&mut self, p: &Pending, (swapped, mark): Written) -> R<Outcome> {
        if !swapped {
            let outcome = self.stuck(p);
            // The old one held `base`, which is in the history, and the new one is in `unsaved`.
            self.clear(p);
            return outcome;
        }
        self.step(5, &p.path)?;
        let version = self.commit(p, mark)?;
        self.step(6, &p.path)?;
        self.clear(p);
        Ok(Outcome::Done(version))
    }

    /// Records the late saves that have come to their end since. True: there were some.
    pub fn finish_late(&mut self) -> R<bool> {
        let mut any = false;
        for late in std::mem::take(&mut self.late) {
            let written = match late.told.try_recv() {
                Err(TryRecvError::Empty) => {
                    self.late.push(late);
                    continue;
                }
                Ok(Ok(written)) => written,
                // The old file is back, or `put_back` sees to it. The text is in `unsaved`.
                _ => continue,
            };
            any = true;
            let row = self.files.get(&key(&late.save.path));
            let before = row.map(|r| (r.id, r.head));
            if let (Outcome::Done(head), Some((note, base))) =
                (self.finished(&late.save, written)?, before)
            {
                self.followed.insert(note, (base, head));
            }
        }
        Ok(any)
    }

    /// Removes what a save has left in `.minna/tmp`.
    fn clear(&self, p: &Pending) {
        // The path last: without it nobody knows what the others are.
        let all = ["new", "old", "path"].map(|kind| self.tmp(p.row, kind));
        remove(&names::full(&self.root, &p.path), all);
    }

    /// The text is on the disk. Records it.
    fn commit(&mut self, p: &Pending, mark: Mark) -> R<i64> {
        self.within(|c| {
            let mut note = c.files.get(&key(&p.path)).map(|r| r.id);
            if note.is_none() {
                note = match p.whose {
                    Whose::New => None,
                    Whose::Note(note) => Some(note),
                    Whose::AsPath => c.gone(&p.path)?,
                };
            }
            let to = State::there(&p.path, p.content.clone());
            let put = Put {
                note,
                base: 0,
                to: &to,
                author: p.author,
                part_of: p.part_of,
                undoes: p.undoes,
            };
            let version = c.record(put, mark)?;
            match p.ours() {
                true => c.end(p.row)?,
                false => c.saved(&p.path, p.row, &p.content)?,
            }
            Ok(version)
        })
    }

    /// The text is safe: it and what the page sent before it for this note need not be kept.
    /// `row` 0: whatever the page sent. Otherwise what it has sent since stays.
    pub(crate) fn saved(&mut self, path: &str, row: i64, content: &[u8]) -> R<()> {
        let path_key = key(path);
        let mine = match self.told.get(&path_key) {
            Some(told) if row == 0 || row == *told => self.told.remove(&path_key).unwrap_or(row),
            _ => row,
        };
        self.db
            .prepare_cached("DELETE FROM unsaved WHERE id IN (?1,?2) OR (content=?3 AND (path=?4 OR base IS NULL))")?
            .execute(params![row, mine, content, path])?;
        Ok(())
    }

    /// Somebody else has written there. Theirs stays, and what the person has typed is kept to be offered.
    fn stuck(&mut self, p: &Pending) -> R<Outcome> {
        match p.ours() {
            true => self.end(p.row)?,
            false => self
                .db
                .prepare_cached("UPDATE unsaved SET stuck=1 WHERE id=?")?
                .execute([p.row])
                .map(|_| ())?,
        }
        self.look_at(&p.path)?;
        Ok(Outcome::Conflict)
    }

    /// After a stop in the middle of a save. Before the first look at the folder.
    pub fn recover(&mut self) -> R<()> {
        self.here()?;
        self.put_back()?;
        for doing in self.all_doing()? {
            match self.recover_doing(doing) {
                // A look sees to it, or the next start.
                Err(e) if e.code != Code::Inside => {}
                other => other?,
            }
        }
        for left in self.left()? {
            match self.bring_left(left) {
                Err(e) if e.code != Code::Inside => {}
                other => other?,
            }
        }
        // The newest first: if there are several for one note, that is the one the person wrote last.
        let mut all = vec![];
        {
            let mut query = self.db.prepare(
                "SELECT id,path,base,content FROM unsaved WHERE stuck=0 ORDER BY id DESC",
            )?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                all.push(Pending {
                    row: row.get(0)?,
                    path: row.get(1)?,
                    base: row.get(2)?,
                    content: row.get(3)?,
                    whose: Whose::AsPath,
                    author: Author::User,
                    part_of: None,
                    undoes: None,
                });
            }
        }
        for p in all {
            match self.recover_one(p) {
                // The text stays in `unsaved`, is offered to the person, and is tried again next time.
                Err(e) if e.code != Code::Inside => {}
                other => other?,
            }
        }
        self.tidy()
    }

    /// Nobody waits for an undo any more. What was done to the disk is recorded as what it is, and the rest is left undone.
    fn recover_doing(&mut self, doing: Doing) -> R<()> {
        let Some(disk) = self.disk_after(doing.row, &doing.path)? else {
            return Ok(());
        };
        let known = match self.files.get(&key(&doing.path)).map(|r| r.id) {
            Some(note) => Some(self.state(note)?.0.content),
            None => None,
        };
        if disk == doing.content && disk != known {
            self.within(|c| c.record_doing(doing, UNSURE))
        } else {
            self.end(doing.row)
        }
    }

    /// What is there after a save that was cut off. None: somebody still holds the old file, see `put_back`.
    fn disk_after(&mut self, row: i64, path: &str) -> R<Option<Option<Vec<u8>>>> {
        let to = names::inside(&self.root, path)?;
        let old = self.tmp(row, "old");
        let bytes = |path| R::Ok(read(path)?.map(|d| d.bytes));
        let disk = bytes(&to)?;
        if let Some(replaced) = bytes(&old)? {
            if disk.is_none() {
                return Ok(None);
            }
            self.take_text(path, replaced)?;
            wait::timed(&to, move |_| files::patiently(|| fs::remove_file(&old)))?;
        }
        Ok(Some(disk))
    }

    fn recover_one(&mut self, p: Pending) -> R<()> {
        let Some(disk) = self.disk_after(p.row, &p.path)? else {
            return Ok(());
        };
        if disk.as_ref() == Some(&p.content) {
            self.commit(&p, UNSURE)?;
        } else if disk == p.base {
            if let Some(base) = &p.base {
                // A new database has not seen it yet.
                self.take_text(&p.path, base.clone())?;
            }
            self.finish(p)?;
        } else {
            self.stuck(&p)?;
        }
        Ok(())
    }

    /// The saves that somebody was stopped in the middle of, except our own that were completed.
    fn left(&self) -> R<Vec<Left>> {
        let mut all = vec![];
        let mut waits = self.db.prepare_cached(WAITS)?;
        let tmp = fs::read_dir(self.root.join(".minna").join("tmp"));
        for entry in tmp.into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let name = name
                .strip_suffix(".path.tmp")
                .and_then(|n| n.rsplit_once('-'));
            let Some((token, Ok(row))) = name.map(|(token, row)| (token, row.parse())) else {
                continue;
            };
            let about =
                files::read(&entry.path()).map_or(String::new(), |d| encoding::text(&d.bytes));
            let Some((Ok(size), path)) = about.split_once('\n').map(|(s, p)| (s.parse(), p)) else {
                continue;
            };
            let mine = self.tokens.last().is_some_and(|t| t == token);
            if names::inside(&self.root, path).is_err() || (mine && !waits.exists([row])?) {
                continue;
            }
            let at = entry.metadata().and_then(|m| m.modified());
            let ours = self.tokens.iter().any(|t| t == token);
            all.push(Left {
                new: self.tmp_of(token, row, "new"),
                old: self.tmp_of(token, row, "old"),
                about: entry.path(),
                path: path.into(),
                size,
                mine,
                ours,
                // Another Minna on another computer may be in the middle of it.
                over: ours || at.is_ok_and(|at| at.elapsed().is_ok_and(|age| age > SAVING)),
            });
        }
        Ok(all)
    }

    /// Gives notes their files back that lost them between the two moves of a swap. False: not yet, somebody holds one.
    pub fn put_back(&self) -> R<bool> {
        let mut all = true;
        for left in self.left()? {
            let Ok(to) = names::inside(&self.root, &left.path) else {
                continue;
            };
            let back = wait::timed(&to.clone(), move |go| {
                if is_there(&to) || !is_there(&left.old) {
                    return Ok(true);
                }
                go.on()?;
                to.parent().map_or(Ok(()), fs::create_dir_all)?;
                Ok(left.over && files::move_new(&left.old, &to).is_ok())
            });
            // One that does not answer is not waited for, and `lost` leaves it alone.
            all &= back.unwrap_or_else(|e| e.kind() == io::ErrorKind::TimedOut);
        }
        Ok(all)
    }

    /// What a save had reached when the database that knew of it was lost: what it replaced, and what the person had typed.
    fn bring_left(&mut self, left: Left) -> R<()> {
        if left.mine || !(left.ours || !self.indexed) {
            return Ok(());
        }
        let disk = read(&names::inside(&self.root, &left.path)?)?.map(|d| d.bytes);
        if let Some(old) = read(&left.old)? {
            if disk.is_none() {
                return Ok(());
            }
            self.take_text(&left.path, old.bytes)?;
        }
        if let Some(new) = read(&left.new)?
            && new.bytes.len() == left.size
            && disk.as_ref() != Some(&new.bytes)
        {
            repair::offer(&self.db, &left.path, disk.is_none(), &new.bytes, self.now())?;
        }
        if left.ours {
            let all = [left.new, left.old, left.about];
            remove(&names::full(&self.root, &left.path), all);
        }
        Ok(())
    }

    /// Records a text that was there before the one that is there now.
    fn take_text(&mut self, path: &str, content: Vec<u8>) -> R<()> {
        let note = self.files.get(&key(path)).map(|r| r.id);
        let note = match note {
            Some(note) if self.state(note)?.0.content == content => return Ok(()),
            Some(note) => Some(note),
            None => self.gone(path)?,
        };
        let to = State::there(path, content);
        let put = Put::new(note, 0, &to, self.author());
        self.within(|c| c.record(put, UNSURE))?;
        Ok(())
    }

    /// Removes the temporary files of this database that no kept text needs. Everything in them is in the history by now.
    fn tidy(&self) -> R<()> {
        let mut query = self.db.prepare(WAITS)?;
        let mine = self.tokens.last().map_or("", |t| t);
        for entry in fs::read_dir(self.root.join(".minna").join("tmp"))?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let rest = name.strip_prefix(mine).and_then(|n| n.strip_prefix('-'));
            let row = rest.and_then(|n| n.split('.').next()?.parse::<i64>().ok());
            if let Some(row) = row
                && !query.exists([row])?
            {
                let _ = fs::remove_file(entry.path());
            }
        }
        Ok(())
    }

    /// The texts that wait for the person, also as files beside the database. They are nowhere else, and it may be damaged.
    pub fn write_down_kept(&mut self) -> R<()> {
        let mut query = self
            .db
            .prepare_cached("SELECT id,at,length(content) FROM unsaved ORDER BY id")?;
        let rows = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        let now: Vec<(i64, i64, i64)> = rows.collect::<Result<_, _>>()?;
        if self.written_down.as_ref() == Some(&now) {
            return Ok(());
        }
        repair::write_down(&self.dir, &self.db)?;
        self.written_down = Some(now);
        Ok(())
    }
}

/// Removes temporary files that belong to the note at `to`. If it takes too long, nobody saves that note meanwhile.
fn remove(to: &Path, all: [PathBuf; 3]) {
    let _ = wait::timed(to, move |_| {
        for file in all {
            let _ = fs::remove_file(file);
        }
        Ok(())
    });
}
