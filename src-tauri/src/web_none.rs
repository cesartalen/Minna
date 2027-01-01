//! In place of `web.rs` where Windows' own browser is not there.
use crate::{
    powers::Thing,
    types::{Code, R, fail},
};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::AppHandle;

fn none<T>() -> R<T> {
    Err(fail(Code::Outside, "web pages are only shown on Windows"))
}
pub type Spot = Value;
pub struct Web {
    pub plugin: String,
    pub told: Told,
}
pub struct Told;
impl Told {
    pub async fn read(&self) -> Vec<Value> {
        vec![]
    }
}
impl Web {
    pub async fn act(&self, _: &str, _: String) -> R<Value> {
        none()
    }
}
pub async fn open(
    _: &AppHandle,
    _: PathBuf,
    _: (String, String),
    _: &str,
    _: Vec<String>,
) -> R<Thing> {
    none()
}
pub async fn forget(_: &AppHandle, _: PathBuf, _: String) -> R<()> {
    none()
}
pub async fn place(_: &AppHandle, _: Vec<(Arc<Thing>, Spot)>) -> R<()> {
    none()
}
pub async fn cover(_: &AppHandle, _: bool) -> R<()> {
    Ok(())
}
pub fn moved() {}
pub fn end(_: &Path) {}
