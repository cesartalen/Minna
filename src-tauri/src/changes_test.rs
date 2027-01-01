use super::*;
use crate::{
    folder::sample,
    notes::tests::{Bench, Rng, over},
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
fn what_comes_back_to_its_own_note_has_not_moved_here() {
    let (gone, tea) = (
        "The kettle is on the shelf by the door.",
        "# Tea\n\nGreen.\n",
    );
    let (b, mut core) = bench(
        "back-again",
        &[
            ("Tea.md", &format!("{tea}\n{gone}\n")),
            ("Milk.md", "# Milk\n"),
        ],
    );
    b.write("Tea.md", tea);
    core.look_now().unwrap();
    // What the person writes in between makes it two changes in one run.
    let mine = "# Tea\n\nGreen, two spoons.\n";
    core.write("Tea", head(&core, "Tea"), mine).unwrap();
    b.write("Tea.md", format!("{mine}\n{gone}\n"));
    core.look_now().unwrap();
    let all = list(&core);
    let runs: Vec<_> = all.iter().filter(|c| c.by == By::Outside).collect();
    assert_eq!((runs.len(), runs[0].run), (2, runs[1].run), "{all:#?}");
    assert!(runs[0].pieces[0].after.as_ref().unwrap().contains("kettle"));
    assert_eq!(runs[0].pieces[0].from, None);
    // From another note it has.
    b.write("Tea.md", mine);
    b.write("Milk.md", format!("# Milk\n\n{gone}\n"));
    core.look_now().unwrap();
    assert_eq!(about(&core, "Milk").pieces[0].from.as_deref(), Some("Tea"));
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

#[test]
fn reasons_by_any_name_of_the_note_come_in_their_order() {
    let text = "A line about the harbour.\n";
    let (b, mut core) = bench("why-names", &[("inbox/a.md", text), ("b.md", "bee")]);
    b.take_out("inbox/a.md");
    b.write("Diary/a.md", text);
    b.write("b.md", "two");
    b.write(
        ".minna/runs/x.md",
        "- [[A]]: First.\n- [[inbox/a]]: Second.\n- [[b]]: Another.\n- [[Diary/A]]: Third.\n- [[a]]: Fourth.\n- [[c]]: Nobody.\n",
    );
    core.look_now().unwrap();
    assert_eq!(about(&core, "Diary/a").why, "First. Second. Third. Fourth.");
    assert_eq!(about(&core, "b").why, "Another.");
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
    // The answer has the id that was asked for, or the page would not know what it is about.
    for id in &ids {
        assert_eq!(undo_all(&mut core, &[id]).done[0].change, *id);
    }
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
    crate::wait::forgive(&core.root);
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
        let r = patient_undo(&mut core, ids);
        assert_eq!(
            (r.done.len(), r.refused.len()),
            (ids.len(), 0),
            "{what}: {r:?}"
        );
        assert_eq!(&folder(&core), wanted, "{what}");
    }
}

/// Again when the computer is so busy that nobody could wait for a file. What is done already is not done twice.
pub fn patient_undo(core: &mut Core, ids: &[String]) -> Undone {
    let mut n = 0;
    loop {
        crate::wait::forgive(&core.root);
        let r = core.patiently(|core| undo(core, ids));
        n += 1;
        if n > 20 || r.refused.iter().all(|r| r.why != "busy") {
            return r;
        }
        over(&core.root);
        core.finish_late().unwrap();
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
    let r = patient_undo(&mut core, &ids);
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
        crate::wait::as_in_the_app(&core.root);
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
        crate::wait::as_in_the_app(&core.root);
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

// ---- parts of a change

const MINUTE: i64 = 60 * 1000;

/// What others did to a note, whatever the person has done since.
fn theirs(core: &Core, note: &str) -> Change {
    let mut all = list(core).into_iter();
    all.find(|c| c.note == note && c.by == By::Outside).unwrap()
}
fn piece(core: &Core, note: &str, i: usize) -> String {
    let id = theirs(core, note).pieces[i].id.clone();
    id.unwrap_or_else(|| panic!("no id for {i}: {:#?}", theirs(core, note)))
}
/// Undoes one thing and gives the undo.
fn undo_id(core: &mut Core, id: &str) -> String {
    let r = undo_all(core, &[id]);
    assert_eq!((r.done.len(), r.refused.len()), (1, 0), "{r:?}");
    assert_eq!(r.done[0].change, id);
    r.done[0].by.clone()
}
/// Which pieces are undone, and whether the whole is.
fn off(core: &Core, note: &str) -> (Vec<bool>, bool) {
    let c = theirs(core, note);
    let all = c.pieces.iter().map(|p| p.undone.is_some()).collect();
    (all, c.undone.is_some())
}

/// Every kind of paragraph: reworded, taken away, added, each alone and beside others.
const WAS: &str = "---\ngist: a\n---\n# T\n\none\n\n\ntwo\n\n- three\n- 3\n\nfour\n\nfive\n\nsix\n";
const NOW: &str =
    "---\ngist: a\n---\n# T\n\nONE\n\n\nnew\n\nnewer\n\nfour\n\nsix\n\nlast\n\nlatest\n";

#[test]
fn one_paragraph_is_undone_and_done_again() {
    let (b, mut core) = bench("one-paragraph", &[("a.md", "x\n\none\n\ntwo\n\nthree\n")]);
    b.write("a.md", "x\n\nONE\n\ntwo\n\nTHREE\n");
    core.look_now().unwrap();
    let (first, second) = (piece(&core, "a", 0), piece(&core, "a", 1));
    let by = undo_id(&mut core, &first);
    assert_eq!(b.read("a.md").unwrap(), "x\n\none\n\ntwo\n\nTHREE\n");
    assert_eq!(off(&core, "a"), (vec![true, false], false));
    assert_eq!(theirs(&core, "a").pieces[0].undone.as_ref(), Some(&by));
    let again = undo_all(&mut core, &[&first]);
    assert_eq!(again.done[0].by, by, "twice is once");
    assert_eq!(
        list(&core).len(),
        1,
        "an undo of a part is no change of its own"
    );
    // What the person writes stays, and the other paragraph can still be undone.
    core.set("a", "mine\n\nx\n\none\n\ntwo\n\nTHREE\n");
    undo_id(&mut core, &second);
    assert_eq!(
        b.read("a.md").unwrap(),
        "mine\n\nx\n\none\n\ntwo\n\nthree\n"
    );
    // Nothing is left of it, so all of it is undone.
    assert!(theirs(&core, "a").undone.is_some());
    let whole = theirs(&core, "a").undone.unwrap();
    undo_id(&mut core, &whole);
    assert_eq!(off(&core, "a"), (vec![true, false], false));
    undo_id(&mut core, &by);
    assert_eq!(
        b.read("a.md").unwrap(),
        "mine\n\nx\n\nONE\n\ntwo\n\nTHREE\n"
    );
    // Now it is as the agent left it, and goes back whole.
    let id = theirs(&core, "a").id;
    undo_id(&mut core, &id);
    assert_eq!(
        b.read("a.md").unwrap(),
        "mine\n\nx\n\none\n\ntwo\n\nthree\n"
    );
}

/// In any order they are undone one by one, done again in any order, and the texts are the same both ways.
#[test]
fn paragraphs_in_any_order_and_back() {
    for ending in ["\n", "\r\n"] {
        let [was, now] = [WAS, NOW].map(|t| t.replace('\n', ending));
        for seed in 1..30 {
            let mut r = Rng((seed * 7919) | 1);
            let (b, mut core) = bench("any-order", &[("a.md", &was)]);
            b.write("a.md", &now);
            core.look_now().unwrap();
            let count = theirs(&core, "a").pieces.len();
            assert_eq!(count, 6, "{:#?}", theirs(&core, "a").pieces);
            let ids: Vec<String> = (0..count).map(|i| piece(&core, "a", i)).collect();
            let text = |b: &Bench| b.read("a.md").unwrap();
            let mut left = ids.clone();
            let mut undone: Vec<(String, String)> = vec![];
            for _ in 0..12 {
                if left.len() > 1 && r.below(3) > 0 {
                    let id = left.swap_remove(r.below(left.len()));
                    let before = text(&b);
                    let by = undo_id(&mut core, &id);
                    if r.below(3) == 0 {
                        // Undo and redo at once, as with the keys.
                        let again = undo_id(&mut core, &by);
                        assert_eq!(text(&b), before);
                        undo_id(&mut core, &again);
                    }
                    undone.push((id.clone(), about_by(&core, &id)));
                } else if !undone.is_empty() {
                    let (id, by) = undone.swap_remove(r.below(undone.len()));
                    undo_id(&mut core, &by);
                    left.push(id);
                }
                let gone: BTreeSet<&str> = undone.iter().map(|u| &*u.0).collect();
                let (flags, whole) = off(&core, "a");
                let is: Vec<bool> = ids.iter().map(|i| gone.contains(&**i)).collect();
                assert_eq!((flags, whole), (is, false));
            }
            let half = text(&b);
            let id = theirs(&core, "a").id;
            let by = undo_id(&mut core, &id);
            assert_eq!(text(&b), was, "the rest at once gives the same letters");
            undo_id(&mut core, &by);
            assert_eq!(text(&b), half);
            for (_, by) in undone {
                undo_id(&mut core, &by);
            }
            assert_eq!(format::paragraphs(&text(&b)), format::paragraphs(&now));
            core.check_all();
        }
    }
}
fn about_by(core: &Core, id: &str) -> String {
    let c = theirs(core, "a");
    let p = c.pieces.iter().find(|p| p.id.as_deref() == Some(id));
    p.unwrap().undone.clone().unwrap()
}

#[test]
fn a_paragraph_written_in_since_is_left_alone() {
    let (b, mut core) = bench("part-touched", &[("a.md", "one\n\ntwo\n\nthree\n")]);
    b.write("a.md", "ONE\n\ntwo\n\nTHREE\n");
    core.look_now().unwrap();
    let ids = [piece(&core, "a", 0), piece(&core, "a", 1)];
    core.set("a", "ONE, says I\n\ntwo\n\nTHREE\n");
    let r = undo_all(&mut core, &[&ids[0]]);
    assert_eq!((r.done.len(), r.refused.len()), (0, 1));
    let no = &r.refused[0];
    assert_eq!((&no.change, &*no.why), (&ids[0], "touched"));
    assert_eq!(no.before.as_deref(), Some("one\n\ntwo\n\nTHREE\n"));
    assert_eq!(b.read("a.md").unwrap(), "ONE, says I\n\ntwo\n\nTHREE\n");
    undo_id(&mut core, &ids[1]);
    assert_eq!(b.read("a.md").unwrap(), "ONE, says I\n\ntwo\n\nthree\n");
    // The whole is undone already: no part of it.
    core.set("a", "ONE\n\ntwo\n\nthree\n");
    let whole = theirs(&core, "a").id;
    undo_id(&mut core, &whole);
    let r = undo_all(&mut core, &[&ids[0]]);
    assert_eq!((r.done.len(), &*r.refused[0].why), (0, "touched"));
}

#[test]
fn what_is_no_part_of_a_change_is_an_error() {
    let (b, mut core) = bench("no-part", &[("a.md", "one\n\ntwo\n"), ("b.md", "b\n")]);
    b.write("a.md", "ONE\n\nTWO\n");
    core.look_now().unwrap();
    core.set("b", "mine\n\nand more\n");
    let id = theirs(&core, "a").id;
    let mine = about(&core, "b").id;
    let head = head(&core, "a");
    for bad in [
        format!("{id}:"),
        format!("{id}:0.0"),
        format!("{id}:x' OR 1"),
        format!("{id}@"),
        format!("{id}@{head}"),
        format!("{id}@999"),
        format!("{id}@-1"),
        format!("{mine}:0.0"),
        format!(":{id}"),
        "999:0.0".into(),
        "@".into(),
        String::new(),
    ] {
        let r = undo(&mut core, std::slice::from_ref(&bad));
        assert_eq!(r.unwrap_err().code, Code::Missing, "{bad}");
    }
    assert_eq!(b.read("a.md").unwrap(), "ONE\n\nTWO\n");
    assert_eq!(off(&core, "a"), (vec![false, false], false));
}

/// Nothing is offered that could not be done.
#[test]
fn paragraphs_that_cannot_go_alone_have_no_id() {
    let (b, mut core) = bench(
        "no-id",
        &[
            ("one.md", "one\n\ntwo\n"),
            ("front.md", "---\ntags: a\ndate: 1\n---\none\n"),
            ("code.md", "one\n\n```\na\n\nb\n```\n\ntwo\n"),
            (
                "from.md",
                "A paragraph that is long enough to be known.\n\nx\n",
            ),
            ("to.md", "to\n\nmore\n"),
        ],
    );
    b.write("one.md", "ONE\n\ntwo\n");
    b.write("front.md", "---\ntags: b\ndate: 2\n---\none\n");
    b.write("code.md", "ONE\n\n```\na\n\nb\n\nc\n\ntwo\n");
    b.write("from.md", "x\n");
    b.write(
        "to.md",
        "to\n\nA paragraph that is long enough to be known.\n\nMORE\n",
    );
    core.look_now().unwrap();
    let ids = |note: &str| -> Vec<bool> {
        let c = theirs(&core, note);
        c.pieces.iter().map(|p| p.id.is_some()).collect()
    };
    assert_eq!(ids("one"), [false]);
    assert_eq!(ids("front"), [false, false]);
    assert_eq!(ids("to"), [false, true]);
    let code = ids("code");
    assert!(code[0] && code.contains(&false), "{code:?}");
    let id = piece(&core, "to", 1);
    undo_id(&mut core, &id);
    let text = b.read("to.md").unwrap();
    assert_eq!(
        text,
        "to\n\nA paragraph that is long enough to be known.\n\nmore\n"
    );
}

/// The promise of "Undo only this", said in another way than in `format::alone`: every run of three words in a line, and
/// every shorter line without the signs before it, is there at least as often as the lower and at most as often as the higher
/// of what it was before and after.
fn broken_promise(was: &str, now: &str, is: &str) -> Option<String> {
    let count = |t: &str| {
        let mut all: BTreeMap<String, usize> = BTreeMap::new();
        let fence = |l: &str| l.starts_with(['`', '~']) && !l.contains(' ');
        for line in t.lines().filter(|l| !fence(l)) {
            let line = line.trim_start_matches([' ', '-', '>', '#']);
            let words: Vec<&str> = line.split_whitespace().collect();
            let words = match words.split_first() {
                Some((n, rest)) if n.ends_with('.') && n[..n.len() - 1].parse::<u32>().is_ok() => {
                    rest
                }
                _ => &words[..],
            };
            let runs = words.windows(3.min(words.len()).max(1));
            for run in runs {
                *all.entry(run.join(" ")).or_default() += 1;
            }
        }
        all
    };
    let [was, now, is] = [was, now, is].map(count);
    let mut all = was.keys().chain(now.keys());
    all.find_map(|run| {
        let [a, b, n] = [&was, &now, &is].map(|t| t.get(run).copied().unwrap_or(0));
        let kept = (a.min(b)..=a.max(b)).contains(&n);
        (!kept).then(|| {
            format!("{run:?} {n} times, before {a} and after {b}\n{was:?}\n{now:?}\n{is:?}")
        })
    })
}

fn sentence(r: &mut Rng) -> String {
    const WORDS: &str = "the roof leaks near chimney when it rains from west and a plumber comes on Monday with new pipes for our kitchen we pay him in May if bill is right Lena asks about stove green tent attic";
    let words: Vec<&str> = WORDS.split(' ').collect();
    let all: Vec<&str> = (0..r.below(9) + 2)
        .map(|_| *r.of(&words).unwrap())
        .collect();
    all.join(" ") + "."
}
fn a_paragraph(r: &mut Rng) -> String {
    let all: Vec<String> = (0..r.below(3) + 1).map(|_| sentence(r)).collect();
    match r.below(8) {
        0 => format!("- {}", all.join("\n- ")),
        1 => format!("1. {}\n2. {}", all[0], sentence(r)),
        2 => format!("```js\n{}\n\n{}\n```", all[0], sentence(r)),
        3 => format!("## {}", all[0]),
        _ => all.join(" "),
    }
}
fn reworded(text: &str, r: &mut Rng) -> String {
    let mut words: Vec<&str> = text.split(' ').collect();
    let i = r.below(words.len());
    words[i] = "instead";
    words.join(" ")
}
/// What an agent does to the paragraphs of a note. The first three are the ordinary things.
fn agent(what: usize, all: &mut Vec<String>, r: &mut Rng) {
    let i = r.below(all.len());
    let other = |all: &Vec<String>, r: &mut Rng| r.below(all.len() + 1);
    match what {
        0 => all[i] = reworded(&all[i], r),
        1 => all.insert(i, a_paragraph(r)),
        2 if all.len() > 1 => _ = all.remove(i),
        3..=5 => {
            let one = all.remove(i);
            let one = match what {
                3 => one,
                4 => reworded(&one, r),
                _ => format!("- {one}"),
            };
            all.insert(other(all, r), one);
        }
        6 if i > 0 => {
            let one = all.remove(i);
            all[i - 1] = format!("{} {one}", all[i - 1]);
        }
        7 | 8 => {
            if let Some((a, b)) = all[i].clone().split_once(". ") {
                all[i] = format!("{a}.");
                let to = r.below(all.len());
                match what {
                    7 => all.insert(i + 1, b.into()),
                    _ if to != i => all[to] = format!("{} {b}", all[to]),
                    _ => {}
                }
            }
        }
        9 => *all = vec![format!("- {}", all.join("\n- "))],
        10 => all[i] = all[i].replace('\n', "\n\n"),
        _ => {}
    }
}

/// Whatever was done to a text, and whatever is undone and done again in turn, by the buttons that are there each time.
#[test]
fn a_paragraph_undone_alone_keeps_every_word() {
    let (mut done, mut some) = (0, 0);
    for seed in 1..4000 {
        let mut r = Rng((seed * 7919) | 1);
        let mut all: Vec<String> = (0..r.below(8) + 1).map(|_| a_paragraph(&mut r)).collect();
        let was = all.join("\n\n") + "\n";
        for _ in 0..r.below(5) + 1 {
            agent(r.below(11), &mut all, &mut r);
        }
        let now = all.join("\n\n") + "\n";
        let none = HashSet::new();
        let pieces = format::pieces(&was, &now, &none);
        let mut undone = vec![false; pieces.len()];
        for _ in 0..8 {
            let alone = format::alone(&was, &now, &none, &pieces, &undone);
            let can: Vec<usize> = (0..pieces.len()).filter(|i| alone(*i)).collect();
            drop(alone);
            let Some(i) = r.of(&can) else { break };
            undone[*i] = !undone[*i];
            let which: Vec<usize> = (0..pieces.len()).filter(|i| undone[*i]).collect();
            let is = format::without(&was, &now, &none, &which)
                .unwrap_or_else(|| panic!("{seed}: {which:?} of {was:?} {now:?}"));
            if let Some(broken) = broken_promise(&was, &now, &is) {
                panic!("{seed}: {which:?} of {pieces:#?}: {broken}");
            }
            (done, some) = (done + 1, some + usize::from(which.len() > 1));
        }
    }
    assert!(done > 5000 && some > 1000, "{done} {some}");
}

/// By the way that a person goes, with the files. What moves words has no button, and ordinary changes have nearly all.
#[test]
fn what_an_agent_does_to_words_is_never_half_undone() {
    for what in 0..=10 {
        let (mut pieces, mut buttons) = (0, 0);
        for seed in 1..15 {
            let mut r = Rng(((seed * 31 + what as u64) * 7919) | 1);
            let mut n = 0;
            let mut sentences = |count: usize| {
                let one = |_| {
                    n += 1;
                    format!("s{n}a s{n}b s{n}c s{n}d.")
                };
                (0..count).map(one).collect::<Vec<_>>().join(" ")
            };
            let mut all: Vec<String> = (0..6).map(|i| sentences(i % 3 + 1)).collect();
            let was = all.join("\n\n");
            for _ in 0..if what < 3 { 3 } else { 1 } {
                agent(what, &mut all, &mut r);
            }
            let now = all.join("\n\n");
            if was == now {
                continue;
            }
            let (b, mut core) = bench("words", &[("a.md", &was)]);
            b.write("a.md", &now);
            core.look_now().unwrap();
            let list = theirs(&core, "a").pieces;
            // A single one is undone with the whole.
            pieces += if list.len() > 1 { list.len() } else { 0 };
            for id in list.iter().filter_map(|p| p.id.as_ref()) {
                buttons += 1;
                let by = undo_id(&mut core, id);
                let is = b.read("a.md").unwrap();
                assert_eq!(broken_promise(&was, &now, &is), None, "{what} {seed}");
                undo_id(&mut core, &by);
                assert_eq!(b.read("a.md").unwrap(), now);
            }
        }
        match what {
            0..=2 => assert!(
                buttons * 10 >= pieces * 8 && pieces > 10,
                "{what}: {buttons} of {pieces}"
            ),
            // A few words of which one was changed: the old ones may come back beside the new.
            4 => assert!(buttons * 4 <= pieces, "{buttons} of {pieces}"),
            10 => {}
            _ => assert_eq!(buttons, 0, "{what}: of {pieces}"),
        }
    }
}

/// A few ordinary changes to the texts of the sample folder have their buttons, also when the note is long, and quickly.
#[test]
fn ordinary_changes_have_buttons() {
    let sample = crate::folder::sample::now();
    let texts = sample.iter().filter(|f| !names::own(f.0));
    let mut real: Vec<&str> = texts
        .flat_map(|f| format::paragraphs(f.1))
        .map(|p| p.1)
        .filter(|p| !p.contains("```"))
        .collect();
    real.sort_unstable();
    real.dedup();
    for (blocks, changes, rounds) in [(12, 4, 300), (1500, 20, 3)] {
        let (mut pieces, mut buttons) = (0, 0);
        let mut slowest = std::time::Duration::ZERO;
        for seed in 1..=rounds {
            let mut r = Rng((seed * 7919) | 1);
            let mut n = r.below(real.len());
            let mut next = || {
                n += 1;
                let again = n / real.len();
                format!(
                    "{}{}",
                    real[n % real.len()],
                    if again > 0 {
                        format!(" {again}")
                    } else {
                        String::new()
                    }
                )
            };
            let mut all: Vec<String> = (0..blocks).map(|_| next()).collect();
            // With a block it takes the longest.
            let end = if blocks > 100 {
                "\n\n```\na\n\nb\n```\n"
            } else {
                "\n"
            };
            let was = all.join("\n\n") + end;
            for _ in 0..changes {
                match r.below(3) {
                    0 => all.insert(r.below(blocks - changes), next()),
                    what => agent(what * 2 - 2, &mut all, &mut r),
                }
            }
            let now = all.join("\n\n") + end;
            let none = HashSet::new();
            let list = format::pieces(&was, &now, &none);
            let start = std::time::Instant::now();
            let undone = vec![false; list.len()];
            let alone = format::alone(&was, &now, &none, &list, &undone);
            pieces += list.len();
            buttons += (0..list.len()).filter(|i| alone(*i)).count();
            slowest = slowest.max(start.elapsed());
        }
        println!("{blocks} blocks: {buttons} buttons on {pieces} pieces, at most {slowest:?}");
        // One that is reworded beside one that is taken away may be taken for that one: then it has none.
        assert!(buttons * 10 >= pieces * 8, "{buttons} of {pieces}");
        assert!(slowest.as_secs() < 10, "{slowest:?}");
    }
}

/// The ways in which words can move, each seen by one of the counts in `format`, and by no other.
#[test]
fn each_way_of_moving_words_is_seen() {
    // Before, after, which are undone, and which have a button then.
    type Way = (
        &'static str,
        &'static str,
        &'static str,
        &'static [usize],
        &'static [bool],
    );
    let ways: [Way; 10] = [
        (
            "three words in a line, that stand across two lines elsewhere",
            "the roof leaks\n\nk\n\nm\n\nwe saw the roof\nleaks it is said",
            "k\n\n- the roof leaks\n\nm",
            &[2],
            &[false, false, true],
        ),
        (
            "three words across lines, when a paragraph is wrapped anew",
            "one two three\nfour five six\n\nk",
            "k\n\nnew one two\nthree four\nfive six too",
            &[],
            &[false, false],
        ),
        (
            "a short line, whose words are in a longer one too",
            "Call Lena\n\nk\n\nm\n\ncall Lena about the stove",
            "k\n\n- Call Lena\n\nm",
            &[2],
            &[false, false, true],
        ),
        (
            "a short line that became a part of a longer one",
            "Call Lena\n\nk",
            "k\n\nToday: call Lena",
            &[],
            &[false, false],
        ),
        (
            "a property that became a paragraph",
            "---\ngist: the roof leaks\n---\nk\n\nx",
            "---\ndate: 1\n---\nk\n\nthe roof leaks\n\ny",
            &[],
            &[false, true],
        ),
        (
            "words after the signs of a block",
            "``` the roof leaks\n\nk",
            "k\n\nthe roof leaks",
            &[],
            &[false, false],
        ),
        (
            "two blocks in the same language",
            "```js\na b c\n```\n\nk",
            "k\n\n```js\nd e f\n```",
            &[],
            &[true, true],
        ),
        (
            "a short line with a word less: the old one may come back, but the new one may not go",
            "Pay the electricity bill\n\nk",
            "k\n\nPay electricity bill",
            &[],
            &[true, false],
        ),
        (
            "a short line with another word, and one that is undone: both are there, and one can go",
            "Call Lena today\n\nk",
            "k\n\nCall Lena tomorrow",
            &[0],
            &[true, true],
        ),
        (
            "two short lines that have little in common",
            "Buy milk\n\nk",
            "k\n\nBuy bread",
            &[],
            &[true, true],
        ),
    ];
    for (what, was, now, off, buttons) in ways {
        let none = HashSet::new();
        let pieces = format::pieces(was, now, &none);
        let undone: Vec<bool> = (0..pieces.len()).map(|i| off.contains(&i)).collect();
        let alone = format::alone(was, now, &none, &pieces, &undone);
        let can: Vec<bool> = (0..pieces.len()).map(alone).collect();
        assert_eq!(can, buttons, "{what}: {pieces:?}");
    }
}

/// Two that could each be undone alone, but not both.
#[test]
fn buttons_are_worked_out_again_after_each() {
    let was = "the roof leaks a\n\nhere\n\nthe roof leaks b\n\nthere\n\nc\n";
    let now = "x\n\nhere\n\ny\n\nthere\n\nthe roof leaks c\n";
    let (b, mut core) = bench("again", &[("a.md", was)]);
    b.write("a.md", now);
    core.look_now().unwrap();
    let can = |core: &Core| -> Vec<bool> {
        let all = theirs(core, "a").pieces.into_iter();
        all.map(|p| p.id.is_some()).collect()
    };
    assert_eq!(can(&core), [true, true, false]);
    let ids = [
        piece(&core, "a", 0),
        piece(&core, "a", 1),
        theirs(&core, "a").id,
    ];
    let first = undo_id(&mut core, &ids[0]);
    // The words are there twice now: not a third time, but the last can go.
    assert_eq!(can(&core), [true, false, true]);
    // Nor by its id, as from a page that has not been told yet.
    let stale = undo_all(&mut core, &[&ids[1]]);
    assert_eq!((stale.done.len(), &*stale.refused[0].why), (0, "words"));
    let third = piece(&core, "a", 2);
    let by = undo_id(&mut core, &third);
    assert_eq!(can(&core), [false, true, true]);
    assert_eq!(off(&core, "a").0, [true, false, true]);
    // Nor is one done again by an id from before.
    let stale = undo_all(&mut core, &[&first]);
    assert_eq!((stale.done.len(), &*stale.refused[0].why), (0, "words"));
    let by = undo_id(&mut core, &by);
    undo_id(&mut core, &by);
    let whole = undo_id(&mut core, &ids[2]);
    assert_eq!(b.read("a.md").unwrap(), was);
    undo_id(&mut core, &whole);
}

/// Undone, done again, undone, and then back the way one came: the older redo is undone after the newer undo was.
#[test]
fn the_list_says_what_the_note_says_all_the_way_back() {
    for part in [true, false] {
        let (b, mut core) = bench("way-back", &[("a.md", "one\n\ntwo\n")]);
        b.write("a.md", "ONE\n\nTWO\n");
        core.look_now().unwrap();
        let id = match part {
            true => piece(&core, "a", 0),
            false => theirs(&core, "a").id,
        };
        let is_off = |core: &Core| match part {
            true => off(core, "a").0[0],
            false => off(core, "a").1,
        };
        let first = undo_id(&mut core, &id);
        let second = undo_id(&mut core, &first);
        let third = undo_id(&mut core, &id);
        for (by, gone) in [(&third, false), (&second, true), (&first, false)] {
            undo_id(&mut core, by);
            assert_eq!(is_off(&core), gone);
            assert_eq!(b.read("a.md").unwrap().starts_with("one"), gone);
        }
        let whole = theirs(&core, "a").id;
        undo_id(&mut core, &whole);
        assert_eq!(b.read("a.md").unwrap(), "one\n\ntwo\n");
    }
}

/// How a note is as its row in the list says it: before, or after, or some of each.
fn as_listed(c: &Change, was: &str, steps: &[String]) -> String {
    if c.undone.is_some() {
        return was.into();
    }
    // The steps that are left tell which was the last.
    let now = &steps[c.steps.len()];
    let undone: Vec<usize> = (0..c.pieces.len())
        .filter(|i| c.pieces[*i].undone.is_some())
        .collect();
    format::without(was, now, &HashSet::new(), &undone).unwrap()
}

/// A paragraph that was moved, and then also put back: with the last one undone, the first time had it nowhere.
#[test]
fn a_step_keeps_the_promise_too() {
    let was = "# T\n\nmy long words here\n\nother\n\nend\n";
    let first = "# T\n\nother\n\nend\n\nmy long words here\n";
    let last = "# T\n\nmy long words here\n\nother\n\nend\n\nmy long words here\n\nnew\n";
    let (b, mut core) = bench("step-words", &[("a.md", was)]);
    for text in [first, last] {
        b.write("a.md", text);
        core.look_now().unwrap();
        later(&mut core, MINUTE);
    }
    let step = |core: &Core| theirs(core, "a").steps[0].id.clone().unwrap();
    let copy = piece(&core, "a", 0);
    let by = undo_id(&mut core, &copy);
    let now = last.replace("end\n\nmy long words here", "end");
    assert_eq!(b.read("a.md").unwrap(), now);
    let id = step(&core);
    let no = undo_all(&mut core, &[&id]);
    assert_eq!((no.done.len(), &*no.refused[0].why), (0, "words"));
    assert_eq!(b.read("a.md").unwrap(), now);
    undo_id(&mut core, &by);
    undo_id(&mut core, &id);
    assert_eq!(b.read("a.md").unwrap(), first);
}

/// When the paragraphs that came after a step are undone, there is nothing left to go back from.
#[test]
fn a_step_where_one_is_already_is_said_to_be() {
    let (b, mut core) = bench("step-there", &[("a.md", "one\n\ntwo\n")]);
    for text in ["ONE\n\ntwo\n", "ONE\n\ntwo\n\nthree\n"] {
        b.write("a.md", text);
        core.look_now().unwrap();
        later(&mut core, MINUTE);
    }
    let last = piece(&core, "a", 1);
    undo_id(&mut core, &last);
    let id = theirs(&core, "a").steps[0].id.clone().unwrap();
    let no = undo_all(&mut core, &[&id]);
    assert_eq!((no.done.len(), &*no.refused[0].why), (0, "gone"));
}

/// Any buttons in any order, with Ctrl+Z and Ctrl+Y between them. After each the note is as its row says, Ctrl+Z and
/// Ctrl+Y give just what was there, and nothing that is offered is refused, but for a step that would break the promise.
#[test]
fn whatever_is_pressed_the_list_and_the_note_agree() {
    let mut count: BTreeMap<&str, usize> = BTreeMap::new();
    for seed in 1..120 {
        let mut r = Rng((seed * 7919) | 1);
        let mut all: Vec<String> = (0..r.below(6) + 3).map(|_| a_paragraph(&mut r)).collect();
        let was = all.join("\n\n") + "\n";
        let (b, mut core) = bench("presses", &[("a.md", &was)]);
        let mut steps = vec![];
        for _ in 0..r.below(2) + 1 {
            for _ in 0..r.below(3) + 1 {
                agent(r.below(5), &mut all, &mut r);
            }
            let now = all.join("\n\n") + "\n";
            if now != was && steps.last() != Some(&now) {
                b.write("a.md", &now);
                core.look_now().unwrap();
                later(&mut core, MINUTE);
                steps.push(now);
            }
        }
        if steps.is_empty() {
            continue;
        }
        // As the page has them: what to undo, and the text before it.
        let mut back: Vec<(String, String)> = vec![];
        let mut forth: Vec<(String, String)> = vec![];
        for n in 0..24 {
            let text = b.read("a.md").unwrap();
            let c = theirs(&core, "a");
            let (what, id, to) = match r.below(6) {
                0 | 1 if n > 4 && !back.is_empty() => {
                    let (id, to) = back.pop().unwrap();
                    ("back", id, Some(to))
                }
                2 if !forth.is_empty() => {
                    let (id, to) = forth.pop().unwrap();
                    ("forth", id, Some(to))
                }
                3 => ("whole", c.undone.unwrap_or(c.id), None),
                4 if c.undone.is_none() && c.back.is_some() => ("step", c.back.unwrap().by, None),
                4 if c.undone.is_none() && !c.steps.is_empty() => {
                    ("step", c.steps[0].id.clone().unwrap(), None)
                }
                _ if c.undone.is_none() => {
                    let can = c.pieces.into_iter().filter(|p| p.id.is_some());
                    let can: Vec<String> = can.map(|p| p.undone.or(p.id).unwrap()).collect();
                    let Some(id) = r.of(&can) else { continue };
                    ("part", id.clone(), None)
                }
                _ => continue,
            };
            let done = undo_all(&mut core, &[&id]);
            let now = b.read("a.md").unwrap();
            let c = theirs(&core, "a");
            assert_eq!(now, as_listed(&c, &was, &steps), "{seed}: {what} {id}");
            *count.entry(what).or_default() += 1;
            if what == "step" && done.done.is_empty() {
                let why = &*done.refused[0].why;
                assert!(["words", "gone"].contains(&why) && now == text, "{why}");
                continue;
            }
            assert!(done.refused.is_empty(), "{seed}: {what} {done:?}");
            let by = (done.done[0].by.clone(), text);
            match what {
                "back" => forth.push(by),
                "forth" => back.push(by),
                _ => {
                    back.push(by);
                    forth.clear();
                }
            }
            if let Some(to) = to {
                assert_eq!(now, to, "{seed}: {what}");
            }
        }
        core.check_all();
    }
    println!("{count:?}");
    assert!(
        count.len() == 5 && count.values().all(|n| *n > 50),
        "{count:?}"
    );
}

#[test]
fn a_new_note_that_is_gone_already_is_said_to_be() {
    let (b, mut core) = bench("gone-already", &[("a.md", "a\n")]);
    b.write("mine.md", "words\n");
    core.look_now().unwrap();
    later(&mut core, MINUTE);
    b.take_out("mine.md");
    core.look_now().unwrap();
    let all = list(&core);
    assert_eq!(all[1].kind, Did::New);
    let r = undo_all(&mut core, &[&all[1].id]);
    assert_eq!((r.done.len(), &*r.refused[0].why), (0, "gone"));
}

#[test]
fn what_was_moved_or_is_half_a_block_is_not_undone_alone() {
    let long = "Mine, a long line that is known again.";
    let (b, mut core) = bench(
        "not-alone",
        &[
            ("m.md", "mine\n\none\n\ntwo\n\nthree\n"),
            ("line.md", &format!("- a\n- {long}\n\none\n\n- b\n")),
            ("code.md", "one\n\n```\na\n\nb\n```\n\ntwo\n"),
            ("wave.md", "one\n\n~~~\na\n\nb\n~~~\n\ntwo\n"),
        ],
    );
    b.write("m.md", "one\n\ntwo\n\nTHREE\n\nmine\n");
    b.write("line.md", format!("- a\n\none\n\n- b\n- {long}\n"));
    b.write("code.md", "ONE\n\ntwo\n");
    b.write("wave.md", "ONE\n\ntwo\n");
    core.look_now().unwrap();
    let can = |core: &Core, note: &str| -> Vec<(Option<String>, bool)> {
        let all = theirs(core, note).pieces.into_iter();
        all.map(|p| (p.after, p.id.is_some())).collect()
    };
    let after = |s: &str| Some(s.to_string());
    assert_eq!(
        can(&core, "m"),
        [
            (None, false),
            (after("THREE"), true),
            (after("mine"), false)
        ]
    );
    assert!(
        can(&core, "line").iter().all(|p| !p.1),
        "{:?}",
        can(&core, "line")
    );
    for note in ["code", "wave"] {
        assert_eq!(
            can(&core, note),
            [(after("ONE"), true), (None, false), (None, false)]
        );
        let id = piece(&core, note, 0);
        undo_id(&mut core, &id);
        assert_eq!(b.read(&format!("{note}.md")).unwrap(), "one\n\ntwo\n");
    }
    let whole = theirs(&core, "m").id;
    undo_id(&mut core, &whole);
    assert_eq!(b.read("m.md").unwrap(), "mine\n\none\n\ntwo\n\nthree\n");
}

/// Words that went from one note to another, as they were or in another way, are always in one of them. When a whole
/// change is undone they may be in neither, and then the list says which one has them.
#[test]
fn words_that_went_to_another_note_are_not_lost() {
    let roof = "The roof leaks near the chimney.";
    for (there, from) in [
        (roof, true),
        ("- The roof leaks near the chimney", false),
        ("Lena says: the roof leaks near our chimney.", false),
    ] {
        let a = format!("# A\n\n{roof}\n\nstay\n\nold\n");
        let b_ = "# B\n\nx\n\ny\n";
        let (b, mut core) = bench("went", &[("a.md", &a), ("b.md", b_)]);
        b.write("a.md", "# A\n\nstay\n\nnew\n");
        b.write("b.md", format!("# B\n\nx\n\n{there}\n\nz\n"));
        core.look_now().unwrap();
        let place = |core: &Core, note: &str, words: &str| {
            let all = theirs(core, note).pieces;
            let has = |s: &Option<String>| s.as_ref().is_some_and(|s| s.contains(words));
            all.iter().position(|p| has(&p.before) || has(&p.after))
        };
        let can = |core: &Core, note: &str| {
            let i = place(core, note, "chimney").unwrap();
            theirs(core, note).pieces[i].id.is_some()
        };
        assert_eq!((can(&core, "a"), can(&core, "b")), (true, false), "{there}");
        let stale = |core: &Core| {
            let p = &theirs(core, "a").pieces[place(core, "a", "chimney").unwrap()];
            p.undone.clone().unwrap()
        };
        // With the words back where they were, they can go from the other, but then not from the first again.
        let i = place(&core, "a", "chimney").unwrap();
        let id = piece(&core, "a", i);
        undo_id(&mut core, &id);
        assert_eq!(can(&core, "b"), !from, "{there}");
        if !from {
            let id = piece(&core, "b", place(&core, "b", "chimney").unwrap());
            let by = undo_id(&mut core, &id);
            assert!(!can(&core, "a"));
            let id = stale(&core);
            let no = undo_all(&mut core, &[&id]);
            assert_eq!((no.done.len(), &*no.refused[0].why), (0, "words"));
            undo_id(&mut core, &by);
        }
        let by = stale(&core);
        undo_id(&mut core, &by);
        // The whole.
        assert!(theirs(&core, "b").strays.is_empty());
        let whole = theirs(&core, "b").id;
        undo_id(&mut core, &whole);
        assert_eq!(b.read("b.md").unwrap(), b_);
        let other = theirs(&core, "a");
        assert_eq!(theirs(&core, "b").strays, [&*other.id], "{there}");
        assert!(other.strays.is_empty());
        let by = undo_id(&mut core, &other.id);
        assert_eq!(b.read("a.md").unwrap(), a);
        assert!(theirs(&core, "b").strays.is_empty());
        undo_id(&mut core, &by);
        // Or when the person has them somewhere there already.
        core.set("a", "# A\n\nstay\n\nnew\n\nthe roof leaks near our chimney, the roof leaks near the chimney\n");
        assert!(theirs(&core, "b").strays.is_empty());
    }
}

/// Any paragraphs in any order, in notes between which words were moved: four in a row that were somewhere before and after
/// are always somewhere, and nothing that is offered is refused.
#[test]
fn no_paragraph_alone_takes_words_out_of_every_note() {
    let runs = |texts: &[String]| -> BTreeSet<String> {
        let lines = texts.iter().flat_map(|t| t.lines());
        let mut all = BTreeSet::new();
        for line in lines {
            let words: Vec<&str> = line.trim_start_matches("- ").split_whitespace().collect();
            all.extend(words.windows(4).map(|w| w.join(" ")));
        }
        all
    };
    let (mut pressed, mut moved) = (0, 0);
    for seed in 1..60 {
        let mut r = Rng((seed * 7919) | 1);
        let mut notes: Vec<Vec<String>> = (0..3)
            .map(|_| (0..r.below(3) + 3).map(|_| sentence(&mut r)).collect())
            .collect();
        let read = |b: &Bench| ["a.md", "b.md", "c.md"].map(|n| b.read(n).unwrap());
        let texts = |notes: &[Vec<String>]| -> Vec<String> {
            notes.iter().map(|n| n.join("\n\n") + "\n").collect()
        };
        let was = texts(&notes);
        let files = [("a.md", &*was[0]), ("b.md", &*was[1]), ("c.md", &*was[2])];
        let (b, mut core) = bench("between", &files);
        for _ in 0..r.below(4) + 1 {
            let (from, to) = (r.below(3), r.below(3));
            if notes[from].len() < 2 {
                continue;
            }
            let i = r.below(notes[from].len());
            let one = notes[from].remove(i);
            let one = match r.below(4) {
                0 => format!("- {one}"),
                1 => reworded(&one, &mut r),
                2 => format!("{one} {}", sentence(&mut r)),
                _ => one,
            };
            let at = r.below(notes[to].len() + 1);
            notes[to].insert(at, one);
            let i = r.below(notes[to].len());
            notes[to][i] = reworded(&notes[to][i], &mut r);
        }
        let now = texts(&notes);
        for (file, text) in files.iter().zip(&now) {
            b.write(file.0, text);
        }
        core.look_now().unwrap();
        let both: Vec<String> = runs(&was).intersection(&runs(&now)).cloned().collect();
        moved += usize::from(!both.is_empty());
        for _ in 0..10 {
            let all = list(&core).into_iter().filter(|c| c.undone.is_none());
            let can: Vec<String> = all
                .flat_map(|c| c.pieces)
                .filter(|p| p.id.is_some())
                .map(|p| p.undone.or(p.id).unwrap())
                .collect();
            let Some(id) = r.of(&can) else { break };
            undo_id(&mut core, id);
            pressed += 1;
            let is = runs(&read(&b));
            let gone: Vec<&String> = both.iter().filter(|run| !is.contains(*run)).collect();
            assert!(
                gone.is_empty(),
                "{seed}: {gone:?} of {was:#?} {now:#?} {:#?}",
                read(&b)
            );
        }
    }
    assert!(pressed > 100 && moved > 30, "{pressed} {moved}");
}

/// A part of a note that became a note of its own, and what was gone back from in the middle.
#[test]
fn words_that_went_to_a_new_note_or_after_a_step_are_not_lost() {
    let long = "A line that only this note has.";
    let (b, mut core) = bench(
        "went-new",
        &[("a.md", &format!("a\n\n{long}\n")), ("c.md", "c\n")],
    );
    b.write("c.md", "c\n\nmore\n");
    core.look_now().unwrap();
    later(&mut core, MINUTE);
    b.write("a.md", "a\n");
    b.write("b.md", format!("# B\n\n{long}\n"));
    core.look_now().unwrap();
    let ids = ["a", "b"].map(|n| theirs(&core, n).id);
    let by = undo_id(&mut core, &ids[1]);
    assert!(b.read("b.md").is_none());
    let list_ = list(&core);
    let new = list_.iter().find(|c| c.id == ids[1]).unwrap();
    assert_eq!(new.strays, [ids[0].clone()]);
    undo_id(&mut core, &by);
    // Into a note that was changed before as well.
    later(&mut core, MINUTE);
    b.write("b.md", "# B\n");
    b.write("c.md", format!("c\n\nmore\n\n{long}\n"));
    core.look_now().unwrap();
    let step = theirs(&core, "c").steps[0].id.clone().unwrap();
    let by = undo_id(&mut core, &step);
    assert_eq!(b.read("c.md").unwrap(), "c\n\nmore\n");
    assert!(!theirs(&core, "c").strays.is_empty());
    undo_id(&mut core, &by);
    assert!(theirs(&core, "c").strays.is_empty());
}

/// Front matter that was changed as well does not go with the last paragraph. It is shown when it is all that is left.
#[test]
fn front_matter_stays_when_every_paragraph_is_undone() {
    let was = "---\ngist: a\n---\none\n\ntwo\n";
    let (b, mut core) = bench("front-stays", &[("a.md", was)]);
    b.write("a.md", "---\ngist: b\n---\nONE\n\nTWO\n");
    core.look_now().unwrap();
    let ids = [piece(&core, "a", 0), piece(&core, "a", 1)];
    undo_id(&mut core, &ids[0]);
    assert_eq!(theirs(&core, "a").pieces.len(), 2);
    let by = undo_id(&mut core, &ids[1]);
    let left = "---\ngist: b\n---\none\n\ntwo\n";
    assert_eq!(b.read("a.md").unwrap(), left);
    assert_eq!(off(&core, "a"), (vec![true, true, false], false));
    let front = theirs(&core, "a").pieces.pop().unwrap();
    assert_eq!(
        (front.before.as_deref(), front.after.as_deref(), front.id),
        (Some("gist: a"), Some("gist: b"), None)
    );
    drop(core);
    let mut core = b.ready();
    undo_id(&mut core, &by);
    assert_eq!(off(&core, "a"), (vec![true, false], false));
    let whole = theirs(&core, "a").id;
    let by = undo_id(&mut core, &whole);
    assert_eq!(b.read("a.md").unwrap(), was);
    undo_id(&mut core, &by);
    assert_eq!(b.read("a.md").unwrap(), left.replace("two", "TWO"));
    core.check_all();
}

/// A note that came in a run and went in the same run: it is told, and can be had back, also after a restart.
#[test]
fn a_note_that_came_and_went_is_told() {
    let (b, mut core) = bench("came-went", &[("a.md", "a\n")]);
    b.write("mine.md", "my own words\n");
    b.write("short.md", "a moment\n");
    core.look_now().unwrap();
    later(&mut core, 5000);
    b.take_out("short.md");
    core.look_now().unwrap();
    later(&mut core, 5000);
    b.take_out("mine.md");
    core.look_now().unwrap();
    let told = |core: &Core| -> Vec<(String, Did)> {
        list(core).into_iter().map(|c| (c.note, c.kind)).collect()
    };
    let both = [("mine".into(), Did::Removed), ("mine".into(), Did::New)];
    assert_eq!(told(&core), both);
    let ids: Vec<String> = list(&core).iter().map(|c| c.id.clone()).collect();
    drop(core);
    let mut core = b.ready();
    assert_eq!(told(&core), both);
    let by = undo_id(&mut core, &ids[0]);
    assert_eq!(b.read("mine.md").unwrap(), "my own words\n");
    undo_id(&mut core, &by);
    assert!(b.read("mine.md").is_none());
    // The whole run: as before it.
    let r = undo_all(&mut core, &[&ids[1], &ids[0]]);
    assert_eq!((r.done.len(), r.refused.len()), (2, 0), "{r:?}");
    assert!(b.read("mine.md").is_none());
    core.check_all();
}

/// A draft that is written, looked at, and then placed under another name with some more in it is one new note.
#[test]
fn a_draft_that_was_placed_is_one_new_note() {
    let words =
        "A line that is long enough to be known.\nAnd another one that is as long as that.\n";
    let (b, mut core) = bench("draft", &[("a.md", "a\n")]);
    b.write("draft.md", words);
    core.look_now().unwrap();
    later(&mut core, MINUTE);
    b.take_out("draft.md");
    b.write("z/placed.md", format!("{words}and more\n"));
    core.look_now().unwrap();
    let all = list(&core);
    assert_eq!(all.len(), 1, "{all:#?}");
    assert_eq!((&*all[0].note, all[0].kind), ("z/placed", Did::New));
    undo_id(&mut core, &all[0].id);
    assert!(b.read("z/placed.md").is_none() && b.read("draft.md").is_none());
    core.check_all();
}

/// When it was gone in between, one cannot go back to that, and it is said.
#[test]
fn a_step_when_it_was_gone_has_no_id() {
    let (b, mut core) = bench("step-gone", &[("a.md", "one\n")]);
    b.write("a.md", "two\n");
    core.look_now().unwrap();
    later(&mut core, 2 * MINUTE);
    b.take_out("a.md");
    core.look_now().unwrap();
    later(&mut core, 2 * MINUTE);
    b.write("a.md", "three\n");
    core.look_now().unwrap();
    let c = theirs(&core, "a");
    let steps: Vec<_> = c
        .steps
        .iter()
        .map(|s| (s.at - T0, s.id.is_some()))
        .collect();
    assert_eq!(steps, [(0, true), (2 * MINUTE, false)]);
}

/// Two jobs that are one change: back to between them, on from there, and all of it.
#[test]
fn back_to_the_version_in_between() {
    let (b, mut core) = bench("between", &[("a.md", "one\n\ntwo\n\nthree\n")]);
    b.write("a.md", "ONE\n\ntwo\n\nTHREE\n");
    core.look_now().unwrap();
    assert_eq!(theirs(&core, "a").steps, []);
    later(&mut core, 3 * MINUTE);
    b.write("a.md", "ONE\n\nTWO\n\nTHREE\n");
    core.look_now().unwrap();
    later(&mut core, 1000);
    b.write("a.md", "ONE\n\nTWO!\n\nTHREE\n");
    core.look_now().unwrap();
    later(&mut core, 3 * MINUTE);
    b.write("a.md", "ONE!\n\nTWO!\n\nTHREE\n");
    core.look_now().unwrap();
    assert_eq!(list(&core).len(), 1);
    let c = theirs(&core, "a");
    let at: Vec<i64> = c.steps.iter().map(|s| s.at - T0).collect();
    assert_eq!(
        at,
        [0, 3 * MINUTE + 1000],
        "two saves in a second are one step"
    );
    // The person has written somewhere else since.
    core.set("a", "ONE!\n\nTWO!\n\nTHREE\n\nmine\n");
    let last = undo_id(&mut core, c.steps[1].id.as_ref().unwrap());
    assert_eq!(b.read("a.md").unwrap(), "ONE\n\nTWO!\n\nTHREE\n\nmine\n");
    let back = undo_id(&mut core, c.steps[0].id.as_ref().unwrap());
    assert_eq!(b.read("a.md").unwrap(), "ONE\n\ntwo\n\nTHREE\n\nmine\n");
    let now = theirs(&core, "a");
    assert_eq!(now.back.as_ref().map(|b| (b.at, &b.by)), Some((T0, &back)));
    assert_eq!(
        (now.steps.len(), now.pieces.len(), now.undone.is_some()),
        (0, 2, false)
    );
    // What is left of it is undone and done again as any change.
    let one = piece(&core, "a", 0);
    let by = undo_id(&mut core, &one);
    assert_eq!(b.read("a.md").unwrap(), "one\n\ntwo\n\nTHREE\n\nmine\n");
    undo_id(&mut core, &by);
    let whole = undo_id(&mut core, &c.id);
    assert_eq!(b.read("a.md").unwrap(), "one\n\ntwo\n\nthree\n\nmine\n");
    undo_id(&mut core, &whole);
    undo_id(&mut core, &back);
    assert_eq!(b.read("a.md").unwrap(), "ONE\n\nTWO!\n\nTHREE\n\nmine\n");
    undo_id(&mut core, &last);
    assert_eq!(b.read("a.md").unwrap(), "ONE!\n\nTWO!\n\nTHREE\n\nmine\n");
    assert_eq!(theirs(&core, "a"), c);
}

#[test]
fn steps_of_notes_that_are_new_or_renamed() {
    let (b, mut core) = bench(
        "step-kinds",
        &[("r.md", "r\n\nsome words of it\n"), ("gone.md", "g\n")],
    );
    b.write("n.md", "first\n");
    b.write("r.md", "R\n\nsome words of it\n");
    b.write("gone.md", "G\n");
    core.look_now().unwrap();
    later(&mut core, 2 * MINUTE);
    b.write("n.md", "second\n");
    b.take_out("r.md");
    b.write("z/r.md", "R\n\nsome words of it\n");
    b.take_out("gone.md");
    core.look_now().unwrap();
    // One that is removed comes back as it was just before, or whole.
    let gone = theirs(&core, "gone");
    assert_eq!((gone.kind, gone.steps.len()), (Did::Removed, 1));
    undo_id(&mut core, gone.steps[0].id.as_ref().unwrap());
    assert_eq!(b.read("gone.md").unwrap(), "G\n");
    let now = theirs(&core, "gone");
    assert_eq!((now.kind, now.pieces.len()), (Did::Edited, 1));
    let whole = undo_id(&mut core, &gone.id);
    assert_eq!(b.read("gone.md").unwrap(), "g\n");
    undo_id(&mut core, &whole);
    undo_id(&mut core, &now.back.unwrap().by);
    assert!(b.read("gone.md").is_none());
    let new = theirs(&core, "n");
    assert_eq!((new.kind, new.steps.len()), (Did::New, 1));
    undo_id(&mut core, new.steps[0].id.as_ref().unwrap());
    assert_eq!(b.read("n.md").unwrap(), "first\n");
    let moved = theirs(&core, "z/r");
    assert_eq!((moved.kind, moved.steps.len()), (Did::Moved, 1));
    let by = undo_id(&mut core, moved.steps[0].id.as_ref().unwrap());
    assert_eq!(b.read("r.md").unwrap(), "R\n\nsome words of it\n");
    assert!(b.read("z/r.md").is_none());
    undo_id(&mut core, &by);
    assert!(b.read("r.md").is_none());
    undo_id(&mut core, &new.id);
    assert!(b.read("n.md").is_none());
}

/// Stopped after each step of the undo, and started again: it is done whole or not at all, and can be done and undone.
#[test]
fn a_part_that_is_cut_off_is_whole_or_not_at_all() {
    let [was, first, now] = ["one\n\ntwo\n", "ONE\n\ntwo\n", "ONE\n\nTWO\n"];
    for step in [false, true] {
        let to = if step { first } else { "one\n\nTWO\n" };
        let mut seen = BTreeSet::new();
        for stop in 1..8 {
            let (b, mut core) = bench("part-stop", &[("a.md", was)]);
            b.write("a.md", first);
            core.look_now().unwrap();
            later(&mut core, MINUTE);
            b.write("a.md", now);
            core.look_now().unwrap();
            let c = theirs(&core, "a");
            let id = if step {
                c.steps[0].id.clone().unwrap()
            } else {
                piece(&core, "a", 0)
            };
            core.test.stop = stop;
            let _ = undo(&mut core, std::slice::from_ref(&id));
            drop(core);
            let mut core = b.ready();
            core.test.clock = Some(T0 + 2 * MINUTE);
            let text = b.read("a.md").unwrap();
            assert!([now, to].contains(&&*text), "{stop}: {text}");
            let c = theirs(&core, "a");
            let is = c.back.is_some() || c.pieces.iter().any(|p| p.undone.is_some());
            assert_eq!(is, text == to, "{stop}: what is said is what is there");
            seen.insert(is);
            let by = undo_id(&mut core, &id);
            assert_eq!(b.read("a.md").unwrap(), to);
            undo_id(&mut core, &by);
            assert_eq!(b.read("a.md").unwrap(), now);
            undo_id(&mut core, &c.id);
            assert_eq!(b.read("a.md").unwrap(), was);
            core.check_all();
        }
        assert_eq!(seen.len(), 2, "some were done and some not");
    }
}

/// A history from before there were parts, and one that an older Minna goes on with.
#[test]
fn parts_come_to_a_history_from_before() {
    let (b, mut core) = bench("part-old", &[("a.md", "one\n\ntwo\n")]);
    b.write("a.md", "ONE\n\nTWO\n");
    core.look_now().unwrap();
    core.db
        .execute_batch("DROP TABLE part; DROP TABLE picture_step")
        .unwrap();
    drop(core);
    let mut core = b.ready();
    core.test.clock = Some(T0);
    let id = piece(&core, "a", 0);
    undo_id(&mut core, &id);
    assert_eq!(b.read("a.md").unwrap(), "one\n\nTWO\n");
}
