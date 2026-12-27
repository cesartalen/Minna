use super::*;
use crate::{
    folder::sample,
    notes::tests::{Bench, over},
};

const HOUR: i64 = 60 * 60 * 1000;
const T0: i64 = 1_766_400_000_000;

/// The sample folder as it was, read once, an hour later than now.
fn sample_bench(name: &str) -> (Bench, Core) {
    let bench = Bench::new(name);
    for (path, text) in sample::before() {
        bench.write(&path, text);
    }
    let mut core = bench.ready();
    core.test.clock = Some(T0);
    (bench, core)
}

/// The agent's night.
fn night(bench: &Bench) {
    let (before, now) = (sample::before(), sample::now());
    for path in before.keys().filter(|p| !now.contains_key(*p)) {
        bench.take_out(path);
    }
    for (path, text) in &now {
        if before.get(path) != Some(text) {
            bench.write(path, text);
        }
    }
}

fn bench(name: &str, files: &[(&str, &str)]) -> (Bench, Core) {
    let bench = Bench::new(name);
    for (path, text) in files {
        bench.write(path, text);
    }
    let mut core = bench.ready();
    core.test.clock = Some(T0);
    (bench, core)
}

fn later(core: &mut Core, by: i64) {
    core.test.clock = core.test.clock.map(|t| t + by);
}
fn list(core: &Core) -> Vec<Change> {
    changes(&core.db, 0, None).unwrap().list
}
fn about(core: &Core, note: &str) -> Change {
    let all = list(core);
    let found = all.iter().find(|c| c.note == note);
    found
        .unwrap_or_else(|| panic!("no change of {note} in {all:#?}"))
        .clone()
}
fn undo_all(core: &mut Core, ids: &[&str]) -> Undone {
    undo(core, &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap()
}
/// Everything a person can see in the folder, without Minna's own.
fn folder(core: &Core) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for row in core.files.values().filter(|r| !names::own(&r.path)) {
        let full = core.root.join(row.path.replace('/', "\\"));
        out.insert(row.path.clone(), std::fs::read_to_string(full).unwrap());
    }
    out
}
fn head(core: &Core, id: &str) -> i64 {
    core.files[&names::key(&names::path(id))].head
}

#[test]
fn a_night_with_the_agent() {
    let (bench, mut core) = sample_bench("night");
    assert_eq!(list(&core), [], "the first reading is no change");
    let was = folder(&core);
    night(&bench);
    core.look_now().unwrap();
    let all = list(&core);
    assert_eq!(all.len(), 4, "{all:#?}");
    assert!(
        all.iter()
            .all(|c| c.run == all[0].run && c.by == By::Outside && c.undone.is_none())
    );

    let boiler = about(&core, "The house/Boiler service");
    assert_eq!(
        (boiler.kind, boiler.pieces.len(), boiler.cut),
        (Did::Edited, 1, false)
    );
    assert_eq!(
        boiler.pieces[0].before.as_deref(),
        Some("Lena repaired it last time.")
    );
    assert_eq!(boiler.why, "Merged with a note you wrote on 14 October.");
    let text: Vec<u16> = was
        .keys()
        .next()
        .map(|_| bench.read("The house/Boiler service.md").unwrap())
        .unwrap()
        .encode_utf16()
        .collect();
    let [from, to] = boiler.pieces[0].at.unwrap();
    assert_eq!(
        String::from_utf16(&text[from..to]).ok(),
        boiler.pieces[0].after
    );

    let friends = about(&core, "Learning Italian/False friends");
    assert_eq!(
        (friends.pieces.len(), friends.pieces[0].before.as_ref()),
        (1, None)
    );
    assert_eq!(
        friends.pieces[0].from.as_deref(),
        Some("inbox/Burro"),
        "words that were moved, not written"
    );
    let books = about(&core, "People and places/Books people recommended");
    assert_eq!((books.kind, books.pieces.len()), (Did::New, 0));
    assert!(books.why.starts_with("New note"));
    let burro = about(&core, "inbox/Burro");
    assert_eq!((burro.kind, burro.why.as_str()), (Did::Removed, ""));

    // The whole night undone, and done again.
    let is = folder(&core);
    let ids: Vec<&str> = all.iter().map(|c| c.id.as_str()).collect();
    let undone = undo_all(&mut core, &ids);
    assert_eq!((undone.done.len(), undone.refused.len()), (4, 0));
    assert_eq!(folder(&core), was);
    assert!(list(&core).iter().all(|c| c.undone.is_some()));
    let again: Vec<&str> = undone.done.iter().map(|d| d.by.as_str()).collect();
    assert_eq!(undo_all(&mut core, &again).refused, []);
    assert_eq!(folder(&core), is);
    assert!(list(&core).iter().all(|c| c.undone.is_none()));
}

