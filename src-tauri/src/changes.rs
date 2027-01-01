//! What was done to the notes: runs, the list of changes, undo, history.
//! Notes are only changed with `Core::put`, which gives the new version and checks the disk.

use crate::{
    encoding, format,
    names::{self, Names},
    notes::{self, Author, Outcome, Put, State, unpatch},
    pictures,
    store::Core,
    types::{
        Back, Between, By, Change, Changes, Code, Did, Note, Piece, R, Refused, Undone, UndoneOne,
        Unkept, Version, fail,
    },
};
use rusqlite::{Connection, OptionalExtension};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// The list ends after this many, but never in the middle of a run: what is not listed cannot be undone.
const MOST_CHANGES: usize = 500;
const MOST_PIECES: usize = 20;
const MOST_LETTERS: usize = 4000;
/// What comes sooner after another is one step with it: a program that saves twice, or a file that is seen half written.
pub(crate) const CLOSE: i64 = 10 * 1000;
/// How long after a change its reason may come, when it is not in the same run.
const LATE: i64 = 60 * 60 * 1000;

// ---------------------------------------------------------------- states

/// One note's part of a change: how it was before, and after. A note that did not exist is `gone` with no text.
#[derive(Clone, Debug)]
struct Part {
    note: i64,
    before: State,
    after: State,
    /// Somebody else changed the note in between, so the two do not belong together.
    mixed: bool,
}

fn missing(what: &str) -> crate::types::CoreError {
    fail(Code::Missing, format!("no such {what}"))
}

fn state(db: &Connection, note: i64) -> R<State> {
    Ok(notes::state(db, note)?.0)
}

struct Step {
    id: i64,
    change: i64,
    before: State,
    after: State,
}

/// The versions of a note, newest first, back to and with `oldest`.
fn walk(db: &Connection, note: i64, oldest: i64, mut each: impl FnMut(Step) -> bool) -> R<()> {
    let mut after = state(db, note)?;
    let mut query = db.prepare_cached(
        "SELECT id,change,old_path,old_gone,pre,suf,mid FROM version WHERE note=? AND id>=? ORDER BY id DESC",
    )?;
    let mut rows = query.query([note, oldest])?;
    while let Some(row) = rows.next()? {
        let path: Option<String> = row.get(2)?;
        let (pre, suf): (i64, i64) = (row.get(4)?, row.get(5)?);
        let content = unpatch(
            &after.content,
            pre as usize,
            suf as usize,
            row.get_ref(6)?.as_blob().unwrap_or(&[]),
        )
        .ok_or_else(|| {
            fail(
                Code::Inside,
                format!("the history of note {note} does not fit"),
            )
        })?;
        let before = State {
            gone: path.is_none() || row.get(3)?,
            path: path.unwrap_or_else(|| after.path.clone()),
            content,
        };
        let step = Step {
            id: row.get(0)?,
            change: row.get(1)?,
            before: before.clone(),
            after: std::mem::replace(&mut after, before),
        };
        if !each(step) {
            break;
        }
    }
    Ok(())
}

/// The parts of these changes. One walk through each note, however many of its changes are asked for.
fn parts(db: &Connection, changes: &[i64]) -> R<HashMap<i64, Vec<Part>>> {
    // For each note: change to its first and last version.
    let mut wanted: BTreeMap<i64, HashMap<i64, (i64, i64)>> = BTreeMap::new();
    let mut query = db.prepare_cached(
        "SELECT note,min(id),max(id) FROM version WHERE change=? GROUP BY note ORDER BY min(id)",
    )?;
    for change in changes {
        let mut rows = query.query([change])?;
        while let Some(row) = rows.next()? {
            let spans = wanted.entry(row.get(0)?).or_default();
            spans.insert(*change, (row.get(1)?, row.get(2)?));
        }
    }
    let mut out: HashMap<i64, Vec<Part>> = HashMap::new();
    for (note, spans) in wanted {
        let oldest = spans.values().map(|s| s.0).min().unwrap_or(0);
        let mut open: HashMap<i64, Part> = HashMap::new();
        walk(db, note, oldest, |step| {
            for (change, part) in &mut open {
                part.mixed |= *change != step.change;
            }
            let Some((first, last)) = spans.get(&step.change) else {
                return true;
            };
            if step.id == *last {
                let part = Part {
                    note,
                    before: step.before.clone(),
                    after: step.after,
                    mixed: false,
                };
                open.insert(step.change, part);
            }
            if step.id == *first
                && let Some(mut part) = open.remove(&step.change)
            {
                part.before = step.before;
                out.entry(step.change).or_default().push(part);
            }
            true
        })?;
    }
    Ok(out)
}

fn text(state: &State) -> String {
    encoding::text(&state.content)
}

/// What can be read of it now: nothing when it is gone.
fn there(state: &State) -> String {
    Some(state).filter(|s| !s.gone).map_or(String::new(), text)
}

/// The undo that holds, if this change is undone now: the one to undo to have it back. For an undo the same: is what it
/// undid there again?
///
/// Each undo in the tree under a change turned it the other way, whichever of them it was made of: an old one that was
/// done again can be undone after a newer one was. So the newest tells how it is now, by how deep it lies.
pub(crate) fn undone(db: &Connection, change: i64) -> R<Option<i64>> {
    let (newest, is_undone) = newest(db, change)?;
    Ok(is_undone.then_some(newest))
}
/// The last that was done to it, or the change itself, and whether it is undone now.
fn newest(db: &Connection, change: i64) -> R<(i64, bool)> {
    let mut above = db.prepare_cached(
        "SELECT undoes FROM version WHERE change=?1 AND undoes IS NOT NULL
         UNION ALL SELECT undoes FROM picture_change WHERE id=?1 AND undoes IS NOT NULL LIMIT 1",
    )?;
    let mut below = db.prepare_cached(
        "SELECT change FROM version WHERE undoes=?1
         UNION SELECT id FROM picture_change WHERE undoes=?1 AND done=1",
    )?;
    let (mut top, mut odd) = (change, false);
    while let Some(of) = above.query_row([top], |r| r.get(0)).optional()? {
        (top, odd) = (of, !odd);
    }
    let mut newest = (top, false);
    let mut all = vec![newest];
    while let Some((id, odd)) = all.pop() {
        newest = newest.max((id, odd));
        for by in below.query_map([id], |r| r.get(0))? {
            all.push((by?, !odd));
        }
    }
    Ok((newest.0, newest.1 != odd))
}

// ---------------------------------------------------------------- parts of a change

/// What has been undone of a change that is not undone as a whole. The id of a part is that of the change and `what`:
/// `47:9f3a.0` is a paragraph, and `47@123` all that came after version 123 (or row 123 in `picture_step`).
#[derive(Clone, Default)]
pub(crate) struct Taken {
    /// `what` of each, and the undo that holds.
    parts: BTreeMap<String, i64>,
}

