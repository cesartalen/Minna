use super::*;
use crate::{commands::tests::Page, notes::tests::Bench};
use serde_json::{Value, json};
use std::cell::Cell;

fn ask(page: &Page, place: &Path, words: &str) -> Answer {
    let nothing = || panic!("no picture of the window, and it stays as it is");
    let place = place.into();
    let words = words.split(' ').map(String::from).collect();
    answer(&page.app, &Question { words, place }, nothing, || {
        nothing().map(|_| ())
    })
}

fn json_of(page: &Page, words: &str) -> Value {
    serde_json::from_str(&ask(page, Path::new(""), words).text).unwrap()
}

#[test]
fn a_command_is_told_from_how_the_window_is_opened() {
    let meant = |words: &[&str]| is_meant(&words.iter().map(|w| w.to_string()).collect::<Vec<_>>());
    assert!(!meant(&[]) && !meant(&["--safe"]));
    assert!(
        meant(&["changes"])
            && meant(&["what"])
            && meant(&["--help"])
            && meant(&["--json", "changes"])
    );
}

#[test]
fn only_what_was_done_outside_minna_is_undone() {
    let bench = Bench::new("terminal-undo");
    bench.write("a.md", "# A\n\nmine\n");
    let page = Page::open(&bench);
    let run = |words: &str| ask(&page, Path::new(""), words);

    // What was written a moment ago is there at once.
    bench.write("a.md", "# A\n\nthe agent's\n");
    let told = run("changes").text;
    assert!(told.contains("  outside   edited   a\n"), "{told}");
    let id = json_of(&page, "changes --json")["list"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(told.starts_with(&format!("{id}  20")), "{told}");

    let done = run(&format!("undo {id}"));
    assert_eq!(done.code, 0, "{done:?}");
    assert_eq!(bench.read("a.md").unwrap(), "# A\n\nmine\n");
    let list = json_of(&page, "changes --json")["list"].clone();
    assert_eq!(list[0]["terminal"], true, "the person sees how");
    let by = list[0]["undone"].as_str().unwrap();
    assert!(
        done.text.ends_with(&format!("minna undo {by}\n")),
        "{done:?}"
    );
    // Once more does nothing, and its own can be taken back.
    let again = run(&format!("undo {id}"));
    assert!(
        again.code == 0 && again.text.contains("undone already"),
        "{again:?}"
    );
    assert_eq!(run(&format!("undo {by}")).code, 0);
    assert_eq!(bench.read("a.md").unwrap(), "# A\n\nthe agent's\n");

    // What the person has undone stays so.
    let theirs = page.app.undo(std::slice::from_ref(&id)).unwrap().done[0]
        .by
        .clone();
    let no = run(&format!("undo {theirs}"));
    assert!(
        no.code == 1 && no.text.contains("only they can undo it"),
        "{no:?}"
    );
    assert_eq!(run(&format!("undo {id}")).code, 0);
    let no = run(&format!("undo {theirs}"));
    assert_eq!(no.code, 1, "also when it was asked for from here meanwhile");
    assert_eq!(bench.read("a.md").unwrap(), "# A\n\nmine\n");

    // Nor is what the person has written undone, alone or among others.
    page.app
        .change(|c| Ok((c.create("inbox", "# New\n\nwords\n")?, By::App)))
        .unwrap();
    let written = page.app.ask(|_, r| changes::last(&r.db)).unwrap();
    let no = run(&format!("undo {written} {id}"));
    assert_eq!(no.code, 1);
    assert!(
        no.text
            .contains(&format!("{written}: not done. The person")),
        "{no:?}"
    );
    assert!(bench.read("inbox/New.md").is_some());

    // The same place changed since: refused as in the window.
    bench.write("b.md", "# B\n\none\n");
    run("changes");
    bench.write("b.md", "# B\n\none, and more by the person\n");
    let both = json_of(&page, "changes --json")["list"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let head = page.app.ask(|_, r| changes::last(&r.db)).unwrap();
    page.app
        .change(|c| Ok((c.write("b", head, "# B\n\nother\n")?, By::App)))
        .unwrap();
    let no = run(&format!("undo {both}"));
    assert_eq!(
        (no.code, bench.read("b.md").unwrap().as_str()),
        (1, "# B\n\nother\n"),
        "{no:?}"
    );
    let odd = run("undo 99999");
    assert_eq!(
        (odd.code, odd.text.as_str()),
        (1, "no such change: 99999\n")
    );
    assert_eq!((run("undo x").code, run("undo").code), (1, WRONG));
}

#[test]
fn finding_and_errors_and_another_folder() {
    let bench = Bench::new("terminal-rest");
    bench.write("The house/Boiler.md", "# Boiler\n\nIt showed\nE4 again.\n");
    bench.write(".minna/errors.txt", "Lamp (lamp): runs.\n");
    let page = Page::open(&bench);
    let run = |words: &str| ask(&page, &bench.root().join("The house"), words);
    let found = run("search boiler");
    assert!(
        found.code == 0 && found.text.starts_with("The house/Boiler: "),
        "{found:?}"
    );
    assert_eq!(found.text.lines().count(), 1);
    assert_eq!(run("search zzzzqq").text, "Nothing found.\n");
    assert_eq!((run("search").code, run("changes x").code), (WRONG, WRONG));
    assert_eq!(run("errors").text, "Lamp (lamp): runs.\n");

    let other = bench.base.join("other");
    fs::create_dir_all(other.join(".minna")).unwrap();
    fs::write(other.join(".minna/id"), "x").unwrap();
    for words in ["changes", "undo 1", "search boiler", "errors", "reload"] {
        let no = ask(&page, &other, words);
        assert!(
            no.code == NOBODY && no.text.contains("another folder open"),
            "{no:?}"
        );
    }
}

#[test]
fn a_picture_and_a_new_start_only_while_the_person_allows_it() {
    let bench = Bench::new("terminal-made");
    let about = json!({ "name": "Lamp", "api": 1 }).to_string();
    bench.write(".minna/plugins/lamp/plugin.json", about);
    bench.write(".minna/plugins/lamp/main.js", "");
    let page = Page::open(&bench);
    let refused = || {
        for words in ["screenshot", "reload", "screenshot lamp"] {
            let no = ask(&page, Path::new(""), words);
            assert!(
                no.code == 1 && no.text.contains("Only the person can allow"),
                "{no:?}"
            );
        }
        assert_eq!(bench.read(".minna/shot.png"), None);
    };
    refused();
    let offer = page.app.ask(|f, r| plugins::list(&r.db, &f.root)).unwrap();
    let offer = offer.into_iter().find(|p| p.id == "lamp").unwrap().offer;
    let root = page.app.chosen().unwrap().root.clone();
    // The person's own yes. Nothing in `terminal.rs` can reach the calls that ask for it.
    let person = |yes: &dyn Fn(&Connection) -> R<PluginInfo>| {
        page.app.change(|c| Ok((yes(&c.db)?, By::App))).unwrap();
    };
    person(&|db| plugins::allow(db, &root, "lamp", &offer));
    refused();
    let make = |on| person(&|db| plugins::make(db, &root, "lamp", on));
    make(true);
    let began = Cell::new(0);
    let run = |word: &str| {
        let words = vec![word.into()];
        let place = PathBuf::new();
        let again = || {
            began.set(began.get() + 1);
            Ok(())
        };
        answer(
            &page.app,
            &Question { words, place },
            || Ok(b"png".into()),
            again,
        )
    };
    let shot = run("screenshot");
    assert!(
        shot.code == 0 && shot.text.trim_end().ends_with("shot.png"),
        "{shot:?}"
    );
    assert!(Path::new(shot.text.trim_end()).exists(), "{shot:?}");
    assert_eq!((run("reload").code, began.get()), (0, 1));
    make(false);
    refused();
}

#[test]
fn asked_from_another_program_and_without_a_minna() {
    let bench = Bench::new("terminal-asked");
    bench.write("a.md", "# Boiler\n");
    let page = Page::open(&bench);
    let data = bench.data();
    fs::write(
        data.join("app.json"),
        json!({ "folder": bench.root() }).to_string(),
    )
    .unwrap();
    let words = |w: &str| w.split(' ').map(String::from).collect::<Vec<_>>();
    let run = |w: &str| run(&data, words(w), bench.root());
    let closed = run("search boiler");
    assert!(
        closed.code == 0 && closed.text.contains("Minna is not open, so"),
        "{closed:?}"
    );
    for w in ["undo 1", "screenshot", "reload"] {
        assert_eq!(run(w), say(NOBODY, "Minna is not open. Start it first.\n"));
    }
    assert_eq!(
        (run("allow lamp").code, run("--help")),
        (WRONG, say(0, HELP))
    );

    let lock = fs::File::create(data.join("app.lock")).unwrap();
    lock.try_lock().unwrap();
    // What somebody asked for once and gave up is not done later.
    fs::create_dir_all(asked(&data)).unwrap();
    let old = Question {
        words: words("undo 1"),
        place: bench.root(),
    };
    put(&asked(&data).join("old.ask"), &old).unwrap();
    let no = || fail(Code::Power, "no");
    listen(
        &data,
        page.app.clone(),
        move || Err(no()),
        move || Err(no()),
    )
    .unwrap();
    let open = run("search boiler");
    assert_eq!((open.code, open.text.as_str()), (0, "a\n"));
    thread::scope(|s| {
        let all: Vec<_> = (0..6)
            .map(|_| {
                // Each is a program of its own otherwise, and has its name from that.
                thread::sleep(Duration::from_millis(3));
                s.spawn(|| run("search boiler"))
            })
            .collect();
        assert!(all.into_iter().all(|a| a.join().unwrap() == open));
    });
    assert_eq!(
        fs::read_dir(asked(&data)).unwrap().count(),
        0,
        "nothing is left"
    );
}
