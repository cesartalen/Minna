use super::*;
use crate::{
    changes::{changes, undo as undo_all},
    notes::tests::{Bench, Rng},
    types::{self, By, Unkept},
};
use std::collections::BTreeMap;

const T0: i64 = 1_766_400_000_000;
const MINUTE: i64 = 60 * 1000;
const DAY: i64 = 24 * 60 * MINUTE;

fn ready(bench: &Bench) -> Core {
    let mut core = bench.ready();
    look(&mut core);
    core.test.clock = Some(T0);
    core
}

fn look(core: &mut Core) {
    for _ in 0..50 {
        core.look_once();
        if !core.pictures.more {
            return;
        }
    }
    panic!("never done");
}

fn later(core: &mut Core, by: i64) {
    core.test.clock = core.test.clock.map(|t| t + by);
}

fn list(core: &Core) -> Vec<types::Change> {
    changes(&core.db, 0, None).unwrap().list
}

/// (kind, note, from, can it be undone), newest first, in the order of names within one moment.
fn told(core: &Core) -> Vec<(Did, String, Option<String>, Kept)> {
    let all = list(core).into_iter().filter(|c| c.picture.is_some());
    let mut all: Vec<_> = all
        .map(|c| (-c.at, c.note, c.kind, c.from, c.picture.unwrap()))
        .collect();
    all.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    all.into_iter().map(|c| (c.2, c.1, c.3, c.4)).collect()
}

fn undo(core: &mut Core, id: &str) -> Undone {
    undo_all(core, &[id.to_string()]).unwrap()
}

/// All pictures in the folder.
fn folder(bench: &Bench) -> BTreeMap<String, Vec<u8>> {
    let root = bench.root();
    let all = files::list(&root, &Default::default())
        .unwrap()
        .pictures
        .into_iter();
    all.map(|e| (e.path.clone(), fs::read(root.join(e.path)).unwrap()))
        .collect()
}

fn tmp(bench: &Bench) -> Vec<String> {
    let all = fs::read_dir(bench.root().join(".minna/tmp")).unwrap();
    all.map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect()
}

/// Memory, tables and copies say the same as the folder.
fn check(core: &mut Core, bench: &Bench) {
    look(core);
    let known: BTreeMap<String, String> = core
        .pictures
        .known
        .values()
        .map(|k| (k.path.clone(), k.copy.clone()))
        .collect();
    let there: BTreeMap<String, String> = folder(bench)
        .into_iter()
        .map(|(p, b)| (p, name(&b)))
        .collect();
    assert_eq!(known, there);
    let copies = core.pictures.copies.clone();
    core.reload().unwrap();
    assert_eq!(copies, core.pictures.copies);
    for name in copies.keys() {
        assert!(copy(&dir(&core.dir), name).is_some(), "{name}");
    }
    assert!(
        !tmp(bench).iter().any(|n| n.contains("picture")),
        "{:?}",
        tmp(bench)
    );
}

#[test]
fn a_changed_a_removed_a_new_and_a_moved_picture_are_listed_and_undone() {
    let bench = Bench::new("pictures-all");
    bench.write("The house/n.md", "a note");
    bench.write("The house/pictures/a.png", b"one\0\xff");
    bench.write("The house/pictures/b.jpg", "two");
    bench.write("c.svg", "<svg/>");
    bench.write("same.webp", "same");
    let mut core = ready(&bench);
    assert_eq!(told(&core), [], "those that were here are nobody's change");
    let was = folder(&bench);

    bench.write("The house/pictures/a.png", b"other\0\xfe");
    bench.write("The house/n.md", "a note, changed");
    bench.take_out("The house/pictures/b.jpg");
    bench.write("new/d.GIF", "new");
    bench.rename("c.svg", "drawings/c.svg");
    bench.write(
        ".minna/runs/1.md",
        "- [[The house/pictures/a.png]]: Sharper.\n- [[The house/n]]: Said so.\n",
    );
    core.take_events(By::App).unwrap();
    look(&mut core);
    let events = core.take_events(By::Outside).unwrap();
    assert!(events[0].stale.changes);
    for path in [
        "The house/pictures/a.png",
        "The house/pictures/b.jpg",
        "c.svg",
        "drawings/c.svg",
    ] {
        assert!(events[0].files.contains(&path.to_string()), "{path}");
    }
    let one = |kind, note: &str, from: Option<&str>| {
        (kind, note.to_string(), from.map(String::from), Kept::Yes)
    };
    let all = [
        one(Did::Edited, "The house/pictures/a.png", None),
        one(Did::Removed, "The house/pictures/b.jpg", None),
        one(Did::Moved, "drawings/c.svg", Some("c.svg")),
        one(Did::New, "new/d.GIF", None),
    ];
    assert_eq!(told(&core), all);
    let changes = list(&core);
    assert_eq!(changes.len(), 5);
    assert!(
        changes.iter().all(|c| c.run == changes[0].run),
        "{changes:#?}"
    );
    let a = changes.iter().find(|c| c.title == "a.png").unwrap();
    assert_eq!(a.why, "Sharper.");
    let sides = sides(&core.db, &core.dir, &a.id).unwrap();
    let shown = |b: &[u8]| files::address("a.png", b);
    assert_eq!(sides, [shown(b"one\0\xff"), shown(b"other\0\xfe")]);

    // The whole run back, and forward again, twice.
    let is = folder(&bench);
    let mut ids: Vec<String> = changes.iter().map(|c| c.id.clone()).collect();
    for _ in 0..2 {
        let undone = undo_all(&mut core, &ids).unwrap();
        assert_eq!(
            (undone.done.len(), undone.refused.len()),
            (5, 0),
            "{undone:?}"
        );
        assert_eq!(folder(&bench), was);
        assert!(list(&core).iter().all(|c| c.undone.is_some()));
        check(&mut core, &bench);
        ids = undone.done.iter().rev().map(|d| d.by.clone()).collect();
        let redone = undo_all(&mut core, &ids).unwrap();
        assert_eq!(
            (redone.done.len(), redone.refused.len()),
            (5, 0),
            "{redone:?}"
        );
        assert_eq!(folder(&bench), is);
        assert!(list(&core).iter().all(|c| c.undone.is_none()));
        check(&mut core, &bench);
        ids = redone.done.iter().rev().map(|d| d.by.clone()).collect();
    }
    assert_eq!(told(&core), all, "an undo is nobody else's change");
    // The same after a restart.
    drop(core);
    let mut core = ready(&bench);
    assert_eq!(told(&core), all);
    undo_all(
        &mut core,
        &changes.iter().map(|c| c.id.clone()).collect::<Vec<_>>(),
    )
    .unwrap();
    assert_eq!(folder(&bench), was);
}