impl Taken {
    pub(crate) fn of(db: &Connection, change: i64) -> R<Taken> {
        let mut query = db.prepare_cached("SELECT id,what FROM part WHERE change=?")?;
        let rows = query.query_map([change], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut parts = BTreeMap::new();
        for row in rows {
            let (id, what): (i64, String) = row?;
            if let Some(by) = undone(db, id)? {
                parts.insert(what, by);
            }
        }
        Ok(Taken { parts })
    }
    fn paragraphs(&self) -> bool {
        self.parts.keys().any(|what| what.starts_with(':'))
    }
    /// Which of these are undone.
    fn which(&self, names: &[String]) -> Vec<bool> {
        let undone = |what| self.parts.contains_key(what);
        names.iter().map(undone).collect()
    }
    /// The step that is the last one now, and the undo that made it that.
    pub(crate) fn step(&self) -> Option<(i64, i64)> {
        let steps = self
            .parts
            .iter()
            .filter_map(|(what, by)| Some((what.strip_prefix('@')?.parse().ok()?, *by)));
        steps.min()
    }
}

/// The row of a part, made when it is first wanted.
pub(crate) fn part(core: &Core, change: i64, what: &str) -> R<i64> {
    let known = core
        .db
        .prepare_cached("SELECT id FROM part WHERE change=? AND what=?")?
        .query_row(rusqlite::params![change, what], |r| r.get(0))
        .optional()?;
    if let Some(id) = known {
        return Ok(id);
    }
    let id = core.number()?;
    core.db
        .prepare_cached("INSERT INTO part(id,change,what) VALUES(?,?,?)")?
        .execute(rusqlite::params![id, change, what])?;
    Ok(id)
}

/// The change and the part that this undo is about, if it is of a part, or an undo of such an undo.
fn part_of(db: &Connection, undo: i64) -> R<Option<(i64, String)>> {
    let mut part = db.prepare_cached("SELECT change,what FROM part WHERE id=?")?;
    let mut undoes = db.prepare_cached(
        "SELECT undoes FROM version WHERE change=? AND undoes IS NOT NULL LIMIT 1",
    )?;
    let mut id = undo;
    while let Some(of) = undoes.query_row([id], |r| r.get(0)).optional()? {
        id = of;
        if let Some(found) = part
            .query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?
        {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

/// `what` of each piece: the same as long as it says the same.
fn named(pieces: &[(Option<String>, Option<String>)]) -> Vec<String> {
    let mut seen: HashMap<u64, usize> = HashMap::new();
    let one = |(old, new): &(Option<String>, Option<String>)| {
        let hash = names::hash(format!("{old:?}{new:?}").as_bytes());
        let n = seen.entry(hash).or_default();
        *n += 1;
        format!(":{hash:x}.{}", *n - 1)
    };
    pieces.iter().map(one).collect()
}

/// The versions in the middle of a change, oldest first, with their times, and whether one can go back to them: not to
/// when the note was gone.
fn steps(db: &Connection, change: i64, note: i64) -> R<Vec<(i64, i64, bool)>> {
    let mut query = db.prepare_cached(
        "SELECT id,at,old_gone FROM version WHERE change=? AND note=? ORDER BY id",
    )?;
    let rows = query.query_map([change, note], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let all: Vec<(i64, i64, bool)> = rows.collect::<Result<_, _>>()?;
    let between = all.windows(2).filter(|w| w[1].1 - w[0].1 >= CLOSE);
    Ok(between.map(|w| (w[0].0, w[0].1, !w[1].2)).collect())
}

/// One note's part of a change, some of which is undone.
struct Partly<'a> {
    part: &'a Part,
    /// Paragraphs that came from other notes in the same run.
    moved: HashSet<&'a str>,
    left: &'a Left,
}

impl Partly<'_> {
    /// After the last step that is not undone.
    fn step(&self, db: &Connection, taken: &Taken) -> R<State> {
        match taken.step() {
            Some((version, _)) => version_state(db, self.part.note, version),
            None => Ok(self.part.after.clone()),
        }
    }

    /// Can this paragraph be undone alone, or done again, in the note as it is `now`? None: there is no such paragraph.
    fn alone(&self, db: &Connection, taken: &Taken, what: &str, now: &str) -> R<Option<bool>> {
        let [before, after] =
            [&self.part.before, &self.step(db, taken)?].map(|s| encoding::text(&s.content));
        let pieces = format::pieces(&before, &after, &self.moved);
        let names = named(&pieces);
        let undone = taken.which(&names);
        let Some(i) = names.iter().position(|n| n == what) else {
            return Ok(None);
        };
        let alone = format::alone(&before, &after, &self.moved, &pieces, &undone)(i);
        let note = self.part.note;
        Ok(Some(
            alone && !self.left.loses(db, note, &pieces[i], undone[i], now)?,
        ))
    }

    /// Are no words gone or doubled with that undone? A step may have words twice that one paragraph less took care of.
    fn keeps(&self, db: &Connection, taken: &Taken) -> R<bool> {
        let [before, after] =
            [&self.part.before, &self.step(db, taken)?].map(|s| encoding::text(&s.content));
        let pieces = format::pieces(&before, &after, &self.moved);
        let undone = taken.which(&named(&pieces));
        Ok(format::keeps(&before, &after, &pieces, &undone))
    }

    /// How the note is when that is undone, if nobody has touched it since. None: that cannot be. And whether nothing is left.
    fn state(&self, db: &Connection, taken: &Taken) -> R<(Option<State>, bool)> {
        let to = self.step(db, taken)?;
        if !taken.paragraphs() {
            return Ok((Some(to), false));
        }
        if to.gone || self.part.before.gone {
            return Ok((None, false));
        }
        let [Some((before, _)), Some((after, how))] =
            [&self.part.before, &to].map(|s| encoding::decode(&s.content))
        else {
            return Ok((None, false));
        };
        let names = named(&format::pieces(&before, &after, &self.moved));
        let which: Vec<usize> = (0..names.len())
            .filter(|i| taken.parts.contains_key(&names[*i]))
            .collect();
        // Front matter is not among them, so it stays as it is when that was changed too.
        let whole = which.len() == names.len() && !which.is_empty();
        if whole && format::same_front(&before, &after) {
            return Ok((Some(self.part.before.clone()), true));
        }
        let content = format::without(&before, &after, &self.moved, &which);
        let content = content.map(|t| encoding::encode(&t, how));
        Ok((content.map(|content| State { content, ..to }), false))
    }
}

// ---------------------------------------------------------------- the list

/// What one change did, seen as one note: a move with new text is an old note that went and a new one that came.
struct Shown<'a> {
    kind: Did,
    from: Option<&'a State>,
    to: &'a Part,
}

fn shown(parts: &[Part]) -> Option<Shown<'_>> {
    let notes = || parts.iter().filter(|p| !names::own(&p.after.path));
    let came = notes().find(|p| p.before.gone && !p.after.gone);
    let went = notes().find(|p| !p.before.gone && p.after.gone);
    let renamed =
        notes().find(|p| !p.before.gone && !p.after.gone && p.before.path != p.after.path);
    let as_ = |kind, from, to| Some(Shown { kind, from, to });
    match (renamed, went, came) {
        (Some(p), ..) => as_(Did::Moved, Some(&p.before), p),
        (_, Some(old), Some(new)) => as_(Did::Moved, Some(&old.before), new),
        (_, Some(p), _) => as_(Did::Removed, None, p),
        (_, _, Some(p)) => as_(Did::New, None, p),
        _ => {
            let p = notes().find(|p| !p.after.gone && p.before.content != p.after.content)?;
            as_(Did::Edited, Some(&p.before), p)
        }
    }
}

pub fn changes(db: &Connection, since: i64, by: Option<&str>) -> R<Changes> {
    let now = db.unchecked_transaction()?;
    let db: &Connection = &now;
    let authors = match by {
        Some("app") => "'user'",
        Some("outside") => "'outside'",
        _ => "'user','outside'",
    };
    let mut query = db.prepare(&format!(
        "SELECT v.change, max(v.at), max(v.run), min(v.author), min(v.at) FROM version v JOIN note n ON n.id=v.note
         WHERE v.author IN ({authors}) AND v.at>=? AND {}
         GROUP BY v.change ORDER BY max(v.id) DESC",
        names::NOT_OWN,
    ))?;
    let mut rows = query.query([since])?;
    let mut found: Vec<(i64, i64, i64, String, i64)> = vec![];
    let mut out = Changes::default();
    while let Some(r) = rows.next()? {
        let run = r.get(2)?;
        if found.len() >= MOST_CHANGES && found.last().is_some_and(|f| f.2 != run) {
            out.more = true;
            break;
        }
        found.push((r.get(0)?, r.get(1)?, run, r.get(3)?, r.get(4)?));
    }
    let ids: Vec<i64> = found.iter().map(|f| f.0).collect();
    let mut all = parts(db, &ids)?;
    let runs: BTreeSet<i64> = found
        .iter()
        .filter(|f| f.3 == "outside")
        .map(|f| f.2)
        .collect();
    let left = left_behind(db, &runs)?;
    let reasons = reasons(db, found.iter().map(|f| f.4).min().unwrap_or(0))?;
    let names = Names::load(db)?;
    let by_name = by_name(&reasons);
    let mut leads: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, r) in reasons.iter().enumerate() {
        if let Some(id) = names.resolve(&r.note) {
            leads.entry(id).or_default().push(i);
        }
    }
    let plugins = plugins(db)?;
    // For each note in a run its changes, newest first, since each may have a reason of its own.
    let mut same: HashMap<(i64, i64), Vec<i64>> = HashMap::new();
    for (change, _, run, ..) in &found {
        if let Some(what) = all.get(change).and_then(|p| shown(p)) {
            same.entry((what.to.note, *run)).or_default().push(*change);
        }
    }
    for (change, at, run, author, began) in found {
        let Some(mut parts) = all.remove(&change) else {
            continue;
        };
        let main = shown(&parts).filter(|w| author == "outside" && !w.to.mixed);
        let undone = undone(db, change)?;
        let whole = main.as_ref().map(|w| w.to.after.clone());
        let (taken, steps, back) = match main.map(|w| w.to.note) {
            Some(note) => taken_back(db, change, note, &mut parts)?,
            None => Default::default(),
        };
        let Some(what) = shown(&parts) else { continue };
        let note = what.to.note;
        let current = state(db, note)?;
        let info: String = db
            .prepare_cached("SELECT info FROM note WHERE id=?")?
            .query_row([note], |r| r.get(0))?;
        let info: Note = serde_json::from_str(&info)?;
        let id = names::id(&current.path).to_string();
        let from = what.from.map(|s| names::id(&s.path).to_string());
        let mut one = Change {
            id: change.to_string(),
            run,
            at,
            by: if author == "outside" {
                By::Outside
            } else {
                By::App
            },
            title: info.title,
            kind: what.kind,
            from: from.clone().filter(|_| what.kind == Did::Moved),
            pieces: vec![],
            cut: false,
            why: String::new(),
            plugin: plugins.get(&run).cloned(),
            undone: undone.map(|by| by.to_string()),
            terminal: false,
            wrote: String::new(),
            note: id,
            picture: None,
            began: Some(began).filter(|b| at - b >= CLOSE),
            steps,
            back,
            strays: vec![],
        };
        let left = left.get(&run);
        let current = there(&current);
        if let (Some(left), Some(whole)) = (left, whole)
            && (undone.is_some() || one.back.is_some())
        {
            let to = if undone.is_some() {
                &what.to.before
            } else {
                &what.to.after
            };
            let (whole, to) = (there(&whole), there(to));
            for id in left.strays(db, note, [&whole, &to], true, &current, true)? {
                if self::undone(db, id)?.is_none() {
                    one.strays.push(id.to_string());
                }
            }
        }
        if what.kind == Did::New {
            let n = format::parse(names::id(&what.to.after.path), &text(&what.to.after), "").note;
            let mut told = [n.gist, n.start, n.title].into_iter();
            one.wrote = told.find(|s| !s.is_empty()).unwrap_or_default();
        }
        if let Some(before) = what.from {
            let from = |p: &str| {
                let (from, owner, of) = left?.paragraphs.get(p)?;
                (*owner != change && *of != note).then(|| from.clone())
            };
            let loses = |piece: &format::Changed, undone| match left {
                Some(left) => left.loses(db, note, piece, undone, &current),
                None => Ok(false),
            };
            let part = (one.by == By::Outside && !what.to.mixed && !what.to.before.gone)
                .then_some((change, &taken));
            (one.pieces, one.cut) = pieces(
                &text(before),
                &text(&what.to.after),
                &current,
                from,
                part,
                loses,
            )?;
        }
        if one.by == By::Outside && one.plugin.is_none() {
            let mut ours = named_so(&by_name, [Some(&one.note), from.as_ref()]);
            ours.extend(leads.get(one.note.as_str()).into_iter().flatten());
            let ours = ours.iter().map(|i| &reasons[*i]);
            let turns = &same[&(note, run)];
            let after = turns.iter().take_while(|c| **c != change).count();
            one.why = why(ours, run, at, turns.len() - 1 - after, after == 0);
        }
        out.list.push(one);
    }
    if by != Some("app") {
        add_pictures(db, since, &mut out)?;
    }
    for one in &mut out.list {
        let by = one.undone.as_ref().and_then(|by| by.parse().ok());
        one.terminal = by.map_or(Ok(false), |by| is_from_terminal(db, by))?;
    }
    Ok(out)
}