/// Every kind of change, by the app and by others: undone, redone, undone, redone.
#[test]
fn undo_and_redo_of_every_kind() {
    let body = "---\ngist: x\n---\n# A note\n\nA first line that is long enough to count.\n\nA second line that is long enough to count.\n";
    type Act = fn(&Bench, &mut Core);
    let acts: [(&str, Did, Act); 10] = [
        ("outside edit", Did::Edited, |b, _| {
            b.write("a/One.md", "other")
        }),
        ("outside new", Did::New, |b, _| b.write("a/New.md", "new")),
        ("outside removed", Did::Removed, |b, _| {
            b.take_out("a/One.md")
        }),
        ("outside moved", Did::Moved, |b, _| {
            b.rename("a/One.md", "b/c/Uno.md")
        }),
        ("outside capitals", Did::Moved, |b, _| {
            b.rename("a/One.md", "a/ONE.md")
        }),
        ("outside moved and edited", Did::Moved, |b, _| {
            let text = b
                .read("a/One.md")
                .unwrap()
                .replace("gist: x", "gist: y\nquestion: z");
            b.take_out("a/One.md");
            b.write("House/Placed.md", text);
        }),
        ("app edit", Did::Edited, |_, c| {
            let h = head(c, "a/One");
            assert!(c.write("a/One", h, "mine").unwrap().ok);
        }),
        ("app new", Did::New, |_, c| {
            assert!(c.create("inbox", "A thought").unwrap().ok)
        }),
        ("app removed", Did::Removed, |_, c| {
            let h = head(c, "a/One");
            c.remove("a/One", h).unwrap().unwrap();
        }),
        ("app moved", Did::Moved, |_, c| {
            let r = c.rename("a/One", "d/Other").unwrap();
            assert_eq!((r.updated.len(), r.left.len()), (2, 0), "{r:?}");
        }),
    ];
    for (what, kind, act) in acts {
        let (b, mut core) = bench(
            "kinds",
            &[
                ("a/One.md", body),
                ("a/Two.md", "[[a/One]] and [there](One.md)"),
                (".minna/index.md", "- X: y [[a/One]]\n"),
            ],
        );
        let was = folder(&core);
        let index = b.read(".minna/index.md");
        act(&b, &mut core);
        core.look_now().unwrap();
        let is = folder(&core);
        let index_is = b.read(".minna/index.md");
        assert_ne!(was, is, "{what}");
        let all = list(&core);
        assert_eq!((all.len(), all[0].kind), (1, kind), "{what}: {all:#?}");
        let mut id = all[0].id.clone();
        for round in 0..4 {
            later(&mut core, 1000);
            let r = undo_all(&mut core, &[&id]);
            assert_eq!(
                (r.done.len(), r.refused.len()),
                (1, 0),
                "{what} {round}: {r:?}"
            );
            assert_eq!(
                folder(&core),
                if round % 2 == 0 {
                    was.clone()
                } else {
                    is.clone()
                },
                "{what} {round}"
            );
            let (now, after) = (
                b.read(".minna/index.md"),
                if round % 2 == 0 { &index } else { &index_is },
            );
            assert_eq!(&now, after, "{what} {round}");
            let all = list(&core);
            assert_eq!(
                all.len(),
                1,
                "{what} {round}: an undo is not a change of its own"
            );
            assert_eq!(
                all[0].undone,
                (round % 2 == 0).then(|| r.done[0].by.clone()),
                "{what} {round}"
            );
            id = r.done[0].by.clone();
        }
        // Nothing the core has seen is lost.
        for row in core.files.values() {
            for v in history(&core.db, names::id(&row.path)).unwrap() {
                version_text(&core.db, v.version).unwrap();
            }
        }
    }
}

#[test]
fn undo_twice_is_done_once() {
    let (b, mut core) = bench("twice", &[("a.md", "one")]);
    b.write("a.md", "two");
    core.look_now().unwrap();
    let id = list(&core)[0].id.clone();
    let first = undo_all(&mut core, &[&id, &id]);
    assert_eq!(first.done.len(), 1);
    let again = undo_all(&mut core, &[&id]);
    assert_eq!((again.done, again.refused.len()), (first.done, 0));
    assert_eq!(b.read("a.md").as_deref(), Some("one"));
    assert_eq!(
        undo(&mut core, &["999999".into()]).unwrap_err().code,
        Code::Missing
    );
    assert_eq!(
        undo(&mut core, &["x".into()]).unwrap_err().code,
        Code::Missing
    );
}

#[test]
fn the_first_reading_cannot_be_undone() {
    let (_b, mut core) = bench("found", &[("a.md", "one")]);
    let v = history(&core.db, "a").unwrap();
    assert_eq!((v.len(), v[0].by), (1, By::Found));
    let change = core.change_of(v[0].version).unwrap().to_string();
    assert_eq!(undo(&mut core, &[change]).unwrap_err().code, Code::Missing);
}

