use super::*;
use std::sync::atomic::{AtomicU32, Ordering};

/// Things only tests set.
#[derive(Default)]
pub struct Test {
    /// Milliseconds since 1970, instead of the real clock.
    pub clock: Option<i64>,
    /// The program "dies" after this step of a save. 4: between the two moves of the swap.
    pub stop: u8,
    /// Another program does this just before step `out_at`. None: removes the file.
    pub out_at: u8,
    pub out: Option<Option<&'static str>>,
}

impl Test {
    pub fn step(&mut self, step: u8, root: &Path, path: &str) -> R<()> {
        if self.out_at == step + 1
            && let Some(out) = self.out.take()
        {
            let full = root.join(path);
            let _ = match out {
                Some(text) => fs::write(full, text),
                None => fs::rename(full, root.join(format!(".minna/taken-{step}"))),
            };
        }
        if self.stop == step {
            return Err(fail(Code::Inside, "stopped"));
        }
        Ok(())
    }
}

/// A folder of notes and a place for databases, in a new directory under `target/bench` that is removed afterwards.
pub struct Bench {
    pub base: PathBuf,
}

impl Bench {
    pub fn new(name: &str) -> Bench {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("bench")
            .join(format!("{name}-{}-{n}", std::process::id()));
        fs::create_dir_all(base.join("notes")).unwrap();
        Bench { base }
    }
    pub fn root(&self) -> PathBuf {
        self.base.join("notes")
    }
    pub fn data(&self) -> PathBuf {
        self.base.join("data")
    }
    /// Opened, nothing looked at.
    pub fn open(&self) -> Core {
        store::open(&self.data(), &self.root()).unwrap()
    }
    /// Opened, and the first reading done.
    pub fn ready(&self) -> Core {
        let mut core = self.open();
        core.recover().unwrap();
        while core.look_once().1 {}
        core.set_indexed().unwrap();
        core.take_events(By::Index).unwrap();
        core
    }
    pub fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        let full = self.root().join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, text).unwrap();
    }
    pub fn read(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.root().join(path)).ok()
    }
    pub fn rename(&self, from: &str, to: &str) {
        let to = self.root().join(to);
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::rename(self.root().join(from), to).unwrap();
    }
    pub fn take_out(&self, path: &str) {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        fs::rename(self.root().join(path), self.base.join(format!("out-{n}"))).unwrap();
    }
    #[cfg(windows)]
    pub fn junction(&self, name: &str, target: &Path) {
        let tidy = |p: &Path| p.to_string_lossy().replace('/', "\\");
        let made = std::process::Command::new("cmd")
            .args([
                "/c",
                "mklink",
                "/J",
                &tidy(&self.root().join(name)),
                &tidy(target),
            ])
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
    }
    #[cfg(not(windows))]
    pub fn junction(&self, name: &str, target: &Path) {
        std::os::unix::fs::symlink(target, self.root().join(name)).unwrap();
    }
}

