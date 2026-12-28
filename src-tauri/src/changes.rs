//! What was done to the notes: runs, the list of changes, undo, history.
//! Notes are only changed with `Core::put`, which gives the new version and checks the disk.

use crate::{
    encoding, format,
    names::{self, Names},
    notes::{self, Author, Outcome, Put, State, unpatch},
    pictures,
    store::Core,
    types::{
        By, Change, Changes, Code, Did, Note, Piece, R, Refused, Undone, UndoneOne, Unkept,
        Version, fail,
    },
};
use rusqlite::{Connection, OptionalExtension};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// The list ends after this many, but never in the middle of a run: what is not listed cannot be undone.
const MOST_CHANGES: usize = 500;
const MOST_PIECES: usize = 20;
const MOST_LETTERS: usize = 4000;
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

/// The undo that holds, if this change is undone now: the one to undo to have it back.
pub(crate) fn undone(db: &Connection, change: i64) -> R<Option<i64>> {
    let mut query = db.prepare_cached(
        "SELECT max(id) FROM (SELECT change AS id FROM version WHERE undoes=?1
         UNION ALL SELECT id FROM picture_change WHERE undoes=?1 AND done=1)",
    )?;
    let mut chain = vec![];
    let mut last = change;
    while let Some(by) = query.query_row([last], |r| r.get::<_, Option<i64>>(0))? {
        chain.push(by);
        last = by;
    }
    // Undone, redone, undone again: every other one counts.
    Ok(match chain.len() % 2 {
        1 => chain.last().copied(),
        _ => None,
    })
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
    let all = parts(db, &ids)?;
    let runs: BTreeSet<i64> = found
        .iter()
        .filter(|f| f.3 == "outside")
        .map(|f| f.2)
        .collect();
    let left = left_behind(db, &runs)?;
    let reasons = reasons(db, found.iter().map(|f| f.4).min().unwrap_or(0))?;
    let names = Names::load(db)?;
    // For each note in a run its changes, newest first, since each may have a reason of its own.
    let mut same: HashMap<(i64, i64), Vec<i64>> = HashMap::new();
    for (change, _, run, ..) in &found {
        if let Some(what) = all.get(change).and_then(|p| shown(p)) {
            same.entry((what.to.note, *run)).or_default().push(*change);
        }
    }
    for (change, at, run, author, _) in found {
        let Some(what) = all.get(&change).and_then(|p| shown(p)) else {
            continue;
        };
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
            undone: undone(db, change)?.map(|by| by.to_string()),
            wrote: String::new(),
            note: id,
            picture: None,
        };
        if what.kind == Did::New {
            let n = format::parse(names::id(&what.to.after.path), &text(&what.to.after), "").note;
            let mut told = [n.gist, n.start, n.title].into_iter();
            one.wrote = told.find(|s| !s.is_empty()).unwrap_or_default();
        }
        if let Some(before) = what.from {
            let left = left.get(&run);
            let from = |p: &str| {
                let (from, owner) = left?.get(p)?;
                (*owner != change).then(|| from.clone())
            };
            let current = if current.gone {
                String::new()
            } else {
                text(&current)
            };
            (one.pieces, one.cut) = pieces(&text(before), &text(&what.to.after), &current, from);
        }
        if one.by == By::Outside {
            let ours = reasons.iter().filter(|r| {
                let same = |id: &str| names::key(id) == names::key(&r.note);
                names.resolve(&r.note) == Some(&one.note)
                    || same(&one.note)
                    || from.as_deref().is_some_and(same)
            });
            let turns = &same[&(note, run)];
            let after = turns.iter().take_while(|c| **c != change).count();
            one.why = why(ours, run, at, turns.len() - 1 - after, after == 0);
        }
        out.list.push(one);
    }
    if by != Some("app") {
        add_pictures(db, since, &mut out)?;
    }
    Ok(out)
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
    let mut notes = notes.into_iter().peekable();
    for c in found {
        let Some(kind) = c.kind() else { continue };
        while let Some(note) = notes.next_if(|n| n.at >= c.at) {
            out.list.push(note);
        }
        let path = c.path().to_string();
        let from = c.old.as_ref().map(|s| s.path.clone());
        let from = from.filter(|_| kind == Did::Moved);
        let same = |r: &&Reason| {
            let named = names::key(&r.note);
            named == names::key(&path) || from.as_ref().is_some_and(|f| names::key(f) == named)
        };
        out.list.push(Change {
            id: c.id.to_string(),
            run: c.run,
            at: c.at,
            by: By::Outside,
            title: names::leaf(&path).to_string(),
            kind,
            pieces: vec![],
            cut: false,
            why: why(reasons.iter().filter(same), c.run, c.at, 0, true),
            undone: undone(db, c.id)?.map(|by| by.to_string()),
            wrote: String::new(),
            picture: Some(c.kept(db)?),
            from,
            note: path,
        });
    }
    out.list.extend(notes);
    let (count, some) = pictures::unkept(db)?;
    out.unkept = (count > 0).then_some(Unkept { count, some });
    Ok(())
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
) -> (Vec<Piece>, bool) {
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
    for (old, new) in format::pieces(before, after, &moved) {
        if out.len() == MOST_PIECES {
            cut = true;
            break;
        }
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
            before: old.map(&mut short),
            after: new.map(&mut short),
        });
    }
    (out, cut)
}