/// Whose run it was, when it was a plugin's.
fn plugins(db: &Connection) -> R<HashMap<i64, String>> {
    let mut query = db.prepare_cached("SELECT run,plugin FROM plugin_run")?;
    let all = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(all.collect::<Result<_, _>>()?)
}

/// What has been undone of a change by itself, the steps one can go back to, and the last one of them that was gone back to.
/// Then `parts` are as if the change had ended there.
fn taken_back(
    db: &Connection,
    change: i64,
    note: i64,
    parts: &mut Vec<Part>,
) -> R<(Taken, Vec<Between>, Option<Back>)> {
    let taken = Taken::of(db, change)?;
    let mut all = steps(db, change, note)?;
    let mut back = None;
    if let Some((version, by)) = taken.step()
        && let Some(i) = all.iter().position(|s| s.0 == version)
    {
        back = Some(Back {
            at: all[i].1,
            by: by.to_string(),
        });
        all.truncate(i);
        let mut then = parts.clone();
        for p in then.iter_mut().filter(|p| p.note == note) {
            p.after = version_state(db, note, version)?;
        }
        if shown(&then).is_some_and(|w| w.to.note == note) {
            *parts = then;
        }
    }
    let between = |s: &(i64, i64, bool)| Between {
        id: s.2.then(|| format!("{change}@{}", s.0)),
        at: s.1,
    };
    Ok((taken, all.iter().map(between).collect(), back))
}

