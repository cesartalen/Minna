//! The database of one folder: opening, schema, settings and the log. `Core` is the writing side, behind one lock.
//! The page's questions are answered over a second connection (`connect`), so they never wait for a save or a first reading.

use crate::{
    files, folder,
    names::{self, Names},
    notes::{Delta, Late},
    repair, search,
    types::{Code, CoreError, LogEntry, Parts, Problem, R, Repaired, fail},
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const VERSION: i64 = 2;

const SCHEMA: &str = "
CREATE TABLE note(
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL,               -- as on disk, with '/' and ending
  key TEXT NOT NULL,                -- names::key(path): capital letters do not matter
  gone INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL,           -- nanoseconds; -1: read again at the next look
  size INTEGER NOT NULL,
  head INTEGER NOT NULL DEFAULT 0,  -- the newest version; 0: not read yet
  born TEXT NOT NULL,               -- day first seen from the file's own dates
  moved INTEGER,                    -- the note that took over when this one was moved and edited
  was TEXT NOT NULL DEFAULT '[]',   -- earlier paths that no other note has taken since, as JSON
  info TEXT NOT NULL,               -- types::Note as JSON, see there
  content BLOB NOT NULL);           -- newest text, exact bytes; last, so lists do not read it
CREATE UNIQUE INDEX note_key ON note(key) WHERE gone=0;
CREATE INDEX note_gone ON note(key) WHERE gone=1;
-- A change is what `undo` takes: all versions with the same `change`, which is the id its first version had. Never reused.
-- One sitting of saves (each save replaces the row before it and takes over its `change`), a rename with the references it
-- updated, what one run did to one note, or a note moved and edited outside (the removal and the new note).
CREATE TABLE version(
  id INTEGER PRIMARY KEY AUTOINCREMENT, note INTEGER NOT NULL, at INTEGER NOT NULL,
  run INTEGER NOT NULL,             -- outside: the change that began the run. Otherwise the same as `change`
  change INTEGER NOT NULL,
  author TEXT NOT NULL,             -- user, outside, undo, found
  undoes INTEGER,                   -- the change this one undid
  old_path TEXT, old_gone INTEGER NOT NULL, -- the state before; null: there was no note
  began INTEGER NOT NULL,           -- when the first save of the sitting was
  cut INTEGER NOT NULL DEFAULT 0,   -- bytes that the later saves of the sitting have taken away, in all
  pre INTEGER NOT NULL, suf INTEGER NOT NULL, mid BLOB NOT NULL); -- old = new[..pre] + mid + new[len-suf..]
CREATE INDEX version_note ON version(note, id);
CREATE INDEX version_run ON version(run);
CREATE INDEX version_change ON version(change);
CREATE INDEX version_undoes ON version(undoes) WHERE undoes IS NOT NULL;
CREATE INDEX version_outside ON version(id) WHERE author='outside';
CREATE TABLE unsaved(
  id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, base BLOB, content BLOB NOT NULL,
  at INTEGER NOT NULL, stuck INTEGER NOT NULL DEFAULT 0);
CREATE TABLE question(id INTEGER PRIMARY KEY AUTOINCREMENT, note INTEGER NOT NULL, gone INTEGER NOT NULL, info TEXT NOT NULL);
CREATE INDEX question_note ON question(note);
CREATE TABLE log(id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX log_owner ON log(owner, id);
CREATE TABLE setting(owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(owner, key)) WITHOUT ROWID;
CREATE TABLE plugin(id TEXT PRIMARY KEY, state TEXT NOT NULL, rev INTEGER NOT NULL, since INTEGER);
CREATE TABLE plugin_file(id TEXT NOT NULL, name TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(id, name));
";

/// What is kept in memory about a file that is there now.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub id: i64,
    pub path: String,
    pub head: i64,
    pub mtime: i64,
    pub size: u64,
    pub was: Vec<String>,
    /// References as written, from `info`.
    pub near: Vec<String>,
    pub problem: Problem,
}

pub struct Core {
    /// The folder's real path, `\\?\` on Windows, so long paths work.
    pub root: PathBuf,
    /// Where this folder's database is.
    pub dir: PathBuf,
    pub folder_id: String,
    /// In the names of our temporary files: another computer may have this folder open with a database of its own.
    /// The last one belongs to this database, the others to those it came after.
    pub(crate) tokens: Vec<String>,
    pub db: Connection,
    pub repaired: Repaired,
    /// Every file that is there, Minna's own too, by `names::key`. Equal to the table `note` where `gone=0`.
    pub files: HashMap<String, Row>,
    pub names: Names,
    pub parts: Parts,
    /// The first reading is complete: from now on, what others write is `outside`, not `found`.
    pub indexed: bool,
    /// What has changed since the page was last told.
    pub(crate) delta: Delta,
    /// Who had this path before: key to note. The same as all `was` together.
    pub(crate) earlier: HashMap<String, i64>,
    /// Files not found at the last look, and how many looks in a row.
    pub(crate) missing: HashMap<String, u32>,
    /// Files that could not be read. Left alone until something happens to them.
    pub(crate) refused: HashSet<String>,
    /// Rows in `unsaved` whose text the page itself sent and still has, by `names::key`.
    pub(crate) told: HashMap<String, i64>,
    /// Saves that nobody could wait for, see there.
    pub(crate) late: Vec<Late>,
    /// Heads that came from such a save: note to the head the page still has and the one that is. They follow each other.
    pub(crate) followed: HashMap<i64, (i64, i64)>,
    /// What `write_down_kept` last wrote: row, time and size.
    pub(crate) written_down: Option<Vec<(i64, i64, i64)>>,
    /// The names behind the references the page has been given.
    pub(crate) told_names: Names,
    /// To do at the end of the transaction: names changed, an index file changed.
    pub(crate) fresh_names: bool,
    pub(crate) fresh_index: bool,
    /// To do at the end of a look: pair notes that went with notes that came.
    pub(crate) came_or_went: bool,
    #[cfg(test)]
    pub(crate) test: crate::notes::Test,
    pub(crate) lock: Arc<fs::File>,
}

/// Milliseconds since 1970.
pub fn clock() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |d| d.as_millis() as i64)
}

