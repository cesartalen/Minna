//! Pictures in the folder, and other files that a plugin shows (see `others.rs`), which are called pictures here too: what others do to them, the copies that make it possible to undo it, and undoing it.
//!
//! The copies lie beside the database, in `pictures/`, named by what is in them. Every picture that is there has one, if there
//! is room, and so has what it replaced. A look goes over the pictures when it is done with the notes, in the same three steps.
//! A change to a picture is a row in `picture_change`, with a number from the same row of numbers as the versions of the notes.

use crate::{
    changes,
    files::{self, Entry, Listing, Mark, PICTURE_LIMIT, is_there},
    names::{self, key},
    notes::{QUIET, discard},
    store::{self, Core},
    types::{Back, Between, Code, Did, Kept, R, Undone, UndoneOne, fail},
    wait,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};

/// All copies together. `Night.svelte` says it too.
const ROOM: u64 = 500 << 20;
/// What a picture was before a change this young is never dropped to make room.
const YOUNG: i64 = 7 * 24 * 60 * 60 * 1000;
/// Read in one go: so many, or so much.
const BATCH: usize = 500;
const BATCH_SIZE: u64 = 64 << 20;

/// Made at every opening, as `DOING` is.
pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS picture(  -- those that are there
  key TEXT PRIMARY KEY, path TEXT NOT NULL,
  mtime INTEGER NOT NULL,            -- as in `note`
  size INTEGER NOT NULL,
  copy TEXT NOT NULL) WITHOUT ROWID; -- the name its copy has, or would have. '': it has not been read
