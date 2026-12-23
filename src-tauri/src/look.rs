//! Looking at the folder: what others have done to it since the last time.
//!
//! In three steps, so that slow reading never holds the lock: `plan` lists and chooses, `Plan::read` reads, `take_in` records.
//! In between, the app may have saved: whatever no longer fits the plan waits for the next look.

use crate::{
    files::{self, Entry, Listing, OnDisk},
    names::{self, id, key},
    notes::{self, Author, Put, State},
    store::{self, Core, Row},
    types::{Code, Problem, R, Rename},
};
use std::{
    collections::{HashMap, HashSet},
    io,
    path::PathBuf,
};

/// Texts read in one go, and recorded in one transaction.
pub const BATCH: usize = 200;
/// Each of these has to be fetched over the network first.
const CLOUD_BATCH: usize = 16;

struct Want {
    entry: Entry,
    full: PathBuf,
    /// The note and its head when the plan was made.
    had: Option<(i64, i64)>,
}

pub struct Plan {
    want: Vec<Want>,
    listing: Listing,
    /// Keys of all files that are there. None: only these files were looked at, so nothing is known to be gone.
    seen: Option<HashSet<String>>,
    /// There are files left for the next plan.
    pub more: bool,
}

impl Plan {
    pub fn read(&self) -> Vec<io::Result<OnDisk>> {
        let paths: Vec<PathBuf> = self.want.iter().map(|w| w.full.clone()).collect();
        files::read_all(&paths)
    }
}

/// A note that was gone after a look, or that came.
struct Seen {
    fresh: Vec<(Entry, OnDisk)>,
    again: bool,
}

impl Core {
    /// Lists the folder and chooses what to read, at most `limit` files. `force`: keys to read even if they look unchanged.
    pub fn plan(&mut self, force: &HashSet<String>, limit: usize) -> R<Plan> {
        self.here()?;
        let mut listing = files::list(&self.root)?;
        if !self.indexed {
            self.add_names(&listing)?;
        }
        let mut seen = HashSet::with_capacity(listing.files.len());
        let mut want = vec![];
        for entry in std::mem::take(&mut listing.files) {
            let key = key(&entry.path);
            let row = self.files.get(&key);
            // Two names that differ only in capital letters, on a disk that allows it: the one we know, else the first.
            let other = row.is_some_and(|r| r.path != entry.path && self.root_has(&r.path));
            if other || !seen.insert(key.clone()) {
                continue;
            }
            let same = row.is_some_and(|r| {
                r.path == entry.path && r.mtime == entry.mtime && r.size == entry.size
            });
            // Comparing must not fetch what the person has let the cloud keep.
            let forced = force.contains(&key) && !(same && entry.cloud);
            if !forced && (same || self.refused.contains(&key)) {
                continue;
            }
            let had = row.map(|r| (r.id, r.head));
            let full = self
                .root
                .join(entry.path.replace('/', std::path::MAIN_SEPARATOR_STR));
            want.push(Want { entry, full, had });
        }
        // What is only in the cloud last, else the newest first.
        want.sort_by_key(|w| (w.entry.cloud, std::cmp::Reverse(w.entry.mtime)));
        let near = want.iter().filter(|w| !w.entry.cloud).count();
        let count = if near > 0 {
            near.min(limit)
        } else {
            want.len().min(CLOUD_BATCH).min(limit)
        };
        let more = count < want.len();
        want.truncate(count);
        Ok(Plan {
            want,
            listing,
            seen: Some(seen),
            more,
        })
    }

    fn root_has(&self, path: &str) -> bool {
        let Ok(full) = names::inside(&self.root, path) else {
            return false;
        };
        let name = path.rsplit('/').next();
        let real = std::fs::canonicalize(&full).ok();
        real.and_then(|r| r.file_name().map(|n| Some(&*n.to_string_lossy()) == name))
            .unwrap_or(false)
    }

