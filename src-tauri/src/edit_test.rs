use super::*;
use crate::{notes::tests::Bench, types::By, underway::unsaved};

#[test]
fn a_conflict_gives_their_text_and_keeps_mine() {
    let bench = Bench::new("conflict");
    bench.write("a.md", "base");
    let mut core = bench.ready();
    let head = core.head_of("a");
    bench.write("a.md", "theirs");
    let saved = core.write("A", head, "mine").unwrap();
    assert_eq!(
        (saved.ok, &*saved.id, saved.text),
        (false, "a", Some(Some("theirs".into())))
    );
    assert_eq!(bench.read("a.md").unwrap(), "theirs");
    let kept = unsaved(&core.db).unwrap();
    assert_eq!(
        (kept.len(), &*kept[0].text, kept[0].id.as_deref()),
        (1, "mine", Some("a"))
    );
    // A second conflict, with more typed: still one kept text, the newest.
    let again = core.write("a", head, "mine and more").unwrap();
    assert!(!again.ok);
    assert_eq!(unsaved(&core.db).unwrap()[0].text, "mine and more");
    // Merged and written on top of theirs: nothing is left to offer.
    let done = core
        .write("a", saved.head, "theirs and mine and more")
        .unwrap();
    assert!(done.ok);
    assert_eq!(unsaved(&core.db).unwrap(), []);
    let note = core.note("a");
    assert_eq!(core.authors(note), ["user", "outside", "found"]);
    core.check_all();
}

#[test]
fn a_text_from_before_a_restart_stays_until_the_person_decides() {
    let bench = Bench::new("kept");
    bench.write("a.md", "base");
    let mut core = bench.ready();
    let head = core.head_of("a");
    bench.write("a.md", "theirs");
    assert!(!core.write("a", head, "typed before the crash").unwrap().ok);
    drop(core);
    let mut core = bench.ready();
    // Another save of the same note says nothing about the old text.
    assert!(core.set("a", "theirs, and a new line").ok);
    let kept = unsaved(&core.db).unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].text, "typed before the crash");
    // Taking it up, or saying no, does.
    assert!(core.set("a", "typed before the crash").ok);
    assert_eq!(unsaved(&core.db).unwrap(), []);
    core.hold("b.md", None, b"new", true).unwrap();
    let kept = unsaved(&core.db).unwrap();
    assert_eq!(kept[0].id, None);
    core.forget(&kept[0].key).unwrap();
    assert_eq!(unsaved(&core.db).unwrap(), []);
    assert_eq!(core.forget("x").unwrap_err().code, Code::Missing);
}

#[test]
fn writing_to_a_note_that_was_removed_or_renamed_outside() {
    let bench = Bench::new("removed-under");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let mut core = bench.ready();
    let (a, b) = (core.head_of("a"), core.head_of("b"));
    bench.take_out("a.md");
    let saved = core.write("a", a, "mine").unwrap();
    assert_eq!((saved.ok, saved.text), (false, Some(None)));
    assert_eq!(bench.read("a.md"), None, "not made again behind their back");
    // The same when we have already seen it.
    let saved = core.write("a", a, "mine 2").unwrap();
    assert_eq!((saved.ok, saved.text), (false, Some(None)));
    assert_eq!(unsaved(&core.db).unwrap()[0].text, "mine 2");
    assert_eq!(core.write("a", 0, "x").unwrap_err().code, Code::Missing);
    assert_eq!(core.write("never", 7, "x").unwrap_err().code, Code::Missing);

    bench.rename("b.md", "c.md");
    core.look_now().unwrap();
    let saved = core.write("b", b, "mine").unwrap();
    assert_eq!((saved.ok, &*saved.id), (false, "c"));
    assert!(core.write("b", saved.head, "mine").unwrap().ok);
    assert_eq!(bench.read("c.md").unwrap(), "mine");
}

