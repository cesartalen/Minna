use super::*;
use crate::{
    changes::{changes, undo as undo_all},
    notes::tests::Bench,
    types::{Change, Did, Kept},
};

const T0: i64 = 1_766_400_000_000;
const MINUTE: i64 = 60 * 1000;

fn look(core: &mut Core) {
    for _ in 0..50 {
        core.look_once();
        if !core.pictures.more {
            return;
        }
    }
    panic!("never done");
}

fn show(core: &mut Core, endings: &[&str]) {
    plugins::on_with(&core.db, endings);
    core.show_endings().unwrap();
    look(core);
}

fn ready(bench: &Bench, endings: &[&str]) -> Core {
    let mut core = bench.ready();
    core.test.clock = Some(T0);
    show(&mut core, endings);
    core
}

fn later(core: &mut Core, by: i64) {
    core.test.clock = core.test.clock.map(|t| t + by);
}

fn all(core: &Core) -> Vec<Change> {
    changes(&core.db, 0, None).unwrap().list
}

fn told(core: &Core) -> Vec<(Did, String)> {
    all(core).into_iter().map(|c| (c.kind, c.note)).collect()
}

fn ids(core: &Core) -> Vec<String> {
    let all = list(&core.db).unwrap();
    all.into_iter().map(|f| f.id).collect()
}

fn mark_of(core: &Core, id: &str) -> String {
    let all = list(&core.db).unwrap();
    all.into_iter().find(|f| f.id == id).unwrap().mark
}

fn undo(core: &mut Core, change: &str) -> bool {
    let undone = undo_all(core, &[change.to_string()]).unwrap();
    undone.refused.is_empty()
}

fn save(core: &mut Core, id: &str, base: &str, text: &str) -> Wrote {
    core.write_file(id, base, text.as_bytes()).unwrap()
}

#[test]
fn only_what_is_asked_for_is_met_and_nobody_is_said_to_have_made_it() {
    let bench = Bench::new("others-met");
    bench.write("a.canvas", "one");
    bench.write("b/c.CANVAS", "two");
    bench.write("d.pdf", "three");
    bench.write(".hidden/e.canvas", "four");
    bench.write(".minna/f.canvas", "five");
    let mut core = ready(&bench, &[]);
    assert!(ids(&core).is_empty());
    show(&mut core, &["canvas"]);
    assert_eq!(ids(&core), ["a.canvas", "b/c.CANVAS"]);
    assert!(all(&core).is_empty(), "they were there already");
    // From now on it is somebody's doing, also after a new start.
    bench.write("a.canvas", "agent");
    bench.write("new.canvas", "agent too");
    look(&mut core);
    drop(core);
    let mut core = ready(&bench, &["canvas"]);
    let mut now = told(&core);
    now.sort_by(|a, b| a.1.cmp(&b.1));
    let one = |kind, note: &str| (kind, note.to_string());
    assert_eq!(
        now,
        [one(Did::Edited, "a.canvas"), one(Did::New, "new.canvas")]
    );
    let edited = all(&core).into_iter().find(|c| c.kind == Did::Edited);
    assert!(undo(&mut core, &edited.unwrap().id));
    assert_eq!(bench.read("a.canvas").unwrap(), "one");
    // Turned off, nothing more is told, and nothing is thought to be gone.
    show(&mut core, &[]);
    bench.write("quiet.canvas", "agent");
    bench.write("b/c.CANVAS", "agent");
    look(&mut core);
    assert_eq!(all(&core).len(), 2);
    show(&mut core, &["canvas", "pdf"]);
    assert_eq!(ids(&core).len(), 5);
    let now = told(&core);
    assert!(now.contains(&one(Did::Edited, "b/c.CANVAS")), "{now:?}");
    assert!(
        !now.iter()
            .any(|c| c.1 == "quiet.canvas" || c.1 == "d.pdf" || c.0 == Did::Removed),
        "{now:?}"
    );
}

