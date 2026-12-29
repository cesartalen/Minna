//! Notes and their versions: recording, saving, recovery. What the page asks for is in `edit.rs`, what others do in `look.rs`.

use crate::{
    changes::CLOSE,
    encoding,
    files::{self, Mark, OnDisk, is_there},
    format,
    names::{self, Names, id, key},
    search,
    store::{self, Core, Row},
    types::{By, Changed, Code, Note, Problem, Question, R, Rename, Stale, fail},
    wait::{self, Work},
    whose,
};
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    collections::{BTreeSet, HashMap},
    fs, io,
    path::Path,
};

/// A run of outside changes ends after 10 minutes of quiet.
pub(crate) const QUIET: i64 = 10 * 60 * 1000;

/// One change holds at most what was written in 10 minutes, and takes away fewer bytes than this.
const SITTING: i64 = 10 * 60 * 1000;
const CUT: i64 = 200;

/// What a note is, or was, at one version.
#[derive(Clone, Debug, PartialEq)]
pub struct State {
    pub path: String,
    pub gone: bool,
    /// Exact bytes. A gone note keeps its last text. `encoding::decode` gives the text.
    pub content: Vec<u8>,
}

impl State {
    pub fn there(path: &str, content: Vec<u8>) -> State {
        State {
            path: path.into(),
            gone: false,
            content,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Author {
    User,
    Outside,
    Undo,
    Found,
}

impl Author {
    fn name(self) -> &'static str {
        match self {
            Author::User => "user",
            Author::Outside => "outside",
            Author::Undo => "undo",
            Author::Found => "found",
        }
    }
}

/// One change made here.
#[derive(Clone, Copy)]
pub struct Put<'a> {
    /// None: a new note.
    pub note: Option<i64>,
    /// The head it is based on.
    pub base: i64,
    pub to: &'a State,
    pub author: Author,
    /// The change this belongs to, when one change has several parts: the first part's `change_of`. None: a change of its own.
    pub part_of: Option<i64>,
    /// The change this one undoes.
    pub undoes: Option<i64>,
    /// The change it may go on with, so that both are one.
    pub on: Option<i64>,
}

impl Put<'_> {
    /// A change of its own.
    pub fn new(note: Option<i64>, base: i64, to: &State, author: Author) -> Put<'_> {
        Put {
            note,
            base,
            to,
            author,
            part_of: None,
            undoes: None,
            on: None,
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// The new head, which is the new version's id. The old head if there was nothing to do.
    Done(i64),
    /// The note or the file is not what `base` says. What the disk holds has been recorded.
    Conflict,
    /// Another note has the name.
    Taken,
}

/// Collected during changes, turned into events by `take_events`.
#[derive(Clone, Default)]
pub struct Delta {
    pub touched: BTreeSet<i64>,
    pub renamed: Vec<Rename>,
    pub removed: Vec<String>,
    pub files: BTreeSet<String>,
    /// References may lead elsewhere than before.
    pub names: bool,
    pub stale: Stale,
}

/// In the place of a file's mark: "look at it again next time."
pub const UNSURE: Mark = (-1, 0);

impl Core {
    // ---- what is known

    /// The state now, and its head. Also for a gone note.
    pub fn state(&self, note: i64) -> R<(State, i64)> {
        state(&self.db, note)
    }

    /// The change a version belongs to. Its id as text is what the page gives to `undo`.
    pub fn change_of(&self, version: i64) -> R<i64> {
        let mut query = self
            .db
            .prepare_cached("SELECT change FROM version WHERE id=?")?;
        Ok(query.query_row([version], |r| r.get(0))?)
    }

    /// The row of the note that last had this path, if it is gone now.
    pub(crate) fn gone(&self, path: &str) -> R<Option<i64>> {
        let mut query = self.db.prepare_cached(
            "SELECT id FROM note WHERE key=? AND gone=1 AND moved IS NULL ORDER BY head DESC LIMIT 1",
        )?;
        Ok(query.query_row([key(path)], |r| r.get(0)).optional()?)
    }

    /// Is the folder there, and still ours? An unplugged drive, or another folder in its place, must not look like
    /// "everything was removed".
    pub fn here(&self) -> R<()> {
        match store::read_id(&self.root)? {
            Some(id) if id == self.folder_id => return Ok(()),
            Some(_) => return Err(fail(Code::Folder, "another folder is in its place")),
            None => {}
        }
        if !whose::is_of(&self.dir, &self.root)? {
            return Err(fail(Code::Folder, "the folder is away"));
        }
        // Somebody removed `.minna`, but the notes are there.
        store::own_folder(&self.root)?;
        store::give_id(&self.root, &self.folder_id, None)
    }