#[test]
fn a_kept_text_is_not_replaced_by_another_note_with_the_same_name() {
    let bench = Bench::new("same-name");
    bench.write("Tea.md", "base");
    let mut core = bench.ready();
    let head = core.head_of("Tea");
    bench.take_out("Tea.md");
    assert!(!core.write("Tea", head, "typed").unwrap().ok);
    core.create("", "# Tea\nanother").unwrap();
    assert!(core.set("Tea", "another, longer").ok);
    assert_eq!(unsaved(&core.db).unwrap()[0].text, "typed");
    // The page makes a note of it.
    core.create("", "typed").unwrap();
    assert_eq!(unsaved(&core.db).unwrap(), []);
    // And a kept text follows its own note to its new name.
    let head = core.head_of("typed");
    bench.write("typed.md", "theirs");
    assert!(!core.write("typed", head, "mine").unwrap().ok);
    core.rename("typed", "other").unwrap();
    bench.write("typed.md", "a third");
    core.look_now().unwrap();
    assert!(core.set("typed", "a third, longer").ok);
    assert_eq!(unsaved(&core.db).unwrap()[0].text, "mine");
}

#[test]
fn a_note_renamed_by_others_under_a_save_is_still_the_same_note() {
    let bench = Bench::new("renamed-under");
    bench.write("a.md", "a");
    let mut core = bench.ready();
    let (note, head) = (core.note("a"), core.head_of("a"));
    bench.rename("a.md", "b.md");
    let saved = core.write("a", head, "mine").unwrap();
    assert_eq!(
        (saved.ok, &*saved.id, saved.text),
        (false, "b", Some(Some("a".into())))
    );
    assert_eq!(core.note("b"), note);
    assert!(core.write("b", saved.head, "mine").unwrap().ok);
    assert_eq!(unsaved(&core.db).unwrap(), []);
}

#[cfg(windows)]
#[test]
fn a_held_file_is_busy_and_the_text_is_kept() {
    let bench = Bench::new("busy");
    bench.write("a.md", "base");
    let mut core = bench.ready();
    let head = core.head_of("a");
    for share in [0, 1] {
        let held = bench.hold("a.md", share);
        assert_eq!(core.write("a", head, "mine").unwrap_err().code, Code::Busy);
        assert_eq!(core.remove("a", head).unwrap_err().code, Code::Busy);
        assert_eq!(core.rename("a", "b").unwrap_err().code, Code::Busy);
        drop(held);
        assert_eq!(bench.read("a.md").unwrap(), "base");
        assert_eq!(unsaved(&core.db).unwrap()[0].text, "mine");
    }
    // The program ends before the page tries again: saved at the next start, as the person's.
    drop(core);
    let core = bench.ready();
    assert_eq!(bench.read("a.md").unwrap(), "mine");
    assert_eq!(core.authors(core.note("a")), ["user", "found"]);
    assert_eq!(unsaved(&core.db).unwrap(), []);
}

#[test]
fn a_file_that_cannot_be_written() {
    let bench = Bench::new("readonly");
    bench.write("a.md", "base");
    let mut core = bench.ready();
    let file = bench.root().join("a.md");
    let mut rights = std::fs::metadata(&file).unwrap().permissions();
    rights.set_readonly(true);
    std::fs::set_permissions(&file, rights.clone()).unwrap();
    assert_eq!(
        core.write("a", core.head_of("a"), "x").unwrap_err().code,
        Code::Readonly
    );
    assert_eq!(bench.read("a.md").unwrap(), "base");
    #[allow(clippy::permissions_set_readonly_false)]
    rights.set_readonly(false);
    std::fs::set_permissions(&file, rights).unwrap();
    assert!(core.set("a", "x").ok);
    core.check_all();
}

