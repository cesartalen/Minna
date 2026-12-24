use super::*;
use crate::{
    commands::{self, App, tests::Page},
    notes::tests::Bench,
};
use serde_json::Value;
use std::fs;

fn folder(page: &Page) -> Arc<Folder> {
    page.app.folder().unwrap().unwrap()
}

fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(60);
    while !done() {
        assert!(Instant::now() < end, "never: {what}");
        thread::sleep(Duration::from_millis(20));
    }
}

/// While the page is being drawn only what can wait has to.
#[test]
fn a_change_is_seen_before_the_first_frame() {
    let bench = Bench::new("frame");
    bench.write("a.md", "one");
    let page = Page::open(&bench);
    page.app.stop();
    let (page, _) = Page::not_shown(App::new(bench.data(), false));
    bench.write("a.md", "two");
    let start = Instant::now();
    page.until("changed", |v| v["notes"][0]["title"] == "two");
    assert!(start.elapsed() < FIRST_FRAME, "{:?}", start.elapsed());
}

#[test]
fn a_quick_look_leaves_a_copy_too() {
    let bench = Bench::new("quick");
    for i in 0..300 {
        bench.write(&format!("{i}.md"), "one");
    }
    // Closed in the first reading, and then before the first frame.
    let (page, _) = Page::not_shown(App::new(bench.data(), false));
    page.app.open(&bench.root()).unwrap();
    let copy = folder(&page).dir.join("minna-backup.db");
    page.app.stop();
    assert!(copy.exists());
    fs::remove_file(&copy).unwrap();
    let (page, _) = Page::not_shown(App::new(bench.data(), false));
    let start = Instant::now();
    page.app.stop();
    assert!(copy.exists() && start.elapsed() < FIRST_FRAME);

    // Closed when it has begun but takes a while.
    fs::remove_file(&copy).unwrap();
    let (page, _) = Page::not_shown(App::new(bench.data(), false));
    let large = "CREATE TABLE large AS SELECT randomblob(50000000) AS x";
    folder(&page)
        .core()
        .unwrap()
        .db
        .execute_batch(large)
        .unwrap();
    page.app.painted();
    wait_for("a copy that has begun", || {
        copy.with_extension("new").exists()
    });
    assert!(!copy.exists());
    page.app.stop();
    assert!(copy.exists());
}

/// Only for the test below, which starts it.
#[test]
fn a_process_that_writes() {
    let Some(bench) = Bench::given() else {
        return;
    };
    for i in 0..500 {
        bench.write(&format!("d/{i}.md"), format!("burst {i}"));
    }
}

