//! The database when things have gone wrong: the daily copy, taking it back, beginning again.
//! History and reviews cannot be made again from the folder, so everything that can still be read is brought along.

use crate::{
    encoding, files, store,
    types::{Code, CoreError, R, Repaired, fail},
};
use rusqlite::{Connection, ErrorCode, OpenFlags, types::Value};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Duration,
};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Opens `<dir>/minna.db`, made if missing. After taking the copy back or beginning again, the setting `core/indexed` is
/// missing, so that the next look at the folder records what it meets as `found`.
pub fn open(dir: &Path) -> R<(Connection, Repaired)> {
    let path = dir.join("minna.db");
    let backup = dir.join("minna-backup.db").exists();
    let mut made = 0;
    if path.exists() {
        // Before anything is read or put aside. If not even this can be read, that is for `damaged` to say.
        match Connection::open(&path)
            .map_err(CoreError::from)
            .and_then(|db| store::version(&db))
        {
            Err(e) if e.code == Code::Newer => return Err(e),
            version => made = version.unwrap_or(-1),
        }
    }
    let lost = match path.exists() {
        true => dir.join("damaged").exists() || damaged(&path, backup)?,
        false => backup,
    };
    if lost {
        return replace(dir);
    }
    if made > 0 {
        return Ok((store::connect(&path)?, Repaired::No));
    }
    // The first one, or somebody has removed the one that was here.
    new_token(dir)?;
    let db = store::connect(&path)?;
    bring_kept(dir, &db)?;
    Ok((db, Repaired::No))
}

/// The database and its daily copy, those that are there.
pub fn both(dir: &Path) -> impl Iterator<Item = PathBuf> {
    let both = ["minna.db", "minna-backup.db"].map(|name| dir.join(name));
    both.into_iter().filter(|file| file.exists())
}

/// Every token the databases here have had, see `Core::tokens`.
pub fn tokens(dir: &Path) -> R<Vec<String>> {
    let all = match fs::read_to_string(dir.join("token")) {
        Err(e) if e.kind() == ErrorKind::NotFound => return new_token(dir),
        all => all?,
    };
    let all: Vec<String> = all.lines().map(Into::into).collect();
    match all.last().is_some_and(|t| store::is_id(t)) {
        true => Ok(all),
        false => new_token(dir),
    }
}

/// Before a database is made anew: it numbers its rows from the start, and must not take older files for its own.
fn new_token(dir: &Path) -> R<Vec<String>> {
    let old = fs::read_to_string(dir.join("token")).unwrap_or_default();
    let mut all: Vec<String> = old.lines().map(Into::into).collect();
    all.push(store::new_id());
    files::write_flushed(&dir.join("token"), all.join("\n").as_bytes())?;
    Ok(all)
}

/// Call when the database has given an error that `is_damage`. The next start repairs it.
pub fn mark(dir: &Path) {
    let _ = fs::write(dir.join("damaged"), "");
}

pub fn is_damage(error: &CoreError) -> bool {
    // SQLite's own words for its errors 11 and 26.
    error.message.contains("malformed") || error.message.contains("is not a database")
}

/// Reads what a start needs, which is quick. The rest is looked through once a day.
fn damaged(path: &Path, copied: bool) -> R<bool> {
    let look = || -> rusqlite::Result<bool> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(Duration::from_secs(5))?;
        let made: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if made == 0 {
            // Stopped before it was made, unless there is a copy of what it once was.
            return Ok(!copied);
        }
        for part in [
            "note WHERE length(info)+length(was)+length(path)>=0",
            "version WHERE id=(SELECT max(id) FROM version)",
            "setting",
            "unsaved WHERE length(content)>=0",
            "question",
            "plugin",
        ] {
            let count = format!("SELECT count(*) FROM {part}");
            db.query_row(&count, [], |r| r.get::<_, i64>(0))?;
        }
        Ok(true)
    };
    Ok(!good(look())?)
}

/// Damage is an answer, and other errors are errors.
fn good(looked: rusqlite::Result<bool>) -> R<bool> {
    match looked {
        Err(e) => match e.sqlite_error_code() {
            Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => Ok(false),
            _ => Err(e.into()),
        },
        looked => Ok(looked?),
    }
}

fn whole(path: &Path) -> R<bool> {
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    good(db.query_row("PRAGMA quick_check(1)", [], |r| {
        Ok(r.get::<_, String>(0)? == "ok")
    }))
}