CREATE TABLE IF NOT EXISTS picture_copy(name TEXT PRIMARY KEY, size INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS picture_change(
  id INTEGER PRIMARY KEY,            -- no version has it, and later ones are higher
  run INTEGER NOT NULL, at INTEGER NOT NULL,
  author TEXT NOT NULL,              -- outside, undo, app: a plugin that shows the file
  undoes INTEGER,
  done INTEGER NOT NULL,             -- 0: an undo or a save that is under way
  old_key TEXT, old_path TEXT, old_size INTEGER, old_copy TEXT, -- null: it was not there
  new_key TEXT, new_path TEXT, new_size INTEGER, new_copy TEXT);
CREATE INDEX IF NOT EXISTS picture_old ON picture_change(old_key);
CREATE INDEX IF NOT EXISTS picture_new ON picture_change(new_key);
CREATE INDEX IF NOT EXISTS picture_undoes ON picture_change(undoes) WHERE undoes IS NOT NULL;
CREATE INDEX IF NOT EXISTS picture_at ON picture_change(at);
CREATE INDEX IF NOT EXISTS picture_begun ON picture_change(id) WHERE done=0;
CREATE TABLE IF NOT EXISTS picture_step( -- what a picture was in the middle of a change, before the run went on with it
  id INTEGER PRIMARY KEY, change INTEGER NOT NULL, at INTEGER NOT NULL,
  key TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, copy TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS picture_step_of ON picture_step(change);
";

/// In memory, equal to the tables.
pub struct Pictures {
    pub(crate) known: HashMap<String, Known>,
    copies: HashMap<String, u64>,
    /// All have been met once: from now on, what is new is somebody's change.
    ready: bool,
    /// Look again soon.
    pub more: bool,
    /// Not now: the page is being drawn.
    pub hold: bool,
    /// Not found at the last look, and how many looks in a row.
    missing: HashMap<String, u32>,
    /// How many looks have waited for a picture that was being written, before all had been met.
    waited: u8,
    /// Could not be read. Left alone until something happens to them.
    refused: HashSet<String>,
    pub(crate) room: u64,
    /// Files that end so are met too: plugins that are on show them.
    pub(crate) endings: BTreeSet<String>,
    /// Those of them whose files have all been met. For the others, as with `ready`, what is new to us is not new.
    pub(crate) met: BTreeSet<String>,
}

impl Default for Pictures {
    fn default() -> Pictures {
        Pictures {
            known: HashMap::new(),
            copies: HashMap::new(),
            ready: false,
            more: false,
            hold: false,
            missing: HashMap::new(),
            waited: 0,
            refused: HashSet::new(),
            room: ROOM,
            endings: BTreeSet::new(),
            met: BTreeSet::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Known {
    pub(crate) path: String,
    mark: Mark,
    pub(crate) copy: String,
}

/// A picture before or after a change.
#[derive(Clone, Debug, PartialEq)]
pub struct Side {
    pub path: String,
    pub(crate) size: u64,
    pub(crate) copy: String,
}

struct Want {
    entry: Entry,
    full: PathBuf,
    had: Option<Known>,
    /// Make a copy.
    keep: bool,
    /// Otherwise its time and size are all that is known of it.
    read: bool,
}

pub(crate) struct Seen {
    pub(crate) mark: Mark,
    pub(crate) copy: String,
    /// A copy was made.
    pub(crate) kept: bool,
}

pub struct Plan {
    want: Vec<Want>,
    /// Keys of all that are there.
    seen: HashSet<String>,
    dir: PathBuf,
    /// There are pictures left for the next plan.
    rest: bool,
    got: OnceLock<Vec<io::Result<Seen>>>,
}

impl Plan {
    pub fn read(&self) {
        let all = self.want.iter().map(|w| read(&self.dir, w)).collect();
        let _ = self.got.set(all);
    }
}

fn read(dir: &Path, want: &Want) -> io::Result<Seen> {
    let Entry { mtime, size, .. } = want.entry;
    if !want.read {
        return Ok(Seen {
            mark: (mtime, size),
            copy: String::new(),
            kept: false,
        });
    }
    let (dir, path, keep) = (dir.to_path_buf(), want.full.clone(), want.keep);
    wait::timed(&want.full, move |_| {
        let (bytes, mark) = bytes(&path)?;
        let (bytes, copy) = match bytes {
            Some(bytes) => (bytes, true),
            // It grew.
            None => (vec![], false),
        };
        let copy = if copy { name(&bytes) } else { String::new() };
        // Without a copy the change is still told.
        let kept = keep && !copy.is_empty() && put_copy(&dir, &copy, &bytes).is_ok();
        Ok(Seen { mark, copy, kept })
    })
}

/// None: too big. Time and size come from the open file, as in `files::read`.
pub(crate) fn bytes(path: &Path) -> io::Result<(Option<Vec<u8>>, Mark)> {
    let file = match File::open(path) {
        Err(_) if files::is_gone(path) => return Err(io::ErrorKind::NotFound.into()),
        file => file?,
    };
    let meta = file.metadata()?;
    let mut bytes = vec![];
    file.take(PICTURE_LIMIT + 1).read_to_end(&mut bytes)?;
    let mark = (
        meta.modified().map_or(0, files::nanos),
        meta.len().max(bytes.len() as u64),
    );
    let fits = mark.1 <= PICTURE_LIMIT;
    Ok((fits.then_some(bytes), mark))
}

pub(crate) fn name(bytes: &[u8]) -> String {
    format!("{:016x}-{}", names::hash(bytes), bytes.len())
}

/// Never half a copy: it gets its name when it is whole. One that is there but damaged is replaced.
pub(crate) fn put_copy(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let there = dir.join(name);
    if fs::metadata(&there).is_ok_and(|m| m.len() == bytes.len() as u64)
        && fs::read(&there).is_ok_and(|b| b == bytes)
    {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    let new = dir.join(format!("new-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
    let done = files::write_flushed(&new, bytes).and_then(|_| fs::rename(&new, there));
    if done.is_err() {
        let _ = fs::remove_file(new);
    }
    done
}

pub fn dir(of: &Path) -> PathBuf {
    of.join("pictures")
}

/// None: it is not there, or not what it was.
fn copy(dir: &Path, copy: &str) -> Option<Vec<u8>> {
    let bytes = fs::read(dir.join(copy)).ok()?;
    (name(&bytes) == copy).then_some(bytes)
}

/// For a history that begins as a copy of another. The copies never change, so both can have the same files.
pub fn share(from: &Path, to: &Path) {
    let _ = fs::create_dir_all(dir(to));
    for entry in fs::read_dir(dir(from)).into_iter().flatten().flatten() {
        let _ = fs::hard_link(entry.path(), dir(to).join(entry.file_name()));
    }
}

// ---------------------------------------------------------------- looking

impl Core {
    /// Into memory, what the database says.
    pub(crate) fn reload_pictures(&mut self) -> R<()> {
        self.pictures.known.clear();
        self.pictures.copies.clear();
        let mut query = self
            .db
            .prepare_cached("SELECT key,path,mtime,size,copy FROM picture")?;
        let mut rows = query.query([])?;
        while let Some(r) = rows.next()? {
            let known = Known {
                path: r.get(1)?,
                mark: (r.get(2)?, r.get::<_, i64>(3)? as u64),
                copy: r.get(4)?,
            };
            self.pictures.known.insert(r.get(0)?, known);
        }
        let mut query = self
            .db
            .prepare_cached("SELECT name,size FROM picture_copy")?;
        let mut rows = query.query([])?;
        while let Some(r) = rows.next()? {
            let size = r.get::<_, i64>(1)? as u64;
            self.pictures.copies.insert(r.get(0)?, size);
        }
        self.pictures.ready = store::get(&self.db, "core", "pictures")?.is_some();
        let met = store::get(&self.db, "core", "endings")?.unwrap_or_default();
        self.pictures.met = met.split_whitespace().map(String::from).collect();
        Ok(())
    }

    /// Chooses what to read. After the notes, and when nothing holds.
    pub(crate) fn plan_pictures(
        &mut self,
        listing: &mut Listing,
        force: &HashSet<String>,
    ) -> R<Option<Plan>> {
        self.pictures.more = false;
        if self.pictures.hold {
            return Ok(None);
        }
        let mut seen = HashSet::new();
        let mut want = vec![];
        for entry in std::mem::take(&mut listing.pictures) {
            let key = key(&entry.path);
            if !seen.insert(key.clone()) {
                continue;
            }
            let full = names::full(&self.root, &entry.path);
            if wait::is_late(&full) {
                continue;
            }
            let can = !entry.cloud && entry.size <= PICTURE_LIMIT;
            let had = self.pictures.known.get(&key);
            let same =
                had.is_some_and(|k| k.path == entry.path && k.mark == (entry.mtime, entry.size));
            let copy = had.map_or("", |k| &k.copy);
            let kept = self.pictures.copies.contains_key(copy);
            // Without room for a copy one that nobody has changed is not read, since there may be very many.
            let must = can
                && match same {
                    true => !copy.is_empty() && force.contains(&key),
                    false => self.pictures.ready,
                };
            let keep = can && !(same && (kept || self.pictures.refused.contains(&key)));
            if same && !must && !keep {
                continue;
            }
            let one = Want {
                keep,
                read: must,
                had: had.cloned(),
                entry,
                full,
            };
            want.push((same, one));
        }
        want.sort_by_key(|w| std::cmp::Reverse(w.1.entry.mtime));
        let all = want
            .iter()
            .filter(|w| w.1.keep)
            .map(|w| w.1.entry.size)
            .sum::<u64>();
        let mut left = self.make_room(all.min(BATCH_SIZE))?;
        let (mut out, mut size, mut rest) = (vec![], 0, false);
        for (same, mut w) in want {
            w.keep &= w.entry.size <= left;
            w.read |= w.keep;
            if same && !w.read {
                continue;
            }
            if out.len() == BATCH || (w.read && size > 0 && size + w.entry.size > BATCH_SIZE) {
                rest = true;
                break;
            }
            if w.keep {
                left -= w.entry.size;
            }
            if w.read {
                size += w.entry.size;
            }
            out.push(w);
        }
        Ok(Some(Plan {
            want: out,
            seen,
            dir: dir(&self.dir),
            rest,
            got: OnceLock::new(),
        }))
    }

    /// Tries to have so much free, and gives how much is. What a plugin has saved over goes first: a drawing keeps all of itself at each
    /// stroke, and would push out all else. Only its last few steps can be undone, and they go last of those. Then what a picture was long
    /// ago, so also one that was removed, and never what is there now.
    pub(crate) fn make_room(&mut self, needed: u64) -> R<u64> {
        let used: u64 = self.pictures.copies.values().sum();
        let mut left = self.pictures.room.saturating_sub(used);
        if left >= needed {
            return Ok(left);
        }
        /// Is it the way back from more than a plugin's save, and when was it there last?
        type Last = (bool, i64);
        let mut last: HashMap<String, Last> = HashMap::new();
        {
            let mut query = self
                .db
                .prepare_cached("SELECT old_copy,new_copy,author<>'app' OR new_key IS NULL,at FROM picture_change UNION ALL SELECT copy,NULL,1,at FROM picture_step")?;
            let mut rows = query.query([])?;
            while let Some(r) = rows.next()? {
                for copy in [r.get::<_, Option<String>>(0)?, r.get(1)?]
                    .into_iter()
                    .flatten()
                {
                    let at = last.entry(copy).or_default();
                    *at = (r.get(2)?, r.get(3)?).max(*at);
                }
            }
        }
        let now: HashSet<&str> = self.pictures.known.values().map(|k| &*k.copy).collect();
        let old = self.now() - YOUNG;
        let mut free: Vec<(Last, String, u64)> = self
            .pictures
            .copies
            .iter()
            .filter(|(name, _)| !now.contains(&***name))
            .map(|(name, size)| {
                (
                    last.get(name).copied().unwrap_or_default(),
                    name.clone(),
                    *size,
                )
            })
            .filter(|((more, at), ..)| !more || *at < old)
            .collect();
        free.sort();
        for (_, name, size) in free {
            if left >= needed {
                break;
            }
            self.drop_copy(&name)?;
            left += size;
        }
        Ok(left)
    }

    fn drop_copy(&mut self, name: &str) -> R<()> {
        self.db
            .prepare_cached("DELETE FROM picture_copy WHERE name=?")?
            .execute([name])?;
        self.pictures.copies.remove(name);
        // What it was the way back for cannot be undone any more.
        self.delta.stale.changes = true;
        // One that stays is removed at the next start.
        let _ = fs::remove_file(dir(&self.dir).join(name));
        Ok(())
    }

    pub(crate) fn has_copy(&mut self, name: &str, size: u64) -> R<()> {
        self.db
            .prepare_cached("INSERT OR IGNORE INTO picture_copy VALUES(?,?)")?
            .execute(params![name, size as i64])?;
        if self.pictures.copies.insert(name.into(), size).is_none() && self.pictures.ready {
            self.delta.stale.changes = true;
        }
        Ok(())
    }

    /// Records what was read. Inside `within`.
    pub(crate) fn take_pictures(&mut self, plan: Plan, listing: &Listing, grace: bool) -> R<()> {
        let now = files::nanos(std::time::SystemTime::now());
        let (mut again, rest) = (false, plan.rest || plan.got.get().is_none());
        let mut fresh = vec![];
        let copies = dir(&self.dir);
        for (want, got) in plan
            .want
            .into_iter()
            .zip(plan.got.into_inner().unwrap_or_default())
        {
            let key = key(&want.entry.path);
            let had = self.pictures.known.get(&key).cloned();
            if had != want.had {
                // The app has done something to it meanwhile.
                again = true;
                continue;
            }
            let entry = (want.entry.mtime, want.entry.size);
            let seen = match got {
                Ok(seen) => seen,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    again = true;
                    continue;
                }
                Err(e) => {
                    if matches!(e.raw_os_error(), Some(32 | 33)) {
                        // Nobody tells when it is let go.
                        again = true;
                    } else if e.kind() != io::ErrorKind::TimedOut {
                        self.pictures.refused.insert(key.clone());
                    }
                    if had.is_some() || self.pictures.ready {
                        // What we know is the best answer until it can be read.
                        continue;
                    }
                    Seen {
                        mark: entry,
                        copy: String::new(),
                        kept: false,
                    }
                }
            };
            if !seen.copy.is_empty() {
                self.pictures.refused.remove(&key);
            }
            if seen.kept && !is_there(&copies.join(&seen.copy)) {
                // Removed to make room, after it was found there.
                again = true;
                continue;
            }
            if seen.kept {
                self.has_copy(&seen.copy, seen.mark.1)?;
            }
            if grace && (0..100_000_000).contains(&now.saturating_sub(seen.mark.0)) {
                again = true;
                continue;
            }
            let Some(had) = had else {
                fresh.push((want.entry.path, seen));
                continue;
            };
            let same = match had.copy.is_empty() {
                // It could not be read until now, or still cannot.
                true => had.mark == seen.mark,
                false => had.copy == seen.copy,
            };
            let (path, mark) = (want.entry.path, seen.mark);
            if same {
                self.know(&path, mark, seen.copy)?;
            } else {
                self.changed(Some(had.side()), Some((path, seen)))?;
            }
        }
        let mut lost = self.lost_pictures(listing, &plan.seen)?;
        for (path, seen) in fresh {
            // The same picture at a new place is a new name. If several were the same, the one that had this name.
            let same = |k: &Known| match k.copy.is_empty() {
                true => k.mark == seen.mark,
                false => k.copy == seen.copy,
            };
            let leaf = |p: &str| key(names::leaf(p));
            let named = lost
                .iter()
                .position(|k| same(k) && leaf(&k.path) == leaf(&path));
            let was = named.or_else(|| lost.iter().position(same));
            let was = was.map(|i| lost.remove(i).side());
            self.changed(was, Some((path, seen)))?;
        }
        // As in `record_lost`.
        let was = std::mem::take(&mut self.pictures.missing);
        let patience = if again { 20 } else { 1 };
        for one in lost {
            let key = key(&one.path);
            let times = was.get(&key).copied().unwrap_or(0);
            if rest || (grace && times < patience) {
                self.pictures.missing.insert(key, times + u32::from(!rest));
                again = true;
                continue;
            }
            self.changed(Some(one.side()), None)?;
        }
        let unmet = !self.pictures.endings.is_subset(&self.pictures.met);
        if (unmet || !self.pictures.ready) && again {
            self.pictures.waited += 1;
        }
        let met = !rest && (!again || self.pictures.waited >= 20);
        if met && self.indexed && !self.pictures.ready {
            store::set(&self.db, "core", "pictures", Some("1"))?;
            self.pictures.ready = true;
            self.delta.stale.changes = true;
        }
        if met && self.indexed && unmet {
            self.pictures.waited = 0;
            self.pictures.met.extend(self.pictures.endings.clone());
            self.keep_met()?;
        }
        self.pictures.more = again || rest;
        Ok(())
    }

    /// Is it of a kind whose files are being met for the first time?
    fn is_unmet(&self, path: &str) -> bool {
        !files::is_picture(path) && !self.pictures.met.contains(&files::ending(path))
    }
    pub(crate) fn keep_met(&self) -> R<()> {
        let met: Vec<&str> = self.pictures.met.iter().map(|e| &**e).collect();
        store::set(&self.db, "core", "endings", Some(&met.join(" ")))
    }

    /// As `lost` for the notes.
    fn lost_pictures(&self, listing: &Listing, seen: &HashSet<String>) -> R<Vec<Known>> {
        let gone = |k: &&Known| {
            let full = names::full(&self.root, &k.path);
            !wait::is_late(&full) && files::is_gone(&full)
        };
        let known = self.pictures.known.iter();
        let known = known.filter(|(k, _)| !seen.contains(*k) && !listing.is_unknown(k));
        let mut lost: Vec<Known> = known.map(|x| x.1).filter(gone).cloned().collect();
        if !lost.is_empty() {
            self.here()?;
        }
        lost.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(lost)
    }

    /// A picture is like this now.
    fn know(&mut self, path: &str, mark: Mark, copy: String) -> R<()> {
        // As in `stored`: a very fresh time is not trusted. One that is not read has only its time to be known by.
        let now = files::nanos(std::time::SystemTime::now());
        let fresh = !copy.is_empty() && now.saturating_sub(mark.0).abs() < 50_000_000;
        let mark = (if fresh { -1 } else { mark.0 }, mark.1);
        self.db
            .prepare_cached(
                "INSERT OR REPLACE INTO picture(key,path,mtime,size,copy) VALUES(?,?,?,?,?)",
            )?
            .execute(params![key(path), path, mark.0, mark.1 as i64, copy])?;
        let known = Known {
            path: path.into(),
            mark,
            copy,
        };
        self.pictures.known.insert(key(path), known);
        Ok(())
    }

    fn know_gone(&mut self, path: &str) -> R<()> {
        self.db
            .prepare_cached("DELETE FROM picture WHERE key=?")?
            .execute([key(path)])?;
        self.pictures.known.remove(&key(path));
        Ok(())
    }

    /// A picture came, went, or is another. Whose change that is, and what is there now.
    pub(crate) fn changed(&mut self, old: Option<Side>, new: Option<(String, Seen)>) -> R<()> {
        let side = new.as_ref().map(|(path, seen)| Side {
            path: path.clone(),
            size: seen.mark.1,
            copy: seen.copy.clone(),
        });
        let mine = begun(&self.db)?.into_iter().find(|c| c.gives(&old, &side));
        let first = old.is_none() && side.as_ref().is_some_and(|s| self.is_unmet(&s.path));
        match mine {
            Some(mine) => self.finish_undo(mine.id)?,
            None if self.pictures.ready && self.indexed && !first => {
                self.record_outside(&old, &side)?
            }
            None => {}
        }
        if let Some(old) = &old {
            self.know_gone(&old.path)?;
            self.delta.files.insert(old.path.clone());
        }
        if let Some((path, seen)) = new {
            self.know(&path, seen.mark, seen.copy)?;
            self.delta.files.insert(path);
        }
        Ok(())
    }

    fn record_outside(&mut self, old: &Option<Side>, new: &Option<Side>) -> R<()> {
        self.delta.stale.changes = true;
        let at = self.now();
        let run = self.run_now(i64::MAX, at, "")?;
        // What one run does to one picture is one change.
        let same = old.as_ref().or(new.as_ref()).map(|s| key(&s.path));
        let last: Option<(i64, i64, String, bool)> = self
            .db
            .prepare_cached(
                "SELECT id,run,author,ifnull(new_key,old_key)=?1 FROM picture_change WHERE new_key=?1 OR old_key=?1 ORDER BY id DESC LIMIT 1",
            )?
            .query_row([same], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .optional()?;
        // One that came with that change and goes after a while: both are told, or nobody would know of it.
        let came_and_went = |id: i64| -> R<bool> {
            let mut query = self.db.prepare_cached(
                "SELECT old_key IS NULL AND ?2-min(at,ifnull((SELECT min(at) FROM picture_step WHERE change=id),at))>=?3
                 FROM picture_change WHERE id=?1",
            )?;
            Ok(new.is_none() && query.query_row([id, at, changes::CLOSE], |r| r.get(0))?)
        };
        if let Some((id, its, author, true)) = last
            && author == "outside"
            && run == Some(its)
            && !came_and_went(id)?
        {
            self.db
                .prepare_cached(
                    "INSERT INTO picture_step(change,at,key,path,size,copy)
                     SELECT id,at,ifnull(new_key,old_key),ifnull(new_path,old_path),ifnull(new_size,0),ifnull(new_copy,'')
                     FROM picture_change WHERE id=? AND ?-at>=?",
                )?
                .execute(params![id, at, changes::CLOSE])?;
            let [k, p, s, c] = columns(new);
            self.db
                .prepare_cached("UPDATE picture_change SET at=?,new_key=?,new_path=?,new_size=?,new_copy=? WHERE id=?")?
                .execute(params![at, k, p, s, c, id])?;
            return Ok(());
        }
        self.add_change(run, at, ("outside", true), None, old, new)?;
        Ok(())
    }

    /// `done`: false if it has only begun.
    fn add_change(
        &self,
        run: Option<i64>,
        at: i64,
        (author, done): (&str, bool),
        undoes: Option<i64>,
        old: &Option<Side>,
        new: &Option<Side>,
    ) -> R<i64> {
        let id = self.number()?;
        let ([a, b, c, d], [e, f, g, h]) = (columns(old), columns(new));
        self.db
            .prepare_cached("INSERT INTO picture_change VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?
            .execute(params![
                id,
                run.unwrap_or(id),
                at,
                author,
                undoes,
                done,
                a,
                b,
                c,
                d,
                e,
                f,
                g,
                h
            ])?;
        Ok(id)
    }

    /// The run that somebody's change now belongs to, if there is one. `before`: only versions before this one. `who`: the
    /// plugin that did it, "" for others outside. Each has runs of its own.
    pub(crate) fn run_now(&self, before: i64, at: i64, who: &str) -> R<Option<i64>> {
        let theirs = match who {
            "" => "run NOT IN (SELECT run FROM plugin_run WHERE ?2='')",
            _ => "run IN (SELECT run FROM plugin_run WHERE plugin=?2)",
        };
        let last = |sql: &str, with: i64| -> R<Option<(i64, i64)>> {
            let mut query = self.db.prepare_cached(sql)?;
            Ok(query
                .query_row(params![with, who], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?)
        };
        let note = last(
            &format!(
                "SELECT at,run FROM version WHERE author='outside' AND id<?1 AND {theirs} ORDER BY id DESC LIMIT 1"
            ),
            before,
        )?;
        let picture = last(
            &format!(
                "SELECT at,run FROM picture_change WHERE author='outside' AND id<?1 AND {theirs} ORDER BY at DESC LIMIT 1"
            ),
            before,
        )?;
        let going = [note, picture]
            .into_iter()
            .flatten()
            .filter(|l| at - l.0 < QUIET);
        Ok(going.max().map(|l| l.1))
    }

    pub(crate) fn is_run_of(&self, run: i64, who: &str) -> R<()> {
        if !who.is_empty() {
            self.db
                .prepare_cached("INSERT OR IGNORE INTO plugin_run(run,plugin) VALUES(?,?)")?
                .execute(params![run, who])?;
        }
        Ok(())
    }

    /// One that the person has put in a note. Not somebody else's, so it is no change.
    pub(crate) fn own_picture(&mut self, path: &str, bytes: &[u8]) -> R<()> {
        let meta = fs::metadata(names::inside(&self.root, path)?)?;
        let mark = (meta.modified().map_or(0, files::nanos), meta.len());
        let name = name(bytes);
        let size = bytes.len() as u64;
        let kept = self.make_room(size)? >= size && put_copy(&dir(&self.dir), &name, bytes).is_ok();
        self.within(|c| {
            if kept {
                c.has_copy(&name, size)?;
            }
            c.know(path, mark, name)
        })
    }
}

impl Known {
    pub(crate) fn side(&self) -> Side {
        Side {
            path: self.path.clone(),
            size: self.mark.1,
            copy: self.copy.clone(),
        }
    }
}

type Column = rusqlite::types::Value;
fn columns(side: &Option<Side>) -> [Column; 4] {
    let Some(s) = side else {
        return [const { Column::Null }; 4];
    };
    [
        key(&s.path).into(),
        s.path.clone().into(),
        (s.size as i64).into(),
        s.copy.clone().into(),
    ]
}

// ---------------------------------------------------------------- the list

pub struct Change {
    pub id: i64,
    pub run: i64,
    pub at: i64,
    pub old: Option<Side>,
    pub new: Option<Side>,
}

const CHANGE: &str =
    "SELECT id,run,at,old_path,old_size,old_copy,new_path,new_size,new_copy FROM picture_change";

impl Change {
    fn of(r: &Row) -> rusqlite::Result<Change> {
        let side = |at: usize| -> rusqlite::Result<Option<Side>> {
            let Some(path) = r.get(at)? else {
                return Ok(None);
            };
            Ok(Some(Side {
                path,
                size: r.get::<_, i64>(at + 1)? as u64,
                copy: r.get(at + 2)?,
            }))
        };
        Ok(Change {
            id: r.get(0)?,
            run: r.get(1)?,
            at: r.get(2)?,
            old: side(3)?,
            new: side(6)?,
        })
    }

    /// Where it is, or was last.
    pub fn path(&self) -> &str {
        let side = self.new.as_ref().or(self.old.as_ref());
        side.map_or("", |s| &s.path)
    }

    /// None: in the end nothing was done.
    pub fn kind(&self) -> Option<Did> {
        match (&self.old, &self.new) {
            (None, None) => None,
            (None, _) => Some(Did::New),
            (_, None) => Some(Did::Removed),
            (Some(a), Some(b)) if key(&a.path) != key(&b.path) => Some(Did::Moved),
            (Some(a), Some(b)) => {
                (a.copy != b.copy || a.size != b.size || a.copy.is_empty()).then_some(Did::Edited)
            }
        }
    }

    /// Can it be undone? What an undo brings back needs its copy, and what it takes away must be small enough to get one.
    pub fn kept(&self, db: &Connection) -> R<Kept> {
        let mut both = [&self.old, &self.new].into_iter().flatten();
        if both.clone().any(|s| s.size > PICTURE_LIMIT) {
            return Ok(Kept::Big);
        }
        if both.any(|s| s.copy.is_empty()) {
            return Ok(Kept::None);
        }
        let Some(old) = &self.old else {
            return Ok(Kept::Yes);
        };
        let mut query = db.prepare_cached("SELECT 1 FROM picture_copy WHERE name=?")?;
        Ok(match query.exists([&old.copy])? {
            true => Kept::Yes,
            false => Kept::None,
        })
    }

    /// Is this what a look sees when this undo has been done, all of it or its first half?
    fn gives(&self, old: &Option<Side>, new: &Option<Side>) -> bool {
        let same = |a: &Side, b: &Side| key(&a.path) == key(&b.path) && a.copy == b.copy;
        match (&self.new, new) {
            (Some(a), Some(b)) => same(a, b),
            (None, None) => matches!((&self.old, old), (Some(a), Some(b)) if same(a, b)),
            _ => false,
        }
    }
}

/// What others did, newest first.
pub fn list(db: &Connection, since: i64) -> R<Vec<Change>> {
    let mut query = db.prepare_cached(&format!(
        "{CHANGE} WHERE author='outside' AND at>=? ORDER BY at DESC, id DESC"
    ))?;
    let all = query.query_map([since], Change::of)?;
    let all: Vec<Change> = all.collect::<Result<_, _>>()?;
    Ok(all.into_iter().filter(|c| c.kind().is_some()).collect())
}

pub fn one(db: &Connection, id: i64) -> R<Option<Change>> {
    let mut query = db.prepare_cached(&format!("{CHANGE} WHERE id=? AND done=1"))?;
    Ok(query.query_row([id], Change::of).optional()?)
}

fn begun(db: &Connection) -> R<Vec<Change>> {
    let mut query = db.prepare_cached(&format!("{CHANGE} WHERE done=0"))?;
    let all = query.query_map([], Change::of)?;
    Ok(all.collect::<Result<_, _>>()?)
}

/// The pictures that have no copy: how many, and the first ones by name.
pub fn unkept(db: &Connection) -> R<(usize, Vec<String>)> {
    if store::get(db, "core", "pictures")?.is_none() {
        return Ok((0, vec![]));
    }
    let mut query = db.prepare_cached(
        "SELECT path FROM picture p WHERE NOT EXISTS(SELECT 1 FROM picture_copy WHERE name=p.copy) ORDER BY key",
    )?;
    let all = query.query_map([], |r| r.get(0))?;
    let mut all: Vec<String> = all.collect::<Result<_, _>>()?;
    let count = all.len();
    all.truncate(3);
    Ok((count, all))
}

/// How a picture was before a change and after it, as data: addresses. None: it was not there, or there is no copy.
pub fn sides(db: &Connection, at: &Path, change: &str) -> R<Vec<Option<String>>> {
    let id = change.parse().unwrap_or(0);
    let change = one(db, id)?.ok_or_else(|| fail(Code::Missing, "no such change"))?;
    let (change, ..) = partly(db, change)?;
    let show = |side: &Option<Side>| {
        let side = side.as_ref().filter(|s| !s.copy.is_empty())?;
        files::address(&side.path, &copy(&dir(at), &side.copy)?)
    };
    Ok(vec![show(&change.old), show(&change.new)])
}

// ---------------------------------------------------------------- undo

struct Step {
    id: i64,
    at: i64,
    was: Side,
    /// There is a copy, so that one can go back to it. Not when it was gone then.
    kept: bool,
}

/// What a picture was in the middle of a change, oldest first.
fn steps(db: &Connection, change: i64) -> R<Vec<Step>> {
    let mut query = db.prepare_cached(
        "SELECT id,at,path,size,copy,copy IN (SELECT name FROM picture_copy) FROM picture_step WHERE change=? ORDER BY id",
    )?;
    let all = query.query_map([change], |r| {
        let was = Side {
            path: r.get(2)?,
            size: r.get::<_, i64>(3)? as u64,
            copy: r.get(4)?,
        };
        Ok(Step {
            id: r.get(0)?,
            at: r.get(1)?,
            was,
            kept: r.get(5)?,
        })
    })?;
    Ok(all.collect::<Result<_, _>>()?)
}

pub fn began(db: &Connection, change: i64) -> R<Option<i64>> {
    let mut query = db.prepare_cached("SELECT min(at) FROM picture_step WHERE change=?")?;
    Ok(query.query_row([change], |r| r.get(0))?)
}

/// The change as it is when what has been undone of it is gone, the steps before that, and when that was.
pub fn partly(db: &Connection, mut change: Change) -> R<(Change, Vec<Between>, Option<Back>)> {
    let taken = changes::Taken::of(db, change.id)?.step();
    let mut all = steps(db, change.id)?;
    let mut back = None;
    if let Some((step, by)) = taken
        && let Some(i) = all.iter().position(|s| s.id == step)
    {
        let Step { at, was, .. } = all.swap_remove(i);
        all.truncate(i);
        change.new = Some(was);
        let by = by.to_string();
        back = Some(Back { at, by });
    }
    let between = |s: &Step| Between {
        id: match () {
            _ if !s.kept || change.new.as_ref() == Some(&s.was) => None,
            // As it was before: that is all of it.
            _ if change.old.as_ref() == Some(&s.was) => Some(change.id.to_string()),
            _ => Some(format!("{}@{}", change.id, s.id)),
        },
        at: s.at,
    };
    let steps = all.iter().map(between).collect();
    Ok((change, steps, back))
}

/// Takes back what came after a step.
pub fn undo_part(core: &mut Core, id: i64, what: &str, out: &mut Undone) -> R<()> {
    let missing = || fail(Code::Missing, "no such change");
    let step = what.strip_prefix('@').ok_or_else(missing)?;
    let mut all = steps(&core.db, id)?.into_iter();
    let to = all.find(|s| s.id.to_string() == step).ok_or_else(missing)?;
    let (now, ..) = partly(&core.db, one(&core.db, id)?.ok_or_else(missing)?)?;
    if changes::undone(&core.db, id)?.is_some() {
        out.refused
            .push(changes::refusal(id, now.path(), "touched", None, None));
        return Ok(());
    }
    let part = changes::part(core, id, what)?;
    let old = Some(to.was);
    let change = Change {
        id: part,
        old,
        ..now
    };
    take_back(core, change, out)
}

/// Undoes one change, if the picture is still as that left it.
pub fn undo(core: &mut Core, id: i64, out: &mut Undone) -> R<()> {
    let change = one(&core.db, id)?.ok_or_else(|| fail(Code::Missing, "no such change"))?;
    let (change, ..) = partly(&core.db, change)?;
    take_back(core, change, out)
}

fn take_back(core: &mut Core, change: Change, out: &mut Undone) -> R<()> {
    let id = change.id;
    let told = |by: i64, path: &str| UndoneOne {
        change: id.to_string(),
        by: by.to_string(),
        note: path.to_string(),
    };
    if let Some(by) = changes::undone(&core.db, id)? {
        out.done.push(told(by, change.path()));
        return Ok(());
    }
    if change.kind().is_none() {
        return Err(fail(Code::Missing, "no such change"));
    }
    let mut refuse = |why| {
        out.refused
            .push(changes::refusal(id, change.path(), why, None, None));
        Ok(())
    };
    if change.kept(&core.db)? != Kept::Yes {
        return refuse("lost");
    }
    let copies = dir(&core.dir);
    let back = match &change.old {
        Some(old) => match copy(&copies, &old.copy) {
            Some(bytes) => Some(bytes),
            None => {
                core.drop_copy(&old.copy)?;
                return refuse("lost");
            }
        },
        None => None,
    };
    let from = match &change.new {
        Some(new) => {
            let full = names::inside(&core.root, &new.path)?;
            let now = match files::patiently(|| timed_bytes(&full)) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                now => now?,
            };
            if now.is_none() && change.old.is_none() {
                return refuse("gone");
            }
            let Some(now) = now.filter(|b| name(b) == new.copy) else {
                return refuse("touched");
            };
            // Whatever room there is: this is what the way forward again needs, and soon the only one there is.
            if let Err(e) = put_copy(&copies, &new.copy, &now) {
                eprintln!("no copy of a picture: {e}");
                return refuse("copy");
            }
            core.has_copy(&new.copy, new.size)?;
            Some((full, now))
        }
        None => None,
    };
    let to = match (change.old.as_ref(), back) {
        (Some(old), Some(bytes)) => Some((names::inside(&core.root, &old.path)?, bytes)),
        _ => None,
    };
    let stays = match (&change.old, &change.new) {
        (Some(a), Some(b)) => key(&a.path) == key(&b.path),
        _ => false,
    };
    if !stays && to.as_ref().is_some_and(|t| is_there(&t.0)) {
        return refuse("taken");
    }

    // One of an earlier try that nobody could wait for came to nothing, since the picture is as it was.
    core.db
        .prepare_cached("DELETE FROM picture_change WHERE undoes=? AND done=0")?
        .execute([id])?;
    match replace(core, Some(id), [&change.new, &change.old], from, to)? {
        Ok(by) => {
            let path = change.old.as_ref().or(change.new.as_ref());
            out.done.push(told(by, path.map_or("", |s| &s.path)));
            Ok(())
        }
        Err(why) => refuse(why),
    }
}

/// Makes what is `now` into `next`. None: it is not there. `from` and `to` are the same two on the disk, and there are copies
/// of both. Gives the change, or why somebody else was first.
pub(crate) fn replace(
    core: &mut Core,
    undoes: Option<i64>,
    [now, next]: [&Option<Side>; 2],
    from: Option<(PathBuf, Vec<u8>)>,
    to: Option<(PathBuf, Vec<u8>)>,
) -> R<Result<i64, &'static str>> {
    let stays = matches!((now, next), (Some(a), Some(b)) if key(&a.path) == key(&b.path));
    let path = now.as_ref().or(next.as_ref());
    let place = path.map_or(String::new(), |s| s.path.clone());
    let (at, who) = (core.now(), core.who.clone());
    let author = match (undoes, &*who) {
        (Some(_), _) => "undo",
        (_, "") => "app",
        _ => "outside",
    };
    let run = match author {
        "outside" => core.run_now(i64::MAX, at, &who)?,
        _ => None,
    };
    let by = core.add_change(run, at, (author, false), undoes, now, next)?;
    if author == "outside" {
        core.is_run_of(run.unwrap_or(by), &who)?;
    }
    core.step(1, &place)?;
    let [new_tmp, old_tmp] = core.picture_tmp(by);
    let at = from.as_ref().or(to.as_ref()).map(|x| x.0.clone());
    let at = at.unwrap_or_default();
    #[cfg(test)]
    let (test, root) = (core.test.clone(), core.root.clone());
    let stopped = place.clone();
    let step = move |_step: u8| {
        #[cfg(test)]
        test.step(_step, &root, &stopped)
            .map_err(|_| io::Error::other("stopped"))?;
        let _ = &stopped;
        io::Result::Ok(())
    };
    let (new, old) = (new_tmp.clone(), old_tmp.clone());
    let done = wait::timed(&at, move |go| {
        let take = |full: &Path, bytes: &[u8]| {
            let still = files::patiently(|| files::still(full, bytes, false))?;
            if still.is_some() {
                go.on()?;
                discard(full)?;
            }
            io::Result::Ok(still.is_some())
        };
        let Some((to, bytes)) = to else {
            step(3)?;
            return from.map_or(Ok(true), |(full, now)| take(&full, &now));
        };
        if let (Some((full, now)), false) = (&from, stays)
            && *now == bytes
        {
            // It only has its name back.
            let Some(_still) = files::patiently(|| files::still(full, now, false))? else {
                return Ok(false);
            };
            go.on()?;
            to.parent().map_or(Ok(()), fs::create_dir_all)?;
            return files::patiently(|| files::move_new(full, &to)).map(|_| true);
        }
        files::write_flushed(&new, &bytes)?;
        step(3)?;
        if let (Some((full, now)), true) = (&from, stays) {
            return files::patiently(|| files::swap(full, &new, &old, now, go, || step(4)));
        }
        go.on()?;
        to.parent().map_or(Ok(()), fs::create_dir_all)?;
        match files::patiently(|| files::move_new(&new, &to)) {
            Err(_) if is_there(&to) => return Ok(false),
            moved => moved?,
        }
        step(4)?;
        // It is back. If the other one has been changed in this moment, it stays too.
        from.map_or(Ok(true), |(full, now)| take(&full, &now).map(|_| true))
    });
    match done {
        Ok(true) => {}
        // The next look sees what becomes of it.
        Err(e) if e.kind() == io::ErrorKind::TimedOut => return Err(e.into()),
        // As after a stop.
        #[cfg(test)]
        Err(e) if core.test.stop > 0 => return Err(e.into()),
        other => {
            core.settle_undo(by)?;
            return match other {
                Err(e) => Err(e.into()),
                _ if now.is_some() => Ok(Err("touched")),
                _ => Ok(Err("taken")),
            };
        }
    }
    core.step(5, &place)?;
    core.settle_undo(by)?;
    Ok(match one(&core.db, by)? {
        Some(_) => Ok(by),
        // Somebody was there in the moment after.
        None => Err("touched"),
    })
}

fn timed_bytes(full: &Path) -> io::Result<Option<Vec<u8>>> {
    let path = full.to_path_buf();
    wait::timed(full, move |_| Ok(bytes(&path)?.0))
}

impl Core {
    fn picture_tmp(&self, id: i64) -> [PathBuf; 2] {
        // Not a number after the "-", so that `tidy` for the notes leaves them alone.
        let token = self.tokens.last().map_or("", |t| t);
        let tmp = self.root.join(".minna").join("tmp");
        ["new", "old"].map(|kind| tmp.join(format!("{token}-picture{id}.{kind}.tmp")))
    }

    /// Looks at what an undo has come to, records it if it was done, and forgets it if it was not.
    fn settle_undo(&mut self, id: i64) -> R<()> {
        let change = begun(&self.db)?.into_iter().find(|c| c.id == id);
        let Some(change) = change else {
            return Ok(());
        };
        let [new, old] = self.picture_tmp(id);
        if let Some(side) = &change.old {
            // Stopped between the two moves of the swap: the picture must have its file.
            let full = names::inside(&self.root, &side.path)?;
            if !is_there(&full) && is_there(&old) {
                files::patiently(|| files::move_new(&old, &full))?;
            }
        }
        let mut now = vec![];
        for side in [&change.old, &change.new].into_iter().flatten() {
            let full = names::inside(&self.root, &side.path)?;
            let path = full.clone();
            let seen = files::patiently(|| {
                let path = path.clone();
                wait::timed(&full, move |_| bytes(&path))
            });
            let seen = match seen {
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                seen => Some(seen?),
            };
            now.push((side.path.clone(), seen));
        }
        let is = |path: &str| {
            let found = now.iter().find(|n| key(&n.0) == key(path))?;
            let (bytes, _) = found.1.as_ref()?;
            Some(bytes.as_ref().map_or(String::new(), |b| name(b)))
        };
        let done = match (&change.old, &change.new) {
            (_, Some(new)) => is(&new.path).as_ref() == Some(&new.copy),
            (Some(old), None) => is(&old.path).is_none(),
            (None, None) => false,
        };
        self.within(|c| {
            if !done {
                c.db.prepare_cached("DELETE FROM picture_change WHERE id=?")?
                    .execute([id])?;
                return Ok(());
            }
            c.finish_undo(id)?;
            for (path, seen) in &now {
                match seen {
                    // What somebody else has made of it is for the next look.
                    Some((Some(bytes), mark))
                        if change
                            .new
                            .as_ref()
                            .is_some_and(|n| key(&n.path) == key(path)) =>
                    {
                        c.know(path, *mark, name(bytes))?;
                    }
                    Some(_) => {}
                    None => c.know_gone(path)?,
                }
                c.delta.files.insert(path.clone());
            }
            Ok(())
        })?;
        let _ = fs::remove_file(new);
        self.clear_old(&old)
    }

    /// Removes what an undo has put aside, when it is sure that there is a copy of it. Otherwise it stays until the next start.
    fn clear_old(&mut self, old: &Path) -> R<()> {
        let Ok(bytes) = fs::read(old) else {
            return Ok(());
        };
        let name = name(&bytes);
        if put_copy(&dir(&self.dir), &name, &bytes).is_ok() {
            self.has_copy(&name, bytes.len() as u64)?;
            let _ = fs::remove_file(old);
        }
        Ok(())
    }

    fn finish_undo(&mut self, id: i64) -> R<()> {
        self.db
            .prepare_cached("UPDATE picture_change SET done=1 WHERE id=?")?
            .execute([id])?;
        self.delta.stale.changes = true;
        Ok(())
    }

    /// After a stop, before the first look. The database and the copies say the same again, and an undo that was cut off is
    /// recorded or forgotten.
    pub(crate) fn recover_pictures(&mut self) -> R<()> {
        for change in begun(&self.db)? {
            match self.settle_undo(change.id) {
                // The next look, or the next start.
                Err(e) if e.code != Code::Inside => {}
                other => other?,
            }
        }
        // Left by one that nobody could wait for, but that was done.
        let mine = format!("{}-picture", self.tokens.last().map_or("", |t| t));
        let waits: Vec<[PathBuf; 2]> = begun(&self.db)?
            .iter()
            .map(|c| self.picture_tmp(c.id))
            .collect();
        for entry in fs::read_dir(self.root.join(".minna").join("tmp"))?.flatten() {
            if entry.file_name().to_string_lossy().starts_with(&mine)
                && !waits.iter().flatten().any(|w| *w == entry.path())
            {
                match entry.file_name().to_string_lossy().ends_with(".old.tmp") {
                    true => self.clear_old(&entry.path())?,
                    false => drop(fs::remove_file(entry.path())),
                }
            }
        }
        let mut there = HashSet::new();
        let copies = match fs::read_dir(dir(&self.dir)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Ok(()),
            copies => copies,
        };
        for entry in copies.into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let size = entry.metadata().map_or(0, |m| m.len());
            if self.pictures.copies.get(&name) == Some(&size) {
                there.insert(name);
            } else {
                let _ = fs::remove_file(entry.path());
            }
        }
        let all: Vec<String> = self.pictures.copies.keys().cloned().collect();
        for name in all.iter().filter(|n| !there.contains(*n)) {
            self.drop_copy(name)?;
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "pictures_test.rs"]
mod tests;
