//! Builder B. What was done to the notes: runs, the list of changes, undo, history.
//! Change notes only with `Core::put`, which gives the new version and checks the disk.

use crate::{
    store::Core,
    types::{Changes, R, Undone, Version},
};
use rusqlite::Connection;

pub fn changes(_db: &Connection, _since: i64, _by: Option<&str>) -> R<Changes> {
    Ok(Changes::default())
}

/// `seq` is filled in by `commands.rs`.
pub fn undo(_core: &mut Core, _changes: &[String]) -> R<Undone> {
    Ok(Undone::default())
}

pub fn history(_db: &Connection, _id: &str) -> R<Vec<Version>> {
    Ok(vec![])
}

pub fn version_text(_db: &Connection, _version: i64) -> R<String> {
    Ok(String::new())
}