/// What was done to pictures, in its place among the notes: a run is still whole.
fn add_pictures(db: &Connection, since: i64, out: &mut Changes) -> R<()> {
    let notes = std::mem::take(&mut out.list);
    let runs: HashSet<i64> = notes.iter().map(|c| c.run).collect();
    // What is older than the last note is left out if older notes are.
    let from = notes.last().filter(|_| out.more).map_or(0, |c| c.at);
    let mut found = vec![];
    for c in pictures::list(db, since)? {
        let left_out = c.at < from && !runs.contains(&c.run);
        let last: Option<&pictures::Change> = found.last();
        if left_out || (found.len() >= MOST_CHANGES && last.is_some_and(|l| l.run != c.run)) {
            out.more = true;
            break;
        }
        found.push(c);
    }
    let reasons = reasons(db, found.iter().map(|c| c.at).min().unwrap_or(i64::MAX))?;
    let by_name = by_name(&reasons);
    let plugins = plugins(db)?;
    let mut notes = notes.into_iter().peekable();
    for c in found {
        let began = pictures::began(db, c.id)?;
        let (c, steps, back) = pictures::partly(db, c)?;
        let Some(kind) = c.kind() else { continue };
        while let Some(note) = notes.next_if(|n| n.at >= c.at) {
            out.list.push(note);
        }
        let path = c.path().to_string();
        let from = c.old.as_ref().map(|s| s.path.clone());
        let from = from.filter(|_| kind == Did::Moved);
        let ours = named_so(&by_name, [Some(&path), from.as_ref()]);
        out.list.push(Change {
            id: c.id.to_string(),
            run: c.run,
            at: c.at,
            by: By::Outside,
            title: names::leaf(&path).to_string(),
            kind,
            pieces: vec![],
            cut: false,
            why: match plugins.get(&c.run) {
                Some(_) => String::new(),
                None => why(ours.iter().map(|i| &reasons[*i]), c.run, c.at, 0, true),
            },
            plugin: plugins.get(&c.run).cloned(),
            undone: undone(db, c.id)?.map(|by| by.to_string()),
            terminal: false,
            wrote: String::new(),
            picture: Some(c.kept(db)?),
            began,
            steps,
            back,
            from,
            note: path,
            strays: vec![],
        });
    }
    out.list.extend(notes);
    let (count, some) = pictures::unkept(db)?;
    out.unkept = (count > 0).then_some(Unkept { count, some });
    Ok(())
}

/// Which reasons are about which name, since there may be a thousand of them, and as many changes.
fn by_name(reasons: &[Reason]) -> HashMap<String, Vec<usize>> {
    let mut by: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, r) in reasons.iter().enumerate() {
        by.entry(names::key(&r.note)).or_default().push(i);
    }
    by
}
/// Those about any of these names, in their order and each once.
fn named_so(by: &HashMap<String, Vec<usize>>, ids: [Option<&String>; 2]) -> BTreeSet<usize> {
    let found = ids.into_iter().flatten();
    let found = found.filter_map(|id| by.get(&names::key(id)));
    found.flatten().copied().collect()
}

/// The reasons written in the same run, in their order: the first change to a note (`turn` 0) has the first, and the
/// `last` one has all that are left, since what is done close together is one change. Else the first one soon after.
fn why<'a>(
    reasons: impl Iterator<Item = &'a Reason> + Clone,
    run: i64,
    at: i64,
    turn: usize,
    last: bool,
) -> String {
    let in_run = reasons.clone().filter(|r| r.run == run);
    let in_run: Vec<&str> = in_run.map(|r| r.why.as_str()).collect();
    if let Some(end) = in_run.len().checked_sub(1) {
        let from = turn.min(end);
        return in_run[from..=if last { end } else { from }].join(" ");
    }
    let soon = |r: &&Reason| (at..at + LATE).contains(&r.at);
    let found = reasons.clone().find(soon);
    found.map_or(String::new(), |r| r.why.clone())
}

fn pieces(
    before: &str,
    after: &str,
    now: &str,
    from: impl Fn(&str) -> Option<String>,
    part: Option<(i64, &Taken)>,
    loses: impl Fn(&format::Changed, bool) -> R<bool>,
) -> R<(Vec<Piece>, bool)> {
    let own = format::paragraphs(after);
    let moved: HashSet<&str> = own
        .iter()
        .map(|p| p.1)
        .filter(|p| from(p).is_some())
        .collect();
    let mut places: HashMap<&str, usize> = HashMap::new();
    for (at, p) in format::paragraphs(now) {
        places.entry(p).or_insert(at);
    }
    let mut cut = false;
    let mut out = vec![];
    let all = format::pieces(before, after, &moved);
    // Not when it is the only one.
    let part = part.filter(|_| all.len() > 1);
    let names = part.map_or(vec![], |_| named(&all));
    let undone = part.map_or(vec![], |p| p.1.which(&names));
    let alone = format::alone(before, after, &moved, &all, &undone);
    for (i, (old, new)) in all.iter().cloned().enumerate() {
        if out.len() == MOST_PIECES {
            cut = true;
            break;
        }
        let id = match part {
            Some(p) if alone(i) && !loses(&all[i], undone[i])? => {
                Some(format!("{}{}", p.0, names[i]))
            }
            _ => None,
        };
        let mut short = |s: String| {
            let some = format::cut(&s, MOST_LETTERS);
            cut |= some.len() < s.len();
            some.to_string()
        };
        out.push(Piece {
            at: new.as_ref().and_then(|p| {
                let at = *places.get(p.as_str())?;
                let start = format::units(&now[..at]);
                Some([start, start + format::units(p)])
            }),
            from: new.as_ref().and_then(|p| from(p)),
            id,
            undone: part.and_then(|p| Some(p.1.parts.get(&names[i])?.to_string())),
            before: old.map(&mut short),
            after: new.map(&mut short),
        });
    }
    // When every paragraph is undone, this is what is left of it.
    if !cut && !out.is_empty() && out.iter().all(|p| p.undone.is_some()) {
        let left = |(before, after)| Piece {
            before,
            after,
            ..Piece::default()
        };
        out.extend(format::front_pieces(before, after).into_iter().map(left));
    }
    Ok((out, cut))
}

/// What went from one note to another in a run.
#[derive(Default)]
struct Left {
    /// Paragraphs that left a note, with its id, the change and the row of the note. Short ones are left out, since two notes may well both
    /// say "Yes."
    paragraphs: HashMap<String, (String, i64, i64)>,
    /// Words that left some notes and came to others, also when they stand in another way there: which changes, and
    /// whether they came with that. As in `format::known`, with these `short` lines.
    words: HashMap<u64, Vec<(i64, bool)>>,
    short: HashSet<u64>,
    /// The notes of each change.
    notes: HashMap<i64, Vec<i64>>,
}