#[test]
fn only_what_a_plugin_that_is_on_has_told_of_is_shown() {
    let bench = Bench::new("others-told");
    bench.write("server.env", "password");
    bench.write("a.canvas", "{}");
    let mut core = ready(&bench, &["canvas"]);
    let ask = |core: &mut Core| {
        core.show_endings().unwrap();
        look(core);
        let seen = list(&core.db).unwrap();
        seen.into_iter().map(|f| f.id).collect::<Vec<_>>()
    };
    assert_eq!(ask(&mut core), ["a.canvas"]);
    assert!(may_read(&core.db, "server.env").is_err());
    assert!(core.write_file("new.pdf", "", b"x").is_err());
    assert!(core.write_file("new.canvas", "", b"x").unwrap().ok);
    // Turned off, it has told of nothing.
    core.db
        .execute("UPDATE plugin SET state='off' WHERE id='shows'", [])
        .unwrap();
    ask(&mut core);
    assert!(core.write_file("more.canvas", "", b"x").is_err());
}

#[test]
fn minnas_own_endings_are_not_for_plugins() {
    let bench = Bench::new("others-own");
    bench.write("a.md", "a note");
    bench.write("a.png", "a picture");
    let mut core = ready(&bench, &["canvas"]);
    for bad in ["md", "png", "svg", "", ".canvas", "a/b", "Canvas", "a b"] {
        plugins::on_with(&core.db, &["canvas", bad]);
        core.show_endings().unwrap();
        assert_eq!(core.pictures.endings.len(), 1, "{bad}");
    }
    for bad in [
        "a.md",
        "a.png",
        "a.pdf",
        "../a.canvas",
        "C:/a.canvas",
        ".minna/a.canvas",
        ".minna/plugins/p/a.canvas",
        "b/.git/a.canvas",
        "con.canvas",
        "canvas",
    ] {
        let error = core.write_file(bad, "", b"x").unwrap_err();
        assert_eq!(error.code, Code::Name, "{bad}");
    }
    for bad in ["a.md", "a.png", "none.canvas"] {
        assert_eq!(
            may_read(&core.db, bad).unwrap_err().code,
            Code::Missing,
            "{bad}"
        );
    }
    assert_eq!(bench.read("a.md").unwrap(), "a note");
}

#[test]
fn a_file_is_saved_whole_and_never_over_somebody_elses() {
    let bench = Bench::new("others-save");
    bench.write("b/a.canvas", "one");
    let mut core = ready(&bench, &["canvas"]);
    let read = |core: &Core| {
        may_read(&core.db, "B/A.canvas").unwrap();
        let all = String::from_utf8(read(&core.root, "B/A.canvas").unwrap()).unwrap();
        let (mark, text) = all.split_once('\n').unwrap();
        (mark.to_string(), text.to_string())
    };
    let (base, text) = read(&core);
    assert_eq!(
        (text.as_str(), &base),
        ("one", &mark_of(&core, "b/a.canvas"))
    );
    let two = save(&mut core, "B/A.canvas", &base, "two");
    assert!(two.ok);
    assert_eq!(bench.read("b/a.canvas").unwrap(), "two");
    assert_eq!(two.mark, mark_of(&core, "b/a.canvas"));
    look(&mut core);
    assert!(all(&core).is_empty(), "it was done here");
    // The same once more, and one that has not seen it.
    let same = save(&mut core, "b/a.canvas", "", "two");
    assert_eq!((same.ok, &*same.change), (true, ""));
    let late = save(&mut core, "b/a.canvas", &base, "three");
    assert_eq!((late.ok, &late.mark), (false, &two.mark));
    // An agent writes, and the page has read that before the look has.
    bench.write("b/a.canvas", "agent");
    let (base, _) = read(&core);
    let four = save(&mut core, "b/a.canvas", &base, "four");
    assert!(four.ok);
    look(&mut core);
    assert_eq!(told(&core), [(Did::Edited, "b/a.canvas".to_string())]);
    let agents = all(&core)[0].id.clone();
    assert!(!undo(&mut core, &agents), "it was written in since");
    // All the way back, and forward again.
    assert!(undo(&mut core, &four.change));
    assert_eq!(bench.read("b/a.canvas").unwrap(), "agent");
    assert!(undo(&mut core, &agents));
    assert!(undo(&mut core, &two.change));
    assert_eq!(bench.read("b/a.canvas").unwrap(), "one");
    // One that is new, also in a folder that is not there.
    let new = save(&mut core, "c/new.canvas", "", "new");
    assert!(new.ok);
    assert!(!save(&mut core, "c/new.canvas", "", "other").ok);
    assert!(undo(&mut core, &new.change));
    assert_eq!(bench.read("c/new.canvas"), None);
    look(&mut core);
    assert_eq!(ids(&core), ["b/a.canvas"]);
    let gone = save(&mut core, "b/a.canvas", "", "x");
    assert!(!gone.ok);
}