#[test]
fn five_hundred_files_from_another_process() {
    let bench = Bench::new("burst");
    for i in 0..600 {
        bench.write(&format!("d/{i}.md"), format!("first {i}"));
    }
    let page = Page::open(&bench);
    page.heard();
    let start = Instant::now();
    let done = bench
        .process("watch::tests::a_process_that_writes")
        .output();
    assert!(done.unwrap().status.success());
    let wrote = start.elapsed();
    let folder = folder(&page);
    wait_for("all found", || {
        let core = folder.core().unwrap();
        (0..500).all(|i| core.text(&format!("d/{i}")) == format!("burst {i}"))
    });
    println!(
        "wrote in {wrote:?}, all found {:?} after",
        start.elapsed() - wrote
    );
    let mut core = folder.core().unwrap();
    let runs: i64 = core
        .db
        .query_row(
            "SELECT count(DISTINCT run) FROM version WHERE author='outside'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    // `write` empties the file and then writes. On a computer so busy that more than 100 ms go by in between, the
    // empty file is a version of its own, since that is what was there. Nothing else may be.
    let mut half = 0;
    for i in 0..600 {
        let all = core.versions(core.note(&format!("d/{i}")));
        let texts: Vec<_> = all.iter().map(|v| &*v.state.content).collect();
        let (last, first) = (format!("burst {i}"), format!("first {i}"));
        match (&texts[..], i < 500) {
            ([text], false) => assert_eq!(*text, first.as_bytes()),
            ([new, old], true) => assert_eq!((*new, *old), (last.as_bytes(), first.as_bytes())),
            ([new, b"", old], true) => {
                assert_eq!((*new, *old), (last.as_bytes(), first.as_bytes()));
                half += 1;
            }
            _ => panic!("{i}: {texts:?}"),
        }
    }
    println!("{half} were read between emptied and written, {runs} run");
    assert_eq!(runs, 1, "one run, {half} read half written");
    core.check_all();
}

#[test]
fn own_saves_are_never_taken_for_others() {
    let bench = Bench::new("own-saves");
    for i in 0..7 {
        bench.write(&format!("{i}.md"), "x");
    }
    let page = Page::open(&bench);
    let folder = folder(&page);
    for i in 0..100 {
        let mut core = folder.core().unwrap();
        assert!(core.set(&(i % 7).to_string(), &format!("own {i}")).ok);
        drop(core);
        if i % 10 == 0 {
            thread::sleep(Duration::from_millis(170));
        }
    }
    thread::sleep(Duration::from_millis(1500));
    let core = folder.core().unwrap();
    let outside: i64 = core
        .db
        .query_row(
            "SELECT count(*) FROM version WHERE author='outside'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(outside, 0);
}

#[test]
fn saving_during_the_first_reading() {
    let bench = Bench::new("first-reading");
    for i in 0..1500 {
        bench.write(
            &format!("d{}/{i}.md", i % 9),
            format!("# Note {i}\nfirst text {i}\n"),
        );
    }
    let (page, _) = Page::new(crate::commands::App::new(bench.data(), false));
    page.app.open(&bench.root()).unwrap();
    let folder = folder(&page);
    wait_for("names", || !folder.core().unwrap().files.is_empty());
    // The page asks for a note that has not been read, and writes in it at once.
    let mut slowest = Duration::ZERO;
    for i in (0..200).step_by(5) {
        let id = format!("d{}/{i}", i % 9);
        let text = folder
            .texts(std::slice::from_ref(&id))
            .unwrap()
            .remove(0)
            .unwrap();
        assert_eq!(text.text, format!("# Note {i}\nfirst text {i}\n"));
        let start = Instant::now();
        let saved = folder
            .core()
            .unwrap()
            .write(&id, text.head, &format!("{}mine\n", text.text))
            .unwrap();
        slowest = slowest.max(start.elapsed());
        assert!(saved.ok);
    }
    println!("slowest save during the first reading {slowest:?}");
    wait_for("ready", || folder.status().phase == Phase::Ready);
    let mut core = folder.core().unwrap();
    for i in (0..200).step_by(5) {
        let note = core.note(&format!("d{}/{i}", i % 9));
        assert_eq!(core.authors(note), ["user", "found"]);
    }
    core.look_now().unwrap();
    core.check_all();
    let outside: i64 = core
        .db
        .query_row(
            "SELECT count(*) FROM version WHERE author='outside'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(outside, 0);
}

#[test]
fn ways_that_editors_save() {
    let bench = Bench::new("editors");
    bench.write("a.md", "start");
    bench.write("Kök/å.md", "start");
    let page = Page::open(&bench);
    let folder = folder(&page);
    let file = bench.root().join("a.md");
    let becomes = |id: &str, text: &str| {
        wait_for(text, || {
            let core = folder.core().unwrap();
            core.files.contains_key(&format!("{id}.md")) && core.text(id) == text
        })
    };
    // By replacing.
    fs::write(bench.root().join("a.swp"), "by replacing").unwrap();
    fs::rename(bench.root().join("a.swp"), &file).unwrap();
    becomes("a", "by replacing");
    // The old one becomes a backup, then a new one is written, not at once.
    fs::rename(&file, bench.root().join("a.md~")).unwrap();
    thread::sleep(Duration::from_millis(100));
    fs::write(&file, "by backup").unwrap();
    becomes("a", "by backup");
    // Held by its writer for a while.
    #[cfg(windows)]
    {
        use std::{io::Write, os::windows::fs::OpenOptionsExt};
        let mut held = fs::OpenOptions::new()
            .write(true)
            .truncate(true)
            .share_mode(0)
            .open(&file)
            .unwrap();
        held.write_all(b"held").unwrap();
        thread::sleep(Duration::from_millis(900));
        assert_eq!(folder.core().unwrap().text("a"), "by backup");
        drop(held);
        becomes("a", "held");
    }
    let note = folder.core().unwrap().note("a");
    assert_eq!(
        folder.core().unwrap().versions(note).len(),
        if cfg!(windows) { 4 } else { 3 }
    );
    // Whole folders come, change their name and go.
    fs::rename(bench.root().join("Kök"), bench.root().join("Köket")).unwrap();
    wait_for("the folder's new name", || {
        folder.core().unwrap().files.contains_key("köket/å.md")
    });
    assert_eq!(
        folder.core().unwrap().names.resolve("Kök/å"),
        Some("Köket/å")
    );
    bench.take_out("Köket");
    wait_for("the folder gone", || {
        !folder.core().unwrap().files.contains_key("köket/å.md")
    });
}

#[test]
fn a_folder_that_is_away_is_not_shown_nor_another_in_its_place() {
    let bench = Bench::new("not-shown");
    bench.write("a.md", "a");
    let page = Page::open(&bench);
    let refused = || {
        for which in [commands::Which::Notes, commands::Which::Plugins] {
            let error = page.app.place(which).unwrap_err();
            assert_eq!(error.code, crate::types::Code::Folder);
        }
    };
    fs::rename(bench.root(), bench.base.join("unplugged")).unwrap();
    refused();
    bench.write(".minna/id", store::new_id());
    bench.write("b.md", "theirs");
    refused();
    assert!(!bench.root().join(".minna/plugins").exists());
}

#[test]
fn a_folder_that_goes_away_and_comes_back() {
    let bench = Bench::new("comes-back");
    bench.write("a.md", "a");
    let page = Page::open(&bench);
    page.heard();
    let head = folder(&page).core().unwrap().head_of("a");
    let away = bench.base.join("unplugged");
    // The watcher holds the folder open on Windows, but it can still get another name.
    fs::rename(bench.root(), &away).unwrap();
    let write = |text: &str| {
        page.app
            .folder()
            .unwrap()
            .unwrap()
            .core()
            .unwrap()
            .write("a", head, text)
    };
    assert_eq!(write("typed").unwrap_err().code, crate::types::Code::Folder);
    folder(&page).nudge();
    page.until("status", |v| v["phase"] == "away");
    fs::write(away.join("a.md"), "changed meanwhile").unwrap();
    fs::rename(&away, bench.root()).unwrap();
    let removed = |v: &Value| !v["removed"].as_array().unwrap().is_empty();
    let heard = page.until("status", |v| v["phase"] == "ready");
    assert!(
        !heard
            .iter()
            .any(|e| e["event"] == "changed" && removed(&e["value"]))
    );
    wait_for("the change", || {
        folder(&page).core().unwrap().text("a") == "changed meanwhile"
    });
    // It is being watched again.
    bench.write("b.md", "b");
    wait_for("b", || {
        folder(&page).core().unwrap().files.contains_key("b.md")
    });
}

#[test]
fn a_change_that_shows_in_neither_size_nor_time_is_found_after_the_start() {
    let bench = Bench::new("compare");
    let old = std::time::SystemTime::now() - Duration::from_secs(100);
    let write = |text: &str| {
        bench.write("a.md", text);
        fs::File::options()
            .write(true)
            .open(bench.root().join("a.md"))
            .unwrap()
            .set_modified(old)
            .unwrap();
    };
    write("one");
    drop(Page::open(&bench));
    write("two");
    let page = Page::open(&bench);
    wait_for("two", || folder(&page).core().unwrap().text("a") == "two");
}

#[test]
fn ready_means_that_every_note_was_read_and_none_is_a_change() {
    for i in 0..5 {
        let bench = Bench::new("fresh");
        // Written this very moment, as when a folder is unpacked and opened.
        for n in 0..20 {
            bench.write(&format!("{n}.md"), format!("{i} {n}"));
        }
        let page = Page::open(&bench);
        let folder = folder(&page);
        let core = folder.core().unwrap();
        assert!(core.files.values().all(|r| r.head > 0));
        let list = crate::changes::changes(&core.db, 0, None).unwrap().list;
        assert_eq!(list, []);
    }
}

/// A stop between the two moves of a save, and then a program that holds the file for a while when Minna starts.
#[cfg(windows)]
#[test]
fn a_held_file_does_not_make_its_note_look_removed() {
    use std::os::windows::fs::OpenOptionsExt;
    let bench = Bench::new("held-at-start");
    bench.write("n.md", "first");
    let mut core = bench.ready();
    core.test.stop = 4;
    let head = core.head_of("n");
    core.write("n", head, "typed").unwrap_err();
    drop(core);
    assert_eq!(bench.read("n.md"), None);
    let tmp = fs::read_dir(bench.root().join(".minna/tmp")).unwrap();
    let mut left = tmp.flatten().map(|e| e.path());
    let old = left.find(|p| p.to_string_lossy().ends_with(".old.tmp"));
    const READ_AND_WRITE: u32 = 3;
    let mut how = fs::File::options();
    let holds = how
        .read(true)
        .share_mode(READ_AND_WRITE)
        .open(old.unwrap())
        .unwrap();
    let (page, _) = Page::new(commands::App::new(bench.data(), false));
    page.app.open(&bench.root()).unwrap();
    let folder = folder(&page);
    thread::sleep(Duration::from_secs(5));
    assert_eq!(
        folder.core().unwrap().files.len(),
        3,
        "not taken for removed"
    );
    drop(holds);
    wait_for("saved", || bench.read("n.md").as_deref() == Some("typed"));
    wait_for("ready", || folder.status().phase == Phase::Ready);
    let core = folder.core().unwrap();
    assert_eq!(core.authors(core.note("n")), ["user", "found"]);
}
