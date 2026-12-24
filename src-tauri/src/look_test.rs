use super::*;
use crate::encoding;
use crate::types::Code;
use crate::{notes::tests::Bench, types::By};
use std::fs;

#[test]
fn the_first_reading_is_found_and_then_others_are_outside() {
    let bench = Bench::new("found");
    for i in 0..13 {
        bench.write(&format!("a/{i}.md"), format!("# Note {i}\n"));
    }
    let mut core = bench.ready();
    let count = |core: &Core, author: &str| -> i64 {
        let sql = "SELECT count(*) FROM version WHERE author=?";
        core.db.query_row(sql, [author], |r| r.get(0)).unwrap()
    };
    // Two of them are the files for agents that every folder gets.
    assert_eq!((count(&core, "found"), count(&core, "outside")), (15, 0));
    bench.write("a/new.md", "new");
    bench.write("a/1.md", "changed");
    core.look_now().unwrap();
    assert_eq!((count(&core, "found"), count(&core, "outside")), (15, 2));
    core.check_all();
    // Closed, and changed meanwhile: still somebody else.
    drop(core);
    bench.write("a/2.md", "while closed");
    let mut core = bench.open();
    core.look_now().unwrap();
    assert_eq!(count(&core, "outside"), 3);
    // After a repair nobody knows who.
    store::set(&core.db, "core", "indexed", None).unwrap();
    drop(core);
    bench.write("a/3.md", "after the repair");
    let mut core = bench.ready();
    assert_eq!(count(&core, "found"), 16);
    core.check_all();
}

#[test]
fn a_first_reading_that_was_interrupted_goes_on_as_found() {
    let bench = Bench::new("interrupted");
    for i in 0..450 {
        bench.write(&format!("{i}.md"), format!("text {i}"));
    }
    let mut core = bench.open();
    let plan = core.plan(&HashSet::new(), BATCH).unwrap();
    assert!(plan.more);
    assert_eq!(core.files.len(), 452, "all names are there before any text");
    let got = plan.read();
    core.take_in(plan, got, true).unwrap();
    assert!(!core.indexed);
    drop(core);
    let core = bench.ready();
    let sql = "SELECT count(*) FROM version WHERE author='found'";
    assert_eq!(
        core.db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap(),
        452
    );
}

#[test]
fn a_folder_that_is_away_removes_nothing() {
    let bench = Bench::new("away");
    bench.write("a.md", "a");
    bench.write("b/c.md", "c");
    let mut core = bench.ready();
    // The database must be elsewhere, so the folder can be moved while it is open.
    let away = bench.base.join("unplugged");
    fs::rename(bench.root(), &away).unwrap();
    assert!(core.look_now().unwrap_err().is_away());
    // An empty folder in its place is not "everything was removed" either.
    fs::create_dir_all(bench.root()).unwrap();
    assert!(core.look_now().unwrap_err().is_away());
    fs::create_dir_all(bench.root().join(".minna")).unwrap();
    fs::write(bench.root().join(".minna/id"), "0123456789abcdef").unwrap();
    assert!(core.look_now().unwrap_err().is_away());
    let saved = core.write("a", core.head_of("a"), "typed meanwhile");
    assert!(saved.unwrap_err().is_away());
    assert_eq!(core.files.len(), 4);
    // Kept, and saved when it can be.
    assert_eq!(
        crate::underway::unsaved(&core.db).unwrap()[0].text,
        "typed meanwhile"
    );
    fs::rename(bench.root(), bench.base.join("other")).unwrap();
    fs::rename(&away, bench.root()).unwrap();
    core.look_now().unwrap();
    core.check_all();
    assert_eq!(core.take_events(By::Outside).unwrap(), []);
    drop(core);
    bench.ready();
    assert_eq!(bench.read("a.md").unwrap(), "typed meanwhile");
}

#[test]
fn notes_in_a_folder_that_cannot_be_listed_stay() {
    let bench = Bench::new("unlisted");
    bench.write("a.md", "a");
    bench.write("b/c.md", "c");
    let mut core = bench.ready();
    let mut plan = core.plan(&HashSet::new(), BATCH).unwrap();
    plan.listing.unknown.push("b/".into());
    plan.seen = Some(HashSet::from(["a.md".into()]));
    bench.take_out("b/c.md");
    core.take_in(plan, vec![], false).unwrap();
    assert!(core.files.contains_key("b/c.md"));
    core.look_now().unwrap();
    assert!(!core.files.contains_key("b/c.md"));
}