#[test]
fn creating_with_these_very_letters() {
    let bench = Bench::new("create-as");
    bench.write("Kitchen/Tea.md", "old");
    let mut core = bench.ready();
    for (id, text) in [
        ("Synced/Tea", "# Another title\r\n\r\nNo date.  \r\n"),
        ("empty", ""),
        ("front", "---\nread: true\n---\nHello"),
        ("bom", "\u{feff}# Hi\n\n\n"),
    ] {
        let saved = core.create_as(id, text).unwrap();
        assert_eq!(saved.id, id);
        assert_eq!(bench.read(&format!("{id}.md")).unwrap(), text, "{id}");
        let undone = crate::changes::undo(&mut core, &[saved.change.unwrap()]).unwrap();
        assert!(undone.refused.is_empty());
        assert_eq!(bench.read(&format!("{id}.md")), None);
        assert_eq!(core.create_as(id, text).unwrap().id, id, "once more");
    }
    let mut code = |id: &str| core.create_as(id, "x").unwrap_err().code;
    assert_eq!(code("kitchen/tea"), Code::Taken);
    for bad in [
        "",
        "..",
        "a/../b",
        ".minna/parts",
        "agents",
        "NUL",
        "a.",
        "a:b",
    ] {
        assert_eq!(code(bad), Code::Name, "{bad:?}");
    }
    // Just written by somebody else, and not met yet.
    bench.write("quick.md", "theirs");
    assert_eq!(code("quick"), Code::Taken);
    assert_eq!(bench.read("quick.md").unwrap(), "theirs");
    assert_eq!(bench.read("Kitchen/Tea.md").unwrap(), "old");
}

#[test]
fn creating() {
    let bench = Bench::new("create");
    bench.write("Kitchen/Tea.md", "old");
    let mut core = bench.ready();
    core.test.clock = Some(1_798_000_000_000); // 23 December 2026
    let mut create =
        |folder: &str, text: &str| core.create(folder, text).map(|s| s.id).map_err(|e| e.code);
    assert_eq!(
        create("kitchen", "# Tea\n\nGreen.").unwrap(),
        "Kitchen/Tea 2",
        "as the disk writes the folder"
    );
    assert_eq!(create("", "# What? A/B: \"c\"\n").unwrap(), "What A B c");
    assert_eq!(create("inbox", "").unwrap(), "inbox/Untitled");
    assert_eq!(create("inbox", "").unwrap(), "inbox/Untitled 2");
    assert_eq!(create("a/b/c", "...").unwrap(), "a/b/c/Untitled");
    assert_eq!(create("", "# CON").unwrap(), "Note CON");
    assert_eq!(create("", "# Agents").unwrap(), "Note Agents");
    assert_eq!(create("", &"ö".repeat(500)).unwrap().chars().count(), 40);
    assert_eq!(
        create("Diary", "# 2026-12-22\n").unwrap(),
        "Diary/2026-12-22"
    );
    for bad in [
        "..",
        "a/../..",
        ".minna",
        ".minna/plugins/x",
        "C:",
        "a.",
        "NUL",
    ] {
        assert_eq!(create(bad, "x"), Err(Code::Name), "{bad:?}");
    }
    assert_eq!(
        create("", &"x".repeat(files::LIMIT as usize + 1)),
        Err(Code::Big)
    );
    assert_eq!(
        bench.read("Kitchen/Tea 2.md").unwrap(),
        "---\ndate: 2026-12-23\n---\n# Tea\n\nGreen."
    );
    assert_eq!(bench.read("Diary/2026-12-22.md").unwrap(), "# 2026-12-22\n");
    core.check_all();
}

#[test]
fn removing() {
    let bench = Bench::new("remove");
    bench.write("a.md", "a");
    let mut core = bench.ready();
    let head = core.head_of("a");
    bench.write("a.md", "theirs");
    let refused = core.remove("a", head).unwrap().unwrap_err();
    assert_eq!(
        (refused.ok, refused.text),
        (false, Some(Some("theirs".into())))
    );
    assert_eq!(bench.read("a.md").unwrap(), "theirs");
    let note = core.note("a");
    core.take_events(By::App).unwrap();
    let change = core.remove("a", refused.head).unwrap().unwrap();
    assert_eq!(
        core.change_of(core.state(note).unwrap().1)
            .unwrap()
            .to_string(),
        change
    );
    assert_eq!(
        (bench.read("a.md"), core.files.contains_key("a.md")),
        (None, false)
    );
    let event = core.take_events(By::App).unwrap().remove(0);
    assert_eq!(
        (event.removed, event.notes.len()),
        (vec!["a".to_string()], 0)
    );
    core.check_all();
}