impl Left {
    /// `from` and `to`: what goes from this note, and what comes instead, or is that `done` already in the text it has `now`?
    /// When words that go are in no other note either, the changes to have them back with: when they `came` here in the
    /// run, those that took them away elsewhere, else those that brought them there.
    fn strays(
        &self,
        db: &Connection,
        note: i64,
        [from, to]: [&str; 2],
        came: bool,
        now: &str,
        done: bool,
    ) -> R<BTreeSet<i64>> {
        let known = |t: &str| format::known(t, &self.short);
        // The other changes that these words went to or came from.
        let others = |phrase: &u64| -> Vec<i64> {
            let all = self.words.get(phrase).into_iter().flatten();
            all.filter(|(id, to)| *to != came && !self.notes[id].contains(&note))
                .map(|o| o.0)
                .collect()
        };
        let mut out = BTreeSet::new();
        let mut goes = known(from);
        goes.retain(|phrase, _| !others(phrase).is_empty());
        if goes.is_empty() {
            return Ok(out);
        }
        let (comes, now) = (known(to), known(now));
        let many = |of: &format::Phrases, phrase| of.get(phrase).copied().unwrap_or(0);
        let mut texts: HashMap<i64, format::Phrases> = HashMap::new();
        'phrases: for (phrase, n) in &goes {
            let less = n - many(&comes, phrase);
            if less <= 0 || many(&now, phrase) > if done { 0 } else { less } {
                continue;
            }
            let others = others(phrase);
            for other in others.iter().flat_map(|change| &self.notes[change]) {
                if !texts.contains_key(other) {
                    texts.insert(*other, known(&there(&state(db, *other)?)));
                }
                if many(&texts[other], phrase) > 0 {
                    continue 'phrases;
                }
            }
            out.extend(others);
        }
        Ok(out)
    }

    /// Would words that went from one note to another be in neither, if this piece is undone alone, or done again?
    fn loses(
        &self,
        db: &Connection,
        note: i64,
        (old, new): &format::Changed,
        undone: bool,
        now: &str,
    ) -> R<bool> {
        let [old, new] = [old, new].map(|s| s.as_deref().unwrap_or(""));
        let [from, to] = if undone { [old, new] } else { [new, old] };
        let strays = self.strays(db, note, [from, to], !undone, now, false)?;
        Ok(!strays.is_empty())
    }
}

/// For each run.
fn left_behind(db: &Connection, runs: &BTreeSet<i64>) -> R<HashMap<i64, Left>> {
    let mut out = HashMap::new();
    for run in runs {
        let mut query = db.prepare_cached(
            "SELECT DISTINCT change FROM version WHERE run=? AND author='outside'",
        )?;
        let rows = query.query_map([run], |r| r.get(0))?;
        let ids: Vec<i64> = rows.collect::<Result<_, _>>()?;
        if ids.len() < 2 {
            continue;
        }
        let all = parts(db, &ids)?;
        let mut left = Left::default();
        // Of each change, what is only on one side.
        let mut differ: Vec<(i64, [Vec<String>; 2])> = vec![];
        for (change, parts) in &all {
            let parts = parts.iter().filter(|p| !names::own(&p.before.path));
            let sides: Vec<[String; 2]> = parts
                .clone()
                .map(|p| [&p.before, &p.after].map(there))
                .collect();
            let all = |side: usize| sides.iter().flat_map(move |t| format::paragraphs(&t[side]));
            let [had, has] = [0, 1].map(|side| all(side).map(|p| p.1).collect::<HashSet<_>>());
            for (p, [was, _]) in parts.clone().zip(&sides) {
                left.notes.entry(*change).or_default().push(p.note);
                for (_, para) in format::paragraphs(was) {
                    if para.chars().count() >= 20 && !has.contains(para) {
                        let from = names::id(&p.before.path).to_string();
                        left.paragraphs
                            .insert(para.to_string(), (from, *change, p.note));
                    }
                }
            }
            let only = |side, other: &HashSet<&str>| -> Vec<String> {
                let all = all(side).map(|p| p.1).filter(|p| !other.contains(p));
                all.map(|p| p.to_string()).collect()
            };
            let sides = [only(0, &has), only(1, &had)];
            differ.push((*change, sides));
        }
        // When nothing went, nothing went elsewhere: many notes that are new take no time.
        if differ.iter().any(|(_, sides)| !sides[0].is_empty()) {
            let texts = differ.iter().flat_map(|(_, sides)| sides).flatten();
            left.short = texts.flat_map(|t| format::short_lines(t)).collect();
            let mut words: HashMap<u64, Vec<(i64, bool)>> = HashMap::new();
            for (change, sides) in &differ {
                let mut more = format::Phrases::new();
                for (side, by) in sides.iter().zip([-1, 1]) {
                    for (phrase, n) in side.iter().flat_map(|t| format::known(t, &left.short)) {
                        *more.entry(phrase).or_default() += n * by;
                    }
                }
                for (phrase, n) in more.into_iter().filter(|m| m.1 != 0) {
                    words.entry(phrase).or_default().push((*change, n > 0));
                }
            }
            words.retain(|_, all| all.iter().any(|w| w.1) && all.iter().any(|w| !w.1));
            left.words = words;
        }
        out.insert(*run, left);
    }
    Ok(out)
}

struct Reason {
    run: i64,
    at: i64,
    note: String,
    why: String,
}

/// What was written in `.minna/runs/` since then, oldest first. A line belongs to the run that added it, and is not
/// counted when that run has put another in its place.
fn reasons(db: &Connection, since: i64) -> R<Vec<Reason>> {
    let mut query = db.prepare_cached(
        "SELECT v.note, v.id, v.run, v.at FROM version v JOIN note n ON n.id=v.note
         WHERE n.key LIKE '.minna/runs/%' AND v.author IN ('outside','user') AND v.at>=? ORDER BY v.id",
    )?;
    let rows = query.query_map([since], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
    })?;
    let found: Vec<(i64, i64, i64, i64)> = rows.collect::<Result<_, _>>()?;
    let mut oldest: BTreeMap<i64, i64> = BTreeMap::new();
    for (note, version, ..) in &found {
        oldest.entry(*note).or_insert(*version);
    }
    let when: HashMap<i64, (i64, i64)> = found.iter().map(|f| (f.1, (f.2, f.3))).collect();
    let mut out: Vec<(i64, Reason)> = vec![];
    for (note, oldest) in oldest {
        let mut replaced = HashSet::new();
        // Newest first.
        walk(db, note, oldest, |step| {
            if let Some((run, at)) = when.get(&step.id)
                && !step.after.gone
            {
                let known: HashSet<(String, String)> = match step.before.gone {
                    true => HashSet::new(),
                    false => format::reasons(&text(&step.before)).into_iter().collect(),
                };
                let now = format::reasons(&text(&step.after));
                let (run, at) = (*run, *at);
                let new = now.iter().filter(|r| !known.contains(r));
                let gone = known.iter().filter(|r| !now.contains(r));
                replaced.extend(
                    gone.filter(|g| new.clone().any(|n| n.0 == g.0))
                        .map(|g| (run, g.clone())),
                );
                for (note, why) in new.cloned() {
                    if replaced.contains(&(run, (note.clone(), why.clone()))) {
                        continue;
                    }
                    out.push((step.id, Reason { run, at, note, why }));
                }
            }
            true
        })?;
    }
    out.sort_by_key(|r| r.0);
    Ok(out.into_iter().map(|r| r.1).collect())
}

// ---------------------------------------------------------------- undo

/// An undo of several changes, one at a time, so that others can be let in between. Each is all or nothing.
/// What is written meanwhile is met as if it had been written before: every one looks at how its note is now.
pub struct Undoing {
    /// The change, which part of it, and the id that was asked for: the page knows it by that.
    ids: Vec<(i64, Option<String>, String)>,
    one: bool,
    /// `seq` is filled in by `commands.rs`.
    pub out: Undone,
}