/// Puts the damaged file aside, and yesterday's copy or a new one in its place.
fn replace(dir: &Path) -> R<(Connection, Repaired)> {
    new_token(dir)?;
    let path = dir.join("minna.db");
    let aside = dir.join(format!("minna-damaged-{}.db", store::clock()));
    let beside = |p: &Path, end: &str| PathBuf::from(format!("{}{end}", p.display()));
    // The log goes first: on its own it is nothing, while an old log beside a new database would damage that one too.
    for end in ["-shm", "-wal", ""] {
        let from = beside(&path, end);
        if from.exists() {
            fs::rename(from, beside(&aside, end))?;
        }
    }
    let backup = dir.join("minna-backup.db");
    let copy = dir.join("minna-copy.db");
    let mut how = Repaired::Empty;
    if backup.exists() {
        fs::copy(&backup, &copy)?;
        if whole(&copy)? && store::connect(&copy).is_ok() {
            fs::rename(&copy, &path)?;
            how = Repaired::Backup;
        }
    }
    let db = store::connect(&path)?;
    store::set(&db, "core", "indexed", None)?;
    store::set(&db, "core", "pictures", None)?;
    // Yesterday's copy may have been made in the middle of something.
    db.execute("DELETE FROM doing", [])?;
    if aside.exists() {
        // As much as can be read. What cannot is no reason to stop.
        let _ = bring(&aside, &db);
    }
    bring_kept(dir, &db)?;
    let _ = fs::remove_file(dir.join("damaged"));
    Ok((db, how))
}

/// A text that waits for the person, in `kept/<row>.json`.
#[derive(Serialize, Deserialize)]
struct Kept {
    path: String,
    new: bool,
    at: i64,
    text: String,
}