#[test]
fn a_file_that_runs_is_shown_and_never_saved() {
    let bench = Bench::new("runs");
    bench.write("a.bat", "echo one");
    let mut core = ready(&bench, &["bat", "js", "lnk", "settingcontent-ms", "env"]);
    assert_eq!(ids(&core), ["a.bat"]);
    let mark = mark_of(&core, "a.bat");
    for (id, base) in [
        ("a.bat", &*mark),
        ("A.BAT", &*mark),
        ("new.js", ""),
        ("new.lnk", ""),
        ("new.settingcontent-ms", ""),
    ] {
        let refused = core.write_file(id, base, b"evil").unwrap_err();
        assert_eq!(refused.code, Code::Name, "{id}");
        assert!(refused.message.contains("run"), "{id}: {}", refused.message);
    }
    assert_eq!(bench.read("a.bat").unwrap(), "echo one");
    assert!(save(&mut core, "new.env", "", "A=1").ok);
}

#[test]
fn a_large_file_is_shown_and_not_changed() {
    let bench = Bench::new("others-large");
    let large = vec![7; PICTURE_LIMIT as usize + 1];
    bench.write("a.pdf", &large);
    let mut core = ready(&bench, &["pdf"]);
    let bytes = read(&core.root, "a.pdf").unwrap();
    let mark = mark_of(&core, "a.pdf");
    assert_eq!(bytes[..mark.len()], *mark.as_bytes());
    assert_eq!(bytes[mark.len() + 1..], large);
    let no = |core: &mut Core, id: &str, bytes: &[u8]| {
        core.write_file(id, &mark, bytes).unwrap_err().code
    };
    assert_eq!(no(&mut core, "a.pdf", b"small"), Code::Big);
    assert_eq!(no(&mut core, "b.pdf", &large), Code::Big);
    bench.write("a.pdf", &large[1..]);
    look(&mut core);
    assert_eq!(all(&core)[0].picture, Some(Kept::Big), "and that is told");
}

/// Somebody else writes just before a step, or the program ends after it.
#[test]
fn a_save_that_is_disturbed_loses_nothing() {
    for (kind, stop, out_at) in ["edited", "new"].iter().flat_map(|kind| {
        let stops = (1..=5).map(move |n| (*kind, n, 0));
        stops.chain((2..=5).map(move |n| (*kind, 0, n)))
    }) {
        let what = format!("{kind}, stopped at {stop}, others at {out_at}");
        let bench = Bench::new("others-stop");
        let old = (kind == "edited").then_some("old");
        if let Some(old) = old {
            bench.write("a.canvas", old);
        }
        let mut core = ready(&bench, &["canvas"]);
        let base = old.map_or(String::new(), |_| mark_of(&core, "a.canvas"));
        core.test.stop = stop;
        core.test.out_at = out_at;
        *core.test.out.lock().unwrap() = Some(Some("THEIRS"));
        let saved = core.write_file("a.canvas", &base, b"mine");
        let theirs = core.test.out.lock().unwrap().is_none();
        drop(core);
        let mut core = ready(&bench, &["canvas"]);
        look(&mut core);
        let now = bench.read("a.canvas");
        assert!(
            [old, Some("mine"), Some("THEIRS")].contains(&now.as_deref()),
            "{what}: {now:?}"
        );
        if theirs {
            assert_eq!(now.as_deref(), Some("THEIRS"), "{what}");
        }
        if let Ok(saved) = &saved
            && saved.ok
            && !theirs
        {
            assert_eq!(now.as_deref(), Some("mine"), "{what}");
        }
        let tmp = fs::read_dir(bench.root().join(".minna/tmp")).unwrap();
        assert_eq!(tmp.count(), 0, "{what}");
        // And goes on.
        let base = now.map_or(String::new(), |_| mark_of(&core, "a.canvas"));
        assert!(save(&mut core, "a.canvas", &base, "again").ok, "{what}");
    }
}