impl Drop for Bench {
    fn drop(&mut self) {
        // Kept when a test fails, to look at.
        if !std::thread::panicking() {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
}

/// One version, as history tells it. Newest first from `Core::versions`.
#[derive(Debug, Clone, PartialEq)]
pub struct Told {
    pub version: i64,
    pub change: i64,
    pub run: i64,
    pub author: String,
    pub state: State,
}

impl Core {
    /// (look again, more to read), without waiting for files to settle.
    pub fn look_once(&mut self) -> (bool, bool) {
        let plan = self.plan(&Default::default(), crate::look::BATCH).unwrap();
        let more = plan.more;
        let got = plan.read();
        (self.take_in(plan, got, false).unwrap(), more)
    }
    pub fn note(&self, id: &str) -> i64 {
        self.files
            .get(&key(&names::path(id)))
            .unwrap_or_else(|| panic!("no {id}"))
            .id
    }
    pub fn text(&self, id: &str) -> String {
        files::decode(&self.state(self.note(id)).unwrap().0.content)
            .unwrap()
            .0
    }
    pub fn head_of(&self, id: &str) -> i64 {
        self.state(self.note(id)).unwrap().1
    }
    pub fn set(&mut self, id: &str, text: &str) -> crate::types::Saved {
        self.write(id, self.head_of(id), text).unwrap()
    }
    pub fn versions(&self, note: i64) -> Vec<Told> {
        let mut state = self.state(note).unwrap().0;
        let mut query = self
            .db
            .prepare("SELECT id,change,run,author,old_path,old_gone,pre,suf,mid FROM version WHERE note=? ORDER BY id DESC")
            .unwrap();
        let mut rows = query.query([note]).unwrap();
        let mut all = vec![];
        while let Some(r) = rows.next().unwrap() {
            let get = |i: usize| r.get::<_, i64>(i).unwrap();
            let (pre, suf) = (get(6) as usize, get(7) as usize);
            let mid: Vec<u8> = r.get(8).unwrap();
            let content = unpatch(&state.content, pre, suf, &mid).unwrap();
            let path: Option<String> = r.get(4).unwrap();
            let before = State {
                path: path.unwrap_or_else(|| state.path.clone()),
                gone: r.get(5).unwrap(),
                content,
            };
            all.push(Told {
                version: get(0),
                change: get(1),
                run: get(2),
                author: r.get(3).unwrap(),
                state: std::mem::replace(&mut state, before),
            });
        }
        all
    }
    pub fn authors(&self, note: i64) -> Vec<String> {
        self.versions(note).into_iter().map(|v| v.author).collect()
    }
    /// Every text in the history and in `unsaved`.
    pub fn all_texts(&self) -> std::collections::HashSet<Vec<u8>> {
        let ids = |sql: &str| -> Vec<i64> {
            let mut q = self.db.prepare(sql).unwrap();
            q.query_map([], |r| r.get(0))
                .unwrap()
                .map(|x| x.unwrap())
                .collect()
        };
        let mut all: std::collections::HashSet<Vec<u8>> = Default::default();
        for note in ids("SELECT id FROM note WHERE head>0") {
            all.extend(self.versions(note).into_iter().map(|v| v.state.content));
        }
        let mut q = self.db.prepare("SELECT content FROM unsaved").unwrap();
        all.extend(
            q.query_map([], |r| r.get::<_, Vec<u8>>(0))
                .unwrap()
                .map(|x| x.unwrap()),
        );
        all
    }
    /// Memory, database and folder say the same.
    pub fn check_all(&mut self) {
        let listing = files::list(&self.root).unwrap();
        let mut disk: Vec<String> = listing.files.into_iter().map(|f| f.path).collect();
        let mut known: Vec<String> = self.files.values().map(|r| r.path.clone()).collect();
        disk.sort();
        known.sort();
        assert_eq!(disk, known);
        for path in &disk {
            let note = self.files[&key(path)].id;
            let (state, head) = self.state(note).unwrap();
            assert_eq!((&state.path, state.gone), (path, false));
            assert_eq!(
                state.content,
                fs::read(self.root.join(path.replace('/', "\\"))).unwrap(),
                "{path}"
            );
            assert_eq!(head, self.files[&key(path)].head);
            assert_eq!(head, self.versions(note)[0].version);
        }
        let (files, earlier) = (self.files.clone(), self.earlier.clone());
        self.reload().unwrap();
        assert_eq!(files, self.files);
        assert_eq!(earlier, self.earlier);
    }
}

#[test]
fn patches() {
    for (old, new) in [
        ("", ""),
        ("a", ""),
        ("", "a"),
        ("aaa", "aa"),
        ("abcabc", "abc"),
        ("one two", "one 2 two"),
        ("x", "y"),
    ] {
        let (pre, suf, mid) = patch(old.as_bytes(), new.as_bytes());
        assert_eq!(
            unpatch(new.as_bytes(), pre, suf, mid).unwrap(),
            old.as_bytes()
        );
    }
    assert_eq!(unpatch(b"ab", 3, 0, b""), None);
    assert_eq!(unpatch(b"ab", 0, 3, b""), None);
}

const MINE: &str = "MY NEW WORDS";

/// The whole of the spike's test, on the real core: a stop after every step, another program at every moment, a change while
/// closed, and a second stop during recovery.
#[test]
fn no_text_is_lost_whenever_the_program_stops() {
    let mut cases = vec![];
    for create in [false, true] {
        for stop in 0..=6u8 {
            for out_at in 0..=7u8 {
                for out in [Some("THEIRS"), None] {
                    for after in 0..3u8 {
                        for again in [0u8, 3, 4, 5] {
                            cases.push((create, stop, out_at, out, after, again));
                        }
                    }
                }
            }
        }
    }
    assert_eq!(cases.len(), 2688);
    let next = std::sync::atomic::AtomicUsize::new(0);
    let bad = std::sync::Mutex::new(vec![]);
    std::thread::scope(|s| {
        for _ in 0..8 {
            s.spawn(|| {
                while let Some(case) = cases.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let wrong = crash(*case);
                    if !wrong.is_empty() {
                        bad.lock().unwrap().push(format!("{case:?}: {wrong:?}"));
                    }
                }
            });
        }
    });
    let bad = bad.into_inner().unwrap();
    assert!(
        bad.is_empty(),
        "{} bad\n{}",
        bad.len(),
        bad[..bad.len().min(25)].join("\n")
    );
}

type Case = (bool, u8, u8, Option<&'static str>, u8, u8);

fn crash((create, stop, out_at, out, after, again): Case) -> Vec<&'static str> {
    let bench = Bench::new("crash");
    if !create {
        bench.write("n.md", "BASE");
    }
    let mut core = bench.ready();
    let note = (!create).then(|| core.note("n"));
    let base = if create { 0 } else { core.head_of("n") };
    core.test = Test {
        stop,
        out_at,
        out: (out_at > 0).then_some(out),
        ..Test::default()
    };
    let to = State {
        path: "n.md".into(),
        gone: false,
        content: MINE.into(),
    };
    let _ = core.put(Put {
        note,
        base,
        to: &to,
        author: Author::User,
        part_of: None,
        undoes: None,
    });
    let acted = out_at > 0 && core.test.out.is_none();
    drop(core);

    let ran = bench.read("n.md");
    if after == 1 {
        bench.write("n.md", "LATER");
    } else if after == 2 && ran.is_some() {
        bench.take_out("n.md");
    }
    let mut core = bench.open();
    core.test.stop = again;
    let _ = core.recover();
    drop(core);
    let mut core = bench.open();
    core.recover().unwrap();
    core.look_now().unwrap();

    let have = core.all_texts();
    let has = |t: &str| have.contains(t.as_bytes());
    let end = bench.read("n.md");
    let mut wrong = vec![];
    if !has(MINE) {
        wrong.push("mine lost");
    }
    if !create && !has("BASE") {
        wrong.push("base lost");
    }
    let unseen = after != 0 && ran.as_deref() == Some("THEIRS");
    if acted && out.is_some() && !has("THEIRS") && !unseen {
        wrong.push("theirs lost");
    }
    if after == 1 && !has("LATER") {
        wrong.push("later lost");
    }
    let notes: Vec<i64> = {
        let mut q = core
            .db
            .prepare("SELECT DISTINCT note FROM version")
            .unwrap();
        q.query_map([], |r| r.get(0))
            .unwrap()
            .map(|x| x.unwrap())
            .collect()
    };
    for v in notes
        .into_iter()
        .flat_map(|n| core.versions(n))
        .filter(|v| !v.state.gone)
    {
        if (v.state.content == MINE.as_bytes()) != (v.author == "user") {
            wrong.push("wrong author");
        }
    }
    if end.is_none() && !(out.is_none() && acted) && after != 2 {
        wrong.push("no file");
    }
    let known = core.files.get("n.md").map(|_| core.text("n"));
    if end != known {
        wrong.push("disk and database differ");
    }
    core.check_all();
    wrong
}

#[test]
fn many_saves_are_one_version_and_one_change() {
    let bench = Bench::new("sitting");
    bench.write("a.md", "start\n");
    let mut core = bench.ready();
    let mut now = 1_766_000_000_000;
    core.test.clock = Some(now);
    let first = core.set("a", "start\n1");
    let change = first.change.clone().unwrap();
    let mut heads = vec![first.head];
    let mut text = "start\n1".to_string();
    for i in 0..200 {
        now += 15_000;
        core.test.clock = Some(now);
        text.push_str(&format!(" word{i}"));
        let saved = core.set("a", &text);
        assert_eq!(
            saved.change.as_ref(),
            Some(&change),
            "the id for undo stays"
        );
        assert!(!heads.contains(&saved.head), "the head is always new");
        heads.push(saved.head);
    }
    let versions = core.versions(core.note("a"));
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0].change.to_string(), change);
    assert_eq!(versions[1].state.content, b"start\n");
    // An old head is a conflict, never a save over newer text.
    assert!(!core.write("a", heads[3], "old page").unwrap().ok);
    assert_eq!(core.text("a"), text);

    // The same text: no version, nothing to undo.
    let same = core.set("a", &text);
    assert_eq!(
        (same.head, same.change.as_deref()),
        (*heads.last().unwrap(), Some(""))
    );

    // Much taken away, a pause, somebody else in between, and a rename: each begins a new version.
    let next = |core: &mut Core, text: &str| core.set("a", text).change.unwrap();
    let second = next(&mut core, "short");
    assert_ne!(second, change);
    core.test.clock = Some(now + 11 * 60_000);
    let third = next(&mut core, "short, later");
    assert_ne!(third, second);
    bench.write("a.md", "theirs");
    core.look_now().unwrap();
    let fourth = next(&mut core, "theirs, mine");
    assert_ne!(fourth, third);
    let renamed = core.rename("a", "b").unwrap();
    assert_ne!(renamed.change, fourth);
    let fifth = core.set("b", "theirs, mine!").change.unwrap();
    assert_ne!(fifth, renamed.change);
    core.check_all();
}