/// Makes `kept` say what the table `unsaved` does.
pub fn write_down(dir: &Path, db: &Connection) -> R<()> {
    let kept = dir.join("kept");
    fs::create_dir_all(&kept)?;
    let mut names = vec![];
    let mut query = db.prepare("SELECT id,path,base IS NULL,at,content FROM unsaved")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let content: Vec<u8> = row.get(4)?;
        let one = Kept {
            path: row.get(1)?,
            new: row.get(2)?,
            at: row.get(3)?,
            text: encoding::typed(&content),
        };
        let name = format!("{}.json", row.get::<_, i64>(0)?);
        files::write_flushed(&kept.join("new"), &serde_json::to_vec(&one)?)?;
        fs::rename(kept.join("new"), kept.join(&name))?;
        names.push(name);
    }
    for entry in fs::read_dir(&kept)?.flatten() {
        if !names.iter().any(|n| **n == *entry.file_name()) {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

/// Keeps a text for the person to decide about, unless it is kept already. `new`: it belongs to no note.
pub fn offer(db: &Connection, path: &str, new: bool, text: &[u8], at: i64) -> R<()> {
    db.execute(
        "INSERT INTO unsaved(path,base,content,at,stuck)
         SELECT ?1,iif(?2,NULL,x''),?3,?4,1 WHERE NOT EXISTS (SELECT 1 FROM unsaved WHERE path=?1 AND content=?3)",
        rusqlite::params![path, new, text, at],
    )?;
    Ok(())
}

/// The texts that wait in another folder's history, which keeps them.
pub fn bring_waiting(from: &Path, db: &Connection) -> R<()> {
    // The last one may not be written down yet. If that cannot be done, those that are will do.
    let _ = Connection::open(from.join("minna.db"))
        .map_err(CoreError::from)
        .and_then(|old| write_down(from, &old));
    bring_kept(from, db)
}

/// Those that the database in `dir` does not have any more.
fn bring_kept(dir: &Path, db: &Connection) -> R<()> {
    for entry in fs::read_dir(dir.join("kept"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let one = fs::read(entry.path()).ok();
        let Some(one) = one.and_then(|b| serde_json::from_slice::<Kept>(&b).ok()) else {
            continue;
        };
        offer(db, &one.path, one.new, one.text.as_bytes(), one.at)?;
    }
    Ok(())
}

/// Takes unsaved text, logs and settings from a damaged database, row by row until it cannot be read any more.
fn bring(from: &Path, to: &Connection) -> R<()> {
    let old = Connection::open(from)?;
    let all = to.unchecked_transaction()?;
    for (table, columns, count) in [
        ("unsaved", "id,path,base,content,at,stuck", 6),
        ("log", "id,owner,at,data", 4),
        ("setting", "owner,key,value", 3),
    ] {
        let Ok(mut query) = old.prepare(&format!("SELECT {columns} FROM {table}")) else {
            continue;
        };
        let Ok(mut rows) = query.query([]) else {
            continue;
        };
        let marks = vec!["?"; count].join(",");
        // The newer of the two is the damaged one, except for logs, which never change.
        let or = if table == "log" { "IGNORE" } else { "REPLACE" };
        let mut put = all.prepare(&format!(
            "INSERT OR {or} INTO {table}({columns}) VALUES({marks})"
        ))?;
        while let Ok(Some(row)) = rows.next() {
            let values: Result<Vec<Value>, _> = (0..count).map(|i| row.get(i)).collect();
            let Ok(values) = values else { break };
            let json = |i: usize| matches!(&values[i], Value::Text(t) if serde_json::from_str::<serde_json::Value>(t).is_ok());
            let good = match table {
                "log" => json(3),
                "setting" => json(2) && values[0] != Value::Text("core".into()),
                _ => true,
            };
            if good {
                let _ = put.execute(rusqlite::params_from_iter(values));
            }
        }
    }
    all.commit()?;
    Ok(())
}

/// Called in the background once the folder is read, and then once an hour. Makes the copy when the last one is a day old.
/// Opens its own connection.
pub fn daily(dir: &Path) -> R<()> {
    let backup = dir.join("minna-backup.db");
    let made = fs::metadata(&backup).and_then(|m| m.modified());
    if made.is_ok_and(|at| at.elapsed().is_ok_and(|age| age < DAY)) {
        return Ok(());
    }
    let path = dir.join("minna.db");
    if !whole(&path)? {
        mark(dir);
        return Err(fail(
            Code::Inside,
            "the database is damaged and is repaired at the next start",
        ));
    }
    let new = dir.join("minna-backup.new");
    if new.exists() {
        fs::remove_file(&new)?;
    }
    let db = Connection::open(&path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute("VACUUM INTO ?", [new.to_string_lossy()])?;
    fs::File::options().write(true).open(&new)?.sync_all()?;
    fs::rename(&new, &backup)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{notes::tests::Bench, store::Core};
    use serde_json::json;
    use std::time::SystemTime;

    /// A folder's database with some of everything, closed.
    fn made(bench: &Bench) -> PathBuf {
        let core = bench.open();
        let dir = core.dir.clone();
        store::set(&core.db, "core", "indexed", Some("1")).unwrap();
        store::set_setting(&core.db, "app", "look", &json!("blue")).unwrap();
        store::log_append(&core.db, "cards", vec![json!(1), json!(2)]).unwrap();
        for i in 0..300 {
            let text = format!("{i} {}", "words ".repeat(300));
            core.db
                .execute(
                    "INSERT INTO note(path,key,mtime,size,born,info,content) VALUES(?1,?1,0,0,'2026-01-01',?2,?3)",
                    rusqlite::params![format!("n{i}.md"), json!(crate::types::Note::default()).to_string(), text],
                )
                .unwrap();
        }
        core.db
            .execute(
                "INSERT INTO unsaved(path,content,at) VALUES('n1.md','typed',1)",
                [],
            )
            .unwrap();
        dir
    }
    fn count(db: &Connection, table: &str) -> i64 {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn missing_cut_off_zeros_and_damaged() {
        for with_copy in [true, false] {
            for how in ["zeros", "cut", "text", "missing", "damaged", "empty"] {
                let bench = Bench::new("repair");
                let dir = made(&bench);
                let path = dir.join("minna.db");
                if with_copy {
                    daily(&dir).unwrap();
                    let later = store::connect(&path).unwrap();
                    store::log_append(&later, "cards", vec![json!(3)]).unwrap();
                }
                let mut bytes = fs::read(&path).unwrap();
                match how {
                    "zeros" => bytes.fill(0),
                    "cut" => bytes.truncate(50_000),
                    "text" => bytes = b"this is no database at all".repeat(100),
                    "empty" => bytes.clear(),
                    "damaged" => (4096 * 3..bytes.len())
                        .step_by(7)
                        .for_each(|i| bytes[i] ^= 0x5a),
                    _ => fs::rename(&path, dir.join("lost")).unwrap(),
                }
                if how != "missing" {
                    fs::write(&path, &bytes).unwrap();
                }
                let core = bench.open();
                let what = format!("{how}, copy {with_copy}");
                // Without a copy, an empty file is what a stop at the very first start leaves.
                let want = match (how, with_copy) {
                    ("missing", false) | ("empty", false) => Repaired::No,
                    (_, true) => Repaired::Backup,
                    _ => Repaired::Empty,
                };
                assert_eq!(core.repaired, want, "{what}");
                assert!(!core.indexed, "{what}");
                assert_eq!(
                    count(&core.db, "note"),
                    if want == Repaired::Backup { 300 } else { 0 },
                    "{what}"
                );
                drop(core);
                assert_eq!(bench.open().repaired, Repaired::No, "{what}, once more");
                let kept = fs::read_dir(&dir).unwrap().flatten();
                let kept = kept
                    .filter(|e| e.file_name().to_string_lossy().starts_with("minna-damaged"))
                    .count();
                assert_eq!(kept > 0, want != Repaired::No && how != "missing", "{what}");
            }
        }
    }

    #[test]
    fn what_can_be_read_is_brought_along() {
        let bench = Bench::new("bring");
        let dir = made(&bench);
        daily(&dir).unwrap();
        let db = store::connect(&dir.join("minna.db")).unwrap();
        store::log_append(&db, "cards", vec![json!("after the copy")]).unwrap();
        store::set_setting(&db, "app", "look", &json!("green")).unwrap();
        db.execute(
            "INSERT INTO unsaved(path,content,at) VALUES('n2.md','typed later',2)",
            [],
        )
        .unwrap();
        // Break only the notes.
        let page: i64 = db
            .query_row(
                "SELECT max(pageno) FROM dbstat WHERE name='note' AND pagetype='leaf'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
        drop(db);
        let mut bytes = fs::read(dir.join("minna.db")).unwrap();
        let at = (page as usize - 1) * 4096;
        bytes[at..at + 4096].fill(0xff);
        fs::write(dir.join("minna.db"), &bytes).unwrap();
        let core = bench.open();
        assert_eq!(core.repaired, Repaired::Backup);
        assert_eq!((count(&core.db, "log"), count(&core.db, "unsaved")), (3, 2));
        assert_eq!(store::settings(&core.db, "app").unwrap()["look"], "green");
        assert_eq!(count(&core.db, "note"), 300);
    }

    #[test]
    fn kept_texts_survive_a_database_that_cannot_be_read() {
        let bench = Bench::new("kept-files");
        bench.write("a.md", "a");
        let mut core = bench.ready();
        let write = |core: &mut Core, text: &str| {
            assert!(!core.write("a", -1, text).unwrap().ok);
            core.page.sent.clear();
            core.write_down_kept().unwrap();
        };
        write(&mut core, "typed");
        write(&mut core, "and more å");
        let first = crate::underway::unsaved(&core.db).unwrap()[0].key.clone();
        write(&mut core, "said no to");
        let last = crate::underway::unsaved(&core.db).unwrap()[2].key.clone();
        core.forget(&last).unwrap();
        core.write_down_kept().unwrap();
        assert_eq!(first, "1");
        let dir = core.dir.clone();
        drop(core);
        fs::write(dir.join("minna.db"), "no database ".repeat(1000)).unwrap();
        let mut core = bench.ready();
        let kept = |core: &Core| -> Vec<String> {
            crate::underway::unsaved(&core.db)
                .unwrap()
                .into_iter()
                .map(|u| u.text)
                .collect()
        };
        assert_eq!(core.repaired, Repaired::Empty);
        assert_eq!(kept(&core), ["typed", "and more å"]);
        core.write_down_kept().unwrap();
        core.set("a", "typed");
        core.write_down_kept().unwrap();
        assert_eq!(kept(&core), ["and more å"]);
        assert_eq!(fs::read_dir(dir.join("kept")).unwrap().count(), 1);
    }

    #[test]
    fn damage_met_later_is_marked() {
        let bench = Bench::new("marked");
        let dir = made(&bench);
        daily(&dir).unwrap();
        assert!(!is_damage(&fail(Code::Inside, "something else")));
        assert!(is_damage(
            &rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(11), None).into()
        ));
        mark(&dir);
        assert_eq!(bench.open().repaired, Repaired::Backup);
        assert_eq!(bench.open().repaired, Repaired::No);
    }

    #[test]
    fn the_copy_is_made_once_a_day_and_never_of_a_damaged_one() {
        let bench = Bench::new("daily");
        let dir = made(&bench);
        let backup = dir.join("minna-backup.db");
        fs::write(dir.join("minna-backup.new"), "left by a stop").unwrap();
        daily(&dir).unwrap();
        let first = fs::read(&backup).unwrap();
        store::set_setting(
            &store::connect(&dir.join("minna.db")).unwrap(),
            "app",
            "x",
            &json!(1),
        )
        .unwrap();
        daily(&dir).unwrap();
        assert_eq!(fs::read(&backup).unwrap(), first);
        let old = SystemTime::now() - DAY - DAY;
        fs::File::options()
            .write(true)
            .open(&backup)
            .unwrap()
            .set_modified(old)
            .unwrap();
        daily(&dir).unwrap();
        assert_ne!(fs::read(&backup).unwrap(), first);

        fs::File::options()
            .write(true)
            .open(&backup)
            .unwrap()
            .set_modified(old)
            .unwrap();
        let good = fs::read(&backup).unwrap();
        let path = dir.join("minna.db");
        let mut bytes = fs::read(&path).unwrap();
        let half = bytes.len() / 2;
        bytes[half..].iter_mut().step_by(5).for_each(|b| *b ^= 0x5a);
        fs::write(&path, bytes).unwrap();
        assert!(daily(&dir).is_err());
        assert_eq!(fs::read(&backup).unwrap(), good);
        assert_eq!(bench.open().repaired, Repaired::Backup);
    }
}