#[test]
fn refused_when_somebody_was_there_since() {
    // The person wrote in the app after the agent.
    let (b, mut core) = bench("touched", &[("a.md", "one"), ("b.md", "bee")]);
    b.write("a.md", "agent");
    b.write("b.md", "agent bee");
    core.look_now().unwrap();
    let ids: Vec<String> = list(&core).iter().map(|c| c.id.clone()).collect();
    let h = head(&core, "a");
    assert!(core.write("a", h, "agent and me").unwrap().ok);
    let r = undo(&mut core, &ids).unwrap();
    assert_eq!((r.done.len(), r.refused.len()), (1, 1));
    let no = &r.refused[0];
    assert_eq!((no.note.as_str(), no.why.as_str()), ("a", "touched"));
    assert_eq!(
        (no.before.as_deref(), no.now.as_deref()),
        (Some("one"), Some("agent and me"))
    );
    assert_eq!(b.read("a.md").as_deref(), Some("agent and me"));

    // Written in another editor and not seen yet, long after the run.
    let (b, mut core) = bench("unseen", &[("a.md", "one")]);
    b.write("a.md", "agent");
    core.look_now().unwrap();
    later(&mut core, HOUR);
    b.write("a.md", "me, in Notepad");
    let id = list(&core)[0].id.clone();
    assert_eq!(undo_all(&mut core, &[&id]).refused[0].why, "touched");
    assert_eq!(b.read("a.md").as_deref(), Some("me, in Notepad"));

    // Between two of the agent's writes in one run.
    let (b, mut core) = bench("between", &[("a.md", "one")]);
    b.write("a.md", "one agent");
    core.look_now().unwrap();
    let h = head(&core, "a");
    assert!(core.write("a", h, "one agent me").unwrap().ok);
    b.write("a.md", "one agent me agent");
    core.look_now().unwrap();
    let all = list(&core);
    let theirs = all.iter().filter(|c| c.by == By::Outside);
    let ids: Vec<&str> = theirs.map(|c| &*c.id).collect();
    // The later one is a change of its own, and undone back to what the person wrote. The first is under that.
    let r = undo_all(&mut core, &ids);
    assert_eq!((r.done[0].change.as_str(), r.done.len()), (ids[0], 1));
    assert_eq!(
        (r.refused[0].change.as_str(), &*r.refused[0].why),
        (ids[1], "touched")
    );
    assert_eq!(b.read("a.md").as_deref(), Some("one agent me"));

    // A new note the person has written in is not taken away, nor one that was moved and then written in.
    let (b, mut core) = bench("mine", &[]);
    b.write("n.md", "agent's");
    core.look_now().unwrap();
    let id = list(&core)[0].id.clone();
    let h = head(&core, "n");
    assert!(core.write("n", h, "agent's and mine").unwrap().ok);
    let r = undo_all(&mut core, &[&id]);
    assert_eq!(
        (r.refused[0].before.as_deref(), r.refused[0].now.as_deref()),
        (None, Some("agent's and mine"))
    );
    assert!(b.read("n.md").is_some());
}

/// The agent reworded one paragraph, and the person wrote in another. What the agent did can be undone, and redone.
#[test]
fn only_the_agents_part_is_undone() {
    let one = "# Boiler\n\nServiced in October.\n\nLena knows.\n";
    let (b, mut core) = bench("beside", &[("a.md", one)]);
    let agents = one.replace("October", "October 2026, says the agent");
    b.write("a.md", &agents);
    core.look_now().unwrap();
    let id = list(&core)[0].id.clone();
    let both = format!("{agents}\nMine.\n");
    let mine = core.set("a", &both).change.unwrap();
    let undone = undo_all(&mut core, &[&id]);
    assert_eq!((undone.done.len(), undone.refused.len()), (1, 0));
    assert_eq!(b.read("a.md").unwrap(), format!("{one}\nMine.\n"));
    assert_eq!(
        about(&core, "a").undone,
        None,
        "the person's change is not undone"
    );
    let agent = list(&core).into_iter().find(|c| c.id == id).unwrap();
    assert_eq!(agent.undone.as_ref(), Some(&undone.done[0].by));
    // Redone after the person has written once more, elsewhere again.
    core.set("a", &format!("{one}\nMine, and more.\n"));
    assert_eq!(undo_all(&mut core, &[&undone.done[0].by]).refused, []);
    let now = format!("{agents}\nMine, and more.\n");
    assert_eq!(b.read("a.md").unwrap(), now);
    // The person's own words are under more of their own by now.
    assert_eq!(undo_all(&mut core, &[&mine]).refused[0].why, "touched");
    assert_eq!(b.read("a.md").unwrap(), now);

    // Moved by the agent, and written in since: back in its place with all the words.
    let (b, mut core) = bench("moved-beside", &[("a.md", one)]);
    core.look_now().unwrap();
    b.rename("a.md", "x/a.md");
    core.look_now().unwrap();
    let id = list(&core)[0].id.clone();
    core.set("x/a", &format!("{one}\nMine.\n"));
    assert_eq!(undo_all(&mut core, &[&id]).refused, []);
    assert_eq!(b.read("a.md").unwrap(), format!("{one}\nMine.\n"));
    assert_eq!(b.read("x/a.md"), None);
    core.check_all();
}