#[test]
fn an_undo_never_takes_what_has_come_since() {
    let bench = Bench::new("pictures-since");
    for name in ["edited", "removed"] {
        bench.write(&format!("{name}.png"), "old");
    }
    bench.write("moved.png", "moved");
    let mut core = ready(&bench);
    bench.write("edited.png", "agent");
    bench.write("new.png", "new");
    bench.take_out("removed.png");
    bench.rename("moved.png", "x/moved.png");
    look(&mut core);
    let all = list(&core);
    assert_eq!(all.len(), 4);
    let id = |name: &str| all.iter().find(|c| c.title == name).unwrap().id.clone();
    // Not seen yet by a look, which is the hardest.
    bench.write("edited.png", "mine 1");
    bench.write("new.png", "mine 2");
    bench.write("removed.png", "mine 3");
    bench.write("moved.png", "mine 4");
    let mine = folder(&bench);
    for seen in [false, true] {
        for (name, why) in [
            ("edited", "touched"),
            ("new", "touched"),
            ("removed", "taken"),
            ("moved", "taken"),
        ] {
            let undone = undo(&mut core, &id(&format!("{name}.png")));
            assert_eq!(undone.done, []);
            assert_eq!(undone.refused[0].why, why, "{name}, seen {seen}");
        }
        assert_eq!(folder(&bench), mine);
        later(&mut core, 60 * MINUTE);
        check(&mut core, &bench);
    }
    // Theirs is a change of its own, and undoing that leaves the agent's.
    let last = list(&core)
        .into_iter()
        .find(|c| c.title == "edited.png")
        .unwrap();
    assert_eq!(undo(&mut core, &last.id).done.len(), 1);
    assert_eq!(bench.read("edited.png").unwrap(), "agent");
    assert_eq!(undo(&mut core, &id("edited.png")).done.len(), 1);
    assert_eq!(bench.read("edited.png").unwrap(), "old");
    check(&mut core, &bench);
}

#[test]
fn somebody_who_writes_in_the_middle_of_an_undo_keeps_what_they_wrote() {
    for out_at in 1..=5 {
        for kind in ["edited", "new", "removed"] {
            let bench = Bench::new("pictures-middle");
            if kind != "new" {
                bench.write("a.png", "old");
            }
            let mut core = ready(&bench);
            match kind {
                "removed" => bench.take_out("a.png"),
                _ => bench.write("a.png", "agent"),
            }
            look(&mut core);
            let id = list(&core)[0].id.clone();
            core.test.out_at = out_at;
            *core.test.out.lock().unwrap() = Some(Some("THEIRS"));
            let _ = undo_all(&mut core, &[id]).unwrap();
            let wrote = core.test.out.lock().unwrap().is_none();
            check(&mut core, &bench);
            assert_eq!(
                bench.read("a.png").as_deref() == Some("THEIRS"),
                wrote,
                "{kind} at {out_at}"
            );
        }
    }
}