#[cfg(test)]
pub fn undo(core: &mut Core, changes: &[String]) -> R<Undone> {
    let mut undoing = Undoing::new(core, changes)?;
    while undoing.next(core)? {}
    Ok(undoing.out)
}

impl Undoing {
    pub fn new(core: &mut Core, changes: &[String]) -> R<Undoing> {
        // What others wrote a moment ago must be known before we say that a note was not touched.
        core.look_now()?;
        let mut ids: Vec<(i64, i64, Option<String>, String)> = vec![];
        for change in changes {
            let end = change.find([':', '@']).unwrap_or(change.len());
            let (id, what) = change.split_at(end);
            let id = id.parse().map_err(|_| missing("change"))?;
            let (newest, id) = resolve(&core.db, id)?.ok_or_else(|| missing("change"))?;
            let what = Some(what.to_string()).filter(|w| !w.is_empty());
            ids.push((newest, id, what, change.clone()));
        }
        ids.sort_unstable();
        ids.dedup_by(|a, b| (a.0, a.1, &a.2) == (b.0, b.1, &b.2));
        Ok(Undoing {
            one: ids.len() == 1,
            ids: ids.into_iter().map(|i| (i.1, i.2, i.3)).collect(),
            out: Undone::default(),
        })
    }

    /// The newest of those that are left. False: that was the last one.
    pub fn next(&mut self, core: &mut Core) -> R<bool> {
        let (out, one) = (&mut self.out, self.one);
        if let Some((change, what, name)) = self.ids.pop() {
            // It may have been joined with another since the last one.
            let change = resolve(&core.db, change)?.map_or(change, |c| c.1);
            let before = (out.done.len(), out.refused.len());
            let result = match &what {
                Some(what) => undo_part(core, change, Which::Part(what), out),
                None => undo_one(core, change, out),
            };
            match result {
                Ok(()) => {}
                // What is done is done and must be told.
                Err(e)
                    if *out == Undone::default()
                        && (e.is_away() || (one && why_not(e.code) == "failed")) =>
                {
                    return Err(e);
                }
                Err(e) => {
                    let note = e.id.clone().unwrap_or_default();
                    out.refused
                        .push(refusal(change, &note, why_not(e.code), None, None));
                }
            }
            for done in &mut out.done[before.0..] {
                done.change = name.clone();
            }
            for refused in &mut out.refused[before.1..] {
                refused.change = name.clone();
            }
        }
        Ok(!self.ids.is_empty())
    }
}

/// The newest version of a change, and its id. A look may join two changes, when a note turns out to have been moved and
/// edited. Then the id the page has is still that of a version.
fn resolve(db: &Connection, id: i64) -> R<Option<(i64, i64)>> {
    if pictures::one(db, id)?.is_some() {
        return Ok(Some((id, id)));
    }
    let found: (Option<i64>, Option<i64>) = db
        .prepare_cached(
            "SELECT max(id),change FROM version WHERE author<>'found' AND change=ifnull(
               (SELECT change FROM version WHERE change=?1 LIMIT 1),(SELECT change FROM version WHERE id=?1))",
        )?
        .query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(found.0.zip(found.1))
}

/// Why it may not be undone from a terminal, if so. What was made outside Minna may, and what was undone from there. Never what the
/// person has written or undone themselves, nor what they have done again after an undo.
pub fn not_free(db: &Connection, id: &str) -> R<Option<&'static str>> {
    let (number, what) = id.split_at(id.find([':', '@']).unwrap_or(id.len()));
    let no = || missing(&format!("change: {id}"));
    let (_, change) = resolve(db, number.parse().map_err(|_| no())?)?.ok_or_else(no)?;
    let mut query = db.prepare_cached(
        "SELECT 1 FROM version WHERE change=?1 AND author NOT IN ('outside','found')
         UNION ALL SELECT 1 FROM picture_change WHERE id=?1 AND author<>'outside'",
    )?;
    let mut is_theirs = |id| R::Ok(query.exists([id])? && !is_from_terminal(db, id)?);
    if is_theirs(change)? {
        return Ok(Some("person"));
    }
    // A paragraph and the whole each have their own undos.
    let mut parts = db.prepare_cached("SELECT id FROM part WHERE change=?1 AND ?2 IN ('',what)")?;
    let parts = parts.query_map(rusqlite::params![change, what], |r| r.get(0))?;
    let parts: Vec<i64> = parts.collect::<Result<_, _>>()?;
    let asked = match what {
        "" => Some(change),
        _ => parts.first().copied(),
    };
    if let Some(asked) = asked
        && undone(db, asked)?.is_some()
    {
        return Ok(None); // already, and nothing more is done
    }
    for one in parts.into_iter().chain([change]) {
        let (newest, is_undone) = newest(db, one)?;
        if !is_undone && is_theirs(newest)? {
            return Ok(Some("redone"));
        }
    }
    Ok(None)
}
/// Has the person written in the note that `change` was about, since then?
pub fn is_written_since(db: &Connection, change: &str) -> R<bool> {
    let mut query = db.prepare_cached(
        "SELECT 1 FROM version WHERE author='user' AND id>?1
         AND note IN (SELECT note FROM version WHERE change=?1)",
    )?;
    Ok(query.exists([change.parse::<i64>().unwrap_or(i64::MAX)])?)
}
/// The highest number so far, of notes and pictures alike.
pub fn last(db: &Connection) -> R<i64> {
    let all = "SELECT ifnull((SELECT seq FROM sqlite_sequence WHERE name='version'),0)";
    Ok(db.query_row(all, [], |r| r.get(0))?)
}
pub fn from_terminal(db: &Connection, change: &str) -> R<()> {
    crate::store::set(db, "core", &format!("terminal {change}"), Some("1"))
}
fn is_from_terminal(db: &Connection, change: i64) -> R<bool> {
    Ok(crate::store::get(db, "core", &format!("terminal {change}"))?.is_some())
}

/// What the page says of an error, when it is one of several changes.
fn why_not(code: Code) -> &'static str {
    match code {
        Code::Busy => "busy",
        Code::Readonly => "readonly",
        Code::Full => "full",
        Code::Name => "outside",
        Code::Taken => "taken",
        _ => "failed",
    }
}

pub(crate) fn refusal(
    change: i64,
    note: &str,
    why: &str,
    before: Option<&State>,
    now: Option<&State>,
) -> Refused {
    let shown = |s: Option<&State>| s.filter(|s| !s.gone).map(text);
    Refused {
        change: change.to_string(),
        note: note.to_string(),
        why: why.into(),
        before: shown(before),
        now: shown(now),
    }
}