#[test]
fn removing_our_own_folder_does_not_remove_the_notes() {
    let bench = Bench::new("no-minna");
    bench.write("a.md", "a");
    let mut core = bench.ready();
    fs::rename(bench.root().join(".minna"), bench.base.join("minna-out")).unwrap();
    core.look_now().unwrap();
    assert!(core.set("a", "b").ok);
    assert_eq!(
        store::read_id(&bench.root()).unwrap(),
        Some(core.folder_id.clone())
    );
    core.check_all();
}

#[test]
fn what_others_do_is_told_as_it_was() {
    let bench = Bench::new("outside");
    for name in ["edit", "gone", "old", "case", "twin/t", "other/t"] {
        bench.write(
            &format!("{name}.md"),
            format!("text of {}", name.rsplit('/').next().unwrap()),
        );
    }
    let mut core = bench.ready();
    bench.write("edit.md", "edited");
    bench.take_out("gone.md");
    bench.rename("old.md", "deep/new.md");
    bench.rename("case.md", "Case.md");
    bench.rename("twin/t.md", "third/t.md");
    bench.write("fresh.md", "fresh");
    core.look_now().unwrap();
    let mut events = core.take_events(By::Outside).unwrap();
    assert_eq!(events.len(), 1);
    let mut event = events.remove(0);
    event.renamed.sort_by(|a, b| a.from.cmp(&b.from));
    let renamed: Vec<_> = event.renamed.iter().map(|r| (&*r.from, &*r.to)).collect();
    assert_eq!(
        renamed,
        [("case", "Case"), ("old", "deep/new"), ("twin/t", "third/t")]
    );
    assert_eq!(event.removed, ["gone"]);
    let mut notes: Vec<_> = event
        .notes
        .iter()
        .map(|n| (&*n.id, n.was.join(",")))
        .collect();
    notes.sort();
    assert_eq!(
        notes,
        [
            ("Case", String::new()),
            ("deep/new", "old".into()),
            ("edit", String::new()),
            ("fresh", String::new()),
            ("third/t", "twin/t".into())
        ]
    );
    core.check_all();
    let runs: i64 = core
        .db
        .query_row(
            "SELECT count(DISTINCT run) FROM version WHERE author='outside'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(runs, 1);
}

#[test]
fn a_run_ends_after_ten_minutes_of_quiet() {
    let bench = Bench::new("runs");
    bench.write("a.md", "0");
    bench.write("b.md", "0");
    let mut core = bench.ready();
    let mut now = 1_766_000_000_000;
    let mut change = |core: &mut Core, path: &str, minutes: i64| {
        now += minutes * 60_000;
        core.test.clock = Some(now);
        bench.write(path, format!("{now}"));
        core.look_now().unwrap();
        let told = core.versions(core.note(id(path)))[0].clone();
        (told.run, told.change)
    };
    let one = change(&mut core, "a.md", 0);
    let two = change(&mut core, "b.md", 9);
    let three = change(&mut core, "a.md", 9);
    let four = change(&mut core, "a.md", 11);
    assert_eq!((one.0, one.0), (two.0, three.0));
    assert_eq!(one.1, three.1, "what one run did to one note is one change");
    assert_ne!(one.1, two.1);
    assert!(four.0 != one.0 && four.1 != one.1);
}

#[test]
fn a_file_just_gone_or_just_written_waits() {
    let bench = Bench::new("grace");
    bench.write("a.md", "a");
    let mut core = bench.ready();
    let look = |core: &mut Core| {
        let plan = core.plan(&HashSet::new(), BATCH).unwrap();
        let got = plan.read();
        core.take_in(plan, got, true).unwrap()
    };
    std::thread::sleep(std::time::Duration::from_millis(150));
    look(&mut core);
    // As editors save: the old one away, then a new one.
    bench.take_out("a.md");
    assert!(look(&mut core) && core.files.contains_key("a.md"));
    bench.write("a.md", "new");
    assert!(look(&mut core));
    assert_eq!(core.text("a"), "a", "still being written, perhaps");
    std::thread::sleep(std::time::Duration::from_millis(150));
    assert!(!look(&mut core));
    assert_eq!(
        (core.text("a"), core.versions(core.note("a")).len()),
        ("new".into(), 2)
    );
    bench.take_out("a.md");
    assert!(look(&mut core));
    look(&mut core);
    assert!(!core.files.contains_key("a.md"));
}

#[test]
fn a_change_with_the_same_size_and_time_is_found_by_a_full_look() {
    let bench = Bench::new("same-time");
    bench.write("a.md", "one");
    let file = bench.root().join("a.md");
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(100);
    let set = || {
        fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(old)
            .unwrap()
    };
    set();
    let mut core = bench.ready();
    bench.write("a.md", "two");
    set();
    core.look_now().unwrap();
    assert_eq!(core.text("a"), "one");
    let plan = core.plan(&HashSet::from(["a.md".into()]), BATCH).unwrap();
    let got = plan.read();
    core.take_in(plan, got, true).unwrap();
    assert_eq!(core.text("a"), "two");
}

#[test]
fn files_that_are_no_text_are_listed_and_left_alone() {
    let bench = Bench::new("problems");
    bench.write("big.md", vec![b'x'; files::LIMIT as usize + 1]);
    bench.write("binary.md", b"\x89PNG\0\0\x01");
    bench.write("fine.md", "fine");
    let mut core = bench.ready();
    let problem = |core: &Core, id: &str| core.files[&names::path(id)].problem;
    assert_eq!(
        (problem(&core, "big"), problem(&core, "binary")),
        (Problem::Big, Problem::Binary)
    );
    let all = crate::edit::notes(&core.db).unwrap();
    assert_eq!(
        all.iter().map(|n| (&*n.id, n.head > 0)).collect::<Vec<_>>(),
        [("big", false), ("binary", false), ("fine", true)]
    );
    assert_eq!(
        core.write("binary", 0, "x").unwrap_err().code,
        Code::Readonly
    );
    assert_eq!(core.remove("big", 0).unwrap_err().code, Code::Readonly);
    // A note that becomes something else keeps its history, and comes back.
    bench.write("fine.md", b"\0\xff\0");
    core.look_now().unwrap();
    assert_eq!(
        (problem(&core, "fine"), core.text("fine")),
        (Problem::Binary, "fine".into())
    );
    assert_eq!(
        core.write("fine", core.head_of("fine"), "x")
            .unwrap_err()
            .code,
        Code::Readonly
    );
    assert_eq!(fs::read(bench.root().join("fine.md")).unwrap().len(), 3);
    bench.write("fine.md", "fine again");
    core.look_now().unwrap();
    assert_eq!(
        (
            problem(&core, "fine"),
            core.versions(core.note("fine")).len()
        ),
        (Problem::None, 2)
    );
    bench.write("binary.md", "now a text");
    core.look_now().unwrap();
    assert_eq!(core.text("binary"), "now a text");
    core.take_events(By::Outside).unwrap();
}

#[test]
fn old_encodings_are_kept_when_saving() {
    let bench = Bench::new("encodings");
    let text = "# Påsk\r\nmåndag";
    let kinds = [
        Encoding::Windows1252,
        Encoding::Utf16Le,
        Encoding::Utf16Be,
        Encoding::Utf8Bom,
    ];
    use encoding::Encoding;
    for (i, how) in kinds.iter().enumerate() {
        bench.write(&format!("{i}.md"), encoding::encode(text, *how));
    }
    let mut core = bench.ready();
    for (i, how) in kinds.iter().enumerate() {
        assert_eq!(core.text(&i.to_string()), text);
        assert!(core.set(&i.to_string(), &format!("{text} ö")).ok);
        let bytes = fs::read(bench.root().join(format!("{i}.md"))).unwrap();
        assert_eq!(encoding::decode(&bytes), Some((format!("{text} ö"), *how)));
    }
    core.check_all();
}

const LONG: &str = "The boiler showed E4 again, and the water was cold.\nIt means the water pressure is too low in the system.\nTop up to one and a half bar, then press the button.\n";

#[test]
fn moved_and_edited_is_one_note_still() {
    let bench = Bench::new("moved");
    bench.write("inbox/boiler.md", LONG);
    bench.write("inbox/other.md", LONG.to_uppercase());
    let mut core = bench.ready();
    let old = core.note("inbox/boiler");
    bench.take_out("inbox/boiler.md");
    bench.write(
        "The house/Boiler service.md",
        format!("---\ngist: E4\n---\n# Boiler\n{LONG}More."),
    );
    core.look_now().unwrap();
    let new = core.note("The house/Boiler service");
    let moved: Option<i64> = core
        .db
        .query_row("SELECT moved FROM note WHERE id=?", [old], |r| r.get(0))
        .unwrap();
    assert_eq!(moved, Some(new));
    assert_eq!(
        core.names.resolve("inbox/boiler"),
        Some("The house/Boiler service")
    );
    assert_eq!(
        core.versions(old)[0].change,
        core.versions(new)[0].change,
        "undone together"
    );
    let event = core.take_events(By::Outside).unwrap().remove(0);
    assert_eq!((event.renamed.len(), event.removed.len()), (1, 0));
    assert_eq!(event.notes[0].was, ["inbox/boiler"]);
    core.check_all();
}

#[test]
fn moved_and_edited_in_two_looks() {
    let bench = Bench::new("moved-slowly");
    bench.write("a.md", LONG);
    let mut core = bench.ready();
    bench.write("b/c.md", format!("{LONG}Added."));
    core.look_now().unwrap();
    bench.take_out("a.md");
    core.look_now().unwrap();
    assert_eq!(core.names.resolve("a"), Some("b/c"));
    core.check_all();
}

#[test]
fn notes_that_only_look_alike_are_not_paired() {
    let two = [LONG.to_string(), LONG.to_string()];
    assert_eq!(pairs(&two[..1], &two), []);
    assert_eq!(pairs(&two, &two[..1]), []);
    assert_eq!(pairs(&two[..1], &two[..1]), [(0, 0)]);
    let half = "The boiler showed E4 again, and the water was cold.\nAnother thing altogether, about bread and salt.\n";
    assert_eq!(pairs(&two[..1], &[half.to_string()]), []);
    assert_eq!(pairs(&["short\n".into()], &["short\n".into()]), []);
}

/// The spike's random test: a person, others, restarts. The database always equals the folder, and no text it met is lost.
#[test]
fn random_steps_lose_nothing() {
    std::thread::scope(|s| {
        for seed in 1..=20 {
            s.spawn(move || random(seed, 300));
        }
    });
}

fn random(seed: u64, steps: usize) {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut below = move |n: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 8) as usize % n
    };
    let bench = Bench::new("random");
    let mut core = bench.ready();
    let mut now = 1_766_000_000_000i64;
    let names = ["a", "b", "x/c", "x/D", "å"];
    let mut met: HashSet<Vec<u8>> = HashSet::new();
    // What a later save of the same sitting replaced, or a later text for the same conflict.
    let mut replaced: HashSet<Vec<u8>> = HashSet::new();
    let mut refused: HashMap<String, String> = HashMap::new();
    for step in 0..steps {
        now += [10, 1000, 700_000][below(3)];
        core.test.clock = Some(now);
        let (id, other) = (names[below(5)], names[below(5)]);
        let path = names::path(id);
        let text = match below(12) {
            0 => "same text".to_string(),
            _ => format!(
                "{} {step} {}",
                ["start", "begin"][below(2)],
                "x".repeat(below(2) * 250)
            ),
        };
        let there = bench.read(&path);
        match below(10) {
            0..=2 => {
                bench.write(&path, &text);
                if below(3) > 0 {
                    met.insert(text.into_bytes());
                    core.look_now().unwrap();
                }
            }
            3 | 4 if core.files.contains_key(&key(&path)) => {
                let known = core.text(id);
                let before = core.versions(core.note(id))[0].change.to_string();
                let saved = core.set(id, &text);
                assert_eq!(
                    saved.ok,
                    there.as_ref() == Some(&known) || text == known,
                    "seed {seed} step {step}"
                );
                if saved.ok && saved.change == Some(before) {
                    replaced.insert(known.into_bytes());
                }
                let again = if saved.ok {
                    refused.remove(id)
                } else {
                    refused.insert(id.into(), text.clone())
                };
                replaced.extend(again.map(String::into_bytes));
                met.insert(text.into_bytes());
                met.extend(there.filter(|_| !saved.ok).map(String::into_bytes));
            }
            5 => {
                let made = core.create("x", &format!("# D\n{text}")).unwrap();
                met.insert(core.text(&made.id).into_bytes());
            }
            6 if there.is_some() && bench.read(&names::path(other)).is_none() => {
                core.look_now().unwrap();
                if below(2) == 0 {
                    bench.rename(&path, &names::path(other));
                } else {
                    core.rename(id, other).unwrap();
                }
            }
            7 if there.is_some() => {
                core.look_now().unwrap();
                if below(2) == 0 {
                    bench.take_out(&path);
                } else {
                    let answer = core.remove(id, core.head_of(id)).unwrap();
                    assert!(answer.is_ok());
                }
            }
            8 if there.is_some() && core.files.contains_key(&key(&path)) => {
                // Not looked first: what is on the disk is never removed unseen.
                let gone = core.remove(id, core.head_of(id)).unwrap().is_ok();
                assert!(gone || bench.read(&path) == there);
            }
            9 => {
                drop(core);
                core = bench.open();
                core.test.clock = Some(now);
                core.recover().unwrap();
            }
            _ => {}
        }
        if below(3) == 0 {
            core.look_now().unwrap();
            core.check_all();
        }
    }
    core.look_now().unwrap();
    core.check_all();
    let kept = core.all_texts();
    let lost = met
        .iter()
        .filter(|t| !kept.contains(*t) && !replaced.contains(*t));
    let lost: Vec<_> = lost.map(|t| String::from_utf8_lossy(t)).collect();
    assert!(lost.is_empty(), "seed {seed} lost {lost:?}");
}

