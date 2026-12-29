//! What is under way: everything that is not yet both on the disk and in the history. All that begins or ends such a thing
//! is here, and `save` is the order in which it is done.
//!
//! In the database, so that a stop loses nothing:
//! - `unsaved` has what somebody has typed. A row begins before the file is touched (`hold`), or while somebody else has
//!   the core (`early`). It ends when the text is in the history (`saved`), when the text has become a note of its own
//!   (`drop_texts`) or when the person does not want it (`forget`). `stuck` is one that only the person can decide about, and
//!   the others are saved at the next start. All are written down beside the database too (`write_down_kept`).
//! - `doing` has what the app does by itself: a removal, an undo, the references of a rename. A row begins in `begin`, and
//!   ends when it is recorded, or came to nothing (`end`). If nobody could wait for it, the look that sees it done records it
//!   (`record_doing`).
//!
//! In memory, for as long as the program and the page last:
//! - `Core::late` has the saves that had begun to change a file when nobody could wait any longer. Each has its row still, and
//!   ends in `Core::finish_late`, before the next change or look.
//! - `Page` is what the page still has of all this. It ends when the page is loaded again (`Folder::forgot`).

use crate::{
    encoding,
    files::Mark,
    names::{self, Names, id, key},
    notes::{Author, Put, State},
    repair,
    store::{self, Core},
    types::{Code, R, Unsaved, fail},
};
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashMap;

#[derive(Default)]
pub struct Page {
    /// Rows in `unsaved` whose text it sent and still has, by `names::key`. The next text for that note takes the row over.
    pub sent: HashMap<String, i64>,
    /// Notes whose late saves came to their end: the heads the page may still have, and last the one that is. All between them
    /// is its own text.
    pub followed: HashMap<i64, Vec<i64>>,
}

impl Page {
    /// A kept text goes with its note. Another note that gets that name has nothing to do with it.
    pub fn moved(&mut self, from: &str, to: &str) {
        let sent = self.sent.remove(from);
        self.sent.remove(to);
        self.sent.extend(sent.map(|row| (to.to_string(), row)));
    }

    /// A late save has made `head` of `base`.
    pub fn follows(&mut self, note: i64, base: i64, head: i64) {
        let heads = self.followed.entry(note).or_default();
        if heads.last() != Some(&base) {
            *heads = vec![base];
        }
        heads.push(head);
    }

    /// Is `head` the page's own text, on top of the `base` that it has?
    pub fn is_own(&self, note: i64, base: i64, head: i64) -> bool {
        let heads = self.followed.get(&note);
        heads.is_some_and(|h| h.last() == Some(&head) && h.contains(&base))
    }

    /// What it sends from now on is another text.
    pub fn has_not(&mut self, row: i64) {
        self.sent.retain(|_, r| *r != row);
    }
}

/// A row in `doing`, see there.
pub(crate) struct Doing {
    pub row: i64,
    pub note: Option<i64>,
    pub path: String,
    pub content: Option<Vec<u8>>,
    part_of: Option<i64>,
    undoes: Option<i64>,
}

/// Is this row still needed?
pub const WAITS: &str =
    "SELECT 1 FROM unsaved WHERE id=?1 UNION ALL SELECT 1 FROM doing WHERE id=?1";

// ---------------------------------------------------------------- what somebody has typed

/// Keeps a text over a connection of one's own, while somebody else has the core. No id: it belongs to no note.
pub fn early(db: &Connection, id: Option<&str>, text: &str) -> R<i64> {
    db.prepare_cached(
        "INSERT INTO unsaved(path,base,content,at,stuck) VALUES(?1,iif(?2,x'',NULL),?3,?4,1)",
    )?
    .execute(params![
        names::path(id.unwrap_or("new")),
        id.is_some(),
        text.as_bytes(),
        store::clock()
    ])?;
    Ok(db.last_insert_rowid())
}