#[test]
fn renaming() {
    let bench = Bench::new("rename");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let mut core = bench.ready();
    assert_eq!(core.rename("a", "B").unwrap_err().code, Code::Taken);
    std::fs::write(bench.root().join("unseen.md"), "unseen").unwrap();
    assert_eq!(core.rename("a", "unseen").unwrap_err().code, Code::Taken);
    assert_eq!(bench.read("unseen.md").unwrap(), "unseen");
    assert_eq!(core.rename("x", "y").unwrap_err().code, Code::Missing);
    for bad in ["../a", "a:b", "CON", "", "a.", ".minna/x"] {
        assert_eq!(
            core.rename("a", bad).unwrap_err().code,
            Code::Name,
            "{bad:?}"
        );
    }
    let answer = core.rename("a", "New folder/A").unwrap();
    assert_eq!(answer.id, "New folder/A");
    assert_eq!(
        core.rename("New folder/A", "new FOLDER/a").unwrap().id,
        "new FOLDER/a"
    );
    core.rename("new FOLDER/a", "New folder/a").unwrap();
    let same = core.rename("New folder/a", "New folder/a").unwrap();
    assert_eq!(same.change, "");
    // Edited by somebody else a moment ago: recorded, then moved.
    bench.write("b.md", "theirs");
    core.rename("b", "c").unwrap();
    assert_eq!(core.text("c"), "theirs");
    core.check_all();
}

#[test]
fn own_files_are_written_but_are_no_notes() {
    let bench = Bench::new("own");
    bench.write("a.md", "a");
    let mut core = bench.ready();
    let made = core
        .write(".minna/data/atlas/places.json", 0, "{}")
        .unwrap();
    assert!(made.ok && made.id == ".minna/data/atlas/places.json");
    assert_eq!(bench.read(".minna/data/atlas/places.json").unwrap(), "{}");
    let event = core.take_events(By::App).unwrap().remove(0);
    assert_eq!(
        (event.files, event.notes.len()),
        (vec![".minna/data/atlas/places.json".to_string()], 0)
    );
    let next = core
        .write(".minna/data/atlas/places.json", made.head, "{\"a\":1}")
        .unwrap();
    assert_ne!(next.change, made.change);
    assert!(
        !core
            .write(".minna/data/atlas/places.json", 0, "x")
            .unwrap()
            .ok
    );
    for bad in [
        ".minna/plugins/x/main",
        ".minna/tmp/x",
        ".minna/../x",
        ".minna/data/../../x",
    ] {
        assert_eq!(
            core.write(bad, 0, "x").unwrap_err().code,
            Code::Name,
            "{bad:?}"
        );
    }
    assert_eq!(notes(&core.db).unwrap().len(), 1);
    core.check_all();
}

#[test]
fn texts_come_in_order_and_unread_ones_are_named() {
    let bench = Bench::new("texts");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let mut core = bench.open();
    let ids = ["b", "none", "A"].map(String::from);
    core.plan(&Default::default(), 1).unwrap();
    let (all, unread) = texts(&core.db, &ids).unwrap();
    assert_eq!((all, unread.len()), (vec![None, None, None], 2));
    let plan = core.plan_unread(&unread);
    let got = plan.read();
    core.take_in(plan, got, false).unwrap();
    let (all, unread) = texts(&core.db, &ids).unwrap();
    let all: Vec<_> = all.into_iter().map(|t| t.map(|t| (t.id, t.text))).collect();
    let told = |s: &str| Some((s.to_string(), s.to_string()));
    assert_eq!((all, unread.len()), (vec![told("b"), None, told("a")], 0));
    assert_eq!(core.authors(core.note("a")), ["found"]);
    let many = vec!["a".to_string(); 1001];
    assert_eq!(texts(&core.db, &many).unwrap_err().code, Code::Big);
}