impl Core {
    pub fn now(&self) -> i64 {
        #[cfg(test)]
        if let Some(at) = self.test.clock {
            return at;
        }
        clock()
    }

    /// Reads into memory what the database says. Also after a failed transaction, when memory may be ahead of it.
    pub(crate) fn reload(&mut self) -> R<()> {
        #[derive(Deserialize)]
        struct Info {
            near: Vec<String>,
            problem: Problem,
        }
        self.files.clear();
        self.earlier.clear();
        let mut query = self
            .db
            .prepare_cached("SELECT id,path,key,head,mtime,size,was,info FROM note WHERE gone=0")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let info: Info = serde_json::from_str(row.get_ref(7)?.as_str().map_err(odd)?)?;
            let id = row.get(0)?;
            let was: Vec<String> = serde_json::from_str(row.get_ref(6)?.as_str().map_err(odd)?)?;
            for path in &was {
                self.earlier.insert(names::key(path), id);
            }
            let file = Row {
                id,
                path: row.get(1)?,
                head: row.get(3)?,
                mtime: row.get(4)?,
                size: row.get::<_, i64>(5)? as u64,
                was,
                near: info.near,
                problem: info.problem,
            };
            self.files.insert(row.get(2)?, file);
        }
        drop(rows);
        drop(query);
        self.names = Names::of(self.files.values().map(|r| (&*r.path, &*r.was)));
        self.indexed = get(&self.db, "core", "indexed")?.is_some();
        (self.fresh_names, self.fresh_index) = (false, false);
        Ok(())
    }
}

fn odd(error: impl std::fmt::Display) -> CoreError {
    fail(Code::Inside, format!("database: {error}"))
}

/// Which Minna made it, 0 if it is empty. Error `newer` if we cannot know what is in it.
pub fn version(db: &Connection) -> R<i64> {
    let version = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > VERSION {
        return Err(fail(
            Code::Newer,
            format!("the database has version {version}"),
        ));
    }
    Ok(version)
}