/// Words are taken away a few at a time, and somebody writes for hours without a pause.
#[test]
fn a_sitting_never_hides_much_text() {
    let bench = Bench::new("long-sitting");
    bench.write("a.md", "old\n");
    let mut core = bench.ready();
    let mut now = 1_766_000_000_000;
    let mut text = "old\n".to_string();
    let mut save = |core: &mut Core, text: &str, seconds: i64| {
        now += seconds * 1000;
        core.test.clock = Some(now);
        assert!(core.set("a", text).ok);
        let all = core.versions(core.note("a"));
        all.into_iter().map(|v| v.state.content).collect::<Vec<_>>()
    };
    for i in 0..40 {
        text += &format!("Sentence {i} that the person thought about and wrote. ");
        assert_eq!(save(&mut core, &text, 5).len(), 2);
    }
    let whole = text.clone();
    while text.len() > 100 {
        text.truncate(text.len() - 60);
        let kept = save(&mut core, &text, 5);
        let longest = kept.iter().map(Vec::len).max().unwrap();
        assert!(whole.len() - longest < 200, "{longest} of {}", whole.len());
    }
    // Ever longer, and never quiet for ten minutes: at least a version an hour.
    let before = core.versions(core.note("a")).len();
    for i in 0..3 * 60 {
        text += &format!("{i} ");
        save(&mut core, &text, 60);
    }
    assert_eq!(core.versions(core.note("a")).len(), before + 3);
    core.check_all();
}