#[test]
fn dates_are_added_where_they_belong() {
    assert_eq!(with_date("a", "D"), "---\ndate: D\n---\na");
    assert_eq!(with_date("a\r\nb", "D"), "---\r\ndate: D\r\n---\r\na\r\nb");
}

#[test]
fn links_are_written_as_they_were() {
    let none: &[String] = &[];
    let names = Names::of(
        [
            ("The house/New name.md", none),
            ("x/Twin.md", none),
            ("y/Twin.md", none),
        ]
        .into_iter(),
    );
    let link = |written: &str, to: &str, me: &str, relative: bool| {
        write_link(written, to, me, relative, &names)
    };
    assert_eq!(link("Old", "The house/New name", "a", false), "New name");
    assert_eq!(
        link("Old", "x/Twin", "a", false),
        "x/Twin",
        "a name that two have needs its folder"
    );
    assert_eq!(
        link("The house/Old", "The house/New name", "a", false),
        "The house/New name"
    );
    assert_eq!(
        link("The house/Old.md", "The house/New name", "a", false),
        "The house/New name.md"
    );
    assert_eq!(
        link("Old.md", "The house/New name", "The house/me", true),
        "New%20name.md"
    );
    assert_eq!(
        link("../The%20house/Old.md", "The house/New name", "x/me", true),
        "../The%20house/New%20name.md"
    );
    assert_eq!(
        link("Old.md", "The house/New name", "a/b/me", true),
        "../../The%20house/New%20name.md"
    );
}

#[test]
fn references_follow_a_rename() {
    let bench = Bench::new("references");
    bench.write(
        "The house/Boiler.md",
        "# Boiler\nSee [paint](Paint%20colours.md) and ![x](drawings/b.svg), and [[Boiler]].\n",
    );
    bench.write(
        "The house/Paint colours.md",
        "---\nnear: Boiler, The house/Boiler\n---\n# Paint\n",
    );
    bench.write("The house/drawings/b.svg", "<svg/>");
    bench.write("Diary/2026-12-01.md", "Cold. [[The house/Boiler]] again, [here](../The%20house/Boiler.md#part) and `[[Boiler]]`.\n");
    bench.write("Other.md", "Nothing about it. [[Paint colours]]\n");
    bench.write(
        ".minna/index.md",
        "# Index\n- Boiler: E4 [[The house/Boiler]] \"again\"\n- Heating: see Boiler\n",
    );
    let mut core = bench.ready();
    let near = |core: &Core, id: &str| {
        let all = notes(&core.db).unwrap();
        all.into_iter().find(|n| n.id == id).unwrap().near
    };
    assert_eq!(near(&core, "Diary/2026-12-01"), ["The house/Boiler"]);
    let before = bench.read("Other.md");
    let paint_before = core.text("The house/Paint colours");

    let done = core
        .rename("the house/boiler", "Heat/Boiler service")
        .unwrap();
    assert_eq!(done.id, "Heat/Boiler service");
    assert_eq!(done.left, [""; 0]);
    let mut updated = done.updated.clone();
    updated.sort();
    assert_eq!(
        updated,
        [
            ".minna/index",
            "Diary/2026-12-01",
            "Heat/Boiler service",
            "The house/Paint colours"
        ]
    );
    let text = |path: &str| bench.read(path).unwrap();
    assert_eq!(
        text("Diary/2026-12-01.md"),
        "Cold. [[Heat/Boiler service]] again, [here](../Heat/Boiler%20service.md#part) and `[[Boiler service]]`.\n"
    );
    assert!(
        text(".minna/index.md")
            .contains("[[Heat/Boiler service]] \"again\"\n- Heating: see Boiler")
    );
    assert!(
        text("The house/Paint colours.md").contains("near: Boiler service, Heat/Boiler service")
    );
    assert_eq!(
        text("Heat/Boiler service.md"),
        "# Boiler\nSee [paint](../The%20house/Paint%20colours.md) and ![x](../The%20house/drawings/b.svg), and [[Boiler service]].\n"
    );
    assert_eq!(bench.read("Other.md"), before);
    core.check_all();

    // One change: undone together, and done again.
    let undone = crate::changes::undo(&mut core, std::slice::from_ref(&done.change)).unwrap();
    assert_eq!(undone.refused, []);
    assert_eq!(core.text("The house/Paint colours"), paint_before);
    assert!(text("The house/Boiler.md").contains("(Paint%20colours.md)"));
    assert_eq!(bench.read("Heat/Boiler service.md"), None);
    core.check_all();
}