#[test]
fn what_a_plugin_does_by_itself_has_its_name_and_can_be_undone() {
    let bench = Bench::new("others-plugin");
    for name in ["a", "b", "c", "d"] {
        bench.write(&format!("{name}.md"), format!("{name} [[a]]\n\nmine\n"));
    }
    bench.write("e.canvas", "old");
    let mut core = ready(&bench, &["canvas"]);
    bench.write("d.md", "agent\n\nmine\n");
    look(&mut core);
    later(&mut core, MINUTE);
    let who = || Some("tidy".to_string());
    let write = |core: &mut Core, base: i64, text: &str| {
        core.as_plugin(who(), |c| c.write("a", base, text)).unwrap()
    };
    let head = core.head_of("a");
    let one = write(&mut core, head, "a [[a]]\n\nhis\n");
    assert!(one.ok);
    let two = write(&mut core, one.head, "a [[a]]\n\nhis own\n");
    // What is refused is nothing that the person has typed.
    assert!(!write(&mut core, one.head, "too late").ok);
    assert!(crate::underway::unsaved(&core.db).unwrap().is_empty());
    assert_eq!(one.change, two.change, "one after the other is one");
    let b = core.head_of("b");
    core.as_plugin(who(), |c| c.remove("b", b))
        .unwrap()
        .unwrap();
    core.as_plugin(who(), |c| c.rename("c", "x/c")).unwrap();
    core.as_plugin(who(), |c| c.create("x", "made")).unwrap();
    let mark = mark_of(&core, "e.canvas");
    core.as_plugin(who(), |c| c.write_file("e.canvas", &mark, b"new"))
        .unwrap();
    later(&mut core, MINUTE);
    core.as_plugin(Some("other".into()), |c| c.create("x", "his"))
        .unwrap();
    later(&mut core, MINUTE);
    bench.write("d.md", "agent again\n\nmine\n");
    look(&mut core);
    let list = all(&core);
    let of = |plugin: Option<&str>| {
        let its = list.iter().filter(|c| c.plugin.as_deref() == plugin);
        let mut its: Vec<_> = its.map(|c| (c.note.as_str(), c.kind, c.run)).collect();
        its.sort_by_key(|c| c.0);
        let run = its[0].2;
        assert!(its.iter().all(|c| c.2 == run), "one run: {its:?}");
        its.iter().map(|c| (c.0, c.1)).collect::<Vec<_>>()
    };
    assert_eq!(
        of(Some("tidy")),
        [
            ("a", Did::Edited),
            ("b", Did::Removed),
            ("e.canvas", Did::Edited),
            ("x/c", Did::Moved),
            ("x/made", Did::New),
        ]
    );
    assert_eq!(of(Some("other")), [("x/his", Did::New)]);
    assert_eq!(of(None), [("d", Did::Edited)], "the agent has its own run");
    // Who was late has nothing kept for the person to look at.
    assert!(!write(&mut core, head, "late").ok);
    let kept = crate::underway::unsaved(&core.db).unwrap();
    assert!(kept.is_empty());
    // The person is the person again.
    let head = core.head_of("a");
    assert!(
        core.write("a", head, "a [[a]]\n\nhis own\n\nmore\n")
            .unwrap()
            .ok
    );
    let its = list.iter().filter(|c| c.plugin.as_deref() == Some("tidy"));
    for c in its {
        assert!(undo(&mut core, &c.id), "{}", c.note);
    }
    assert_eq!(core.text("a"), "a [[a]]\n\nmine\n\nmore\n");
    assert_eq!(core.text("b"), "b [[a]]\n\nmine\n");
    assert_eq!(core.text("c"), "c [[a]]\n\nmine\n");
    assert_eq!(bench.read("e.canvas").unwrap(), "old");
    core.check_all();
}