    /// The first time, every name is shown before any text is read.
    fn add_names(&mut self, listing: &Listing) -> R<()> {
        let mut seen = HashSet::new();
        let new: Vec<&Entry> = listing
            .files
            .iter()
            .filter(|e| !self.files.contains_key(&key(&e.path)) && seen.insert(key(&e.path)))
            .collect();
        if new.is_empty() {
            return Ok(());
        }
        // After a repair the texts may be known, and gone names are met again.
        self.within(|c| {
            for entry in new {
                let note = match c.gone(&entry.path)? {
                    Some(note) => note,
                    None => {
                        let born = store::day(&c.db, entry.born)?;
                        c.new_row(&entry.path, &born)?
                    }
                };
                let problem = if entry.cloud {
                    Problem::Cloud
                } else {
                    Problem::None
                };
                c.mark_problem(note, problem, (-1, 0))?;
            }
            Ok(())
        })
    }

    /// Records what was read. `grace`: a file just written, or just gone, is left until the next look. True: look again soon.
    pub fn take_in(&mut self, plan: Plan, got: Vec<io::Result<OnDisk>>, grace: bool) -> R<bool> {
        self.within(|c| c.take_in_all(plan, got, grace))
    }

    fn take_in_all(&mut self, plan: Plan, got: Vec<io::Result<OnDisk>>, grace: bool) -> R<bool> {
        let now = files::nanos(std::time::SystemTime::now());
        let mut now_seen = Seen {
            fresh: vec![],
            again: false,
        };
        for (want, got) in plan.want.into_iter().zip(got) {
            let key = key(&want.entry.path);
            let row = self.files.get(&key).cloned();
            if row.as_ref().map(|r| (r.id, r.head)) != want.had {
                now_seen.again = true;
                continue;
            }
            let disk = match got {
                Ok(disk) => disk,
                Err(e)
                    if matches!(e.raw_os_error(), Some(32 | 33))
                        || e.kind() == io::ErrorKind::NotFound =>
                {
                    now_seen.again = true;
                    continue;
                }
                Err(_) => {
                    // Not again until something happens to it, or the person opens it.
                    let problem = if want.entry.cloud {
                        Problem::Cloud
                    } else {
                        Problem::Refused
                    };
                    self.refused.insert(key);
                    self.set_problem(&want.entry, row, problem, (-1, 0))?;
                    continue;
                }
            };
            self.refused.remove(&key);
            if grace && (0..100_000_000).contains(&now.saturating_sub(disk.mtime)) {
                now_seen.again = true;
                continue;
            }
            let problem = if disk.size > files::LIMIT {
                Problem::Big
            } else if files::decode(&disk.bytes).is_none() {
                Problem::Binary
            } else {
                Problem::None
            };
            if problem != Problem::None {
                self.set_problem(&want.entry, row, problem, (disk.mtime, disk.size))?;
                continue;
            }
            match row {
                Some(row) => self.compare(&want.entry.path, row, disk)?,
                None => now_seen.fresh.push((want.entry, disk)),
            }
        }
        let mut again = now_seen.again;
        let lost = self.lost(&plan.listing, plan.seen.as_ref())?;
        let lost = self.renamed_outside(lost, now_seen.fresh)?;

        // A file that has just vanished may be on its way back: many programs save that way. And while others are still
        // to be read, one of them may be this one with a new name.
        let was = std::mem::take(&mut self.missing);
        let patience = if again || plan.more { 20 } else { 1 };
        for row in lost {
            let key = key(&row.path);
            let times = was.get(&key).copied().unwrap_or(0);
            if plan.more || (grace && times < patience) {
                self.missing.insert(key, times + u32::from(!plan.more));
                again = true;
                continue;
            }
            let author = self.author();
            self.record_gone(&row, author)?;
        }
        self.moved_and_edited()?;
        Ok(again)
    }

    pub fn author(&self) -> Author {
        if self.indexed {
            Author::Outside
        } else {
            Author::Found
        }
    }