fn undo_one(core: &mut Core, change: i64, out: &mut Undone) -> R<()> {
    if let Some(picture) = pictures::one(&core.db, change)? {
        return pictures::undo(core, change, out).map_err(|e| e.about(picture.path()));
    }
    if part_of(&core.db, change)?.is_some() && undone(&core.db, change)?.is_none() {
        return undo_part(core, change, Which::Undo, out);
    }
    let mut parts = parts(&core.db, &[change])?
        .remove(&change)
        .unwrap_or_default();
    let taken = Taken::of(&core.db, change)?;
    if !taken.parts.is_empty()
        && let Some(to) = shown(&parts).map(|s| s.to.clone())
        && let left = left_of(&core.db, change, taken.paragraphs())?
        && let (Some(after), _) = partly(&core.db, change, &to, &taken, &left)?
    {
        parts
            .iter_mut()
            .filter(|p| p.note == to.note)
            .for_each(|p| p.after = after.clone());
    }
    // The note it is about. The others are references that followed a rename, or none.
    let main = shown(&parts).map(|s| s.to.note);
    let main = main
        .or(parts.first().map(|p| p.note))
        .ok_or_else(|| missing("change"))?;
    let id = names::id(&state(&core.db, main)?.path).to_string();
    let done = |by: i64, note: &str| UndoneOne {
        change: change.to_string(),
        by: by.to_string(),
        note: note.to_string(),
    };
    if let Some(by) = undone(&core.db, change)? {
        out.done.push(done(by, &id));
        return Ok(());
    }
    // A note that went and one that came: both or neither. A reference that somebody has touched since still leads
    // to the right note by its earlier name, so it is no reason to refuse.
    let crossed = parts.iter().any(|p| p.after.gone != p.before.gone) && parts.len() > 1;
    let needed = |p: &Part| p.note == main || (crossed && p.after.gone != p.before.gone);
    let refused = |core: &Core, p: &Part, why: &str| {
        let now = state(&core.db, p.note)?;
        R::Ok(refusal(change, &id, why, Some(&p.before), Some(&now)))
    };

    let (mut free, touched) = untouched(core, parts)?;
    if let Some(p) = touched.iter().find(|p| needed(p)) {
        // A new one that is to be taken away.
        let gone = !crossed && p.before.gone && state(&core.db, p.note)?.gone;
        out.refused
            .push(refused(core, p, if gone { "gone" } else { "touched" })?);
        return Ok(());
    }
    // First those that come back: if one cannot, nothing has been taken away.
    free.sort_by_key(|p| (p.before.gone, p.note != main));
    // The change that this undo is, and the notes it has put back so far.
    let mut by: Option<i64> = None;
    let mut back: Vec<i64> = vec![];
    for p in &free {
        match put_back(core, p, change, by).map_err(|e| e.about(&id))? {
            Ok(version) => {
                by = by.or(Some(core.change_of(version)?));
                back.push(p.note);
            }
            Err(why) if needed(p) => {
                out.refused.push(refused(core, p, why)?);
                // Half a change undone is worse than none. What came back a moment ago is in the history.
                if let (Some(by), [one]) = (by, &back[..]) {
                    take_away(core, *one, by)?;
                }
                return Ok(());
            }
            Err(_) => {}
        }
    }
    let Some(by) = by else {
        return Ok(());
    };
    let came = free.iter().find(|p| p.after.gone).map(|p| p.note);
    let went = free.iter().find(|p| p.before.gone).map(|p| p.note);
    if let (Some(came), Some(went)) = (came, went) {
        // They are one note to a person: names, reviews and history go along.
        core.within(|c| c.take_over(went, came))?;
    }
    let note = state(&core.db, came.unwrap_or(main))?.path;
    out.done.push(done(by, names::id(&note)));
    Ok(())
}

/// How the note is with that undone, and whether nothing of the change is left.
fn partly(
    db: &Connection,
    change: i64,
    part: &Part,
    taken: &Taken,
    left: &Left,
) -> R<(Option<State>, bool)> {
    with_moved(db, change, part, taken, left, |p| p.state(db, taken))
}

/// What went between the notes in the run of this change, if it is `wanted`: only for paragraphs, and it takes a while.
fn left_of(db: &Connection, change: i64, wanted: bool) -> R<Left> {
    if !wanted {
        return Ok(Left::default());
    }
    let mut query = db.prepare_cached("SELECT max(run) FROM version WHERE change=?")?;
    let last: i64 = query.query_row([change], |r| r.get(0))?;
    let mut all = left_behind(db, &BTreeSet::from([last]))?;
    Ok(all.remove(&last).unwrap_or_default())
}

/// With the paragraphs that came from other notes.
fn with_moved<T>(
    db: &Connection,
    change: i64,
    part: &Part,
    taken: &Taken,
    left: &Left,
    run: impl Fn(&Partly) -> R<T>,
) -> R<T> {
    let after = text(&part.after);
    let came = |p: &str| {
        let left = left.paragraphs.get(p);
        left.is_some_and(|l| l.1 != change && l.2 != part.note)
    };
    // Also those of an earlier step.
    let earlier = match taken.step() {
        Some((version, _)) => text(&version_state(db, part.note, version)?),
        None => String::new(),
    };
    let all = [&after, &earlier].map(|t| format::paragraphs(t));
    let moved = all
        .iter()
        .flatten()
        .map(|p| p.1)
        .filter(|p| came(p))
        .collect();
    run(&Partly { part, moved, left })
}

enum Which<'a> {
    /// `what` of a part.
    Part(&'a str),
    /// An undo of a part, or an undo of that.
    Undo,
}

/// Undoes one paragraph of a change, or what came after a step, or undoes that. The note is brought from how it is with
/// what is undone now to how it is with one more or one less, so in which order they are taken does not matter.
fn undo_part(core: &mut Core, id: i64, which: Which, out: &mut Undone) -> R<()> {
    let (change, what) = match which {
        Which::Part(what) => (id, what.to_string()),
        Which::Undo => part_of(&core.db, id)?.ok_or_else(|| missing("change"))?,
    };
    if pictures::one(&core.db, change)?.is_some() {
        return pictures::undo_part(core, change, &what, out);
    }
    let parts = parts(&core.db, &[change])?
        .remove(&change)
        .unwrap_or_default();
    let main = shown(&parts)
        .map(|s| s.to.clone())
        .ok_or_else(|| missing("change"))?;
    let now = state(&core.db, main.note)?;
    let note = names::id(&now.path).to_string();
    let mut taken = Taken::of(&core.db, change)?;
    let mut undoes = id;
    if let Which::Part(what) = which {
        let ours: Option<i64> = core
            .db
            .prepare_cached("SELECT 1 FROM version WHERE change=? AND author='outside'")?
            .query_row([change], |r| r.get(0))
            .optional()?;
        ours.ok_or_else(|| missing("change"))?;
        if let Some(step) = what.strip_prefix('@') {
            let all = steps(&core.db, change, main.note)?;
            all.iter()
                .find(|s| s.2 && s.0.to_string() == step)
                .ok_or_else(|| missing("step"))?;
        }
        if let Some(by) = taken.parts.get(what) {
            out.done.push(UndoneOne {
                change: String::new(),
                by: by.to_string(),
                note,
            });
            return Ok(());
        }
    }
    let refused = |why: &str, to: Option<&State>| refusal(change, &note, why, to, Some(&now));
    if main.mixed || undone(&core.db, change)?.is_some() {
        out.refused.push(refused("touched", None));
        return Ok(());
    }
    let paragraph = what.starts_with(':');
    let left = left_of(&core.db, change, paragraph || taken.paragraphs())?;
    let is = there(&now);
    let alone = |p: &Partly| p.alone(&core.db, &taken, &what, &is);
    if paragraph
        && !match with_moved(&core.db, change, &main, &taken, &left, alone)? {
            None if matches!(which, Which::Part(_)) => return Err(missing("paragraph")),
            alone => alone == Some(true),
        }
    {
        out.refused.push(refused("words", None));
        return Ok(());
    }
    let (after, _) = partly(&core.db, change, &main, &taken, &left)?;
    if taken.parts.remove(&what).is_none() {
        taken.parts.insert(what.clone(), 0);
    }
    let keeps = |p: &Partly| p.keeps(&core.db, &taken);
    if !paragraph && !with_moved(&core.db, change, &main, &taken, &left, keeps)? {
        out.refused.push(refused("words", None));
        return Ok(());
    }
    let (before, none_left) = partly(&core.db, change, &main, &taken, &left)?;
    if let Which::Part(what) = which {
        if none_left {
            return undo_one(core, change, out);
        }
        undoes = part(core, change, what)?;
    }
    let (Some(before), Some(after)) = (before, after) else {
        out.refused.push(refused("touched", None));
        return Ok(());
    };
    // Going back to a step can be done already, by the paragraphs that are undone.
    if before == after {
        out.refused.push(refused("gone", None));
        return Ok(());
    }
    let to = before.clone();
    let part = Part {
        note: main.note,
        before,
        after,
        mixed: false,
    };
    let (free, _) = untouched(core, vec![part])?;
    let Some(free) = free.first() else {
        out.refused.push(refused("touched", Some(&to)));
        return Ok(());
    };
    match put_back(core, free, undoes, None).map_err(|e| e.about(&note))? {
        Err(why) => out.refused.push(refused(why, Some(&to))),
        Ok(version) => out.done.push(UndoneOne {
            change: String::new(),
            by: core.change_of(version)?.to_string(),
            note: names::id(&state(&core.db, main.note)?.path).to_string(),
        }),
    }
    Ok(())
}

