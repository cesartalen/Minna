//! Builder B. The database when things have gone wrong: quick check, the daily copy, taking it back, older versions.

use crate::{
    store,
    types::{R, Repaired},
};
use rusqlite::Connection;
use std::path::Path;

/// Opens `<dir>/minna.db`, made if missing. After taking the copy back or beginning again, the setting `core/indexed` must be
/// missing, so that the next look at the folder records what it meets as `found`.
pub fn open(dir: &Path) -> R<(Connection, Repaired)> {
    Ok((store::connect(&dir.join("minna.db"))?, Repaired::No))
}

/// Called in the background once the folder is read, and then once an hour. Makes the copy when the last one is a day old.
/// Opens its own connection.
pub fn daily(_dir: &Path) -> R<()> {
    Ok(())
}