    fn set_problem(
        &mut self,
        entry: &Entry,
        row: Option<Row>,
        problem: Problem,
        mark: (i64, u64),
    ) -> R<()> {
        // Somebody else holds it for a moment: what we know is still the best answer.
        if row.as_ref().is_some_and(|r| r.head > 0)
            && matches!(problem, Problem::Refused | Problem::Cloud)
        {
            return Ok(());
        }
        let note = match row {
            Some(row) if row.problem == problem && (row.mtime, row.size) == mark => return Ok(()),
            Some(row) => row.id,
            None => match self.gone(&entry.path)? {
                Some(note) => note,
                None => {
                    let born = store::day(&self.db, entry.born)?;
                    self.new_row(&entry.path, &born)?
                }
            },
        };
        self.mark_problem(note, problem, mark)
    }

    /// A file we know, read again.
    fn compare(&mut self, path: &str, row: Row, disk: OnDisk) -> R<()> {
        let (old, head) = self.state(row.id)?;
        let mark = (disk.mtime, disk.size);
        if head > 0 && old.content == disk.bytes && old.path == path {
            if row.problem != Problem::None {
                return self.mark_problem(row.id, Problem::None, mark);
            }
            return self.trust(&row, mark);
        }
        let to = State {
            path: path.into(),
            gone: false,
            content: disk.bytes,
        };
        // Never read before: that is a first reading, whenever it happens.
        let author = if head == 0 {
            Author::Found
        } else {
            self.author()
        };
        self.record_theirs(Some(row.id), &to, author, mark)?;
        Ok(())
    }

    /// The text is the one we know. Remembers the file's time, unless it is so fresh that a second save could have the same.
    fn trust(&mut self, row: &Row, mark: (i64, u64)) -> R<()> {
        let now = files::nanos(std::time::SystemTime::now());
        if (row.mtime, row.size) == mark || now.saturating_sub(mark.0).abs() < 50_000_000 {
            return Ok(());
        }
        self.db
            .prepare_cached("UPDATE note SET mtime=?,size=? WHERE id=?")?
            .execute([mark.0, mark.1 as i64, row.id])?;
        if let Some(row) = self.files.get_mut(&key(&row.path)) {
            (row.mtime, row.size) = mark;
        }
        Ok(())
    }

    /// What is on the disk, unless it is our own save whose recording never came: then it is the person's.
    fn record_theirs(
        &mut self,
        note: Option<i64>,
        to: &State,
        author: Author,
        mark: (i64, u64),
    ) -> R<i64> {
        let mine: Option<i64> = {
            let mut query = self
                .db
                .prepare_cached("SELECT id FROM unsaved WHERE path=? AND content=? AND stuck=0")?;
            let mut rows = query.query(rusqlite::params![to.path, to.content])?;
            rows.next()?.map(|r| r.get(0)).transpose()?
        };
        let author = if mine.is_some() { Author::User } else { author };
        let version = self.record(
            Put {
                note,
                base: 0,
                to,
                author,
                part_of: None,
                undoes: None,
            },
            mark,
        )?;
        if let Some(row) = mine {
            self.saved(&to.path, row, &to.content)?;
        }
        Ok(version)
    }

    /// Files we know that were not listed, and are really not there.
    fn lost(&self, listing: &Listing, seen: Option<&HashSet<String>>) -> R<Vec<Row>> {
        let Some(seen) = seen else {
            return Ok(vec![]);
        };
        let gone = |row: &&Row| {
            // Asked again, since the app may have made or moved it after the listing.
            let full = self
                .root
                .join(row.path.replace('/', std::path::MAIN_SEPARATOR_STR));
            matches!(std::fs::symlink_metadata(full), Err(e) if e.kind() == io::ErrorKind::NotFound)
        };
        let known = self
            .files
            .iter()
            .filter(|(k, _)| !seen.contains(*k) && !listing.is_unknown(k));
        let mut lost: Vec<Row> = known.map(|x| x.1).filter(gone).cloned().collect();
        if !lost.is_empty() {
            // The drive may have gone since the listing.
            self.here()?;
        }
        lost.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(lost)
    }