    // ---- recording

    /// All or nothing, on disk when it returns.
    pub(crate) fn within<T>(&mut self, run: impl FnOnce(&mut Core) -> R<T>) -> R<T> {
        self.db.execute_batch("BEGIN IMMEDIATE")?;
        let before = self.delta.clone();
        let result = run(self).and_then(|value| {
            self.settle()?;
            self.db.execute_batch("COMMIT")?;
            Ok(value)
        });
        if result.is_err() {
            if !self.db.is_autocommit() {
                self.db.execute_batch("ROLLBACK")?;
            }
            self.delta = before;
            self.reload()?;
        }
        result
    }

    /// What follows from the changes of one transaction.
    fn settle(&mut self) -> R<()> {
        if self.fresh_names {
            self.names = Names::of(self.files.values().map(|r| (&*r.path, &*r.was)));
        }
        if self.fresh_names || self.fresh_index {
            search::reindex(self)?;
        }
        (self.fresh_names, self.fresh_index) = (false, false);
        Ok(())
    }

    /// Writes a new state of a note, with its history, search and questions. Inside `within`. Returns the version.
    pub(crate) fn record(&mut self, put: Put, mark: Mark) -> R<i64> {
        let (to, at) = (put.to, self.now());
        let old = match put.note {
            Some(note) => Some(self.state(note)?),
            None => None,
        };
        let note = match put.note {
            Some(note) => note,
            None => self.new_row(&to.path, &store::day(&self.db, at / 1000)?)?,
        };
        let before = old.as_ref().map(|o| &o.0);
        // What others did, and is found on the way, is not the plugin's.
        let (put, who) = match put.author {
            Author::User if !self.who.is_empty() => {
                let author = Author::Outside;
                (Put { author, ..put }, self.who.clone())
            }
            _ => (put, String::new()),
        };
        let version = match self.join_sitting(note, &put, before, at)? {
            Some(version) => version,
            None => self.new_version(note, &put, before, at, &who)?,
        };
        self.stored(note, to, before, version, mark)?;
        Ok(version)
    }

    /// What is done in `run` is told as this plugin's doing, and is undone like what an agent does. "": as the person's.
    pub fn as_plugin<T>(
        &mut self,
        who: Option<String>,
        run: impl FnOnce(&mut Core) -> R<T>,
    ) -> R<T> {
        self.who = who.unwrap_or_default();
        let answer = run(self);
        self.who.clear();
        answer
    }

    /// A row for a file that was just listed or is about to be written. Not there until `stored` says so.
    pub(crate) fn new_row(&mut self, path: &str, born: &str) -> R<i64> {
        self.db
            .prepare_cached("INSERT INTO note(path,key,gone,mtime,size,born,info,content) VALUES(?,?,1,0,0,?,'{}',x'')")?
            .execute(params![path, key(path), born])?;
        Ok(self.db.last_insert_rowid())
    }

    fn new_version(
        &self,
        note: i64,
        put: &Put,
        before: Option<&State>,
        at: i64,
        who: &str,
    ) -> R<i64> {
        let old = before.map_or(&[][..], |b| &b.content);
        let (pre, suf, mid) = patch(old, &put.to.content);
        self.db
            .prepare_cached(
                "INSERT INTO version(note,at,began,run,change,author,undoes,old_path,old_gone,pre,suf,mid) VALUES(?1,?2,?2,0,0,?3,?4,?5,?6,?7,?8,?9)",
            )?
            .execute(params![
                note,
                at,
                put.author.name(),
                put.undoes,
                before.map(|b| &b.path),
                before.is_none_or(|b| b.gone),
                pre as i64,
                suf as i64,
                mid
            ])?;
        let version = self.db.last_insert_rowid();
        let mut change = put.part_of.unwrap_or(version);
        let mut run = change;
        if put.author == Author::Outside {
            run = self.run_now(version, at, who)?.unwrap_or(run);
            self.is_run_of(run, who)?;
            // Not over what the person wrote in between: then it is another change, with its own before and after.
            let same: Option<i64> = self
                .db
                .prepare_cached("SELECT change FROM version WHERE id=(SELECT max(id) FROM version WHERE note=? AND id<?) AND run=? AND author='outside'")?
                .query_row([note, version, run], |r| r.get(0))
                .optional()?;
            // One that came with that change and goes after a while: both are told, or nobody would know of it.
            let came_and_went = |same: &i64| -> R<bool> {
                let mut first = self.db.prepare_cached(
                    "SELECT old_gone AND ?-at>=? FROM version WHERE change=? AND note=? ORDER BY id LIMIT 1",
                )?;
                Ok(put.to.gone && first.query_row([at, CLOSE, *same, note], |r| r.get(0))?)
            };
            if let Some(same) = same
                && put.part_of.is_none()
                && !came_and_went(&same)?
            {
                change = same;
            }
        }
        self.db
            .prepare_cached("UPDATE version SET run=?, change=? WHERE id=?")?
            .execute([run, change, version])?;
        Ok(version)
    }