/// Stopped after every step, and started again: the picture is as before the undo or as after it, and both ways are open.
#[test]
fn an_undo_that_is_cut_off_is_done_or_not() {
    for stop in 1..=5 {
        for kind in ["edited", "new", "removed", "moved", "moved and edited"] {
            let what = format!("{kind}, stopped at {stop}");
            let bench = Bench::new("pictures-stop");
            if kind != "new" {
                bench.write("a.png", "old");
            }
            let mut core = ready(&bench);
            let was = folder(&bench);
            match kind {
                "removed" => bench.take_out("a.png"),
                "edited" | "new" => bench.write("a.png", "agent"),
                _ => bench.rename("a.png", "b/c.png"),
            }
            look(&mut core);
            if kind == "moved and edited" {
                bench.write("b/c.png", "agent");
                look(&mut core);
            }
            let is = folder(&bench);
            let all = list(&core);
            assert_eq!(all.len(), 1, "{what}");
            core.test.stop = stop;
            let cut = undo_all(&mut core, &[all[0].id.clone()]);
            let stopped = cut.is_err();
            drop(core);
            let mut core = ready(&bench);
            check(&mut core, &bench);
            assert_eq!(list(&core).len(), 1, "{what}: nobody else did it");
            let now = folder(&bench);
            let undone = list(&core)[0].undone.clone();
            assert!(stopped || undone.is_some(), "{what}");
            match undone {
                Some(by) => {
                    // The agent's may still be there under its other name.
                    assert!(was.iter().all(|w| now.get(w.0) == Some(w.1)), "{what}");
                    if now == was {
                        assert_eq!(undo(&mut core, &by).done.len(), 1, "{what}");
                        assert_eq!(folder(&bench), is, "{what}");
                    }
                }
                None => {
                    assert_eq!(now, is, "{what}");
                    assert_eq!(undo(&mut core, &all[0].id).done.len(), 1, "{what}");
                    assert_eq!(folder(&bench), was, "{what}");
                }
            }
            check(&mut core, &bench);
        }
    }
}

#[test]
fn what_has_no_copy_is_told() {
    let bench = Bench::new("pictures-big");
    let big = vec![7; PICTURE_LIMIT as usize + 1];
    for name in ["edited", "removed", "still"] {
        bench.write(&format!("{name}.png"), &big);
    }
    let limit = &big[1..];
    bench.write("just.png", limit);
    let mut core = ready(&bench);
    let unkept = |core: &Core| changes(&core.db, 0, None).unwrap().unkept;
    let some = ["edited.png", "removed.png", "still.png"]
        .map(String::from)
        .to_vec();
    assert_eq!(unkept(&core), Some(Unkept { count: 3, some }));
    bench.write("edited.png", "small now");
    bench.write("grows.png", &big);
    bench.take_out("removed.png");
    bench.take_out("just.png");
    look(&mut core);
    let one = |kind, note: &str, kept| (kind, note.to_string(), None, kept);
    assert_eq!(
        told(&core),
        [
            one(Did::Edited, "edited.png", Kept::Big),
            one(Did::New, "grows.png", Kept::Big),
            one(Did::Removed, "just.png", Kept::Yes),
            one(Did::Removed, "removed.png", Kept::Big),
        ]
    );
    let now = folder(&bench);
    for c in list(&core).iter().filter(|c| c.picture == Some(Kept::Big)) {
        let undone = undo(&mut core, &c.id);
        assert_eq!((undone.done.len(), &*undone.refused[0].why), (0, "lost"));
    }
    assert_eq!(folder(&bench), now);
    let just = list(&core)
        .into_iter()
        .find(|c| c.title == "just.png")
        .unwrap();
    undo(&mut core, &just.id);
    assert_eq!(fs::read(bench.root().join("just.png")).unwrap(), limit);
}

#[test]
fn there_is_room_for_so_much_and_what_is_old_goes_first() {
    let bench = Bench::new("pictures-room");
    bench.write("a.png", [1; 60]);
    let mut core = ready(&bench);
    core.pictures.room = 100;
    // The copy of what it was stays, since it may be wanted back. So there is none of the new one.
    bench.write("a.png", [2; 70]);
    look(&mut core);
    let all = changes(&core.db, 0, None).unwrap();
    assert_eq!(
        all.unkept,
        Some(Unkept {
            count: 1,
            some: vec!["a.png".into()]
        })
    );
    assert_eq!(all.list[0].picture, Some(Kept::Yes));
    // One more change in another run cannot be undone, and says why.
    later(&mut core, 60 * MINUTE);
    bench.write("a.png", [3; 80]);
    look(&mut core);
    assert_eq!(
        told(&core).iter().map(|c| c.3).collect::<Vec<_>>(),
        [Kept::None, Kept::Yes]
    );
    let last = list(&core)[0].id.clone();
    assert_eq!(undo(&mut core, &last).refused[0].why, "lost");
    // After a week the old one makes room for the one that is there.
    later(&mut core, 8 * DAY);
    look(&mut core);
    let all = changes(&core.db, 0, None).unwrap();
    assert_eq!(all.unkept, None);
    assert!(all.list.iter().all(|c| c.picture == Some(Kept::None)));
    assert_eq!(core.pictures.copies.values().sum::<u64>(), 80);
    check(&mut core, &bench);
}

#[test]
fn those_that_there_is_no_room_for_are_known_by_time_and_size() {
    let bench = Bench::new("pictures-no-room");
    for i in 0..4 {
        bench.write(&format!("{i}.png"), [i; 60]);
    }
    let mut core = bench.open();
    core.pictures.room = 130;
    core.test.clock = Some(T0);
    core.recover().unwrap();
    while core.look_once().1 {}
    core.set_indexed().unwrap();
    look(&mut core);
    let unkept = |core: &Core| {
        changes(&core.db, 0, None)
            .unwrap()
            .unkept
            .map_or(0, |u| u.count)
    };
    assert_eq!((unkept(&core), list(&core).len()), (2, 0));
    let without = core.pictures.known.values().filter(|k| k.copy.is_empty());
    let without: Vec<String> = without.map(|k| k.path.clone()).collect();
    assert_eq!(without.len(), 2);
    bench.rename(&without[0], "x/moved.png");
    bench.write(&without[1], [9; 61]);
    look(&mut core);
    let from = Some(without[0].clone());
    let mut all = [
        (Did::Moved, "x/moved.png".to_string(), from, Kept::None),
        (Did::Edited, without[1].clone(), None, Kept::None),
    ];
    all.sort_by(|a, b| a.1.cmp(&b.1));
    assert_eq!(told(&core), all);
    // With room they get copies, and that is no change.
    core.pictures.room = 1000;
    look(&mut core);
    assert_eq!((unkept(&core), list(&core).len()), (0, 2));
    check(&mut core, &bench);
}