/// A connection to a database, which is made or brought up to date if needed. Error `newer` if a newer Minna made it.
pub fn connect(path: &Path) -> R<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.set_prepared_statement_cache_capacity(64);
    let version = version(&db)?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY;",
    )?;
    // Tests imitate a stopped program, never a power cut, and make thousands of databases.
    #[cfg(test)]
    db.execute_batch("PRAGMA synchronous=OFF")?;
    if version == 0 {
        // Everything or nothing: a stop halfway leaves an empty database with version 0.
        db.execute_batch(&format!(
            "BEGIN IMMEDIATE; {SCHEMA} {} PRAGMA user_version={VERSION}; COMMIT;",
            search::SCHEMA
        ))?;
    }
    if version == 1 {
        from_1(&db)?;
    }
    Ok(db)
}

/// In version 1 a sitting did not know when it began. Some have the columns, but not the number.
fn from_1(db: &Connection) -> R<()> {
    let all = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    let has: bool = all.query_row(
        "SELECT count(*) FROM pragma_table_info('version') WHERE name='began'",
        [],
        |r| r.get(0),
    )?;
    if !has {
        all.execute_batch(
            "ALTER TABLE version ADD COLUMN began INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE version ADD COLUMN cut INTEGER NOT NULL DEFAULT 0;
             UPDATE version SET began=at;",
        )?;
    }
    all.execute_batch("PRAGMA user_version=2")?;
    Ok(all.commit()?)
}

/// Opens a folder and its database. Looks at nothing else in the folder: `recover`, then `look`, come after.
pub fn open(data: &Path, path: &Path) -> R<Core> {
    let away = |e: std::io::Error| fail(Code::Folder, format!("{}: {e}", path.display()));
    let root = fs::canonicalize(path).map_err(away)?;
    if !root.is_dir() {
        return Err(fail(Code::Folder, "not a folder"));
    }
    let tmp = names::inside(&root, ".minna/tmp/x")?;
    fs::create_dir_all(tmp.parent().unwrap_or(&root)).map_err(away)?;
    let Choice {
        id,
        from,
        waiting,
        denied,
    } = choose(data, &root)?;
    let dir = data.join("folders").join(&id);
    fs::create_dir_all(&dir)?;
    let lock = fs::File::create(dir.join("lock"))?;
    if lock.try_lock().is_err() {
        return Err(fail(Code::Running, "another Minna has this folder open"));
    }
    if let Some(from) = from {
        copy(&from, &dir)?;
    }
    // Not before it has its history: a stop here must not leave it with an empty one.
    if read_id(&root)?.as_ref() != Some(&id) {
        fs::write(id_file(&root), &id)?;
    }
    fs::write(dir.join("folder"), root.to_string_lossy().as_bytes())?;
    let (db, mut repaired) = repair::open(&dir)?;
    if let Some(waiting) = waiting {
        repair::bring_waiting(&waiting, &db)?;
    }
    if denied {
        // The person is told that undo and reviews begin again.
        repaired = Repaired::Empty;
    }
    // Not before the database: a newer Minna's text must not be replaced.
    let top = root.clone();
    let welcome = files::timed(&root.join("AGENTS.md"), move |_| Ok(folder::welcome(&top)));
    if let Err(e) = welcome.map_err(CoreError::from).flatten() {
        // The text for agents is no reason to keep somebody from their notes.
        eprintln!("the text for agents: {}", e.message);
    }
    let mut core = Core {
        tokens: repair::tokens(&dir)?,
        root,
        dir,
        folder_id: id,
        db,
        repaired,
        files: HashMap::new(),
        names: Names::default(),
        parts: Parts::default(),
        indexed: false,
        delta: Delta::default(),
        earlier: HashMap::new(),
        missing: HashMap::new(),
        refused: HashSet::new(),
        told: HashMap::new(),
        late: vec![],
        followed: HashMap::new(),
        written_down: None,
        told_names: Names::default(),
        fresh_names: false,
        fresh_index: false,
        came_or_went: false,
        #[cfg(test)]
        test: Default::default(),
        lock: Arc::new(lock),
    };
    core.reload()?;
    core.told_names = core.names.clone();
    core.parts = parts(&core.db)?;
    Ok(core)
}