#[test]
fn a_name_that_would_break_a_list_is_left_to_the_earlier_name() {
    let bench = Bench::new("comma");
    bench.write("a.md", "# A\n");
    bench.write("b.md", "---\nnear: a, c\n---\n# B\n");
    bench.write("c.md", "# C\n");
    let mut core = bench.ready();
    let done = core.rename("a", "salt, pepper").unwrap();
    let all = notes(&core.db).unwrap();
    let b = all.iter().find(|n| n.id == "b").unwrap();
    // However it was written, it leads there still.
    assert_eq!(
        b.near,
        ["salt, pepper", "c"],
        "{done:?} {:?}",
        bench.read("b.md")
    );
    core.check_all();
}

#[cfg(windows)]
#[test]
fn a_reference_in_a_held_file_is_left() {
    let bench = Bench::new("left");
    bench.write("a.md", "# A\n");
    bench.write("b.md", "[[a]]\n");
    let mut core = bench.ready();
    let held = bench.hold("b.md", 1);
    let done = core.rename("a", "x").unwrap();
    assert_eq!((done.updated.len(), done.left), (0, vec!["b".to_string()]));
    drop(held);
    let all = notes(&core.db).unwrap();
    assert_eq!(all.iter().find(|n| n.id == "b").unwrap().near, ["x"]);
    assert_eq!(
        unsaved(&core.db).unwrap(),
        [],
        "our own text is not offered to the person"
    );
}

#[test]
fn a_whole_sitting_is_undone_by_its_first_answer() {
    let bench = Bench::new("undo-sitting");
    bench.write("a.md", "start\n");
    let mut core = bench.ready();
    let first = core.set("a", "start\none").change.unwrap();
    for i in 0..30 {
        let text = format!("{} {i}", core.text("a"));
        core.set("a", &text);
    }
    let undone = crate::changes::undo(&mut core, std::slice::from_ref(&first)).unwrap();
    assert_eq!((undone.done.len(), undone.refused.len()), (1, 0));
    assert_eq!(bench.read("a.md").unwrap(), "start\n");
    let again = crate::changes::undo(&mut core, std::slice::from_ref(&undone.done[0].by)).unwrap();
    assert_eq!(again.done.len(), 1);
    assert!(bench.read("a.md").unwrap().ends_with(" 29"));
    // The same for a new note and its first sitting: no note.
    let made = core.create("", "# New\n").unwrap();
    core.set("New", &(core.text("New") + "more"));
    let before = "SELECT old_gone FROM version ORDER BY id DESC LIMIT 1";
    assert_eq!(core.count(before), 1, "before it there was no note");
    crate::changes::undo(&mut core, &[made.change.unwrap()]).unwrap();
    assert_eq!(bench.read("New.md"), None);
    core.check_all();
}