#[test]
fn a_copy_that_is_gone_or_damaged_gives_nothing_back() {
    let bench = Bench::new("pictures-damaged");
    bench.write("a.png", "one");
    bench.write("b.png", "two");
    let mut core = ready(&bench);
    bench.write("a.png", "one more");
    bench.write("b.png", "two more");
    look(&mut core);
    let copies = dir(&core.dir);
    fs::write(copies.join(name(b"one")), "eno").unwrap();
    let id = |core: &Core, title: &str| list(core).into_iter().find(|c| c.title == title).unwrap();
    let a = id(&core, "a.png");
    assert_eq!(undo(&mut core, &a.id).refused[0].why, "lost");
    assert_eq!(id(&core, "a.png").picture, Some(Kept::None));
    fs::remove_file(copies.join(name(b"two"))).unwrap();
    fs::remove_file(copies.join(name(b"two more"))).unwrap();
    fs::write(copies.join("new-9"), "half").unwrap();
    drop(core);
    let mut core = ready(&bench);
    assert_eq!(id(&core, "b.png").picture, Some(Kept::None));
    assert!(!copies.join("new-9").exists());
    assert!(
        copies.join(name(b"two more")).exists(),
        "made again, since it is there"
    );
    assert_eq!(bench.read("a.png").unwrap(), "one more");
    check(&mut core, &bench);
}

#[test]
fn ones_own_picture_is_no_change() {
    let bench = Bench::new("pictures-own");
    bench.write("The house/n.md", "a note");
    let mut core = ready(&bench);
    let link = core.save_picture("The HOUSE/n", b"GIF89a own").unwrap();
    let path = format!("The house/{link}");
    look(&mut core);
    assert_eq!(list(&core), []);
    // But what somebody does to it is, and it can be had back.
    bench.take_out(&path);
    look(&mut core);
    let all = list(&core);
    assert_eq!((all.len(), all[0].kind), (1, Did::Removed));
    undo(&mut core, &all[0].id);
    assert_eq!(bench.read(&path).unwrap(), "GIF89a own");
    check(&mut core, &bench);
}

#[test]
fn a_history_from_before_a_lost_one_and_a_copied_one() {
    // The notes were known before the pictures were: nothing is listed.
    let bench = Bench::new("pictures-before");
    bench.write("a.png", "one");
    bench.write("n.md", "n");
    let core = ready(&bench);
    core.db
        .execute_batch(
            "DROP TABLE picture; DROP TABLE picture_copy; DROP TABLE picture_change;
             DELETE FROM setting WHERE key='pictures'",
        )
        .unwrap();
    drop(core);
    bench.write("b.png", "came with the new version");
    let mut core = ready(&bench);
    assert_eq!(list(&core), []);
    bench.write("a.png", "two");
    look(&mut core);
    let id = list(&core)[0].id.clone();
    // A folder that is copied has the history and its copies.
    let there = bench.base.join("there");
    fs::create_dir_all(there.join(".minna")).unwrap();
    for name in ["a.png", "b.png", "n.md", ".minna/id"] {
        fs::copy(bench.root().join(name), there.join(name)).unwrap();
    }
    let mut other = store::open(&bench.data(), &there).unwrap();
    assert_ne!(other.folder_id, core.folder_id);
    other.recover().unwrap();
    while other.look_once().1 {}
    other.set_indexed().unwrap();
    look(&mut other);
    assert_eq!(undo(&mut other, &id).done.len(), 1);
    assert_eq!(fs::read(there.join("a.png")).unwrap(), b"one");
    assert_eq!(bench.read("a.png").unwrap(), "two");
    drop(other);
    // And from yesterday's copy of the database, what differs is nobody's change.
    crate::repair::daily(&core.dir).unwrap();
    bench.write("b.png", "after the copy");
    look(&mut core);
    let path = core.dir.join("minna.db");
    drop(core);
    fs::write(&path, "no database").unwrap();
    let mut core = ready(&bench);
    assert_eq!(core.repaired, types::Repaired::Backup);
    assert_eq!(list(&core).len(), 1);
    assert_eq!(undo(&mut core, &id).done.len(), 1);
    assert_eq!(bench.read("a.png").unwrap(), "one");
    check(&mut core, &bench);
}