#[test]
fn a_new_note_and_its_first_sitting_are_one_change() {
    let bench = Bench::new("new-sitting");
    let mut core = bench.ready();
    let made = core.create("inbox", "# Tea\n").unwrap();
    let text = core.text("inbox/Tea") + "Green.";
    let saved = core.set("inbox/Tea", &text);
    assert_eq!(saved.change, made.change);
    let versions = core.versions(core.note("inbox/Tea"));
    assert_eq!(versions.len(), 1);
    let gone: bool = core
        .db
        .query_row(
            "SELECT old_gone FROM version WHERE author='user'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(gone, "before it there was no note");
}

#[test]
fn a_failed_transaction_leaves_memory_as_the_database() {
    let bench = Bench::new("rollback");
    bench.write("a.md", "a");
    let mut core = bench.ready();
    let note = core.note("a");
    let to = State {
        path: "b.md".into(),
        gone: false,
        content: b"x".to_vec(),
    };
    let result: R<()> = core.within(|c| {
        c.record(
            Put {
                note: Some(note),
                base: 0,
                to: &to,
                author: Author::User,
                part_of: None,
                undoes: None,
            },
            UNSURE,
        )?;
        Err(fail(Code::Full, "test"))
    });
    assert_eq!(result.unwrap_err().code, Code::Full);
    core.check_all();
    assert_eq!(core.take_events(By::App).unwrap(), []);
}

#[test]
fn earlier_names_belong_to_the_last_one_who_had_them() {
    let bench = Bench::new("earlier");
    bench.write("a.md", "one");
    bench.write("r.md", "two");
    let mut core = bench.ready();
    let was = |core: &Core, id: &str| core.files[&names::path(id)].was.clone();
    core.rename("a", "b").unwrap();
    core.rename("b", "c").unwrap();
    assert_eq!(was(&core, "c"), ["a.md", "b.md"]);
    core.rename("r", "a").unwrap();
    assert_eq!(
        (was(&core, "c"), was(&core, "a")),
        (vec!["b.md".to_string()], vec!["r.md".into()])
    );
    core.rename("a", "d").unwrap();
    assert_eq!(was(&core, "d"), ["r.md", "a.md"]);
    assert_eq!(core.names.resolve("a"), Some("d"));
    core.rename("c", "b").unwrap();
    assert_eq!(was(&core, "b"), ["c.md"]);
    core.check_all();
}

#[test]
fn questions_keep_their_ids() {
    let bench = Bench::new("questions");
    bench.write("a.md", "x");
    let mut core = bench.ready();
    let note = core.note("a");
    let q = |front: &str, back: &str, at: usize| Question {
        front: front.into(),
        back: back.into(),
        at: Some([at, at + 1]),
        ..Question::default()
    };
    let mut set = |all: &[Question]| -> Vec<i64> {
        core.within(|c| c.keep_questions(note, all.to_vec()))
            .unwrap();
        let mut query = core
            .db
            .prepare("SELECT id FROM question WHERE gone=0 ORDER BY info->>'$.at[0]'")
            .unwrap();
        query
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|x| x.unwrap())
            .collect()
    };
    let ids = set(&[q("uno", "1", 0), q("due", "2", 10), q("tre", "3", 20)]);
    // Moved around, an answer reworded, a front reworded in place, one added.
    assert_eq!(
        set(&[q("tre", "3", 0), q("uno", "one", 10), q("DUE", "2", 20)]),
        [ids[2], ids[0], ids[1]]
    );
    let more = set(&[
        q("quattro", "4", 0),
        q("uno", "one", 10),
        q("DUE", "2", 20),
        q("tre", "3", 30),
    ]);
    assert_eq!(more[1..], [ids[0], ids[1], ids[2]]);
    // Another question in the same place is another question.
    let other = set(&[
        q("quattro", "4", 0),
        q("uno", "one", 10),
        q("cinque", "5", 20),
        q("tre", "3", 30),
    ]);
    assert_ne!(other[2], ids[1]);
    // Gone, and back again with its reviews.
    set(&[]);
    assert_eq!(set(&[q("tre", "3", 0), q("DUE", "2", 5)]), [ids[2], ids[1]]);
    // The same front twice: two questions.
    let twice = set(&[q("tre", "3", 0), q("tre", "drei", 5)]);
    assert!(twice[0] == ids[2] && twice[1] != ids[2]);
}