    /// The same text at a new place is a new name. Gives those that are still lost.
    fn renamed_outside(&mut self, mut lost: Vec<Row>, fresh: Vec<(Entry, OnDisk)>) -> R<Vec<Row>> {
        let sizes: HashSet<usize> = fresh
            .iter()
            .map(|f| f.1.bytes.len())
            .filter(|n| *n > 0)
            .collect();
        // The app's own files are no notes, so nothing goes between them and the notes.
        let mut by_text: HashMap<(bool, Vec<u8>), Vec<i64>> = HashMap::new();
        for row in lost.iter().filter(|_| !sizes.is_empty()) {
            let (state, head) = self.state(row.id)?;
            if head > 0 && sizes.contains(&state.content.len()) {
                by_text
                    .entry((names::own(&row.path), state.content))
                    .or_default()
                    .push(row.id);
            }
        }
        let author = self.author();
        for (entry, disk) in fresh {
            let text = (names::own(&entry.path), disk.bytes);
            let mut same = by_text.get_mut(&text).filter(|ids| !ids.is_empty());
            let to = State {
                path: entry.path.clone(),
                gone: false,
                content: text.1,
            };
            let mark = (disk.mtime, disk.size);
            let name = |path: &str| key(path.rsplit('/').next().unwrap_or(path));
            let same = same.as_mut().map(|ids| {
                let named = |note: &i64| {
                    lost.iter()
                        .any(|r| r.id == *note && name(&r.path) == name(&to.path))
                };
                ids.remove(ids.iter().position(named).unwrap_or(0))
            });
            if let Some(note) = same {
                lost.retain(|r| r.id != note);
                self.record_theirs(Some(note), &to, author, mark)?;
                continue;
            }
            let note = match self.gone(&to.path)? {
                Some(note) => note,
                None => {
                    let born = store::day(&self.db, entry.born)?;
                    self.new_row(&to.path, &born)?
                }
            };
            self.record_theirs(Some(note), &to, author, mark)?;
        }
        Ok(lost)
    }

    pub(crate) fn record_gone(&mut self, row: &Row, author: Author) -> R<()> {
        let (state, _) = self.state(row.id)?;
        let to = State {
            gone: true,
            ..state
        };
        self.record(
            Put {
                note: Some(row.id),
                base: 0,
                to: &to,
                author,
                part_of: None,
                undoes: None,
            },
            (0, 0),
        )?;
        Ok(())
    }

    /// One file, now, without waiting for anything. Used where the disk was not what we thought.
    pub(crate) fn look_at(&mut self, path: &str) -> R<()> {
        self.here()?;
        let full = names::inside(&self.root, path)?;
        let row = self.files.get(&key(path)).cloned();
        let disk = match notes::read(&full) {
            Ok(disk) => disk,
            // Unknown, not gone.
            Err(_) => return Ok(()),
        };
        if row.is_some() && disk.is_none() {
            // Perhaps it only has another name, and only a look at everything can tell.
            return self.look_now();
        }
        self.within(|c| match (row, disk) {
            (_, None) => Ok(()),
            (row, Some(disk)) => {
                let path = row.as_ref().map_or(path, |r| &r.path).to_string();
                let bad = disk.size > files::LIMIT || files::decode(&disk.bytes).is_none();
                match row {
                    _ if bad => {
                        let problem = if disk.size > files::LIMIT {
                            Problem::Big
                        } else {
                            Problem::Binary
                        };
                        let entry = Entry {
                            path,
                            mtime: disk.mtime,
                            size: disk.size,
                            born: disk.mtime / 1_000_000_000,
                            cloud: false,
                        };
                        c.set_problem(&entry, row, problem, (disk.mtime, disk.size))
                    }
                    Some(row) => c.compare(&path, row, disk),
                    None => {
                        let note = c.gone(&path)?;
                        let author = c.author();
                        let mark = (disk.mtime, disk.size);
                        let to = State {
                            path,
                            gone: false,
                            content: disk.bytes,
                        };
                        c.record_theirs(note, &to, author, mark).map(|_| ())
                    }
                }
            }
        })
    }