    /// One sitting is one version: a save that goes on with the last one replaces its row, as long as little text goes away.
    /// The new row has a new id, so a page with the old head meets a conflict, and keeps the `change`.
    fn join_sitting(
        &self,
        note: i64,
        put: &Put,
        before: Option<&State>,
        at: i64,
    ) -> R<Option<i64>> {
        let Some(on) = put.on else { return Ok(None) };
        let Some(before) = before.filter(|b| !b.gone && *b.path == put.to.path) else {
            return Ok(None);
        };
        let cut = patch(&before.content, &put.to.content).2.len() as i64;
        // Only the note's last change, and so none that has been undone. Not after a rename, and not when it has several parts.
        type Last = (i64, i64, i64, Vec<u8>);
        let last: Option<Last> = self
            .db
            .prepare_cached(
                "SELECT id,pre,suf,mid FROM version v
                 WHERE id=(SELECT max(id) FROM version WHERE note=?1) AND change=?7 AND author='user'
                 AND (old_gone OR old_path=?2) AND at<=?3 AND began>?3-?4 AND cut<?5-?6
                 AND NOT EXISTS (SELECT 1 FROM version o WHERE o.change=v.change AND o.id<>v.id)",
            )?
            .query_row(
                params![note, before.path, at, SITTING, CUT, cut, on],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((id, pre, suf, mid)) = last else {
            return Ok(None);
        };
        let Some(first) = unpatch(&before.content, pre as usize, suf as usize, &mid) else {
            return Ok(None);
        };
        let (pre, suf, mid) = patch(&first, &put.to.content);
        self.db
            .prepare_cached(
                "INSERT INTO version(note,at,began,cut,run,change,author,old_path,old_gone,pre,suf,mid)
                 SELECT note,?2,began,cut+?3,run,change,author,old_path,old_gone,?4,?5,?6 FROM version WHERE id=?1",
            )?
            .execute(params![id, at, cut, pre as i64, suf as i64, mid])?;
        let version = self.db.last_insert_rowid();
        self.db
            .prepare_cached("DELETE FROM version WHERE id=?")?
            .execute([id])?;
        Ok(Some(version))
    }

    /// Updates everything that follows from a note's newest state: the row, names, memory, what to tell the page, questions and
    /// search.
    fn stored(
        &mut self,
        note: i64,
        to: &State,
        before: Option<&State>,
        head: i64,
        mark: Mark,
    ) -> R<()> {
        // Two saves within one tick of the clock look the same, so a very fresh time is not trusted.
        let fresh =
            (files::nanos(std::time::SystemTime::now()).saturating_sub(mark.0)).abs() < 50_000_000;
        let mtime = if fresh { -1 } else { mark.0 };
        let text = encoding::decode(&to.content).map(|d| d.0);
        let mut parsed = self.parse(note, &to.path, text.as_deref())?;
        if text.is_none() {
            parsed.note.problem = Problem::Binary;
        }
        let info = serde_json::to_string(&parsed.note)?;
        self.db
            .prepare_cached("UPDATE note SET path=?,key=?,gone=?,mtime=?,size=?,head=?,info=?,content=?,moved=NULL WHERE id=?")?
            .execute(params![to.path, key(&to.path), to.gone, mtime, mark.1 as i64, head, info, to.content, note])?;

        let live = before.filter(|b| !b.gone);
        let was = self.named(note, to, live)?;
        if !to.gone {
            let row = Row {
                id: note,
                path: to.path.clone(),
                head,
                mtime,
                size: mark.1,
                was,
                near: parsed.note.near.clone(),
                problem: parsed.note.problem,
            };
            self.files.insert(key(&to.path), row);
        }
        self.tell_of(note, to, live);
        if names::own(&to.path) {
            return Ok(());
        }
        self.keep_questions(note, if to.gone { vec![] } else { parsed.questions })?;
        match text {
            Some(text) if !to.gone => search::put(self, note, &parsed.note.title, &text),
            _ => search::drop_note(self, note),
        }
    }

    /// Lets go of the name in `live` and takes the one in `to`. Gives the note's earlier names.
    fn named(&mut self, note: i64, to: &State, live: Option<&State>) -> R<Vec<String>> {
        let name = key(&to.path);
        let row = live.and_then(|b| self.files.remove(&key(&b.path)));
        let mut was = match row {
            Some(row) => row.was,
            None => self.earlier_of(note)?,
        };
        let moved = live.filter(|b| key(&b.path) != name);
        if let Some(b) = moved {
            self.page.moved(&key(&b.path), &name);
        } else if live.is_none() && !to.gone {
            self.page.sent.remove(&name);
        }
        if to.gone {
            self.earlier.retain(|_, owner| *owner != note);
            return Ok(was);
        }
        if live.is_none() || moved.is_some() {
            self.take_name(&name, note, &mut was)?;
        }
        if let Some(b) = moved {
            self.keep_name(&b.path, note, &mut was)?;
        }
        self.save_was(note, &was)?;
        Ok(was)
    }

    /// What the page is to hear of it, and what is left to do when the transaction or the look ends.
    fn tell_of(&mut self, note: i64, to: &State, live: Option<&State>) {
        let new_id = id(&to.path).to_string();
        let came_or_went = live.is_none() || to.gone;
        if came_or_went || live.is_some_and(|b| b.path != to.path) {
            self.fresh_names = true;
            self.delta.names = true;
        }
        self.came_or_went |= came_or_went;
        if !to.gone
            && let Some(b) = live
            && id(&b.path) != new_id
        {
            self.delta.renamed.push(Rename {
                from: id(&b.path).into(),
                to: new_id.clone(),
            });
        }
        if names::own(&to.path) {
            self.delta.touched.remove(&note);
            self.delta.removed.retain(|x| *x != new_id);
            self.delta.files.insert(new_id);
            self.fresh_index |= key(&to.path).starts_with(".minna/index");
        } else if to.gone {
            self.delta.touched.remove(&note);
            self.delta.removed.push(new_id);
        } else {
            self.delta.touched.insert(note);
        }
    }

    /// Data files are not Markdown, and are only kept.
    pub(crate) fn parse(&self, note: i64, path: &str, text: Option<&str>) -> R<format::Parsed> {
        let born: String = self
            .db
            .prepare_cached("SELECT born FROM note WHERE id=?")?
            .query_row([note], |r| r.get(0))?;
        let markdown = key(path).ends_with(".md");
        let text = text.filter(|_| markdown).unwrap_or("");
        Ok(format::parse(id(path), text, &born))
    }

    /// A note that is listed but not read: its name is all there is. No version, since no text was met or changed.
    pub(crate) fn mark_problem(&mut self, note: i64, problem: Problem, mark: Mark) -> R<()> {
        let (state, head) = self.state(note)?;
        let text = encoding::decode(&state.content).map(|d| d.0);
        let mut parsed = self.parse(note, &state.path, text.as_deref())?;
        parsed.note.problem = problem;
        self.db
            .prepare_cached("UPDATE note SET gone=0,mtime=?,size=?,info=? WHERE id=?")?
            .execute(params![
                mark.0,
                mark.1 as i64,
                serde_json::to_string(&parsed.note)?,
                note
            ])?;
        let new_key = key(&state.path);
        let mut was = self.earlier_of(note)?;
        if !self.files.contains_key(&new_key) {
            self.take_name(&new_key, note, &mut was)?;
            self.save_was(note, &was)?;
            self.fresh_names = true;
            self.delta.names = true;
        }
        let row = Row {
            id: note,
            path: state.path,
            head,
            mtime: mark.0,
            size: mark.1,
            was,
            near: parsed.note.near,
            problem,
        };
        if names::own(&row.path) {
            self.delta.files.insert(id(&row.path).to_string());
        } else {
            self.delta.touched.insert(note);
        }
        self.files.insert(new_key, row);
        Ok(())
    }

    // ---- earlier names: each belongs to one note, the last that had it

    pub(crate) fn earlier_of(&self, note: i64) -> R<Vec<String>> {
        let mut query = self.db.prepare_cached("SELECT was FROM note WHERE id=?")?;
        let was: String = query.query_row([note], |r| r.get(0))?;
        let mut was: Vec<String> = serde_json::from_str(&was)?;
        // While it was gone, others may have taken some of them.
        was.retain(|p| {
            self.earlier.get(&key(p)).is_none_or(|owner| *owner == note)
                && !self.files.contains_key(&key(p))
        });
        Ok(was)
    }

    fn save_was(&mut self, note: i64, was: &[String]) -> R<()> {
        for path in was {
            self.earlier.insert(key(path), note);
        }
        self.db
            .prepare_cached("UPDATE note SET was=? WHERE id=?")?
            .execute(params![serde_json::to_string(was)?, note])?;
        Ok(())
    }

    /// `note` is called this now, so nobody has it as an earlier name any more.
    fn take_name(&mut self, name: &str, note: i64, was: &mut Vec<String>) -> R<()> {
        was.retain(|p| key(p) != name);
        let Some(owner) = self.earlier.remove(name).filter(|o| *o != note) else {
            return Ok(());
        };
        let Some(row) = self.files.values_mut().find(|r| r.id == owner) else {
            return Ok(());
        };
        row.was.retain(|p| key(p) != name);
        let rest = row.was.clone();
        self.save_was(owner, &rest)?;
        self.delta.touched.insert(owner);
        Ok(())
    }

    /// `note` was called this until now.
    pub(crate) fn keep_name(&mut self, path: &str, note: i64, was: &mut Vec<String>) -> R<()> {
        self.take_name(&key(path), note, was)?;
        was.push(path.into());
        Ok(())
    }

    /// After a note took over from another: its earlier names.
    pub(crate) fn set_was(&mut self, note: i64, was: Vec<String>) -> R<()> {
        self.save_was(note, &was)?;
        if let Some(row) = self.files.values_mut().find(|r| r.id == note) {
            row.was = was;
        }
        self.fresh_names = true;
        self.delta.names = true;
        self.delta.touched.insert(note);
        Ok(())
    }

    // ---- questions keep their ids, since reviews are logged by them

    fn keep_questions(&mut self, note: i64, new: Vec<Question>) -> R<()> {
        struct Old {
            id: i64,
            gone: bool,
            info: String,
            question: Question,
        }
        let mut old = vec![];
        {
            let mut query = self.db.prepare_cached(
                "SELECT id,gone,info FROM question WHERE note=? ORDER BY gone,id",
            )?;
            let mut rows = query.query([note])?;
            while let Some(row) = rows.next()? {
                let info: String = row.get(2)?;
                old.push(Old {
                    id: row.get(0)?,
                    gone: row.get(1)?,
                    question: serde_json::from_str(&info)?,
                    info,
                });
            }
        }
        if old.is_empty() && new.is_empty() {
            return Ok(());
        }
        old.sort_by_key(|o| (o.gone, o.question.at.map(|a| a[0]), o.id));
        // The same front, those that are there first; then those left over, place by place.
        let mut by_front: HashMap<&str, Vec<usize>> = HashMap::new();
        for (i, o) in old.iter().enumerate().rev() {
            by_front.entry(&o.question.front).or_default().push(i);
        }
        let mut found: Vec<Option<usize>> = new
            .iter()
            .map(|q| by_front.get_mut(&*q.front).and_then(Vec::pop))
            .collect();
        let used: BTreeSet<usize> = found.iter().flatten().copied().collect();
        let mut left = (0..old.len()).filter(|i| !old[*i].gone && !used.contains(i));
        for (q, found) in new.iter().zip(&mut found).filter(|x| x.1.is_none()) {
            let Some(i) = left.next() else { break };
            if old[i].question.back == q.back && old[i].question.kind == q.kind {
                *found = Some(i);
            }
        }
        let used: BTreeSet<usize> = found.iter().flatten().copied().collect();
        for (q, found) in new.iter().zip(&found) {
            let info = serde_json::to_string(q)?;
            match found.map(|i| &old[i]) {
                Some(o) if !o.gone && o.info == info => continue,
                Some(o) => self
                    .db
                    .prepare_cached("UPDATE question SET gone=0,info=? WHERE id=?")?
                    .execute(params![info, o.id])?,
                None => self
                    .db
                    .prepare_cached("INSERT INTO question(note,gone,info) VALUES(?,0,?)")?
                    .execute(params![note, info])?,
            };
            self.delta.stale.questions = true;
        }
        for (i, o) in old.iter().enumerate() {
            if !o.gone && !used.contains(&i) {
                self.db
                    .prepare_cached("UPDATE question SET gone=1 WHERE id=?")?
                    .execute([o.id])?;
                self.delta.stale.questions = true;
            }
        }
        Ok(())
    }

    // ---- telling the page

    /// What has changed since the last time, in order, at most 500 notes in each. `seq` is 0. Empty: nothing.
    pub fn take_events(&mut self, by: By) -> R<Vec<Changed>> {
        let mut delta = std::mem::take(&mut self.delta);
        let parts_file = delta.files.contains(".minna/parts");
        if delta.names {
            // A name that came or went can change where the references of others lead.
            let (old, new) = (&self.told_names, &self.names);
            for row in self
                .files
                .values()
                .filter(|r| !r.near.is_empty() && !names::own(&r.path))
            {
                let me = id(&row.path);
                if old.resolve_all(&row.near, me) != new.resolve_all(&row.near, me) {
                    delta.touched.insert(row.id);
                }
            }
            self.told_names = self.names.clone();
            delta.stale.questions = true;
        }
        let mut parts = None;
        if delta.names || parts_file {
            let now = self.parts_now()?;
            if now != self.parts {
                self.parts = now.clone();
                parts = Some(now);
            }
        }
        let index = delta
            .files
            .iter()
            .any(|f| key(f).starts_with(".minna/index"));
        let any =
            !delta.touched.is_empty() || !delta.renamed.is_empty() || !delta.removed.is_empty();
        if !any && delta.files.is_empty() && parts.is_none() && delta.stale == Stale::default() {
            return Ok(vec![]);
        }
        delta.stale.index |=
            index || (any && self.files.keys().any(|k| k.starts_with(".minna/index")));
        delta.stale.changes |= by != By::Index;

        let mut notes = vec![];
        for note in &delta.touched {
            if let Some(note) = one_note(&self.db, *note, &self.names)? {
                notes.push(note);
            }
        }
        let mut events = vec![];
        let mut rest = notes.into_iter().peekable();
        loop {
            let first = events.is_empty();
            if !first && rest.peek().is_none() {
                return Ok(events);
            }
            events.push(Changed {
                seq: 0,
                by,
                renamed: std::mem::take(&mut delta.renamed),
                removed: std::mem::take(&mut delta.removed),
                notes: rest.by_ref().take(500).collect(),
                files: std::mem::take(&mut delta.files).into_iter().collect(),
                parts: parts.take(),
                stale: std::mem::take(&mut delta.stale),
            });
        }
    }

    /// Everything is told again, for a page that was started without it.
    pub fn touch_all(&mut self) {
        let notes = self.files.values().filter(|r| !names::own(&r.path));
        self.delta.touched.extend(notes.map(|r| r.id));
        self.delta.names = true;
        self.parts = Default::default();
    }

    // ---- changing

    /// Edits, moves, removes and brings back. The disk is checked first, and nothing unseen is overwritten.
    /// Errors (busy, full, readonly, name, folder) mean that nothing has changed.
    pub fn put(&mut self, put: Put) -> R<Outcome> {
        self.here()?;
        let now = match put.note {
            Some(note) => {
                let (state, head) = self.state(note)?;
                if head != put.base {
                    return Ok(Outcome::Conflict);
                }
                Some(state)
            }
            None => None,
        };
        let live = now.as_ref().filter(|s| !s.gone);
        if put.to.gone {
            return match (put.note, live) {
                (Some(note), Some(live)) => self.put_away(note, live, put),
                _ => Ok(Outcome::Done(put.base)),
            };
        }
        let Some(live) = live else {
            return self.bring(put);
        };
        let mut put = put;
        let mut head = put.base;
        if put.to.path != live.path {
            match self.put_elsewhere(live, put)? {
                Outcome::Done(new) => head = new,
                other => return Ok(other),
            }
            if put.to.content == live.content {
                return Ok(Outcome::Done(head));
            }
            if head != put.base {
                // The move is done. The text is the second half of the same change.
                put.part_of = Some(self.change_of(head)?);
            }
        }
        if put.to.content == live.content {
            return Ok(Outcome::Done(head));
        }
        let path = match put.note {
            Some(note) => self.state(note)?.0.path,
            None => put.to.path.clone(),
        };
        self.save(path, Some(live.content.clone()), put)
    }

    fn put_away(&mut self, note: i64, live: &State, put: Put) -> R<Outcome> {
        let full = names::inside(&self.root, &live.path)?;
        // If the program stops before it is recorded, it was still not somebody else who did it.
        self.end_removal(&live.path)?;
        let row = self.begin(&live.path, None, &put)?;
        let content = live.content.clone();
        let result = wait::work(&full.clone(), move |go| {
            // What somebody writes just now must not go to the bin with it.
            let still = files::patiently(|| files::still(&full, &content, false))?;
            if still.is_some() {
                go.on()?;
                discard(&full)?;
            }
            Ok(still.is_some())
        });
        let Work::Done(result) = result else {
            // If it goes in the end, a look finds out.
            return Err(wait::late().into());
        };
        if !matches!(result, Ok(true)) {
            self.end(row)?;
        }
        if !result? {
            self.look_at(&live.path)?;
            return Ok(Outcome::Conflict);
        }
        self.step(7, &live.path)?;
        let to = State {
            gone: true,
            ..live.clone()
        };
        let put = Put {
            note: Some(note),
            to: &to,
            ..put
        };
        self.within(|c| {
            c.end(row)?;
            c.record(put, (0, 0))
        })
        .map(Outcome::Done)
    }

    /// A new note, or one that was gone.
    fn bring(&mut self, put: Put) -> R<Outcome> {
        let path = real_path(&self.root, &put.to.path)?;
        self.look_at(&path)?;
        if self.files.contains_key(&key(&path)) {
            return Ok(Outcome::Taken);
        }
        match self.save(path, None, put)? {
            // Somebody made the file in the same moment.
            Outcome::Conflict => Ok(Outcome::Taken),
            done => Ok(done),
        }
    }

    fn put_elsewhere(&mut self, live: &State, put: Put) -> R<Outcome> {
        if key(&put.to.path) == key(&live.path)
            && names::folder(&put.to.path) != names::folder(&live.path)
        {
            return self.respell(live, put);
        }
        let path = real_path(&self.root, &put.to.path)?;
        if path == live.path {
            return Ok(Outcome::Done(put.base));
        }
        let from = names::inside(&self.root, &live.path)?;
        let to = names::inside(&self.root, &path)?;
        if key(&path) != key(&live.path) {
            self.look_at(&path)?;
            if self.files.contains_key(&key(&path)) || is_there(&to) {
                return Ok(Outcome::Taken);
            }
        }
        let Some(disk) = read(&from)?.filter(|d| d.bytes == live.content) else {
            self.look_at(&live.path)?;
            return Ok(Outcome::Conflict);
        };
        wait::timed(&from.clone(), move |go| {
            go.on()?;
            files::patiently(|| files::move_new(&from, &to))
        })?;
        let to = State {
            path,
            ..live.clone()
        };
        let put = Put { to: &to, ..put };
        self.within(|c| c.record(put, disk.mark()))
            .map(Outcome::Done)
    }

    /// Other capitals in the name of a folder, which is the name of every note in it: all of them are one change.
    fn respell(&mut self, live: &State, put: Put) -> R<Outcome> {
        let from = names::inside(&self.root, &live.path)?;
        if read(&from)?.is_none_or(|d| d.bytes != live.content) {
            self.look_at(&live.path)?;
            return Ok(Outcome::Conflict);
        }
        let parts: Vec<&str> = put.to.path.split('/').collect();
        let (mut at, was, to) = (self.root.clone(), live.path.clone(), put.to.path.clone());
        let at = wait::timed(&from, move |go| {
            go.on()?;
            for (new, old) in to.split('/').zip(was.split('/')) {
                if new != old {
                    files::patiently(|| fs::rename(at.join(old), at.join(new)))?;
                }
                at.push(new);
            }
            Ok(at)
        })?;
        let new = |path: &str| {
            let mut same = true;
            let mut all: Vec<&str> = path.split('/').collect();
            let last = all.len() - 1;
            for (part, new) in all[..last].iter_mut().zip(&parts[..parts.len() - 1]) {
                same &= key(part) == key(new);
                if same {
                    *part = new;
                }
            }
            all.join("/")
        };
        let mut others: Vec<Row> = self.files.values().cloned().collect();
        // One that has not been read yet has nothing to record. The next look sees its name.
        others.retain(|r| Some(r.id) != put.note && r.head > 0 && new(&r.path) != r.path);
        // Somebody may have written there just now. Then the next look must see it.
        let disk = read(&at)?.filter(|d| d.bytes == live.content);
        let mark = disk.map_or(UNSURE, |d| d.mark());
        self.within(|c| {
            let to = State {
                path: put.to.path.clone(),
                ..live.clone()
            };
            let head = c.record(Put { to: &to, ..put }, mark)?;
            let change = Some(c.change_of(head)?);
            for row in others {
                let (state, base) = c.state(row.id)?;
                let to = State {
                    path: new(&row.path),
                    ..state
                };
                let one = Put {
                    note: Some(row.id),
                    base,
                    to: &to,
                    part_of: change,
                    ..put
                };
                c.record(one, (row.mtime, row.size))?;
            }
            Ok(Outcome::Done(head))
        })
    }
}

/// The path with its folder made, and written as the disk writes it: "the HOUSE/x" when "The house" is there.
pub(crate) fn real_path(root: &Path, path: &str) -> R<String> {
    let full = names::inside(root, path)?;
    let name = names::leaf(path);
    let Some(parent) = full.parent() else {
        return Err(fail(Code::Name, format!("no name: {path:?}")));
    };
    fs::create_dir_all(parent)?;
    let parent = fs::canonicalize(parent)?;
    let folder = parent
        .strip_prefix(root)
        .map_err(|_| fail(Code::Name, "leads out of the folder"))?;
    let mut parts: Vec<_> = folder
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    parts.push(name.into());
    Ok(parts.join("/"))
}

/// None: no such file. Errors are for files that are there but cannot be read just now.
pub(crate) fn read(path: &Path) -> io::Result<Option<OnDisk>> {
    match files::patiently(|| files::read(path)) {
        Ok(disk) => Ok(Some(disk)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// To the bin. Where there is none (a network drive, a very long path) the file is just removed: the history has its text.
#[cfg(not(test))]
pub(crate) fn discard(path: &Path) -> io::Result<()> {
    if files::bin(path).is_err() && is_there(path) {
        files::patiently(|| fs::remove_file(path))?;
    }
    Ok(())
}
/// Tests remove thousands of files. Only the one in `files.rs` that is about the bin uses it.
#[cfg(test)]
pub(crate) fn discard(path: &Path) -> io::Result<()> {
    files::patiently(|| fs::remove_file(path))
}

// ---- for the reading side

/// How a note is now, and its head. Also for a gone one.
pub fn state(db: &Connection, note: i64) -> R<(State, i64)> {
    let mut query = db.prepare_cached("SELECT path,gone,content,head FROM note WHERE id=?")?;
    let state = query.query_row([note], |r| {
        let state = State {
            path: r.get(0)?,
            gone: r.get(1)?,
            content: r.get(2)?,
        };
        Ok((state, r.get(3)?))
    })?;
    Ok(state)
}

/// A note for the page, from what `info` holds.
pub(crate) fn fill(info: &str, path: &str, head: i64, was: &[String], names: &Names) -> R<Note> {
    let mut note: Note = serde_json::from_str(info)?;
    note.id = id(path).into();
    note.head = head;
    note.near = names.resolve_all(&note.near, &note.id);
    note.was = was.iter().map(|p| id(p).to_string()).collect();
    Ok(note)
}

fn one_note(db: &Connection, note: i64, names: &Names) -> R<Option<Note>> {
    let mut query =
        db.prepare_cached("SELECT info,path,head,was FROM note WHERE id=? AND gone=0")?;
    let row: Option<(String, String, i64, String)> = query
        .query_row([note], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .optional()?;
    match row {
        Some((info, path, head, was)) if !names::own(&path) => fill(
            &info,
            &path,
            head,
            &serde_json::from_str::<Vec<_>>(&was)?,
            names,
        )
        .map(Some),
        _ => Ok(None),
    }
}

/// The bytes that `new` replaced: old = new[..pre] + mid + new[len-suf..].
pub fn patch<'a>(old: &'a [u8], new: &[u8]) -> (usize, usize, &'a [u8]) {
    let pre = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[pre..].iter().rev().zip(new[pre..].iter().rev());
    let suf = tail.take_while(|(a, b)| a == b).count();
    (pre, suf, &old[pre..old.len() - suf])
}

/// None: the numbers do not fit, so the history is damaged.
pub fn unpatch(new: &[u8], pre: usize, suf: usize, mid: &[u8]) -> Option<Vec<u8>> {
    let end = new.len().checked_sub(suf)?;
    Some([new.get(..pre)?, mid, &new[end..]].concat())
}

#[cfg(test)]
pub use tests::Test;
#[cfg(test)]
#[path = "notes_test.rs"]
pub mod tests;