/// Of a new note the list tells what was written then, and not what the person has made of it.
#[test]
fn a_new_note_shows_what_the_agent_wrote() {
    let (b, mut core) = bench("wrote", &[]);
    b.write("n.md", "# Tea\n\nThe agent's **words**.\n");
    core.look_now().unwrap();
    core.set("n", "# Tea\n\nMine.\n");
    let all = list(&core);
    let new = all.iter().find(|c| c.kind == Did::New).unwrap();
    assert_eq!(new.wrote, "The agent's words.");
    assert!(all.iter().all(|c| c.kind == Did::New || c.wrote.is_empty()));
}

#[test]
fn names_that_are_taken() {
    // A removed note comes back beside the one that has its name now.
    let (b, mut core) = bench("back", &[("x/a.md", "old")]);
    let h = head(&core, "x/a");
    let change = core.remove("x/a", h).unwrap().unwrap();
    core.create("x", "a").unwrap();
    b.write("x/a 2.md", "third");
    let r = undo_all(&mut core, &[&change]);
    assert_eq!(r.refused, []);
    assert_eq!(
        r.done[0].note,
        "x/a 3",
        "{:?} {:?}",
        folder(&core),
        history(&core.db, "x/a")
    );
    assert_eq!(b.read("x/a 3.md").as_deref(), Some("old"));
    assert!(
        b.read("x/a.md").unwrap().contains('a') && b.read("x/a 2.md").as_deref() == Some("third")
    );
    let by = r.done[0].by.clone();
    assert_eq!(undo_all(&mut core, &[&by]).refused, []);
    assert!(b.read("x/a 3.md").is_none());

    // A rename is not undone over somebody else.
    let (b, mut core) = bench("over", &[("a.md", "first"), ("c.md", "see [[a]]")]);
    let change = core.rename("a", "b").unwrap().change;
    b.write("a.md", "second");
    let r = undo_all(&mut core, &[&change]);
    assert_eq!((r.done.len(), r.refused[0].why.as_str()), (0, "taken"));
    assert_eq!(
        (b.read("a.md").as_deref(), b.read("b.md").as_deref()),
        (Some("second"), Some("first"))
    );
    assert_eq!(b.read("c.md").as_deref(), Some("see [[b]]"));
}

#[test]
fn a_rename_and_its_references_are_one_change() {
    let files = [
        ("a.md", "first"),
        ("c.md", "see [[a]]"),
        ("d.md", "and [[a]]"),
        (".minna/index.md", "- X: y [[a]]\n"),
    ];
    let (b, mut core) = bench("refs", &files);
    let change = core.rename("a", "z/b").unwrap().change;
    let all = list(&core);
    assert_eq!(
        (all.len(), all[0].id.as_str(), all[0].from.as_deref()),
        (1, change.as_str(), Some("a"))
    );
    // A reference that was edited since is left alone, and is no reason to refuse.
    let h = head(&core, "d");
    let text = b.read("d.md").unwrap() + " more";
    assert!(core.write("d", h, &text).unwrap().ok);
    let r = undo_all(&mut core, &[&change]);
    assert_eq!((r.done.len(), r.refused.len()), (1, 0));
    assert_eq!(b.read("c.md").as_deref(), Some("see [[a]]"));
    assert_eq!(b.read("d.md"), Some(text));
    assert_eq!(b.read(".minna/index.md").as_deref(), Some("- X: y [[a]]\n"));
    assert!(b.read("z/b.md").is_none());
}

#[test]
fn parts_are_undone_but_not_listed() {
    let (b, mut core) = bench(
        "parts",
        &[
            (".minna/parts.md", "## House\nid: h\nfolders: House\n"),
            ("House/a.md", "a"),
        ],
    );
    let mut own = core.parts.clone();
    own.list[0].title = "Home".into();
    let saved = core.set_parts(own.head, &own.list).unwrap();
    let change = saved.change.unwrap();
    assert_eq!(list(&core), []);
    let r = undo_all(&mut core, &[&change]);
    assert_eq!(
        (r.done[0].note.as_str(), r.refused.len()),
        (".minna/parts", 0)
    );
    assert_eq!(
        b.read(".minna/parts.md").as_deref(),
        Some("## House\nid: h\nfolders: House\n")
    );
}

