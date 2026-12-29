//! The database of one folder: opening, schema, settings and the log. `Core` is the writing side, behind one lock.
//! The page's questions are answered over a second connection (`connect`), so they never wait for a save or a first reading.

use crate::{
    encoding, files, folder,
    names::{self, Names},
    notes::Delta,
    pictures::{self, Pictures},
    repair,
    save::Late,
    search,
    types::{Code, CoreError, LogEntry, Parts, Problem, R, Repaired, fail},
    underway::Page,
    wait,
    whose::{Choice, choose, copy},
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    io::{ErrorKind, Write},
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

/// Made at every opening, so a database from before has it too. An older Minna leaves it alone and loses nothing.
const DOING: &str = "
CREATE INDEX IF NOT EXISTS note_moved ON note(moved) WHERE moved IS NOT NULL;
-- What the app itself is in the middle of, for a next start or a look that finds it done: a removal, an undo, the
-- references of a rename. What somebody has typed is in `unsaved`.
CREATE TABLE IF NOT EXISTS doing(
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- see `Core::begin`
  note INTEGER, path TEXT NOT NULL,
  content BLOB,                     -- what the file is to hold; null: it is to go
  part_of INTEGER, undoes INTEGER); -- as in `Put`
-- A part of a change that somebody has wanted to undo by itself. It has a number as a change has, and is undone and done
-- again as one: `undoes` of its undo is this id. A row by itself says nothing.
CREATE TABLE IF NOT EXISTS part(
  id INTEGER PRIMARY KEY, change INTEGER NOT NULL,
  what TEXT NOT NULL,               -- ':' and a paragraph, or '@' and what is to be the last step, see `changes.rs`
  UNIQUE(change, what));
-- The runs of plugins, whose changes are listed by their name.
CREATE TABLE IF NOT EXISTS plugin_run(run INTEGER PRIMARY KEY, plugin TEXT NOT NULL);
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
    // These two and `written_down` are described in `underway`.
    pub(crate) page: Page,
    pub(crate) late: Vec<Late>,
    /// What `write_down_kept` last wrote: row, time and size.
    pub(crate) written_down: Option<Vec<(i64, i64, i64)>>,
    /// The names behind the references the page has been given.
    pub(crate) told_names: Names,
    /// To do at the end of the transaction: names changed, an index file changed.
    pub(crate) fresh_names: bool,
    pub(crate) fresh_index: bool,
    /// To do at the end of a look: pair notes that went with notes that came.
    pub(crate) came_or_went: bool,
    pub pictures: Pictures,
    /// The plugin that what is done now is told as, see `as_plugin`. "": the person does it.
    pub(crate) who: String,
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
    /// A number for a change, that no version gets.
    pub(crate) fn number(&self) -> R<i64> {
        self.db.execute_batch(
            "INSERT INTO sqlite_sequence(name,seq) SELECT 'version',0 WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='version');
             UPDATE sqlite_sequence SET seq=seq+1 WHERE name='version'",
        )?;
        let mut query = self
            .db
            .prepare_cached("SELECT seq FROM sqlite_sequence WHERE name='version'")?;
        Ok(query.query_row([], |r| r.get(0))?)
    }

    pub fn now(&self) -> i64 {
        #[cfg(test)]
        if let Some(at) = self.test.clock {
            return at;
        }
        clock()
    }

    pub(crate) fn parts_now(&self) -> R<Parts> {
        let paths = self.files.values().map(|r| &*r.path);
        parts(&self.db, paths.filter(|p| !names::own(p)))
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
        self.reload_pictures()
    }
}