/// A save was refused, and before the person has answered, the app itself writes in the same note.
#[test]
fn a_refused_text_survives_a_rename_and_an_undo() {
    let bench = Bench::new("refused-survives");
    bench.write("a.md", "# A\n");
    bench.write("b.md", "[[a]]\n");
    let mut core = bench.ready();
    let base = core.head_of("b");
    bench.write("b.md", "[[a]] theirs\n");
    assert!(!core.write("b", base, "[[a]] mine\n").unwrap().ok);
    let kept = |core: &Core| -> Vec<String> {
        unsaved(&core.db)
            .unwrap()
            .into_iter()
            .map(|u| u.text)
            .collect()
    };
    assert_eq!(kept(&core), ["[[a]] mine\n"]);
    let done = core.rename("a", "x").unwrap();
    assert_eq!(bench.read("b.md").unwrap(), "[[x]] theirs\n");
    assert_eq!(kept(&core), ["[[a]] mine\n"]);
    crate::changes::undo(&mut core, &[done.change]).unwrap();
    assert_eq!(bench.read("b.md").unwrap(), "[[a]] theirs\n");
    assert_eq!(kept(&core), ["[[a]] mine\n"]);
    // The page's next one for the note takes its place, as before.
    assert!(core.set("b", "[[a]] both\n").ok);
    assert_eq!(kept(&core), [""; 0]);
    core.check_all();
}

#[test]
fn pictures_are_saved_beside_the_note() {
    let bench = Bench::new("save-picture");
    bench.write("The house/A.md", "a");
    bench.write("top.md", "t");
    bench.write("x/c.md", "c");
    let mut core = bench.ready();
    let at = 1_766_400_000_000;
    core.test.clock = Some(at);
    let day = store::day(&core.db, at / 1000).unwrap();
    let png = b"\x89PNG\r\n\x1a\nabc";
    let on_disk = |path: &str| std::fs::read(bench.root().join(path)).unwrap();

    // Never in the place of another, whoever made it. The note's name in any capitals.
    assert_eq!(
        core.save_picture("the HOUSE/a", png).unwrap(),
        format!("pictures/{day}.png")
    );
    bench.write(&format!("The house/pictures/{day}-2.png"), "theirs");
    let link = core.save_picture("The house/A", png).unwrap();
    assert_eq!(link, format!("pictures/{day}-3.png"));
    assert_eq!(on_disk(&format!("The house/{link}")), png);
    assert_eq!(
        on_disk(&format!("The house/pictures/{day}-2.png")),
        b"theirs"
    );
    assert_eq!(
        core.save_picture("top", b"GIF89a..").unwrap(),
        format!("pictures/{day}.gif")
    );
    assert!(
        core.save_picture("top", b"\xff\xd8\xff\xe0")
            .unwrap()
            .ends_with(".jpg")
    );
    assert!(
        core.save_picture("top", b"RIFF\x01\x02\x03\x04WEBPVP8 ")
            .unwrap()
            .ends_with(".webp")
    );
    assert!(
        files::picture(&core.root, "The house/A", &link)
            .unwrap()
            .starts_with("data:image/png;base64,")
    );

    // One on a page belongs to no note.
    let on_page = core.save_picture("", png).unwrap();
    assert_eq!(on_page, format!("pictures/{day}.png"));
    assert!(files::picture(&core.root, "", &on_page).is_some());

    // The link follows when the note moves.
    let head = core.head_of("The house/A");
    core.write("The house/A", head, &format!("![]({link})"))
        .unwrap();
    core.rename("The house/A", "z/B").unwrap();
    let text = core.text("z/B");
    let moved = format::parse("z/B", &text, "").note.picture.unwrap().link;
    assert!(
        files::picture(&core.root, "z/B", &moved).is_some(),
        "{text}"
    );

    let mut code = |note: &str, bytes: &[u8]| core.save_picture(note, bytes).unwrap_err().code;
    for bad in [
        &b""[..],
        b"<svg>",
        b"MZ",
        b"\x89PNG",
        b"RIFFxxxxWAVE",
        b"x\x89PNG\r\n\x1a\n",
    ] {
        assert_eq!(code("top", bad), Code::Name);
    }
    let mut big = png.to_vec();
    big.resize((10 << 20) + 1, 0);
    assert_eq!(code("top", &big), Code::Big);
    assert_eq!(code("nobody", png), Code::Missing);
    assert_eq!(code("../top", png), Code::Missing);
    assert_eq!(code(".minna/AGENTS", png), Code::Name);

    // `pictures` that leads out of the folder, or somewhere else in it.
    let out = bench.base.join("out");
    std::fs::create_dir_all(&out).unwrap();
    bench.junction("x/pictures", &out);
    assert_eq!(code("x/c", png), Code::Name);
    assert_eq!(std::fs::read_dir(&out).unwrap().count(), 0);
    let tmp = std::fs::read_dir(bench.root().join(".minna/tmp")).unwrap();
    assert_eq!(tmp.count(), 0, "nothing is left behind");
}

