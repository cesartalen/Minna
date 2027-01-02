//! The contract with the page, `src/core.ts`, as Rust types. The comments there are the specification.

use rusqlite::ErrorCode;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type R<T> = Result<T, CoreError>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Code {
    Missing,
    Taken,
    Name,
    Busy,
    Readonly,
    Full,
    Big,
    Folder,
    Running,
    Newer,
    Changed,
    Power,
    Outside,
    Late,
    Inside,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CoreError {
    pub code: Code,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

/// `return Err(fail(Code::Missing, "no such note"))`
pub fn fail(code: Code, message: impl Into<String>) -> CoreError {
    CoreError {
        code,
        message: message.into(),
        id: None,
    }
}

impl CoreError {
    pub fn about(mut self, id: &str) -> CoreError {
        self.id = Some(id.into());
        self
    }
    /// Is it the folder that is away, and not something wrong with a note?
    pub fn is_away(&self) -> bool {
        self.code == Code::Folder
    }
}

impl From<rusqlite::Error> for CoreError {
    fn from(error: rusqlite::Error) -> CoreError {
        let code = match error.sqlite_error_code() {
            Some(ErrorCode::DiskFull) => Code::Full,
            _ => Code::Inside,
        };
        fail(code, format!("database: {error}"))
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(error: serde_json::Error) -> CoreError {
        fail(Code::Inside, format!("json: {error}"))
    }
}

impl From<std::io::Error> for CoreError {
    fn from(error: std::io::Error) -> CoreError {
        use std::io::ErrorKind::*;
        let code = match (error.raw_os_error(), error.kind()) {
            // Sharing and lock violations: another program holds the file.
            (Some(32 | 33), _) if cfg!(windows) => Code::Busy,
            (_, TimedOut) => Code::Busy,
            (_, PermissionDenied | ReadOnlyFilesystem) => Code::Readonly,
            (_, StorageFull | QuotaExceeded) => Code::Full,
            (_, NotFound) => Code::Missing,
            (_, AlreadyExists) => Code::Taken,
            (_, InvalidFilename) => Code::Name,
            _ => Code::Inside,
        };
        fail(code, format!("file: {error}"))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Note,
    Day,
    News,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Span {
    pub from: String,
    pub to: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Meta {
    One(String),
    Many(Vec<String>),
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Picture {
    pub link: String,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Problem {
    #[default]
    #[serde(rename = "")]
    None,
    #[serde(rename = "big")]
    Big,
    #[serde(rename = "refused")]
    Refused,
    #[serde(rename = "cloud")]
    Cloud,
    #[serde(rename = "binary")]
    Binary,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Made {
    pub path: String,
    /// False: it was there and has something in it.
    pub made: bool,
}

/// In the database (`note.info`) `near` is as written and `id`, `was` and `head` are empty: they are filled in on the way out.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub was: Vec<String>,
    pub head: i64,
    pub title: String,
    pub untitled: bool,
    pub folder: String,
    pub date: String,
    pub kind: Kind,
    pub span: Option<Span>,
    pub question: String,
    pub gist: String,
    pub source: String,
    pub because: String,
    pub near: Vec<String>,
    pub meta: BTreeMap<String, Meta>,
    pub start: String,
    pub words: usize,
    pub picture: Option<Picture>,
    pub problem: Problem,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Text {
    pub id: String,
    pub head: i64,
    pub text: String,
}

/// [from, to), counted in UTF-16 units as JavaScript does.
pub type Range = [usize; 2];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
// "asked" is its name in the contract.
#[allow(clippy::enum_variant_names)]
pub enum Asked {
    #[default]
    Pair,
    Asked,
    Note,
}

/// In the database (`question.info`) `near` is as written and `id` and `note` are empty.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Question {
    pub id: String,
    pub note: String,
    pub kind: Asked,
    pub front: String,
    pub back: String,
    pub when: String,
    pub from: String,
    pub near: Vec<String>,
    pub at: Option<Range>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Ref {
    pub note: String,
    pub label: String,
    pub at: Option<Range>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Term {
    pub term: String,
    pub refs: Vec<Ref>,
    pub see: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Index {
    pub list: Vec<Term>,
    pub bad: Vec<usize>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Part {
    pub id: String,
    pub title: String,
    pub folders: Vec<String>,
    pub about: String,
    pub form: String,
    pub why: String,
    pub lang: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Parts {
    pub head: i64,
    pub list: Vec<Part>,
    pub bad: Vec<usize>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Names,
    Reading,
    Ready,
    Away,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    pub phase: Phase,
    pub done: usize,
    pub total: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Unsaved {
    pub key: String,
    pub id: Option<String>,
    pub text: String,
    pub at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Start {
    pub folder: Option<String>,
    pub seq: u64,
    /// This page's number, see `Powers::new_page`.
    pub page: u64,
    pub status: Status,
    pub notes: Vec<Note>,
    pub parts: Parts,
    pub unsaved: Vec<Unsaved>,
    /// "", "failed" or "asked"
    pub safe: String,
    /// The page before this one went down.
    pub fell: bool,
    /// Somebody was typing just then, so the last letters may be missing.
    pub typing: bool,
    /// What the page had told of with `draft` when the whole browser went.
    pub drafts: BTreeMap<String, crate::drafts::Draft>,
    pub repaired: Repaired,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Repaired {
    #[default]
    #[serde(rename = "")]
    No,
    #[serde(rename = "backup")]
    Backup,
    #[serde(rename = "empty")]
    Empty,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Look {
    pub path: String,
    pub notes: usize,
    pub more: bool,
    pub cloud: bool,
    /// "", "drive", "home", "readonly" or "missing"
    pub refused: String,
}

/// What a write came to. `seq` is filled in by `commands.rs`. `text` is there only when `ok` is false.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Saved {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    pub id: String,
    pub head: i64,
    /// When `ok`: what `undo` takes. "" if the text was already the same.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<Option<String>>,
}

/// A file that a plugin shows. `mark` is another one when its bytes are.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct File {
    pub id: String,
    pub size: u64,
    pub mark: String,
}

/// What saving such a file came to. `mark`: of what is there now, "" if nothing is. `change` as in `Saved`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Wrote {
    pub seq: u64,
    pub ok: bool,
    pub mark: String,
    pub change: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Gone {
    pub seq: u64,
    pub change: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Removed {
    Done { seq: u64, ok: bool, change: String },
    Not(Saved),
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Renamed {
    pub seq: u64,
    pub id: String,
    pub updated: Vec<String>,
    pub left: Vec<String>,
    pub change: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Piece {
    pub before: Option<String>,
    pub after: Option<String>,
    pub at: Option<Range>,
    pub from: Option<String>,
    /// For `undo`, when it can be undone without the others.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undone: Option<String>,
}

/// How a note or a picture was in the middle of a change. `undo` of the id goes back to it. None: one cannot, since it was
/// not there, or there is no copy.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Between {
    pub id: Option<String>,
    pub at: i64,
}

/// What came after this has been undone, by that.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Back {
    pub at: i64,
    pub by: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    App,
    Outside,
    Index,
    Undo,
    Found,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Did {
    New,
    Edited,
    Moved,
    Removed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Change {
    pub id: String,
    pub run: i64,
    pub at: i64,
    pub by: By,
    pub note: String,
    pub title: String,
    pub kind: Did,
    pub from: Option<String>,
    pub pieces: Vec<Piece>,
    pub cut: bool,
    pub wrote: String,
    pub why: String,
    /// The plugin that did it by itself. Then `by` is outside.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin: Option<String>,
    pub undone: Option<String>,
    /// It was undone from a terminal.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub terminal: bool,
    /// Only for a picture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<Kept>,
    /// When it is not one moment.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub began: Option<i64>,
    /// Oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<Between>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub back: Option<Back>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strays: Vec<String>,
}

/// Can a change to a picture be undone, and if not, why?
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kept {
    Yes,
    Big,
    None,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Unkept {
    pub count: usize,
    pub some: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Changes {
    pub list: Vec<Change>,
    pub more: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unkept: Option<Unkept>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct UndoneOne {
    pub change: String,
    pub by: String,
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Refused {
    pub change: String,
    pub note: String,
    /// "touched", "words", "gone", "taken", "busy", "readonly", "full", "outside" or "failed", and for pictures "lost" or "copy"
    pub why: String,
    pub before: Option<String>,
    pub now: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Undone {
    pub seq: u64,
    pub done: Vec<UndoneOne>,
    pub refused: Vec<Refused>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Version {
    pub version: i64,
    pub at: i64,
    pub by: By,
    pub id: String,
    pub gone: bool,
    pub size: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Hit {
    pub note: String,
    pub question: Option<String>,
    pub text: String,
    pub marks: Vec<Range>,
    pub at: Option<Range>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Via {
    pub term: String,
    pub see: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Found {
    pub hits: Vec<Hit>,
    pub total: usize,
    pub via: Option<Via>,
    pub loose: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Gathered {
    pub core: Vec<String>,
    pub rest: Vec<String>,
    pub questions: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub api: i64,
    pub bundled: bool,
    /// "new", "on", "off", "changed" or "broken"
    pub state: String,
    pub error: String,
    pub offer: String,
    pub url: Option<String>,
    pub css: bool,
    pub since: Option<i64>,
    /// What it asks for, or has when it is on, and what the approved copy that runs has.
    pub powers: Vec<String>,
    pub had: Vec<String>,
    /// It was turned on before it had to be asked about, and is off until the person has said what it may do.
    pub waits: bool,
    /// The endings of the files that it shows, in the same way.
    pub files: Vec<String>,
    pub shows: Vec<String>,
    /// Somebody is making it: what is saved in its folder runs at once.
    pub making: bool,
    /// Only while it is being made: when a picture of the window was asked for last.
    pub shot: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LogEntry {
    pub id: i64,
    pub at: i64,
    pub data: serde_json::Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rename {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stale {
    pub questions: bool,
    pub index: bool,
    pub changes: bool,
    pub plugins: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Changed {
    pub seq: u64,
    pub by: By,
    pub renamed: Vec<Rename>,
    pub removed: Vec<String>,
    pub notes: Vec<Note>,
    pub files: Vec<String>,
    pub parts: Option<Parts>,
    pub stale: Stale,
}