pub fn odd(error: impl std::fmt::Display) -> CoreError {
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
    db.execute_batch(DOING)?;
    db.execute_batch(pictures::SCHEMA)?;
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
/// Error `folder` if it is not there, also when it goes in the middle of this: then it is waited for.
pub fn open(data: &Path, path: &Path) -> R<Core> {
    open_now(data, path).map_err(|e| match e.code {
        Code::Missing => fail(Code::Folder, e.message),
        _ if !files::is_there(path) => fail(Code::Folder, e.message),
        _ => e,
    })
}

fn open_now(data: &Path, path: &Path) -> R<Core> {
    let away = |e: std::io::Error| fail(Code::Folder, format!("{}: {e}", path.display()));
    let root = fs::canonicalize(path).map_err(away)?;
    if !root.is_dir() {
        return Err(fail(Code::Folder, "not a folder"));
    }
    names::inside(&root, ".minna/tmp/x")?;
    own_folder(&root).map_err(away)?;
    let Choice {
        id,
        seen,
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
    give_id(&root, &id, seen.as_ref())?;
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
    let welcome = wait::timed(&root.join("AGENTS.md"), move |_| Ok(folder::welcome(&top)));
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
        page: Page::default(),
        late: vec![],
        written_down: None,
        told_names: Names::default(),
        fresh_names: false,
        fresh_index: false,
        came_or_went: false,
        pictures: Pictures::default(),
        who: String::new(),
        #[cfg(test)]
        test: Default::default(),
        lock: Arc::new(lock),
    };
    core.reload()?;
    core.told_names = core.names.clone();
    core.parts = core.parts_now()?;
    Ok(core)
}

/// Makes `.minna` and `tmp` in it, but never the notes folder: that would stand in the way of the real one, which has just gone.
pub fn own_folder(root: &Path) -> std::io::Result<()> {
    let own = root.join(".minna");
    for dir in [own.join("tmp"), own].iter().rev() {
        fs::create_dir(dir).or_else(|e| if dir.is_dir() { Ok(()) } else { Err(e) })?;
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
        id => id.map_or(String::new(), |d| encoding::text(&d.bytes)),
    };
    let id = id.trim();
    Ok(is_id(id).then(|| id.to_lowercase()))
}

/// `seen`: the id it had when this one was chosen. Error `folder` if another has taken its place since.
pub fn give_id(root: &Path, id: &str, seen: Option<&String>) -> R<()> {
    let file = id_file(root);
    // Asked first: one that has come when it is read is another folder's.
    let there = files::is_there(&file);
    match read_id(root)? {
        Some(now) if now == id => Ok(()),
        now if now.as_ref() == seen && there => Ok(fs::write(file, id)?),
        now if now.as_ref() == seen => first_id(&file, id),
        _ => Err(fail(Code::Folder, "another folder is in its place")),
    }
}

/// Never over another, which may have come a moment ago.
fn first_id(file: &Path, id: &str) -> R<()> {
    let mut new = fs::File::create_new(file).map_err(|e| match e.kind() {
        ErrorKind::AlreadyExists => fail(Code::Folder, "another folder is in its place"),
        _ => e.into(),
    })?;
    Ok(new.write_all(id.as_bytes())?)
}

pub fn new_id() -> String {
    use std::hash::{BuildHasher, RandomState};
    // RandomState is seeded by the system, so two computers do not choose the same.
    format!("{:016x}", RandomState::new().hash_one(clock()))
}

/// The parts as `.minna/parts.md` has them, or one per folder at the top. `notes`: the ids of all notes.
pub fn parts<'a>(db: &Connection, notes: impl Iterator<Item = &'a str>) -> R<Parts> {
    let file: Option<(i64, Vec<u8>)> = db
        .prepare_cached("SELECT head,content FROM note WHERE key='.minna/parts.md' AND gone=0")?
        .query_row([], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let top: BTreeSet<&str> = notes
        .map(|n| n.split_once('/').map_or("", |n| n.0))
        .collect();
    let mut top: Vec<String> = top.into_iter().map(String::from).collect();
    top.sort_by(|a, b| names::order(a, b));
    let text = file
        .as_ref()
        .and_then(|f| crate::encoding::decode(&f.1))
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

/// "2026-12-29 14:02", where the person is.
pub fn minute(db: &Connection, ms: i64) -> R<String> {
    Ok(db
        .prepare_cached("SELECT strftime('%Y-%m-%d %H:%M', ?, 'unixepoch', 'localtime')")?
        .query_row([ms / 1000], |r| r.get(0))?)
}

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
    // The window's own are few, and hold what every plugin has put there too, each at most 100 kB: see `ROOM` in `plugins.svelte.ts`.
    let most = if owner == "app" { 20 } else { 1 };
    if text.len() > most * 1_000_000 {
        return Err(fail(Code::Big, format!("a setting may be {most} MB")));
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
    fn one_folder_is_open_once() {
        let bench = Bench::new("twice");
        let first = bench.open();
        let again = open(&bench.data(), &bench.root()).err();
        assert_eq!(again.unwrap().code, Code::Running);
        let id = first.folder_id.clone();
        drop(first);
        bench.open();
        // Nor does a copy share its history, also when nothing has happened in it yet.
        let copy = bench.base.join("copy");
        fs::create_dir_all(copy.join(".minna")).unwrap();
        fs::copy(id_file(&bench.root()), id_file(&copy)).unwrap();
        assert_ne!(open(&bench.data(), &copy).unwrap().folder_id, id);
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
    fn a_folder_that_takes_the_place_of_another_keeps_its_id() {
        let bench = Bench::new("takes-place");
        let (root, away) = (bench.root(), bench.base.join("away"));
        let other = bench.base.join("other");
        fs::create_dir_all(other.join(".minna")).unwrap();
        let theirs = new_id();
        fs::write(id_file(&other), &theirs).unwrap();
        // It came after the look.
        let late = first_id(&id_file(&other), &new_id());
        assert_eq!(late.unwrap_err().code, Code::Folder);
        assert_eq!(read_id(&other).unwrap().as_ref(), Some(&theirs));
        // Chosen for a folder without an id, and for one that had its own.
        for mine in [None, Some(new_id())] {
            fs::create_dir_all(root.join(".minna")).unwrap();
            if let Some(mine) = &mine {
                fs::write(id_file(&root), mine).unwrap();
            }
            let choice = choose(&bench.data(), &root).unwrap();
            fs::rename(&root, &away).unwrap();
            fs::rename(&other, &root).unwrap();
            let given = give_id(&root, &choice.id, choice.seen.as_ref());
            assert_eq!(given.unwrap_err().code, Code::Folder);
            assert_eq!(read_id(&root).unwrap().as_ref(), Some(&theirs));
            fs::rename(&root, &other).unwrap();
            fs::rename(&away, &root).unwrap();
            give_id(&root, &choice.id, choice.seen.as_ref()).unwrap();
            assert_eq!(read_id(&root).unwrap(), Some(choice.id));
        }
    }

    #[test]
    fn a_folder_that_has_gone_is_not_made_again() {
        let bench = Bench::new("not-again");
        let gone = bench.base.join("gone");
        assert!(own_folder(&gone).is_err());
        assert!(!gone.exists());
        own_folder(&bench.root()).unwrap();
        own_folder(&bench.root()).unwrap();
        assert!(bench.root().join(".minna").join("tmp").is_dir());
    }

    #[test]
    fn a_folder_that_goes_while_it_is_opened_is_away() {
        let bench = Bench::new("goes");
        for i in 0..20 {
            bench.write(&format!("{i}.md"), "x");
        }
        bench.open();
        let (root, away) = (bench.root(), bench.base.join("away"));
        let over = std::sync::atomic::AtomicBool::new(false);
        let (mut opened, mut refused) = (0, 0);
        std::thread::scope(|s| {
            s.spawn(|| {
                while !over.load(std::sync::atomic::Ordering::SeqCst) {
                    if fs::rename(&root, &away).is_ok() {
                        std::thread::sleep(Duration::from_millis(3));
                        while fs::rename(&away, &root).is_err() {}
                    }
                    std::thread::sleep(Duration::from_millis(3));
                }
            });
            let wrong = (0..300).find_map(|_| match open(&bench.data(), &root) {
                Ok(_) => {
                    opened += 1;
                    None
                }
                Err(e) => {
                    refused += 1;
                    (e.code != Code::Folder).then_some(e)
                }
            });
            over.store(true, std::sync::atomic::Ordering::SeqCst);
            assert_eq!(wrong, None);
        });
        println!("opened {opened}, away {refused}");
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
            set_setting(&db, "lamp", "big", &big).unwrap_err().code,
            Code::Big
        );
        // What plugins have put in the window's own does not stop those from being kept.
        set_setting(&db, "app", "big", &big).unwrap();
        set_setting(&db, "app", "big", &json!(null)).unwrap();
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