    /// Records what others have done to the folder, now, without waiting for files to settle. Call before deciding on an undo.
    /// Texts never read before are left to the first reading.
    pub fn look_now(&mut self) -> R<()> {
        let mut plan = self.plan(&HashSet::new(), usize::MAX)?;
        let indexed = self.indexed;
        plan.want
            .retain(|w| !w.entry.cloud && (indexed || w.had.is_some_and(|h| h.1 > 0)));
        plan.more = false;
        let got = plan.read();
        self.take_in(plan, got, false)?;
        Ok(())
    }

    /// Notes whose text has not been read, or could not be: tried now, since somebody asks.
    pub fn plan_unread(&self, ids: &[String]) -> Plan {
        let mut want = vec![];
        for id in ids {
            let Some(row) = self.files.get(&key(&names::path(id))) else {
                continue;
            };
            let unread = row.head == 0 || matches!(row.problem, Problem::Refused | Problem::Cloud);
            if let (true, Ok(full)) = (unread, names::inside(&self.root, &row.path)) {
                let cloud = row.problem == Problem::Cloud;
                let entry = Entry {
                    path: row.path.clone(),
                    mtime: 0,
                    size: 0,
                    born: 0,
                    cloud,
                };
                want.push(Want {
                    entry,
                    full,
                    had: Some((row.id, row.head)),
                });
            }
        }
        Plan {
            want,
            listing: Listing::default(),
            seen: None,
            more: false,
        }
    }

    /// The first reading is complete.
    pub fn set_indexed(&mut self) -> R<()> {
        store::set(&self.db, "core", "indexed", Some("1"))?;
        self.indexed = true;
        Ok(())
    }

    /// A note went and another came in the same run, with mostly the same lines: moved and edited, as when an agent places a note.
    fn moved_and_edited(&mut self) -> R<()> {
        if !self.indexed || !(self.came_or_went) {
            return Ok(());
        }
        self.came_or_went = false;
        let list = |sql: &str| -> R<Vec<i64>> {
            let mut query = self.db.prepare_cached(sql)?;
            let rows = query.query_map([], |r| r.get(0))?;
            Ok(rows.collect::<Result<_, _>>()?)
        };
        const RUN: &str =
            "(SELECT run FROM version WHERE author='outside' ORDER BY id DESC LIMIT 1)";
        let went = list(&format!(
            "SELECT n.id FROM version v JOIN note n ON n.id=v.note WHERE v.run={RUN} AND v.author='outside'
             AND n.gone=1 AND n.moved IS NULL AND v.id=n.head AND v.old_gone=0 AND n.path NOT LIKE '.%' ORDER BY n.id"
        ))?;
        let came = list(&format!(
            "SELECT DISTINCT n.id FROM version v JOIN note n ON n.id=v.note WHERE v.run={RUN} AND v.author='outside'
             AND n.gone=0 AND v.old_gone=1 AND n.path NOT LIKE '.%'
             AND NOT EXISTS (SELECT 1 FROM note g WHERE g.moved=n.id) ORDER BY n.id"
        ))?;
        if went.is_empty() || came.is_empty() {
            return Ok(());
        }
        let texts = |notes: &[i64]| -> R<Vec<String>> {
            notes
                .iter()
                .map(|n| {
                    Ok(files::decode(&self.state(*n)?.0.content).map_or(String::new(), |d| d.0))
                })
                .collect()
        };
        for (from, to) in pairs(&texts(&went)?, &texts(&came)?) {
            self.take_over(went[from], came[to])?;
        }
        Ok(())
    }