/// The parts that can be undone, and those that somebody has touched since. Without notes that only came and went.
fn untouched(core: &Core, parts: Vec<Part>) -> R<(Vec<Part>, Vec<Part>)> {
    let (mut free, mut touched) = (vec![], vec![]);
    for p in parts {
        let now = state(&core.db, p.note)?;
        // Of a note that is gone, only that matters.
        let same = !p.mixed && now.gone == p.after.gone && (now.gone || now == p.after);
        match without(&p, &now).filter(|_| !same) {
            Some(before) => free.push(Part {
                before,
                after: now,
                ..p
            }),
            None if same => free.push(p),
            None => touched.push(p),
        }
    }
    free.retain(|p| !(p.before.gone && p.after.gone));
    Ok((free, touched))
}

/// A note without what this change did to it, when what others have done since is in other places. None: it is not.
fn without(p: &Part, now: &State) -> Option<State> {
    if p.mixed || p.before.gone || p.after.gone || now.gone {
        return None;
    }
    let path = match () {
        _ if now.path == p.after.path => &p.before.path,
        _ if p.before.path == p.after.path => &now.path,
        _ => return None,
    };
    let [before, after] = [&p.before, &p.after].map(|s| Some(encoding::decode(&s.content)?.0));
    let (text, how) = encoding::decode(&now.content)?;
    let to = State {
        path: path.clone(),
        gone: false,
        content: encoding::encode(&format::take_back(&before?, &after?, &text)?, how),
    };
    Some(to).filter(|to| to != now)
}

/// Gives a note the state it had before, under another name if its own is taken. Gives the version, or why it cannot be done.
fn put_back(
    core: &mut Core,
    p: &Part,
    change: i64,
    part_of: Option<i64>,
) -> R<Result<i64, &'static str>> {
    let mut to = p.before.clone();
    let mut n = 1;
    loop {
        let put = Put {
            note: Some(p.note),
            base: core.state(p.note)?.1,
            to: &to,
            author: Author::Undo,
            part_of,
            undoes: Some(change),
            on: None,
        };
        return match core.put(put) {
            Ok(Outcome::Done(version)) => Ok(Ok(version)),
            Ok(Outcome::Taken) if p.after.gone && n < 1000 => {
                n += 1;
                let old = names::id(&p.before.path);
                let ending = &p.before.path[old.len()..];
                to.path = format!("{old} {n}{ending}");
                continue;
            }
            Ok(Outcome::Taken) => Ok(Err("taken")),
            Ok(Outcome::Conflict) => Ok(Err("touched")),
            Err(e)
                if matches!(
                    e.code,
                    Code::Busy | Code::Readonly | Code::Full | Code::Name
                ) =>
            {
                Ok(Err(why_not(e.code)))
            }
            Err(e) => Err(e),
        };
    }
}

/// Removes a note that the undo `by` has brought back.
fn take_away(core: &mut Core, note: i64, by: i64) -> R<()> {
    let (now, base) = core.state(note)?;
    core.put(Put {
        note: Some(note),
        base,
        to: &State { gone: true, ..now },
        author: Author::Undo,
        part_of: None,
        undoes: Some(by),
        on: None,
    })?;
    Ok(())
}

// ---------------------------------------------------------------- history

/// All versions of a note, newest first, also of one that is gone, and of the note it was before it was moved and edited.
pub fn history(db: &Connection, id: &str) -> R<Vec<Version>> {
    let now = db.unchecked_transaction()?;
    let mut note: Option<i64> = now
        .prepare_cached("SELECT id FROM note WHERE key=? ORDER BY gone, head DESC LIMIT 1")?
        .query_row([names::key(&names::path(id))], |r| r.get(0))
        .optional()?;
    if note.is_none() {
        return Err(missing("note").about(id));
    }
    let mut out = vec![];
    let mut seen = HashSet::new();
    while let Some(one) = note.filter(|n| seen.insert(*n)) {
        let mut after = state(&now, one)?;
        let mut size = after.content.len();
        let mut query = now.prepare_cached(
            "SELECT id,at,author,old_path,old_gone,pre+suf+length(mid) FROM version WHERE note=? ORDER BY id DESC",
        )?;
        let mut rows = query.query([one])?;
        while let Some(row) = rows.next()? {
            out.push(Version {
                version: row.get(0)?,
                at: row.get(1)?,
                by: match row.get_ref(2)?.as_str().unwrap_or("") {
                    "user" => By::App,
                    "undo" => By::Undo,
                    "found" => By::Found,
                    _ => By::Outside,
                },
                id: names::id(&after.path).to_string(),
                gone: after.gone,
                size,
            });
            size = row.get::<_, i64>(5)? as usize;
            after.gone = row.get(4)?;
            if let Some(path) = row.get(3)? {
                after.path = path;
            }
        }
        note = now
            .prepare_cached("SELECT id FROM note WHERE moved=? ORDER BY head DESC LIMIT 1")?
            .query_row([one], |r| r.get(0))
            .optional()?;
    }
    Ok(out)
}

pub fn version_text(db: &Connection, version: i64) -> R<String> {
    let now = db.unchecked_transaction()?;
    let note: i64 = now
        .prepare_cached("SELECT note FROM version WHERE id=?")?
        .query_row([version], |r| r.get(0))
        .optional()?
        .ok_or_else(|| missing("version"))?;
    Ok(text(&version_state(&now, note, version)?))
}

/// How a note was after that version.
fn version_state(db: &Connection, note: i64, version: i64) -> R<State> {
    let mut found = None;
    walk(db, note, version, |step| {
        if step.id == version {
            found = Some(step.after);
        }
        found.is_none()
    })?;
    found.ok_or_else(|| missing("version"))
}

#[cfg(test)]
#[path = "changes_test.rs"]
mod tests;

#[cfg(test)]
#[path = "random_test.rs"]
mod random;
