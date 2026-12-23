//! Builder B. Offers, approval and serving of plugins.

use crate::types::{Code, PluginInfo, R, fail};
use rusqlite::Connection;
use std::path::Path;

pub fn list(_db: &Connection, _root: &Path) -> R<Vec<PluginInfo>> {
    Ok(vec![])
}

pub fn allow(_db: &Connection, _root: &Path, id: &str, _offer: &str) -> R<PluginInfo> {
    Err(fail(Code::Missing, "no such plugin").about(id))
}

pub fn deny(_db: &Connection, _root: &Path, id: &str) -> R<PluginInfo> {
    Err(fail(Code::Missing, "no such plugin").about(id))
}

/// Is any plugin from the folder turned on? Then the next start is a safe one until `started` is called.
pub fn any_on(_db: &Connection) -> R<bool> {
    Ok(false)
}

/// The approved copy of `/plugins/<id>/<rev>/<name>`, with its content type. None for everything else.
pub fn serve(_db: &Connection, _path: &str) -> R<Option<(Vec<u8>, &'static str)>> {
    Ok(None)
}