    /// `to` is `from` with another name and text: the old names, questions and the change go with it.
    pub fn take_over(&mut self, from: i64, to: i64) -> R<()> {
        let (old, _) = self.state(from)?;
        let (new, head) = self.state(to)?;
        self.db
            .prepare_cached("UPDATE note SET moved=? WHERE id=?")?
            .execute([to, from])?;
        // The file is new, but the note is as old as it was, which is its day if the text says no other.
        self.db
            .prepare_cached("UPDATE note SET born=(SELECT born FROM note WHERE id=?) WHERE id=?")?
            .execute([from, to])?;
        let text = files::decode(&new.content).map(|d| d.0);
        let info = serde_json::to_string(&self.parse(to, &new.path, text.as_deref())?.note)?;
        self.db
            .prepare_cached("UPDATE note SET info=? WHERE id=?")?
            .execute(rusqlite::params![info, to])?;
        // One change for both, so that undoing it puts the old one back and takes the new one away.
        self.db
            .prepare_cached(
                "UPDATE version SET change=(SELECT change FROM version WHERE id=?1)
                 WHERE change IN (SELECT v.change FROM version v JOIN note n ON n.head=v.id WHERE n.id=?2)",
            )?
            .execute([head, from])?;
        let mut was = self.earlier_of(to)?;
        for path in self.earlier_of(from)? {
            self.keep_name(&path, to, &mut was)?;
        }
        if !self.files.contains_key(&key(&old.path)) {
            self.keep_name(&old.path, to, &mut was)?;
        }
        self.set_was(to, was)?;
        // The same fronts keep their reviews.
        self.db
            .prepare_cached(
                "UPDATE question SET note=?1, gone=0, info=(SELECT q.info FROM question q WHERE q.note=?1 AND q.gone=0
                   AND q.info->>'front'=question.info->>'front' LIMIT 1)
                 WHERE id IN (SELECT min(o.id) FROM question o JOIN question q ON q.info->>'front'=o.info->>'front'
                   WHERE o.note=?2 AND q.note=?1 AND q.gone=0 GROUP BY o.info->>'front')",
            )?
            .execute([to, from])?;
        self.db
            .prepare_cached(
                "UPDATE question SET gone=1 WHERE note=?1 AND gone=0 AND EXISTS (SELECT 1 FROM question o
                   WHERE o.note=?1 AND o.gone=0 AND o.id<question.id AND o.info->>'front'=question.info->>'front')",
            )?
            .execute([to])?;
        let (from_id, to_id) = (id(&old.path).to_string(), id(&new.path).to_string());
        // Only if the page has not been told yet that it is gone. Otherwise the new note's `was` says it.
        if self.delta.removed.contains(&from_id) {
            self.delta.removed.retain(|x| *x != from_id);
            self.delta.renamed.push(Rename {
                from: from_id,
                to: to_id,
            });
        }
        Ok(())
    }
}

/// Which old text became which new one: at least 60 % of the old one's longer lines, by letters, are in the new one, and no
/// other fits as well, seen from both sides.
fn pairs(old: &[String], new: &[String]) -> Vec<(usize, usize)> {
    fn lines(text: &str) -> HashSet<&str> {
        text.lines()
            .map(str::trim)
            .filter(|l| l.chars().count() >= 20)
            .collect()
    }
    let mut has: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut total = vec![0; old.len()];
    for (i, text) in old.iter().enumerate() {
        for line in lines(text) {
            has.entry(line).or_default().push(i);
            total[i] += line.len();
        }
    }
    let mut fits: Vec<(usize, usize, usize)> = vec![]; // share in thousandths, old, new
    for (j, text) in new.iter().enumerate() {
        let mut shared: HashMap<usize, usize> = HashMap::new();
        for line in lines(text) {
            for i in has.get(line).into_iter().flatten() {
                *shared.entry(*i).or_default() += line.len();
            }
        }
        for (i, letters) in shared {
            let share = letters * 1000 / total[i];
            if share >= 600 {
                fits.push((share, i, j));
            }
        }
    }
    let best = |fit: &(usize, usize, usize)| {
        let as_good = |o: &&(usize, usize, usize)| (o.1 == fit.1 || o.2 == fit.2) && o.0 >= fit.0;
        fits.iter().filter(as_good).count() == 1
    };
    let mut found: Vec<_> = fits
        .iter()
        .filter(|f| best(f))
        .map(|f| (f.1, f.2))
        .collect();
    found.sort();
    found
}

/// For errors that say the folder is away, not that something is wrong with a note.
pub fn is_away(error: &crate::types::CoreError) -> bool {
    error.code == Code::Folder
}

#[cfg(test)]
#[path = "look_test.rs"]
mod tests;