/// The agent makes a note, the person writes in it, and the agent rewords it, all within ten minutes.
#[test]
fn a_rewording_after_the_person_is_a_change_of_its_own() {
    let (b, mut core) = bench("reworded", &[("a.md", "x")]);
    b.write("n.md", "# New\n\nThe agent's words.\n");
    core.look_now().unwrap();
    // Its own second thoughts are the same change.
    later(&mut core, 1000);
    b.write("n.md", "# New\n\nThe agent wrote.\n");
    core.look_now().unwrap();
    assert_eq!(list(&core).len(), 1);
    later(&mut core, 1000);
    core.set("n", "# New\n\nThe agent wrote.\n\nMine.\n");
    later(&mut core, 1000);
    b.write("n.md", "# New\n\nReworded.\n\nMine.\n");
    core.look_now().unwrap();
    let all = list(&core);
    let kinds: Vec<_> = all.iter().map(|c| (c.by, c.kind)).collect();
    assert_eq!(
        kinds,
        [
            (By::Outside, Did::Edited),
            (By::App, Did::Edited),
            (By::Outside, Did::New)
        ]
    );
    assert_eq!(all[0].run, all[2].run, "one run all the same");
    let piece = &all[0].pieces[0];
    assert_eq!(
        (piece.before.as_deref(), piece.after.as_deref()),
        (Some("The agent wrote."), Some("Reworded."))
    );
    // And it can be undone without what the person wrote.
    let undone = undo_all(&mut core, &[&all[0].id]);
    assert_eq!((undone.done.len(), undone.refused.len()), (1, 0));
    assert_eq!(core.text("n"), "# New\n\nThe agent wrote.\n\nMine.\n");
}

#[test]
fn reviews_follow_a_note_that_was_moved_and_put_back() {
    let text = "# Words\n\nA paragraph that is long enough to be counted as a line.\n\n- il pane :: the bread\n";
    let (b, mut core) = bench("reviews", &[("a/w.md", text)]);
    let ids = |core: &Core| -> Vec<i64> {
        let mut q = core
            .db
            .prepare("SELECT id FROM question WHERE gone=0 ORDER BY id")
            .unwrap();
        q.query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    };
    let first = ids(&core);
    assert_eq!(first.len(), 1);
    b.take_out("a/w.md");
    b.write("b/v.md", format!("---\ngist: g\n---\n{text}"));
    core.look_now().unwrap();
    assert_eq!(ids(&core), first);
    let id = list(&core)[0].id.clone();
    let r = undo_all(&mut core, &[&id]);
    assert_eq!(ids(&core), first);
    assert_eq!(core.names.resolve("b/v").unwrap(), "a/w");
    // What the agent wrote can still be found.
    let old = history(&core.db, "a/w").unwrap();
    assert!(old.iter().any(|v| {
        version_text(&core.db, v.version)
            .unwrap()
            .contains("gist: g")
    }));
    undo_all(&mut core, &[&r.done[0].by]);
    assert_eq!(ids(&core), first);
    assert_eq!(core.names.resolve("a/w").unwrap(), "b/v");
}

#[test]
fn half_an_undo_is_none() {
    let text = "A line that is long enough to be counted.\n\nAnother line that is long enough.\n";
    let (b, mut core) = bench("half", &[("a.md", text)]);
    b.take_out("a.md");
    b.write("b.md", format!("---\ngist: g\n---\n{text}"));
    core.look_now().unwrap();
    let id = list(&core)[0].id.clone();
    let hold = b.hold("b.md", 1);
    let r = undo_all(&mut core, &[&id]);
    assert_eq!((r.done.len(), r.refused[0].why.as_str()), (0, "busy"));
    assert!(b.read("a.md").is_none() && b.read("b.md").is_some());
    drop(hold);
    assert_eq!(undo_all(&mut core, &[&id]).refused, []);
    assert!(b.read("a.md").is_some() && b.read("b.md").is_none());
}

#[test]
fn reasons_and_when_they_count() {
    let (b, mut core) = bench(
        "why",
        &[
            ("a.md", "one"),
            ("b.md", "bee"),
            (".minna/runs/x.md", "- [[a]]: from before\n"),
        ],
    );
    b.write("a.md", "two");
    core.look_now().unwrap();
    assert_eq!(
        about(&core, "a").why,
        "",
        "an old reason says nothing about this change"
    );
    // Written half an hour later: another run, but about this.
    later(&mut core, HOUR / 2);
    b.write(
        ".minna/runs/x.md",
        "- [[a]]: from before\n- [[A]]: because\n",
    );
    core.look_now().unwrap();
    assert_eq!(about(&core, "a").why, "because");
    // Far later is about something else.
    b.write("b.md", "changed by hand");
    core.look_now().unwrap();
    later(&mut core, 5 * HOUR);
    b.write(".minna/runs/y.md", "- [[b]]: late\n");
    core.look_now().unwrap();
    assert_eq!(about(&core, "b").why, "");
}