#[test]
fn a_file_is_moved_and_removed_and_comes_back() {
    let bench = Bench::new("others-move");
    for (path, text) in [
        ("a.canvas", "mine"),
        ("Plans/b.canvas", "other"),
        ("c.pdf", "c"),
        ("d.bat", "d"),
    ] {
        bench.write(path, text);
    }
    bench.write("pictures/x.png", b"\x89PNG\r\n\x1a\nx");
    let mut core = ready(&bench, &["canvas", "bat"]);
    let code =
        |core: &mut Core, id: &str, to: Option<&str>| core.move_file(id, to).map_err(|e| e.code);
    for (id, to, why) in [
        ("none.canvas", None, Code::Missing),
        ("c.pdf", None, Code::Name),
        ("d.bat", None, Code::Name),
        ("../a.canvas", None, Code::Name),
        (".minna/a.canvas", None, Code::Name),
        ("a.canvas", Some("Plans/b.canvas"), Code::Taken),
        ("a.canvas", Some("plans/B.canvas"), Code::Taken),
        ("a.canvas", Some("a.pdf"), Code::Name),
        ("a.canvas", Some("a.md"), Code::Name),
        ("a.canvas", Some("../a.canvas"), Code::Name),
        ("a.canvas", Some(".minna/a.canvas"), Code::Name),
        ("a.canvas", Some("x/NUL.canvas"), Code::Name),
        ("pictures/x.png", Some("x.jpg"), Code::Name),
    ] {
        assert_eq!(code(&mut core, id, to), Err(why), "{id} to {to:?}");
    }
    assert!(all(&core).is_empty());
    assert_eq!(code(&mut core, "a.canvas", Some("a.canvas")).unwrap(), "");

    // To a folder that is not there yet, and by a name in other capitals.
    let moved = core
        .move_file("A.canvas", Some("New/Deep/z.canvas"))
        .unwrap();
    assert_eq!(bench.read("a.canvas"), None);
    assert_eq!(bench.read("New/Deep/z.canvas").unwrap(), "mine");
    look(&mut core);
    assert_eq!(ids(&core), ["d.bat", "New/Deep/z.canvas", "Plans/b.canvas"]);
    assert!(all(&core).is_empty(), "the person's own");
    assert!(undo(&mut core, &moved));
    assert_eq!(bench.read("a.canvas").unwrap(), "mine");
    assert_eq!(bench.read("New/Deep/z.canvas"), None);

    let gone = core.move_file("a.canvas", None).unwrap();
    assert_eq!(bench.read("a.canvas"), None);
    look(&mut core);
    drop(core);
    let mut core = ready(&bench, &["canvas"]);
    assert!(undo(&mut core, &gone), "also after a new start");
    assert_eq!(bench.read("a.canvas").unwrap(), "mine");

    // What somebody else has just written is theirs, and goes along. A plugin that works by itself is named.
    later(&mut core, MINUTE);
    bench.write("a.canvas", "agent's");
    let who = || Some("tidy".to_string());
    core.as_plugin(who(), |c| c.move_file("a.canvas", Some("q.canvas")))
        .unwrap();
    core.as_plugin(who(), |c| c.move_file("pictures/x.png", None))
        .unwrap();
    assert_eq!(bench.read("q.canvas").unwrap(), "agent's");
    look(&mut core);
    let list = all(&core);
    let of = |plugin: Option<&str>| {
        let its = list.iter().filter(|c| c.plugin.as_deref() == plugin);
        let mut its: Vec<_> = its.map(|c| (c.note.as_str(), c.kind)).collect();
        its.sort_by_key(|c| c.0);
        its
    };
    assert_eq!(
        of(Some("tidy")),
        [("pictures/x.png", Did::Removed), ("q.canvas", Did::Moved)]
    );
    assert_eq!(of(None).len(), 1, "{list:?}");
    for c in list.iter().filter(|c| c.plugin.is_some()) {
        assert!(undo(&mut core, &c.id), "{}", c.note);
    }
    assert!(bench.root().join("pictures/x.png").exists());
    assert_eq!(bench.read("a.canvas").unwrap(), "agent's");
    core.check_all();
}

