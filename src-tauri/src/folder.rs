//! Builder B. Choosing a folder: what is there, may it be used, and the first files in it.

use crate::types::{Look, R};
use std::path::Path;

/// Changes nothing.
pub fn inspect(path: &Path) -> R<Look> {
    Ok(Look {
        path: path.to_string_lossy().into(),
        ..Look::default()
    })
}

/// Called with the folder's real path when a folder is opened, before the database. `.minna` and `.minna/id` exist by then.
/// Writes `.minna/AGENTS.md`, and `AGENTS.md` at the top if there is none.
pub fn welcome(_root: &Path) -> R<()> {
    Ok(())
}