#[test]
fn a_folder_that_cannot_be_listed_has_lost_no_picture() {
    let bench = Bench::new("pictures-unlisted");
    bench.write("a.md", "a");
    bench.write("b/c.png", "c");
    let mut core = ready(&bench);
    bench.take_out("b/c.png");
    let mut listing = files::list(&core.root, &Default::default()).unwrap();
    let plan = core
        .plan_pictures(&mut listing, &HashSet::new())
        .unwrap()
        .unwrap();
    plan.read();
    listing.unknown.push("b/".into());
    core.within(|c| c.take_pictures(plan, &listing, false))
        .unwrap();
    assert_eq!(list(&core), []);
    // Just gone: it may be on its way back.
    let plan = core.plan(&HashSet::new(), 200).unwrap();
    let got = plan.read();
    core.take_in(plan, got, true).unwrap();
    assert!(core.pictures.more && list(&core).is_empty());
    bench.write("b/c.png", "c");
    look(&mut core);
    assert_eq!(list(&core), []);
}

/// Anything others may do in many runs, undone from the last to the first, and done again.
#[test]
fn everything_can_be_undone_and_done_again() {
    let mut whole = 0;
    for seed in 1..=12 {
        let bench = Bench::new("pictures-random");
        let mut rng = Rng(seed * 7919);
        let names = ["a.png", "b.PNG", "x/a.png", "x/y/c.svg", "x/d.webp"];
        for name in &names[..3] {
            bench.write(name, format!("first {name}"));
        }
        let mut core = ready(&bench);
        let first = folder(&bench);
        for i in 0..25 {
            let (one, two) = (names[rng.below(5)], names[rng.below(5)]);
            let there = |n: &str| bench.root().join(n).exists();
            match rng.below(4) {
                0 if there(one) => bench.take_out(one),
                1 if there(one) && !there(two) => bench.rename(one, two),
                2 => bench.write(one, format!("text {}", rng.below(4))),
                _ => bench.write(one, format!("text {i}")),
            }
            if rng.below(3) > 0 {
                look(&mut core);
            }
            if rng.below(3) == 0 {
                look(&mut core);
                later(&mut core, 11 * MINUTE);
            }
        }
        check(&mut core, &bench);
        let last = folder(&bench);
        let mut ids: Vec<i64> = list(&core).iter().map(|c| c.id.parse().unwrap()).collect();
        ids.sort();
        let ids: Vec<String> = ids.iter().map(i64::to_string).collect();
        let undone = undo_all(&mut core, &ids).unwrap();
        if !undone.refused.is_empty() {
            // Within one run two pictures may have changed places. Then the names are taken until the other is undone.
            assert!(
                undone.refused.iter().all(|r| r.why != "lost"),
                "{seed}: {undone:?}"
            );
            continue;
        }
        assert_eq!(folder(&bench), first, "{seed}");
        check(&mut core, &bench);
        let back: Vec<String> = undone.done.iter().map(|d| d.by.clone()).collect();
        let redone = undo_all(&mut core, &back).unwrap();
        assert_eq!(redone.refused, [], "{seed}");
        assert_eq!(folder(&bench), last, "{seed}");
        whole += 1;
    }
    println!("{whole} of 12 all the way");
    assert!(whole >= 6);
}

fn id_of(core: &Core, title: &str) -> String {
    let all = list(core);
    let one = all.iter().find(|c| c.title == title);
    one.unwrap_or_else(|| panic!("no {title}")).id.clone()
}

fn why(undone: &Undone) -> &str {
    assert_eq!(undone.done, []);
    &undone.refused[0].why
}

/// The copy of what is there now is gone or damaged, and an undo is about to take that away.
#[test]
fn an_undo_first_makes_sure_of_a_copy_of_what_is_there() {
    for restart in [false, true] {
        for harm in ["damaged", "shorter", "gone"] {
            for kind in ["edited", "new"] {
                let what = format!("{kind}, {harm}, restart {restart}");
                let bench = Bench::new("pictures-true-copy");
                if kind == "edited" {
                    bench.write("a.png", "old bytes");
                }
                let mut core = ready(&bench);
                bench.write("a.png", "PRECIOUS!");
                look(&mut core);
                let id = id_of(&core, "a.png");
                let at = dir(&core.dir).join(name(b"PRECIOUS!"));
                match harm {
                    "damaged" => fs::write(&at, "XXXXXXXXX").unwrap(),
                    "shorter" => fs::write(&at, "PREC").unwrap(),
                    _ => fs::remove_file(&at).unwrap(),
                }
                if restart {
                    drop(core);
                    core = ready(&bench);
                }
                let undone = undo(&mut core, &id);
                assert_eq!(undone.done.len(), 1, "{what}: {undone:?}");
                assert_ne!(bench.read("a.png").as_deref(), Some("PRECIOUS!"), "{what}");
                assert_eq!(undo(&mut core, &undone.done[0].by).done.len(), 1, "{what}");
                assert_eq!(bench.read("a.png").as_deref(), Some("PRECIOUS!"), "{what}");
                check(&mut core, &bench);
            }
        }
    }
}