/// The reasons of the changes to a note that was moved and then given a question, newest first.
fn two_jobs(name: &str, undone_between: bool, second: &str) -> Vec<String> {
    let text = "A line about the harbour.\n";
    let (b, mut core) = bench(name, &[("a.md", text)]);
    b.take_out("a.md");
    b.write("Diary/a.md", text);
    b.write(".minna/runs/x.md", "- [[Diary/a]]: A day.\n");
    core.look_now().unwrap();
    if undone_between {
        let id = list(&core)[0].id.clone();
        let back = undo_all(&mut core, &[&id]).done[0].by.clone();
        undo_all(&mut core, &[&back]);
    }
    later(&mut core, 60_000);
    b.write("Diary/a.md", format!("{text}\nQ: Where?\nA: There.\n"));
    b.write(".minna/runs/x.md", second);
    core.look_now().unwrap();
    let outside = |c: &Change| c.by == By::Outside;
    let all = list(&core).into_iter().filter(outside);
    all.map(|c| c.why).collect()
}

#[test]
fn two_jobs_close_together_keep_both_reasons() {
    let both = "- [[Diary/a]]: A day.\n- [[Diary/a]]: A question.\n";
    let one = "- [[Diary/a]]: A day, with a question.\n";
    assert_eq!(two_jobs("jobs", false, both), ["A day. A question."]);
    assert_eq!(two_jobs("jobs2", true, both), ["A question.", "A day."]);
    assert_eq!(two_jobs("jobs3", false, one), ["A day, with a question."]);
}

#[test]
fn long_changes_are_cut() {
    let paras = |w: &str| (0..40).map(|i| format!("{w} {i}\n\n")).collect::<String>();
    let (b, mut core) = bench("cut", &[("a.md", &paras("old")), ("b.md", "b")]);
    b.write("a.md", paras("new"));
    b.write("b.md", "å".repeat(5000));
    core.look_now().unwrap();
    let a = about(&core, "a");
    assert_eq!((a.pieces.len(), a.cut), (20, true));
    let c = about(&core, "b");
    assert_eq!(
        (c.pieces[0].after.as_ref().unwrap().chars().count(), c.cut),
        (4000, true)
    );
    assert_eq!(c.pieces[0].at, Some([0, 5000]));
}

#[test]
fn a_file_held_by_another_program() {
    let (b, mut core) = bench("held", &[("a.md", "one"), ("b.md", "bee")]);
    b.write("a.md", "two");
    b.write("b.md", "bees");
    core.look_now().unwrap();
    let ids: Vec<String> = list(&core).iter().map(|c| c.id.clone()).collect();
    let hold = b.hold("a.md", 1);
    let r = undo(&mut core, &ids).unwrap();
    assert_eq!(
        (r.done.len(), r.refused.len(), r.refused[0].why.as_str()),
        (1, 1, "busy")
    );
    assert_eq!(
        (b.read("a.md").as_deref(), b.read("b.md").as_deref()),
        (Some("two"), Some("bee"))
    );
    drop(hold);
    let id = ids.iter().find(|i| **i == r.refused[0].change).unwrap();
    assert_eq!(undo_all(&mut core, &[id]).refused, []);
    assert_eq!(b.read("a.md").as_deref(), Some("one"));
}

#[test]
fn history_of_a_note() {
    let (b, mut core) = bench(
        "history",
        &[("a/x.md", "One line that is long enough to be counted here.")],
    );
    b.take_out("a/x.md");
    b.write(
        "b/y.md",
        "One line that is long enough to be counted here.\nMore.",
    );
    core.look_now().unwrap();
    later(&mut core, HOUR);
    let h = head(&core, "b/y");
    core.write("b/y", h, "Mine").unwrap();
    let h = head(&core, "b/y");
    core.remove("b/y", h).unwrap().unwrap();
    let all = history(&core.db, "B/Y").unwrap();
    let by: Vec<By> = all.iter().map(|v| v.by).collect();
    assert_eq!(by, [By::App, By::App, By::Outside, By::Outside, By::Found]);
    assert_eq!((all[0].gone, all[1].gone, all[1].size), (true, false, 4));
    assert_eq!(all[4].id, "a/x");
    assert!(
        version_text(&core.db, all[2].version)
            .unwrap()
            .ends_with("More.")
    );
    assert_eq!(
        all[2].size,
        version_text(&core.db, all[2].version).unwrap().len()
    );
    assert_eq!(history(&core.db, "nobody").unwrap_err().code, Code::Missing);
    assert_eq!(
        version_text(&core.db, 12345).unwrap_err().code,
        Code::Missing
    );
}