struct Choice {
    id: String,
    /// The history that a new one begins as a copy of.
    from: Option<PathBuf>,
    /// Another history from this path. The texts that wait for the person there are offered here too.
    waiting: Option<PathBuf>,
    /// It is the last one, and this folder does not get it.
    denied: bool,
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
///   person is told so.
///
/// Nothing is taken from anybody. A folder that comes back finds its history by its id, and gets a copy if another has it.
fn choose(data: &Path, root: &Path) -> R<Choice> {
    let dir = |id: &str| data.join("folders").join(id);
    let choice = |id: String, from: Option<PathBuf>| Choice {
        id,
        from,
        waiting: None,
        denied: false,
    };
    let mine = read_id(root)?;
    let last = last_here(data, root);
    let taken = mine
        .as_ref()
        .is_some_and(|id| elsewhere(&dir(id), root, id));
    let known = mine.as_ref().filter(|id| begun(&dir(id)));
    if let Some(id) = known
        && !taken
        && (last.contains(id) || holds(&dir(id), root)?.is_none_or(|h| h.half || h.known == 0))
    {
        return Ok(choice(id.clone(), None));
    }
    let mut denied = None;
    for last in last.iter().filter(|last| mine.as_ref() != Some(*last)) {
        if holds(&dir(last), root)?.is_some_and(|h| h.half) {
            return Ok(match mine {
                // Somebody who shares the folder has given it a new id, which must stay.
                Some(id) if !taken && !dir(&id).exists() => choice(id, Some(dir(last))),
                mine => Choice {
                    waiting: mine.filter(|_| !taken).map(|id| dir(&id)),
                    ..choice(last.clone(), None)
                },
            });
        }
        if denied.is_none() && begun(&dir(last)) {
            denied = Some(dir(last));
        }
    }
    Ok(match mine {
        Some(id) if taken => {
            let any = holds(&dir(&id), root)?.is_some_and(|h| h.any);
            choice(new_id(), any.then(|| dir(&id)))
        }
        Some(id) if begun(&dir(&id)) => choice(new_id(), Some(dir(&id))),
        Some(id) => choice(id, None),
        None => Choice {
            denied: denied.is_some(),
            waiting: denied,
            ..choice(new_id(), None)
        },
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

/// How much of a history is in this folder: files with the same path and size. None if it cannot be read.
fn holds(dir: &Path, root: &Path) -> R<Option<Holds>> {
    let files = files::list(root)?.files.into_iter();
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
fn copy(from: &Path, dir: &Path) -> R<()> {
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
        db.execute_batch("UPDATE unsaved SET stuck=1; DELETE FROM setting WHERE owner='core'")?;
        drop(db);
        return Ok(fs::rename(&new, dir.join("minna.db"))?);
    }
    Ok(())
}

pub fn is_id(text: &str) -> bool {
    text.len() == 16 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

fn id_file(root: &Path) -> PathBuf {
    root.join(".minna").join("id")
}

/// The id of a folder, from `.minna/id`. It becomes part of a path, so only what we could have written counts.
/// Error `folder` if there is no answer, as from a drive that is on its way out.
pub fn read_id(root: &Path) -> R<Option<String>> {
    let id = match files::read(&id_file(root)) {
        Err(e) if e.kind() == ErrorKind::TimedOut => {
            return Err(fail(Code::Folder, "the folder does not answer"));
        }
        id => id.map_or(String::new(), |d| files::text(&d.bytes)),
    };
    let id = id.trim();
    Ok(is_id(id).then(|| id.to_lowercase()))
}

pub fn new_id() -> String {
    use std::hash::{BuildHasher, RandomState};
    // RandomState is seeded by the system, so two computers do not choose the same.
    format!("{:016x}", RandomState::new().hash_one(clock()))
}

/// The parts as `.minna/parts.md` has them, or one per folder at the top.
pub fn parts(db: &Connection) -> R<Parts> {
    let file: Option<(i64, Vec<u8>)> = db
        .prepare_cached("SELECT head,content FROM note WHERE key='.minna/parts.md' AND gone=0")?
        .query_row([], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let mut top: Vec<String> = vec![];
    let mut query = db.prepare_cached(
        "SELECT DISTINCT CASE instr(path,'/') WHEN 0 THEN '' ELSE substr(path, 1, instr(path,'/')-1) END
         FROM note WHERE gone=0 AND path NOT LIKE '.%' AND key NOT IN ('agents.md','claude.md')",
    )?;
    for name in query.query_map([], |r| r.get::<_, String>(0))? {
        top.push(name?);
    }
    top.sort_by_key(|n| n.to_lowercase());
    let text = file
        .as_ref()
        .and_then(|f| crate::files::decode(&f.1))
        .map(|d| d.0);
    let mut parts = crate::format::parts(text.as_deref(), &top);
    parts.head = file.map_or(0, |f| f.0);
    Ok(parts)
}

/// A day in the person's own time zone.
pub fn day(db: &Connection, seconds: i64) -> R<String> {
    let day: Option<String> = db
        .prepare_cached("SELECT date(?, 'unixepoch', 'localtime')")?
        .query_row([seconds], |r| r.get(0))?;
    Ok(day.unwrap_or_else(|| "1970-01-01".into()))
}

// ---- settings and the log. Owner "core" is for ourselves.

pub fn get(db: &Connection, owner: &str, key: &str) -> R<Option<String>> {
    let value = db
        .prepare_cached("SELECT value FROM setting WHERE owner=? AND key=?")?
        .query_row([owner, key], |r| r.get(0))
        .optional()?;
    Ok(value)
}

pub fn set(db: &Connection, owner: &str, key: &str, value: Option<&str>) -> R<()> {
    match value {
        Some(value) => db
            .prepare_cached("INSERT OR REPLACE INTO setting VALUES(?,?,?)")?
            .execute([owner, key, value])?,
        None => db
            .prepare_cached("DELETE FROM setting WHERE owner=? AND key=?")?
            .execute([owner, key])?,
    };
    Ok(())
}

fn not_ours(owner: &str) -> R<()> {
    if owner.is_empty() || owner == "core" {
        return Err(fail(
            Code::Name,
            format!("{owner:?} is not an owner of settings or a log"),
        ));
    }
    Ok(())
}

pub fn settings(db: &Connection, owner: &str) -> R<serde_json::Map<String, serde_json::Value>> {
    not_ours(owner)?;
    let mut query = db.prepare_cached("SELECT key,value FROM setting WHERE owner=?")?;
    let mut rows = query.query([owner])?;
    let mut all = serde_json::Map::new();
    while let Some(row) = rows.next()? {
        all.insert(
            row.get(0)?,
            serde_json::from_str(&row.get::<_, String>(1)?)?,
        );
    }
    Ok(all)
}

pub fn set_setting(db: &Connection, owner: &str, key: &str, value: &serde_json::Value) -> R<()> {
    not_ours(owner)?;
    if value.is_null() {
        return set(db, owner, key, None);
    }
    let text = value.to_string();
    if text.len() > 1_000_000 {
        return Err(fail(Code::Big, "a setting may be 1 MB"));
    }
    set(db, owner, key, Some(&text))
}

pub fn log_append(
    db: &Connection,
    owner: &str,
    entries: Vec<serde_json::Value>,
) -> R<Vec<LogEntry>> {
    not_ours(owner)?;
    let texts: Vec<String> = entries.iter().map(|e| e.to_string()).collect();
    if texts.iter().any(|t| t.len() > 64 * 1024) {
        return Err(fail(Code::Big, "an entry may be 64 kB"));
    }
    let at = clock();
    let all = db.unchecked_transaction()?;
    let mut done = vec![];
    for (data, text) in entries.into_iter().zip(texts) {
        db.prepare_cached("INSERT INTO log(owner,at,data) VALUES(?,?,?)")?
            .execute(params![owner, at, text])?;
        done.push(LogEntry {
            id: db.last_insert_rowid(),
            at,
            data,
        });
    }
    all.commit()?;
    Ok(done)
}

pub fn log_read(db: &Connection, owner: &str, after: i64) -> R<Vec<LogEntry>> {
    not_ours(owner)?;
    let mut query = db.prepare_cached(
        "SELECT id,at,data FROM log WHERE owner=? AND id>? ORDER BY id LIMIT 20000",
    )?;
    let mut rows = query.query(params![owner, after])?;
    let mut all = vec![];
    while let Some(row) = rows.next()? {
        all.push(LogEntry {
            id: row.get(0)?,
            at: row.get(1)?,
            data: serde_json::from_str(&row.get::<_, String>(2)?)?,
        });
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::tests::Bench;
    use serde_json::json;

    #[test]
    fn an_older_empty_and_a_newer_database() {
        let bench = Bench::new("versions");
        let dir = bench.base.join("db");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("minna.db");
        connect(&path).unwrap();
        connect(&path)
            .unwrap()
            .execute_batch("PRAGMA user_version=99")
            .unwrap();
        let before = fs::read(&path).unwrap();
        assert_eq!(connect(&path).unwrap_err().code, Code::Newer);
        assert_eq!(before, fs::read(&path).unwrap());
    }

    #[test]
    fn one_folder_is_open_once_and_a_copy_gets_its_own_id() {
        let bench = Bench::new("twice");
        let first = bench.open();
        let again = open(&bench.data(), &bench.root()).err();
        assert_eq!(again.unwrap().code, Code::Running);
        let id = first.folder_id.clone();
        drop(first);
        assert_eq!(bench.open().folder_id, id);

        let copy = bench.base.join("copy");
        fs::create_dir_all(copy.join(".minna")).unwrap();
        fs::copy(bench.root().join(".minna/id"), copy.join(".minna/id")).unwrap();
        let other = open(&bench.data(), &copy).unwrap();
        assert_ne!(other.folder_id, id);
        drop(other);

        // Moved, not copied: the same id, so the same history.
        let moved = bench.base.join("moved");
        fs::rename(bench.root(), &moved).unwrap();
        assert_eq!(open(&bench.data(), &moved).unwrap().folder_id, id);
    }

    #[test]
    fn an_id_from_the_folder_cannot_lead_elsewhere() {
        let bench = Bench::new("bad-id");
        fs::create_dir_all(bench.root().join(".minna")).unwrap();
        for bad in ["..\\..\\..\\evil", "", "0123", "0123456789abcde/"] {
            fs::write(bench.root().join(".minna/id"), bad).unwrap();
            let core = bench.open();
            assert_eq!(core.folder_id.len(), 16);
            assert!(core.dir.starts_with(bench.data().join("folders")));
        }
    }

    #[test]
    fn a_missing_folder_is_not_made() {
        let bench = Bench::new("missing");
        let gone = bench.base.join("no such");
        assert_eq!(open(&bench.data(), &gone).err().unwrap().code, Code::Folder);
        assert!(!gone.exists());
    }

    #[test]
    fn settings_and_log() {
        let bench = Bench::new("settings");
        let db = bench.open().db;
        set_setting(&db, "app", "look", &json!({"ink": 1})).unwrap();
        set_setting(&db, "app", "look", &json!([1, null])).unwrap();
        set_setting(&db, "lamp", "look", &json!("x")).unwrap();
        assert_eq!(
            json!(settings(&db, "app").unwrap()),
            json!({"look": [1, null]})
        );
        set_setting(&db, "app", "look", &json!(null)).unwrap();
        assert_eq!(json!(settings(&db, "app").unwrap()), json!({}));
        let big = json!("x".repeat(1_000_001));
        assert_eq!(
            set_setting(&db, "app", "big", &big).unwrap_err().code,
            Code::Big
        );
        assert_eq!(settings(&db, "core").unwrap_err().code, Code::Name);

        let a = log_append(&db, "cards", vec![json!({"g": 1}), json!(2)]).unwrap();
        log_append(&db, "other", vec![json!(3)]).unwrap();
        assert_eq!(log_read(&db, "cards", 0).unwrap(), a);
        assert_eq!(log_read(&db, "cards", a[0].id).unwrap(), a[1..]);
        let refused = log_append(&db, "cards", vec![json!(1), json!("x".repeat(70_000))]);
        assert_eq!(refused.unwrap_err().code, Code::Big);
        assert_eq!(log_read(&db, "cards", 0).unwrap().len(), 2);
    }
}