#[test]
fn a_new_note_is_kept_while_the_folder_is_away() {
    let bench = Bench::new("create-away");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let mut core = bench.ready();
    let away = bench.base.join("away");
    std::fs::rename(bench.root(), &away).unwrap();
    for _ in 0..3 {
        let error = core.create("inbox", "# Tea\nGreen.").unwrap_err();
        assert_eq!(error.code, Code::Folder);
    }
    let kept = unsaved(&core.db).unwrap();
    assert_eq!(kept.len(), 1);
    assert!(kept[0].text.ends_with("# Tea\nGreen.") && kept[0].id.is_none());
    std::fs::rename(&away, bench.root()).unwrap();
    // The page tries again, or the program is started again.
    if core.create("inbox", "# Tea\nGreen.").unwrap().ok {
        assert_eq!(unsaved(&core.db).unwrap(), []);
    }
    std::fs::rename(bench.root(), &away).unwrap();
    core.create("inbox", "# Coffee").unwrap_err();
    std::fs::rename(&away, bench.root()).unwrap();
    drop(core);
    let core = bench.ready();
    assert!(core.text("inbox/Coffee").ends_with("# Coffee"));
    assert_eq!(unsaved(&core.db).unwrap(), []);
}

#[test]
fn the_capitals_of_a_folder() {
    let bench = Bench::new("folder-capitals");
    for name in ["A/One.md", "A/Two.md", "A/deep/Three.md", "Ab/Four.md"] {
        bench.write(name, format!("text of {name}"));
    }
    bench.write("links.md", "[[A/One]]");
    let mut core = bench.ready();
    let ids = |core: &Core| -> Vec<String> {
        let all = crate::edit::notes(&core.db).unwrap();
        all.into_iter().map(|n| n.id).collect()
    };
    let before = ids(&core);
    let renamed = core.rename("A/One", "a/one").unwrap();
    assert_eq!(renamed.id, "a/one");
    let after = ["a/deep/Three", "a/one", "a/Two", "Ab/Four", "links"];
    assert_eq!(ids(&core), after);
    assert_eq!(core.authors(core.note("a/two")), ["user", "found"]);
    assert_eq!(core.text("links"), "[[A/One]]", "it still leads there");
    // The page is told of all of them, and nobody else is said to have done it.
    let told = core.take_events(crate::types::By::App).unwrap();
    assert_eq!(told[0].renamed.len(), 3);
    core.look_now().unwrap();
    assert!(
        core.take_events(crate::types::By::Outside)
            .unwrap()
            .is_empty()
    );
    core.check_all();
    let undone = crate::changes::undo(&mut core, &[renamed.change]).unwrap();
    assert_eq!((undone.done.len(), undone.refused.len()), (1, 0));
    assert_eq!(ids(&core), before);
    assert_eq!(core.text("links"), "[[A/One]]");
    core.check_all();
    assert_eq!(core.rename("A/One", "A/One").unwrap().change, "");
}

#[test]
fn parts_that_met_a_conflict_are_not_offered_as_a_text() {
    let bench = Bench::new("parts-conflict");
    bench.write("a/n.md", "1");
    bench.write(".minna/parts.md", "## A\nid: a\nfolders: a\n");
    let mut core = bench.ready();
    assert!(!core.set_parts(1_000_000, &[]).unwrap().ok);
    assert_eq!(unsaved(&core.db).unwrap(), []);
}