/// Stopped when it is done but not recorded, or between the two moves: only the file that was put aside has the bytes.
#[test]
fn what_an_undo_has_put_aside_stays_until_it_has_a_copy() {
    for blocked in [false, true] {
        let bench = Bench::new("pictures-aside");
        bench.write("a.png", "old bytes");
        let mut core = ready(&bench);
        bench.write("a.png", "PRECIOUS!");
        look(&mut core);
        let id = id_of(&core, "a.png");
        core.test.stop = 5;
        assert!(undo_all(&mut core, &[id]).is_err());
        let copies = dir(&core.dir);
        drop(core);
        let away = bench.base.join("away");
        fs::remove_file(copies.join(name(b"PRECIOUS!"))).unwrap();
        if blocked {
            fs::rename(&copies, &away).unwrap();
            fs::write(&copies, "no folder").unwrap();
            drop(ready(&bench));
            assert!(tmp(&bench).iter().any(|n| n.ends_with(".old.tmp")));
            fs::remove_file(&copies).unwrap();
            fs::rename(&away, &copies).unwrap();
        }
        let mut core = ready(&bench);
        assert_eq!(bench.read("a.png").unwrap(), "old bytes");
        let by = list(&core)[0].undone.clone().unwrap();
        assert_eq!(undo(&mut core, &by).done.len(), 1);
        assert_eq!(bench.read("a.png").unwrap(), "PRECIOUS!");
        check(&mut core, &bench);
    }
}

#[test]
fn without_a_way_to_keep_a_copy_nothing_is_undone() {
    let bench = Bench::new("pictures-no-way");
    let mut core = ready(&bench);
    bench.write("new.png", "new");
    look(&mut core);
    let (copies, away) = (dir(&core.dir), bench.base.join("away"));
    fs::rename(&copies, &away).unwrap();
    fs::write(&copies, "no folder").unwrap();
    let id = id_of(&core, "new.png");
    assert_eq!(why(&undo(&mut core, &id)), "copy");
    assert_eq!(bench.read("new.png").unwrap(), "new");
    fs::remove_file(&copies).unwrap();
    fs::rename(&away, &copies).unwrap();
    assert_eq!(undo(&mut core, &id).done.len(), 1);
    check(&mut core, &bench);
}

#[test]
fn a_copy_that_went_while_a_look_was_reading_is_made_again() {
    let bench = Bench::new("pictures-raced");
    bench.write("a.png", "aaaa");
    bench.write("b.png", "bbbb");
    let mut core = ready(&bench);
    bench.write("a.png", "cccc");
    look(&mut core);
    later(&mut core, 10 * DAY);
    bench.write("back.png", "aaaa");
    let plan = core.plan(&Default::default(), 100).unwrap();
    let got = plan.read();
    // The person puts in a picture meanwhile, and the oldest has to go.
    core.pictures.room = 12;
    bench.write("b.png", "dddd");
    core.own_picture("b.png", b"dddd").unwrap();
    assert!(!dir(&core.dir).join(name(b"aaaa")).exists());
    core.take_in(plan, got, false).unwrap();
    assert!(core.pictures.more);
    core.pictures.room = ROOM;
    check(&mut core, &bench);
    later(&mut core, 60 * MINUTE);
    bench.take_out("back.png");
    look(&mut core);
    let id = id_of(&core, "back.png");
    assert_eq!(undo(&mut core, &id).done.len(), 1);
    assert_eq!(bench.read("back.png").unwrap(), "aaaa");
}

#[test]
fn a_folder_with_the_name_of_a_picture_or_a_note() {
    let bench = Bench::new("pictures-folder");
    for path in ["a.png", "b.png", "n.md", "m.md"] {
        bench.write(path, format!("this is {path}"));
    }
    let mut core = ready(&bench);
    bench.write("b.png", "changed");
    bench.write("m.md", "changed");
    look(&mut core);
    let [b, m] = ["b.png", "m"].map(|note| {
        let all = list(&core);
        all.iter().find(|c| c.note == note).unwrap().id.clone()
    });
    later(&mut core, 60 * MINUTE);
    for path in ["a.png", "b.png", "n.md", "m.md"] {
        bench.take_out(path);
        bench.write(&format!("{path}/inner.txt"), "in it");
    }
    // Before a look has seen it, and after.
    assert_eq!(why(&undo(&mut core, &b)), "touched");
    look(&mut core);
    for id in [&b, &m] {
        assert_eq!(why(&undo(&mut core, id)), "touched");
    }
    let mut removed: Vec<_> = list(&core)
        .into_iter()
        .filter(|c| c.kind == Did::Removed)
        .map(|c| c.note)
        .collect();
    removed.sort();
    assert_eq!(removed, ["a.png", "b.png", "m", "n"]);
    let id = id_of(&core, "a.png");
    assert_eq!(why(&undo(&mut core, &id)), "taken");
    core.check_all();
}

#[cfg(windows)]
#[test]
fn a_picture_that_is_held_is_looked_at_again() {
    let bench = Bench::new("pictures-held");
    bench.write("a.png", "one");
    let mut core = ready(&bench);
    bench.write("a.png", "two");
    bench.write("c.png", "new");
    let held = [bench.hold("a.png", 0), bench.hold("c.png", 0)];
    core.look_once();
    assert!(core.pictures.more, "nobody tells when it is let go");
    assert_eq!(told(&core), []);
    drop(held);
    look(&mut core);
    assert_eq!(told(&core).len(), 2);
}