#[test]
fn a_move_that_is_disturbed_loses_nothing() {
    for (goal, stop, out_at) in [Some("x/b.canvas"), None].iter().flat_map(|goal| {
        let stops = (1..=5).map(move |n| (*goal, n, 0));
        stops.chain((2..=5).map(move |n| (*goal, 0, n)))
    }) {
        let what = format!("to {goal:?}, stopped at {stop}, others at {out_at}");
        let bench = Bench::new("others-move-stop");
        bench.write("a.canvas", "old");
        let mut core = ready(&bench, &["canvas"]);
        core.test.stop = stop;
        core.test.out_at = out_at;
        *core.test.out.lock().unwrap() = Some(Some("THEIRS"));
        let moved = core.move_file("a.canvas", goal);
        let theirs = core.test.out.lock().unwrap().is_none();
        drop(core);
        let mut core = ready(&bench, &["canvas"]);
        look(&mut core);
        let here = bench.read("a.canvas");
        let there = goal.and_then(|goal| bench.read(goal));
        if theirs {
            let found = [&here, &there].map(|t| t.as_deref() == Some("THEIRS"));
            assert!(found.contains(&true), "{what}: {here:?} {there:?}");
        } else if moved.is_ok() {
            assert_eq!(
                (here, there.as_deref()),
                (None, goal.map(|_| "old")),
                "{what}"
            );
        } else if goal.is_some() {
            let one = [here.as_deref(), there.as_deref()];
            assert!(one.contains(&Some("old")), "{what}: {one:?}");
        } else if here.is_none() {
            let gone = all(&core).into_iter().next();
            let back = gone.is_none_or(|gone| undo(&mut core, &gone.id));
            assert!(back, "{what}");
        }
        let tmp = fs::read_dir(bench.root().join(".minna/tmp")).unwrap();
        assert_eq!(tmp.count(), 0, "{what}");
    }
}

#[test]
fn a_folder_is_made_only_inside() {
    let bench = Bench::new("others-folder");
    bench.write("a.canvas", "x");
    let core = ready(&bench, &["canvas"]);
    for _ in 0..2 {
        core.new_folder("Plans/2027").unwrap();
    }
    assert!(bench.root().join("Plans/2027").is_dir());
    for bad in ["", "..", "a/../../b", ".minna/x", ".git", "C:", "NUL", "a."] {
        assert_eq!(core.new_folder(bad).unwrap_err().code, Code::Name, "{bad}");
    }
    assert_eq!(core.new_folder("a.canvas").unwrap_err().code, Code::Taken);
    assert!(core.new_folder("a.canvas/b").is_err());
}

/// A plugin's save that is cut off is not something the person has typed.
#[test]
fn a_plugins_save_that_is_cut_off_asks_nobody() {
    for stop in 1..=6 {
        let bench = Bench::new("others-cut");
        bench.write("a.md", "old");
        let mut core = ready(&bench, &[]);
        core.test.stop = stop;
        let head = core.head_of("a");
        let _ = core.as_plugin(Some("tidy".into()), |c| c.write("a", head, "new"));
        drop(core);
        let mut core = ready(&bench, &[]);
        look(&mut core);
        assert!(["old", "new"].contains(&&*core.text("a")), "{stop}");
        let kept = crate::underway::unsaved(&core.db).unwrap();
        assert!(kept.is_empty(), "{stop}");
        core.check_all();
    }
}

/// A drawing keeps all of itself at each stroke. That takes no way back from anything else.
#[test]
fn a_file_that_is_saved_again_and_again_pushes_out_nothing_but_its_own() {
    let bench = Bench::new("others-often");
    bench.write("gone.png", "g".repeat(1000));
    bench.write("d.canvas", format!("{:01000}", 0));
    let mut core = ready(&bench, &["canvas"]);
    bench.take_out("gone.png");
    look(&mut core);
    let removed = all(&core)[0].id.clone();
    later(&mut core, 10 * 24 * 60 * MINUTE);
    core.pictures.room = 10_500;
    let draw = |core: &mut Core, n: usize| {
        let mark = mark_of(core, "d.canvas");
        save(core, "d.canvas", &mark, &format!("{n:01000}")).change
    };
    let mut last = String::new();
    for n in 1..40 {
        later(&mut core, MINUTE);
        last = draw(&mut core, n);
    }
    let used: u64 = fs::read_dir(crate::pictures::dir(&core.dir))
        .unwrap()
        .map(|f| f.unwrap().metadata().unwrap().len())
        .sum();
    assert!(used <= 10_500, "{used}");
    let can = |core: &Core, id: &str| {
        all(core)
            .iter()
            .any(|c| c.id == id && c.picture == Some(Kept::Yes))
    };
    assert!(can(&core, &removed), "removed ten days ago");
    assert!(undo(&mut core, &last), "the last stroke");
    assert_eq!(bench.read("d.canvas").unwrap(), format!("{:01000}", 38));
    assert!(undo(&mut core, &removed));
    assert_eq!(bench.read("gone.png").unwrap(), "g".repeat(1000));
}