/// Two computers, or two people on one, with a database each: their rows have the same numbers.
#[test]
fn two_of_us_on_one_folder_do_not_mix_the_notes() {
    let bench = Bench::new("two");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let mut one = bench.ready();
    let mut two = store::open(&bench.base.join("data-2"), &bench.root()).unwrap();
    while two.look_once().1 {}
    two.set_indexed().unwrap();
    for core in [&mut one, &mut two] {
        core.test.stop = 3;
    }
    let head = (one.head_of("a"), two.head_of("b"));
    one.write("a", head.0, "text of a").unwrap_err();
    two.write("b", head.1, "text of b").unwrap_err();
    // The first one starts again while the other one is saving.
    drop(one);
    let mut one = bench.open();
    one.recover().unwrap();
    assert_eq!(bench.read("a.md").unwrap(), "text of a");
    drop(two);
    let mut two = store::open(&bench.base.join("data-2"), &bench.root()).unwrap();
    assert!(there(&two.tmp(1, "new")), "only one's own are tidied away");
    two.recover().unwrap();
    assert_eq!(bench.read("b.md").unwrap(), "text of b");
}

#[test]
fn a_folder_without_its_minna_is_known_again() {
    let bench = Bench::new("known");
    bench.write("a.md", "one");
    let mut core = bench.ready();
    core.set("a", "two");
    core.hold("a.md", Some(b""), b"typed", true).unwrap();
    let id = core.folder_id.clone();
    drop(core);
    bench.take_out(".minna");
    let core = bench.ready();
    assert_eq!(core.folder_id, id);
    assert_eq!(core.versions(core.note("a")).len(), 2);
    assert!(core.all_texts().contains(&b"typed"[..]));
    drop(core);
    // Another folder has nothing to do with it.
    let other = bench.base.join("other");
    fs::create_dir(&other).unwrap();
    assert_ne!(store::open(&bench.data(), &other).unwrap().folder_id, id);
}