/// For each run: paragraphs that left a note in it, with the note's id and the change. Short ones are left out, since
/// two notes may well both say "Yes."
type Left = HashMap<i64, HashMap<String, (String, i64)>>;

fn left_behind(db: &Connection, runs: &BTreeSet<i64>) -> R<Left> {
    let mut out = Left::new();
    for run in runs {
        let mut query = db.prepare_cached(
            "SELECT DISTINCT change FROM version WHERE run=? AND author='outside'",
        )?;
        let rows = query.query_map([run], |r| r.get(0))?;
        let ids: Vec<i64> = rows.collect::<Result<_, _>>()?;
        if ids.len() < 2 {
            continue;
        }
        let mut left = HashMap::new();
        for (change, parts) in parts(db, &ids)? {
            let stays: Vec<String> = parts
                .iter()
                .filter(|p| !p.after.gone)
                .map(|p| text(&p.after))
                .collect();
            let stays: HashSet<&str> = stays
                .iter()
                .flat_map(|t| format::paragraphs(t))
                .map(|p| p.1)
                .collect();
            for p in parts
                .iter()
                .filter(|p| !p.before.gone && !names::own(&p.before.path))
            {
                for (_, para) in format::paragraphs(&text(&p.before)) {
                    if para.chars().count() >= 20 && !stays.contains(para) {
                        left.insert(
                            para.to_string(),
                            (names::id(&p.before.path).to_string(), change),
                        );
                    }
                }
            }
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
    ids: Vec<i64>,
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
        let mut ids: Vec<(i64, i64)> = vec![];
        for change in changes {
            let id = change.parse().map_err(|_| missing("change"))?;
            ids.push(resolve(&core.db, id)?.ok_or_else(|| missing("change"))?);
        }
        ids.sort_unstable();
        ids.dedup();
        Ok(Undoing {
            one: ids.len() == 1,
            ids: ids.into_iter().map(|i| i.1).collect(),
            out: Undone::default(),
        })
    }

    /// The newest of those that are left. False: that was the last one.
    pub fn next(&mut self, core: &mut Core) -> R<bool> {
        let (out, one) = (&mut self.out, self.one);
        if let Some(change) = self.ids.pop() {
            // It may have been joined with another since the last one.
            let change = resolve(&core.db, change)?.map_or(change, |c| c.1);
            match undo_one(core, change, out) {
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
    let parts = parts(&core.db, &[change])?
        .remove(&change)
        .unwrap_or_default();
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
        out.refused.push(refused(core, p, "touched")?);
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
    let mut found = None;
    walk(&now, note, version, |step| {
        if step.id == version {
            found = Some(text(&step.after));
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