/// Texts that were typed but could not be saved, oldest first.
pub fn unsaved(db: &Connection) -> R<Vec<Unsaved>> {
    let mut query =
        db.prepare_cached("SELECT id,path,base IS NULL,content,at FROM unsaved ORDER BY id")?;
    let mut rows = query.query([])?;
    let mut all = vec![];
    let mut names = None;
    while let Some(row) = rows.next()? {
        // Most often there are none, and the names take a while.
        let names = match &mut names {
            Some(names) => names,
            none => none.insert(Names::load(db)?),
        };
        let path: String = row.get(1)?;
        let id = id(&path);
        let new: bool = row.get(2)?;
        let content: Vec<u8> = row.get(3)?;
        all.push(Unsaved {
            key: row.get::<_, i64>(0)?.to_string(),
            id: (!new).then(|| names.resolve(id).unwrap_or(id).to_string()),
            text: encoding::typed(&content),
            at: row.get(4)?,
        });
    }
    Ok(all)
}

impl Core {
    /// Keeps a text in the database until it is safe on the disk. The page has it too, so the next one for this note replaces it;
    /// but texts from before the page was started stay until the person has said what to do.
    pub(crate) fn hold(
        &mut self,
        path: &str,
        base: Option<&[u8]>,
        content: &[u8],
        stuck: bool,
    ) -> R<i64> {
        if !self.who.is_empty() {
            return Ok(0);
        }
        let at = self.now();
        // A new note has sent nothing before, even if one with its name has.
        let mine = base.and_then(|_| self.page.sent.get(&key(path)).copied());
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
            self.page.sent.insert(key(path), row);
        }
        Ok(row)
    }

    fn keep(&self, path: &str, base: Option<&[u8]>, content: &[u8], stuck: bool) -> R<i64> {
        self.db
            .prepare_cached("INSERT INTO unsaved(path,base,content,at,stuck) VALUES(?,?,?,?,?)")?
            .execute(params![path, base, content, self.now(), stuck])?;
        Ok(self.db.last_insert_rowid())
    }

    /// The text is safe: it and what the page sent before it for this note need not be kept.
    /// `row` 0: whatever the page sent. Otherwise what it has sent since stays.
    pub(crate) fn saved(&mut self, path: &str, row: i64, content: &[u8]) -> R<()> {
        let path_key = key(path);
        let mine = match self.page.sent.get(&path_key) {
            Some(told) if row == 0 || row == *told => {
                self.page.sent.remove(&path_key).unwrap_or(row)
            }
            _ => row,
        };
        self.db
            .prepare_cached("DELETE FROM unsaved WHERE id IN (?1,?2) OR (content=?3 AND (path=?4 OR base IS NULL))")?
            .execute(params![row, mine, content, path])?;
        Ok(())
    }

    /// A text that need not be kept any more: it is a note now, or nobody wants it.
    pub(crate) fn drop_kept(&self, row: i64) -> R<()> {
        self.db
            .prepare_cached("DELETE FROM unsaved WHERE id=?")?
            .execute([row])?;
        Ok(())
    }

    /// These texts have become a note of their own.
    pub(crate) fn drop_texts(&self, texts: [&str; 2]) -> R<()> {
        self.db
            .prepare_cached("DELETE FROM unsaved WHERE content IN (?,?)")?
            .execute(texts.map(str::as_bytes))?;
        Ok(())
    }

    /// Only the person can say what is to be done with it.
    pub(crate) fn offer(&self, row: i64) -> R<()> {
        self.db
            .prepare_cached("UPDATE unsaved SET stuck=1 WHERE id=?")?
            .execute([row])?;
        Ok(())
    }

    /// The row of this text, if somebody has typed it and it is being saved in this file.
    pub(crate) fn on_its_way(&self, path: &str, content: &[u8]) -> R<Option<i64>> {
        let row = self
            .db
            .prepare_cached("SELECT id FROM unsaved WHERE path=? AND content=? AND stuck=0")?
            .query_row(params![path, content], |r| r.get(0));
        Ok(row.optional()?)
    }

    /// The person said no to a text that was kept.
    pub fn forget(&mut self, kept: &str) -> R<()> {
        let row: i64 = kept
            .parse()
            .map_err(|_| fail(Code::Missing, "no such text"))?;
        self.drop_kept(row)?;
        self.page.has_not(row);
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

    // ---------------------------------------------------------------- what the app does by itself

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

    /// A removal of this file that nobody waited for is begun again.
    pub(crate) fn end_removal(&self, path: &str) -> R<()> {
        self.db
            .prepare_cached("DELETE FROM doing WHERE path=? AND content IS NULL")?
            .execute([path])?;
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

    pub(crate) fn all_doing(&self) -> R<Vec<Doing>> {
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
}