#[cfg(windows)]
#[test]
fn each_that_cannot_be_undone_says_why() {
    let bench = Bench::new("pictures-why");
    for path in ["only.png", "d/link.png", "free.png", "n.md"] {
        bench.write(path, "old");
    }
    let mut core = ready(&bench);
    for path in ["only.png", "d/link.png", "free.png", "n.md"] {
        bench.write(path, "agent");
    }
    look(&mut core);
    let all = list(&core);
    let read_only = |on: bool| {
        for path in ["only.png", "n.md"] {
            let full = bench.root().join(path);
            let mut may = fs::metadata(&full).unwrap().permissions();
            may.set_readonly(on);
            fs::set_permissions(full, may).unwrap();
        }
    };
    read_only(true);
    let out = bench.base.join("outside");
    fs::create_dir_all(&out).unwrap();
    fs::write(out.join("link.png"), "agent").unwrap();
    fs::rename(bench.root().join("d"), bench.base.join("d")).unwrap();
    bench.junction("d", &out);
    let ids: Vec<String> = all.iter().map(|c| c.id.clone()).collect();
    let undone = undo_all(&mut core, &ids).unwrap();
    let whys: BTreeMap<&str, &str> = undone.refused.iter().map(|r| (&*r.note, &*r.why)).collect();
    let wanted = [
        ("d/link.png", "outside"),
        ("n", "readonly"),
        ("only.png", "readonly"),
    ];
    assert_eq!(whys, wanted.into());
    assert_eq!(undone.done.len(), 1);
    assert_eq!(bench.read("free.png").unwrap(), "old");
    assert_eq!(fs::read(out.join("link.png")).unwrap(), b"agent");
    // One alone says the same.
    for (path, why_not) in [("only.png", "readonly"), ("link.png", "outside")] {
        let id = all.iter().find(|c| c.title == path).unwrap().id.clone();
        assert_eq!(why(&undo(&mut core, &id)), why_not);
    }
    read_only(false);
}

#[test]
fn the_page_is_told_when_a_copy_goes_or_comes() {
    let bench = Bench::new("pictures-told");
    bench.write("a.png", "aaaaaaaaaa");
    let mut core = ready(&bench);
    core.pictures.room = 25;
    bench.write("a.png", "bbbbbbbbbb");
    look(&mut core);
    assert_eq!(told(&core)[0].3, Kept::Yes);
    later(&mut core, 8 * DAY);
    core.take_events(By::Index).unwrap();
    bench.write("c.png", "cccccccccc");
    core.own_picture("c.png", b"cccccccccc").unwrap();
    assert_eq!(told(&core)[0].3, Kept::None);
    let stale = |core: &mut Core| {
        let events = core.take_events(By::App).unwrap();
        events.iter().any(|e| e.stale.changes)
    };
    assert!(stale(&mut core));
    // Found out by an undo.
    core.pictures.room = ROOM;
    bench.write("a.png", "dddddddddd");
    look(&mut core);
    let id = id_of(&core, "a.png");
    stale(&mut core);
    fs::remove_file(dir(&core.dir).join(name(b"bbbbbbbbbb"))).unwrap();
    assert_eq!(why(&undo(&mut core, &id)), "lost");
    assert!(stale(&mut core));
}

#[test]
fn a_copy_that_cannot_get_its_name_leaves_nothing() {
    let bench = Bench::new("pictures-no-name");
    let mut core = ready(&bench);
    let copies = dir(&core.dir);
    fs::create_dir_all(copies.join(name(b"new"))).unwrap();
    bench.write("new.png", "new");
    look(&mut core);
    let id = id_of(&core, "new.png");
    assert_eq!(why(&undo(&mut core, &id)), "copy");
    let left = fs::read_dir(&copies).unwrap().count();
    assert_eq!(left, 1, "only the folder that is in the way");
}

/// The agent's picture, and then the person's own edit of it within ten minutes: one change, with the one in between.
#[test]
fn back_to_the_picture_in_between() {
    let bench = Bench::new("pictures-between");
    bench.write("a.png", "was");
    let mut core = ready(&bench);
    bench.write("a.png", "agent's");
    look(&mut core);
    later(&mut core, 2 * MINUTE);
    bench.write("a.png", "mine");
    look(&mut core);
    later(&mut core, 1000);
    bench.write("a.png", "mine, whole");
    look(&mut core);
    let all = list(&core);
    assert_eq!((all.len(), all[0].steps.len()), (1, 1), "{all:#?}");
    let one = all[0].clone();
    assert_eq!(one.steps[0].at, T0);
    let r = undo(&mut core, one.steps[0].id.as_ref().unwrap());
    assert_eq!(
        (r.done.len(), &r.done[0].change),
        (1, one.steps[0].id.as_ref().unwrap())
    );
    let by = r.done[0].by.clone();
    assert_eq!(bench.read("a.png").unwrap(), "agent's");
    let now = list(&core)[0].clone();
    assert_eq!(now.back.map(|b| (b.at, b.by)), Some((T0, by.clone())));
    assert_eq!((now.steps.len(), now.undone), (0, None));
    let after = sides(&core.db, &core.dir, &one.id).unwrap()[1].clone();
    assert_eq!(after, files::address("a.png", b"agent's"));
    // The rest of it, and all the way back.
    let whole = undo(&mut core, &one.id).done[0].by.clone();
    assert_eq!(bench.read("a.png").unwrap(), "was");
    assert_eq!(
        why(&undo(&mut core, one.steps[0].id.as_ref().unwrap())),
        "touched"
    );
    undo(&mut core, &whole);
    assert_eq!(bench.read("a.png").unwrap(), "agent's");
    undo(&mut core, &by);
    assert_eq!(bench.read("a.png").unwrap(), "mine, whole");
    assert_eq!(list(&core), [one]);
    check(&mut core, &bench);
    for bad in ["@0", "@x", ":0.0", "@"] {
        let id = list(&core)[0].id.clone() + bad;
        assert_eq!(undo_all(&mut core, &[id]).unwrap_err().code, Code::Missing);
    }
}

