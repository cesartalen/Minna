//! Builder B. Finding: search, the agent's index, gather and related.
//! Reading functions take the reading connection, so they never wait for a save. `Names::load(db)` resolves references.

use crate::{
    store::Core,
    types::{Found, Gathered, Index, R},
};
use rusqlite::Connection;

/// Run by `store::prepare` when a database is made. `find` has the note's row id as rowid.
pub const SCHEMA: &str =
    "CREATE VIRTUAL TABLE find USING fts5(title, words, body, content='', contentless_delete=1,
  prefix='1 2 3', tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE vocab USING fts5vocab(find, 'row');";

/// Called inside the transaction for every note that was changed or renamed, never for Minna's own files.
pub fn put(_core: &Core, _note: i64, _title: &str, _text: &str) -> R<()> {
    Ok(())
}

/// Called inside the transaction when a note is gone.
pub fn drop_note(_core: &Core, _note: i64) -> R<()> {
    Ok(())
}

/// Called inside the transaction, once, when an index file changed or when names changed so that references may lead elsewhere.
pub fn reindex(_core: &Core) -> R<()> {
    Ok(())
}

/// What one reading connection keeps in memory, such as the list of all words. One per process, behind the reader's lock.
#[derive(Default)]
pub struct Words;

pub fn index(_db: &Connection) -> R<Index> {
    Ok(Index::default())
}

pub fn search(_db: &Connection, _words: &mut Words, _query: &str) -> R<Found> {
    Ok(Found::default())
}

pub fn gather(_db: &Connection, _words: &mut Words, about: &[String]) -> R<Vec<Gathered>> {
    Ok(about.iter().map(|_| Gathered::default()).collect())
}

pub fn related(
    _db: &Connection,
    _words: &mut Words,
    _text: &str,
    _count: usize,
    _except: Option<&str>,
) -> R<Vec<String>> {
    Ok(vec![])
}