#[test]
fn an_id_from_before_two_changes_were_joined() {
    let text = "A line that is long enough to be counted.\n\nAnother line that is long enough.\n";
    let (b, mut core) = bench("joined", &[("a.md", text)]);
    b.write("new/b.md", format!("---\ngist: g\n---\n{text}"));
    core.look_now().unwrap();
    let early = list(&core)[0].id.clone();
    b.take_out("a.md");
    core.look_now().unwrap();
    let all = list(&core);
    assert_eq!((all.len(), all[0].kind), (1, Did::Moved));
    let mut ids = vec![early, all[0].id.clone()];
    // Whichever of them is left, both lead to it, once.
    ids.extend(
        core.db
            .prepare("SELECT id FROM version WHERE author='outside'")
            .unwrap()
            .query_map([], |r| r.get::<_, i64>(0))
            .unwrap()
            .map(|id| id.unwrap().to_string()),
    );
    let r = undo(&mut core, &ids).unwrap();
    assert_eq!((r.done.len(), r.refused.len()), (1, 0));
    assert_eq!(b.read("a.md").as_deref(), Some(text));
    assert!(b.read("new/b.md").is_none());
}

// ---- a program that ends in the middle of an undo

type Setup = fn(&Bench, &mut Core) -> Vec<String>;
/// Each gives the changes to undo. Everything is within one sitting, as when somebody regrets at once.
const REGRETS: [(&str, Setup); 6] = [
    ("typed", |_, c| {
        c.set("a", "typed");
        vec![about(c, "a").id]
    }),
    ("a whole run", |b, c| {
        c.set("a", "typed");
        b.write("b.md", "an agent's");
        b.write("c.md", "an agent's too");
        c.look_now().unwrap();
        ["a", "b", "c"].map(|n| about(c, n).id).into()
    }),
    ("a new note", |_, c| {
        assert!(c.create("", "new").unwrap().ok);
        c.set("new", "typed in a new one");
        vec![about(c, "new").id]
    }),
    ("a removal", |_, c| {
        c.set("a", "typed");
        c.remove("a", c.head_of("a")).unwrap().unwrap();
        vec![about(c, "a").id]
    }),
    ("a rename", |_, c| {
        c.set("ref", "typed [[a]]");
        c.rename("a", "z").unwrap();
        vec![about(c, "z").id]
    }),
    ("an undo", |_, c| {
        c.set("a", "typed");
        let id = about(c, "a").id;
        vec![undo_all(c, &[&id]).done[0].by.clone()]
    }),
];

/// All texts of all notes in the history, and who wrote the newest one of each note.
fn told(core: &Core) -> (BTreeSet<String>, BTreeMap<String, By>) {
    let mut query = core.db.prepare("SELECT path FROM note").unwrap();
    let paths = query.query_map([], |r| r.get::<_, String>(0)).unwrap();
    let (mut texts, mut last) = (BTreeSet::new(), BTreeMap::new());
    for path in paths.map(|p| p.unwrap()).filter(|p| !names::own(p)) {
        let all = history(&core.db, names::id(&path)).unwrap();
        last.insert(path, all[0].by);
        texts.extend(
            all.iter()
                .map(|v| version_text(&core.db, v.version).unwrap()),
        );
    }
    (texts, last)
}

/// After the next start: nothing that was in the history is gone from it, nothing is offered as if the person had typed it,
/// every note is as before the undo or after it, and what was done is called an undo. The undo can be asked for again.
fn check_regret(
    what: &str,
    bench: &Bench,
    core: Core,
    ids: &[String],
    wanted: &BTreeMap<String, String>,
) {
    let (texts, by) = told(&core);
    // As it is known, since the disk may be ahead of that.
    let rows = core.files.values().filter(|r| !names::own(&r.path));
    let was: BTreeMap<_, _> = rows
        .map(|r| (r.path.clone(), core.text(names::id(&r.path))))
        .collect();
    drop(core);
    let mut core = bench.ready();
    core.look_now().unwrap();
    core.check_all();
    let (now, last) = told(&core);
    let lost: Vec<_> = texts.difference(&now).collect();
    assert!(lost.is_empty(), "{what}: lost {lost:?}");
    assert_eq!(crate::underway::unsaved(&core.db).unwrap(), [], "{what}");
    let is = folder(&core);
    for path in was.keys().chain(wanted.keys()) {
        let (is, was, wanted) = (is.get(path), was.get(path), wanted.get(path));
        assert!(is == was || is == wanted, "{what} {path}: {is:?}");
    }
    for (path, who) in &last {
        let same = by.get(path) == Some(who);
        // A move that was cut off before it was recorded is found by the next look, and no text is in question.
        assert!(
            same || *who == By::Undo || what.starts_with("a rename"),
            "{what} {path}: {who:?}"
        );
    }
    let left = std::fs::read_dir(core.root.join(".minna/tmp")).unwrap();
    assert_eq!(left.count(), 0, "{what}: something is left in tmp");
    if !what.starts_with("a rename") {
        let r = undo_all(&mut core, &ids.iter().map(|i| &**i).collect::<Vec<_>>());
        assert_eq!(
            (r.done.len(), r.refused.len()),
            (ids.len(), 0),
            "{what}: {r:?}"
        );
        assert_eq!(&folder(&core), wanted, "{what}");
    }
}