#[test]
fn a_step_of_a_picture_that_is_cut_off_is_whole_or_not_at_all() {
    let mut seen = std::collections::BTreeSet::new();
    for stop in 1..7 {
        let bench = Bench::new("pictures-step-stop");
        bench.write("a.png", "was");
        let mut core = ready(&bench);
        bench.write("a.png", "agent's");
        look(&mut core);
        later(&mut core, 2 * MINUTE);
        bench.write("a.png", "mine");
        look(&mut core);
        let step = list(&core)[0].steps[0].id.clone().unwrap();
        core.test.stop = stop;
        let _ = undo_all(&mut core, std::slice::from_ref(&step));
        drop(core);
        let mut core = ready(&bench);
        let text = bench.read("a.png").unwrap();
        let is = list(&core)[0].back.is_some();
        assert_eq!(text, if is { "agent's" } else { "mine" }, "{stop}");
        seen.insert(is);
        assert_eq!(undo(&mut core, &step).done.len(), 1);
        assert_eq!(bench.read("a.png").unwrap(), "agent's");
        check(&mut core, &bench);
    }
    assert_eq!(seen.len(), 2);
}

#[test]
fn a_picture_that_came_and_went_is_told() {
    let bench = Bench::new("pictures-came-went");
    let mut core = ready(&bench);
    bench.write("mine.png", "my photo");
    bench.write("short.png", "a moment");
    look(&mut core);
    later(&mut core, 5000);
    bench.take_out("short.png");
    look(&mut core);
    later(&mut core, 5000);
    bench.take_out("mine.png");
    look(&mut core);
    let told = |core: &Core| -> Vec<(String, Did)> {
        list(core).into_iter().map(|c| (c.note, c.kind)).collect()
    };
    let both = [
        ("mine.png".into(), Did::Removed),
        ("mine.png".into(), Did::New),
    ];
    assert_eq!(told(&core), both);
    let ids: Vec<String> = list(&core).iter().map(|c| c.id.clone()).collect();
    drop(core);
    let mut core = ready(&bench);
    assert_eq!(told(&core), both);
    assert_eq!(why(&undo(&mut core, &ids[1])), "gone");
    let by = undo(&mut core, &ids[0]).done[0].by.clone();
    assert_eq!(bench.read("mine.png").unwrap(), "my photo");
    undo(&mut core, &by);
    assert!(bench.read("mine.png").is_none());
    let r = undo_all(&mut core, &ids).unwrap();
    assert_eq!((r.done.len(), r.refused.len()), (2, 0), "{r:?}");
    assert!(bench.read("mine.png").is_none());
    check(&mut core, &bench);
}

/// In between it was as before the run, gone, without a copy, and as it is now.
#[test]
fn a_time_in_between_is_never_mistaken_for_another() {
    let bench = Bench::new("pictures-steps-all");
    bench.write("a.png", "was");
    let mut core = ready(&bench);
    for what in ["two", "was", "", "four", "now", "x", "now"] {
        match what {
            "" => bench.take_out("a.png"),
            _ => bench.write("a.png", what),
        }
        look(&mut core);
        later(&mut core, 2 * MINUTE);
    }
    let one = list(&core).pop().unwrap();
    let ids: Vec<_> = one.steps.iter().map(|s| s.id.as_deref()).collect();
    assert_eq!(ids.len(), 6, "{one:#?}");
    let can: Vec<bool> = ids.iter().map(|i| i.is_some()).collect();
    assert_eq!(can, [true, true, false, true, false, true]);
    assert_eq!(ids[1], Some(&*one.id), "all of it");
    undo(&mut core, ids[3].unwrap());
    assert_eq!(bench.read("a.png").unwrap(), "four");
    check(&mut core, &bench);
}

/// What there was in between is as young as when it was made, and counts among the 500 MB.
#[test]
fn the_picture_in_between_keeps_its_copy() {
    let bench = Bench::new("pictures-step-room");
    bench.write("a.png", "1111");
    let mut core = ready(&bench);
    core.pictures.room = 12;
    bench.write("a.png", "2222");
    look(&mut core);
    later(&mut core, 2 * MINUTE);
    bench.write("a.png", "3333");
    look(&mut core);
    let steps = |core: &Core| list(core).last().unwrap().steps.len();
    bench.write("b.png", "5555");
    look(&mut core);
    assert_eq!(steps(&core), 1, "too young to make room for another");
    later(&mut core, 8 * DAY);
    bench.write("c.png", "6666");
    look(&mut core);
    let last = list(&core).last().unwrap().steps.clone();
    assert_eq!(
        (last.len(), &last[0].id),
        (1, &None),
        "old enough to go, and then not offered"
    );
    check(&mut core, &bench);
}