#[test]
fn a_note_moved_to_the_apps_own_files_is_no_note_any_more() {
    let bench = Bench::new("to-own");
    bench.write(
        "a.md",
        "# Boiler\n- E4: low pressure\n\nQ: what?\nA: that\n",
    );
    let mut core = bench.ready();
    let count =
        |core: &Core, sql: &str| -> i64 { core.db.query_row(sql, [], |r| r.get(0)).unwrap() };
    let live = "SELECT count(*) FROM question WHERE gone=0";
    assert_eq!(count(&core, live), 1);
    bench.rename("a.md", ".minna/index.md");
    core.look_now().unwrap();
    assert_eq!(crate::edit::notes(&core.db).unwrap(), []);
    assert_eq!(count(&core, live), 0);
    let events = core.take_events(By::Outside).unwrap();
    assert_eq!(
        (events[0].removed.as_slice(), events[0].renamed.len()),
        (["a".to_string()].as_slice(), 0)
    );
    core.check_all();
    bench.rename(".minna/index.md", "b.md");
    core.look_now().unwrap();
    assert_eq!(crate::edit::notes(&core.db).unwrap().len(), 1);
    assert_eq!(count(&core, live), 1);
    core.check_all();
}

#[test]
fn a_note_without_a_date_keeps_its_day_when_it_is_moved_and_edited() {
    let bench = Bench::new("moved-day");
    let text = "The gutter was cleaned today.\nThere was a nest in the corner by the kitchen.\n";
    bench.write("inbox/x.md", text);
    let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_590_000_000);
    let file = std::fs::File::options()
        .write(true)
        .open(bench.root().join("inbox/x.md"))
        .unwrap();
    file.set_modified(old).unwrap();
    drop(file);
    let mut core = bench.ready();
    let day = |core: &Core| {
        let all = crate::edit::notes(&core.db).unwrap();
        (all[0].id.clone(), all[0].date.clone())
    };
    assert_eq!(day(&core), ("inbox/x".into(), "2020-05-20".into()));
    bench.take_out("inbox/x.md");
    bench.write(
        "The house/Gutter.md",
        format!("---\ngist: Cleaned.\n---\n# Gutter\n{text}"),
    );
    core.look_now().unwrap();
    assert_eq!(day(&core), ("The house/Gutter".into(), "2020-05-20".into()));
    core.set("The house/Gutter", &format!("{text}More."));
    assert_eq!(day(&core).1, "2020-05-20");
}