/// The folder with something in it to regret, and how it looks when that has been undone.
fn regret(name: &str, setup: Setup) -> (Bench, Core, Vec<String>, BTreeMap<String, String>) {
    let made = || {
        let (b, mut core) = bench(
            name,
            &[
                ("a.md", "first"),
                ("b.md", "b"),
                ("c.md", "c"),
                ("ref.md", "[[a]]"),
            ],
        );
        core.test.clock = None;
        let ids = setup(&b, &mut core);
        (b, core, ids)
    };
    let (_b, mut core, ids) = made();
    let r = undo_all(&mut core, &ids.iter().map(|i| &**i).collect::<Vec<_>>());
    assert_eq!(r.refused, [], "{name}");
    let wanted = folder(&core);
    let (b, core, ids) = made();
    (b, core, ids, wanted)
}

#[test]
fn an_undo_that_is_cut_off_loses_nothing_that_was_typed() {
    for (what, setup) in REGRETS {
        for step in 1..=7 {
            for first in 0..=1 {
                let (b, mut core, ids, wanted) = regret("cut", setup);
                let one: Vec<_> = ids.iter().map(|i| &**i).collect();
                // Also in the middle of a run: some of it is done by then.
                undo_all(&mut core, &one[..first.min(ids.len() - 1)]);
                core.test.stop = step;
                let _ = undo(&mut core, &ids);
                core.test.stop = 0;
                check_regret(
                    &format!("{what}, step {step}, {first}"),
                    &b,
                    core,
                    &ids,
                    &wanted,
                );
            }
        }
    }
}

#[test]
fn an_undo_that_hangs_when_the_program_ends_loses_nothing_that_was_typed() {
    // At the same time, since each waits as long as a person would.
    let one = |what: &str, setup: Setup, step: u8| {
        let (b, mut core, ids, wanted) = regret("hangs", setup);
        let gate = core.test.gate.clone();
        let held = gate.lock().unwrap();
        core.test.slow_at = step;
        let _ = undo(&mut core, &ids);
        core.test.slow_at = 0;
        drop(held);
        over(&core.root);
        check_regret(&format!("{what}, hangs at {step}"), &b, core, &ids, &wanted);
    };
    std::thread::scope(|s| {
        for (what, setup) in REGRETS {
            for step in [2, 3, 4] {
                s.spawn(move || one(what, setup, step));
            }
        }
    });
}

#[test]
fn what_a_late_undo_or_rename_wanted_to_write_is_not_offered() {
    for rename in [false, true] {
        let (b, mut core) = bench("late-undo", &[("a.md", "first"), ("ref.md", "[[a]]")]);
        core.set("ref", "typed [[a]]");
        let id = about(&core, "ref").id;
        let gate = core.test.gate.clone();
        let held = gate.lock().unwrap();
        core.test.slow_at = 4;
        match rename {
            true => assert_eq!(core.rename("a", "z").unwrap().left.len(), 1),
            false => assert_eq!(undo_all(&mut core, &[&id]).refused[0].why, "busy"),
        }
        core.test.slow_at = 0;
        b.write("ref.md", "theirs");
        drop(held);
        over(&core.root);
        core.finish_late().unwrap();
        assert_eq!(crate::underway::unsaved(&core.db).unwrap(), [], "{rename}");
        assert_eq!(core.text("ref"), "theirs");
        assert!(told(&core).0.contains("typed [[a]]"));
        core.check_all();
    }
}

#[test]
fn a_long_run_is_listed_and_undone_whole() {
    const MANY: usize = 620;
    let (bench, mut core) = bench("long", &[("a/Old.md", "old")]);
    let name = |i: usize| format!("many/N {i}.md");
    for i in 0..MANY {
        bench.write(&name(i), format!("# N {i}\n\nA line of its own.\n"));
    }
    core.look_now().unwrap();
    let was = folder(&core);
    later(&mut core, HOUR);
    for i in 0..MANY {
        bench.write(&name(i), format!("# N {i}\n\nThe agent's line.\n"));
    }
    core.look_now().unwrap();

    let found = changes(&core.db, 0, Some("outside")).unwrap();
    assert_eq!(found.list.len(), MANY, "all of the newest run");
    assert!(found.list.iter().all(|c| c.run == found.list[0].run));
    assert!(
        found.more,
        "the run before it is not listed, and that is told"
    );
    let ids: Vec<&str> = found.list.iter().map(|c| c.id.as_str()).collect();
    let undone = undo_all(&mut core, &ids);
    assert_eq!((undone.done.len(), undone.refused.len()), (MANY, 0));
    assert_eq!(folder(&core), was);
}
