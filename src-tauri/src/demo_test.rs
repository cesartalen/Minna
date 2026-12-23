//! `tests/demo.json` is what the page shows in an ordinary browser: the sample folder as the core gives it, in the
//! shapes of `core.ts`. Run with `UPDATE_DEMO=1` to write it again.

use super::sample;
use crate::{changes, edit, names, notes::tests::Bench, search};
use serde_json::{Map, Value, json};
use std::fs;

/// 22 December 2026, 02:10 UTC: the agent's night.
const NIGHT: i64 = 1_797_905_400_000;

/// Dates come from the notes, and what depends on this run gets numbers of its own.
fn demo() -> Value {
    let bench = Bench::new("demo");
    for (path, text) in sample::before() {
        bench.write(&path, text);
    }
    let mut core = bench.ready();
    core.test.clock = Some(NIGHT);
    let (before, now) = (sample::before(), sample::now());
    for path in before.keys().filter(|p| !now.contains_key(*p)) {
        bench.take_out(path);
    }
    for (path, text) in &now {
        if before.get(path) != Some(text) {
            bench.write(path, text);
        }
    }
    core.look_now().unwrap();

    let mut notes = edit::notes(&core.db).unwrap();
    notes.sort_by(|a, b| a.id.cmp(&b.id));
    let today = crate::store::day(
        &core.db,
        crate::files::nanos(std::time::SystemTime::now()) / 1_000_000_000,
    )
    .unwrap();
    for n in &mut notes {
        n.head = 1;
        // Those without a date of their own have the day this file was made.
        if n.date == today && !n.meta.contains_key("date") {
            n.date = "2026-11-28".into();
        }
    }
    let mut texts = Map::new();
    for (path, text) in before.iter().chain(&now) {
        if path.ends_with(".md") && !names::own(path) {
            texts.insert(names::id(path).into(), json!(text));
        }
    }
    let mut questions = edit::questions(&core.db).unwrap();
    questions.sort_by_key(|q| (q.note.clone(), q.at, q.front.clone()));
    for (i, q) in questions.iter_mut().enumerate() {
        q.id = (i + 1).to_string();
    }
    let mut list = changes::changes(&core.db, 0, None).unwrap().list;
    list.sort_by(|a, b| a.note.cmp(&b.note));
    let count = list.len();
    for (i, c) in list.iter_mut().enumerate() {
        (c.id, c.run) = ((count - i).to_string(), 1);
    }
    json!({
        "notes": notes,
        "texts": texts,
        "parts": core.parts.list,
        "questions": questions,
        "index": search::index(&core.db).unwrap().list,
        "changes": list,
    })
}

#[test]
fn the_page_in_a_browser_shows_what_the_core_gives() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/demo.json");
    let new = demo();
    assert!(new["changes"].as_array().is_some_and(|c| c.len() == 4));
    if std::env::var_os("UPDATE_DEMO").is_some() {
        fs::write(path, serde_json::to_string_pretty(&new).unwrap() + "\n").unwrap();
    }
    let old: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    for key in ["notes", "texts", "parts", "questions", "index", "changes"] {
        assert_eq!(
            old[key], new[key],
            "{key} is old: run again with UPDATE_DEMO=1"
        );
    }
}