#[test]
fn a_newer_database_and_its_files_are_left_alone() {
    let bench = Bench::new("newer");
    let core = bench.ready();
    let dir = core.dir.clone();
    core.db
        .execute_batch("ALTER TABLE note RENAME COLUMN was TO earlier; PRAGMA user_version=99")
        .unwrap();
    drop(core);
    bench.write(".minna/AGENTS.md", "newer words");
    for marked in [false, true] {
        if marked {
            crate::repair::mark(&dir);
        }
        let Err(error) = store::open(&bench.data(), &bench.root()) else {
            panic!("opened");
        };
        assert_eq!(error.code, Code::Newer);
        assert_eq!(bench.read(".minna/AGENTS.md").unwrap(), "newer words");
        let aside = fs::read_dir(&dir).unwrap().flatten();
        assert!(
            !aside
                .into_iter()
                .any(|e| e.file_name().to_string_lossy().contains("damaged-"))
        );
    }
}

#[test]
fn a_removal_cut_off_before_it_was_recorded_is_the_persons() {
    let bench = Bench::new("cut-off");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let mut core = bench.ready();
    let note = core.note("a");
    core.test.stop = 7;
    core.remove("a", core.head_of("a")).unwrap_err();
    assert_eq!(bench.read("a.md"), None);
    drop(core);
    let core = bench.ready();
    assert!(!core.files.contains_key("a.md"));
    assert_eq!(core.authors(note), ["user", "found"]);
}

#[test]
fn the_newest_of_several_texts_is_saved_at_the_start() {
    let bench = Bench::new("newest");
    bench.write("a.md", "a");
    let mut core = bench.ready();
    core.hold("a.md", Some(b"a"), b"first", false).unwrap();
    // The page was loaded again in between.
    core.told.clear();
    core.hold("a.md", Some(b"a"), b"second", false).unwrap();
    drop(core);
    let core = bench.ready();
    assert_eq!(bench.read("a.md").unwrap(), "second");
    let kept = crate::edit::unsaved(&core.db).unwrap();
    assert_eq!((kept.len(), &*kept[0].text), (1, "first"));
}
