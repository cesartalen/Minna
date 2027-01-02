use super::*;
use crate::{encoding, wait};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

/// Things only tests set.
#[derive(Clone, Default)]
pub struct Test {
    /// Milliseconds since 1970, instead of the real clock.
    pub clock: Option<i64>,
    /// The program "dies" after this step of a save. 4: between the two moves of the swap.
    pub stop: u8,
    /// Another program does this just before step `out_at`. None: removes the file.
    pub out_at: u8,
    pub out: Arc<Mutex<Option<Option<&'static str>>>>,
    /// The disk takes its time before this step, until somebody lets go of the gate.
    pub slow_at: u8,
    pub gate: Arc<Mutex<()>>,
}

impl Test {
    pub fn step(&self, step: u8, root: &Path, path: &str) -> R<()> {
        if self.slow_at == step {
            drop(self.gate.lock());
        }
        if self.out_at == step + 1
            && let Some(out) = self.out.lock().unwrap().take()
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

/// Always the same numbers from the same seed.
pub struct Rng(pub u64);
impl Rng {
    pub fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 8) % n as u64) as usize
    }
    pub fn of<'a, T>(&mut self, all: &'a [T]) -> Option<&'a T> {
        (!all.is_empty()).then(|| &all[self.below(all.len())])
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
    /// Another process of this program, which runs only that test and finds this bench with `given`.
    pub fn process(&self, test: &str) -> std::process::Command {
        let mut run = std::process::Command::new(std::env::current_exe().unwrap());
        run.args([test, "--exact"]).env("MINNA_BENCH", &self.base);
        run
    }
    /// None: nobody has started this process for the test it is in.
    pub fn given() -> Option<std::mem::ManuallyDrop<Bench>> {
        let base = std::env::var_os("MINNA_BENCH")?.into();
        Some(std::mem::ManuallyDrop::new(Bench { base }))
    }
    pub fn root(&self) -> PathBuf {
        self.base.join("notes")
    }
    /// Takes what came from here out of the person's own bin again, and says how many things it was.
    /// The library would leave the small file that tells of each, and reads the whole bin for half a minute.
    #[cfg(windows)]
    pub fn empty_bin(&self) -> usize {
        let name = self.base.file_name().unwrap().to_str().unwrap();
        let ours: Vec<u8> = format!("\\target\\bench\\{name}\\")
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let drive = self.base.ancestors().last().unwrap();
        let people = fs::read_dir(drive.join("$Recycle.Bin")).unwrap();
        let files = people
            .filter_map(|p| fs::read_dir(p.ok()?.path()).ok())
            .flatten()
            .map(|f| f.unwrap().path());
        let mut gone = 0;
        for about in files {
            let file = about.file_name().unwrap().to_string_lossy().into_owned();
            let Some(rest) = file.strip_prefix("$I") else {
                continue;
            };
            if !fs::read(&about).is_ok_and(|b| b.windows(ours.len()).any(|w| w == ours)) {
                continue;
            }
            let it = about.with_file_name(format!("$R{rest}"));
            // A link is removed by itself, and never what it leads to.
            fs::remove_file(&it)
                .or_else(|_| fs::remove_dir(&it))
                .unwrap();
            fs::remove_file(&about).unwrap();
            gone += 1;
        }
        gone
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
    /// Another program has the file open, and lets others do what `share` says: 1 is to read, 2 to write.
    #[cfg(windows)]
    pub fn hold(&self, path: &str, share: u32) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        let mut how = fs::File::options();
        let how = how.read(true).share_mode(share);
        how.open(self.root().join(path)).unwrap()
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
        encoding::decode(&self.state(self.note(id)).unwrap().0.content)
            .unwrap()
            .0
    }
    pub fn head_of(&self, id: &str) -> i64 {
        self.state(self.note(id)).unwrap().1
    }
    /// A save in a sitting that goes on. Again when the computer is so busy that nobody could wait for it, as the page does.
    pub fn set(&mut self, id: &str, text: &str) -> crate::types::Saved {
        self.patiently(|core| {
            let head = core.head_of(id);
            let on = core.change_of(head).ok();
            core.write_on(id, head, text, on)
        })
    }
    /// Again while another program has the file, as the page does. For what then has done nothing.
    pub fn patiently<T>(&mut self, mut run: impl FnMut(&mut Core) -> R<T>) -> T {
        for _ in 0..20 {
            match run(self) {
                Err(e) if e.code == Code::Busy => {
                    over(&self.root);
                    wait::forgive(&self.root);
                    self.finish_late().unwrap();
                }
                result => return result.unwrap(),
            }
        }
        panic!("still busy");
    }
    /// `look_now` until no file was held by somebody else, or did not answer, when it was to be read.
    pub fn look_well(&mut self) {
        for _ in 0..200 {
            let plan = self.plan(&Default::default(), usize::MAX).unwrap();
            let got = plan.read();
            let busy = |e: &std::io::Error| {
                matches!(e.raw_os_error(), Some(32 | 33))
                    || e.kind() == std::io::ErrorKind::TimedOut
            };
            let held = got.iter().any(|g| g.as_ref().is_err_and(busy));
            self.take_in(plan, got, false).unwrap();
            if !held {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
            over(&self.root);
            wait::forgive(&self.root);
            self.finish_late().unwrap();
        }
        panic!("still busy");
    }
    /// The number that a query gives.
    pub fn count(&self, sql: &str) -> i64 {
        self.db.query_row(sql, [], |r| r.get(0)).unwrap()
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
        let listing = files::list(&self.root, &Default::default()).unwrap();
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
fn a_patch_gives_an_emptied_note_back_and_one_that_does_not_fit_is_damage() {
    assert_eq!(unpatch(b"ab", 3, 0, b""), None);
    assert_eq!(unpatch(b"ab", 0, 3, b""), None);
    // A note that was emptied has its whole text in the patch.
    let (pre, suf, mid) = patch(b"text", b"");
    assert_eq!(unpatch(b"", pre, suf, mid).unwrap(), b"text");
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
        out: Arc::new(Mutex::new((out_at > 0).then_some(out))),
        ..Test::default()
    };
    let to = State {
        path: "n.md".into(),
        gone: false,
        content: MINE.into(),
    };
    let _ = core.put(Put::new(note, base, &to, Author::User));
    let acted = out_at > 0 && core.test.out.lock().unwrap().is_none();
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
    core.look_well();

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
        now += 2_900;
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
    // Ever longer, and never quiet: a version for each ten minutes.
    let before = core.versions(core.note("a")).len();
    for i in 0..30 {
        text += &format!("{i} ");
        save(&mut core, &text, 60);
    }
    assert_eq!(core.versions(core.note("a")).len(), before + 3);
    core.check_all();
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
        c.record(Put::new(Some(note), 0, &to, Author::User), UNSURE)?;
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
    assert!(
        is_there(&two.tmp(1, "new")),
        "only one's own are tidied away"
    );
    two.recover().unwrap();
    assert_eq!(bench.read("b.md").unwrap(), "text of b");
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
    core.page.sent.clear();
    core.hold("a.md", Some(b"a"), b"second", false).unwrap();
    drop(core);
    let core = bench.ready();
    assert_eq!(bench.read("a.md").unwrap(), "second");
    let kept = crate::underway::unsaved(&core.db).unwrap();
    assert_eq!((kept.len(), &*kept[0].text), (1, "first"));
}

// ---- which history belongs to a folder

/// A folder with four notes, an edit, a review and a waiting text. Gives its id.
fn lived_in(bench: &Bench) -> String {
    for name in ["a", "b", "c", "d"] {
        bench.write(&format!("{name}.md"), format!("text of {name}"));
    }
    lived_in_as_it_is(bench)
}

fn lived_in_as_it_is(bench: &Bench) -> String {
    let mut core = bench.ready();
    core.set("a", "new text of a");
    store::log_append(&core.db, "cards", vec![serde_json::json!(1)]).unwrap();
    core.hold("b.md", Some(b""), b"typed", true).unwrap();
    core.folder_id.clone()
}

/// All of a folder's history, or nothing of it but the waiting text, which is offered with a word about the rest.
fn has_lived(core: &Core) -> bool {
    let reviews = store::log_read(&core.db, "cards", 0).unwrap().len();
    let found = [
        core.db
            .query_row(
                "SELECT count(*) FROM version WHERE author='user'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
            > 0,
        core.all_texts().contains(&b"typed"[..]),
        reviews > 0,
    ];
    let told = core.repaired == crate::types::Repaired::Empty;
    assert!(found[1] && found[0] == found[2], "{found:?}");
    assert_eq!(told, !found[0]);
    found[0]
}

fn open_ready(bench: &Bench, folder: &Path) -> Core {
    let mut core = store::open(&bench.data(), folder).unwrap();
    core.recover().unwrap();
    while core.look_once().1 {}
    core.set_indexed().unwrap();
    core
}

#[test]
fn a_new_folder_in_an_old_ones_place_does_not_take_its_history() {
    for notes in [0, 1] {
        let bench = Bench::new("place");
        let id = lived_in(&bench);
        let old = bench.base.join("notes 2025");
        fs::rename(bench.root(), &old).unwrap();
        fs::create_dir(bench.root()).unwrap();
        for name in ["d.md"].iter().take(notes) {
            fs::copy(old.join(name), bench.root().join(name)).unwrap();
        }
        let core = bench.ready();
        assert!(!has_lived(&core) && core.folder_id != id, "{notes}");
        drop(core);
        let core = open_ready(&bench, &old);
        assert!(has_lived(&core) && core.folder_id == id, "{notes}");
    }
}

#[test]
fn a_guess_that_was_wrong_hides_nothing() {
    let bench = Bench::new("guess");
    lived_in(&bench);
    let old = bench.base.join("notes 2025");
    fs::rename(bench.root(), &old).unwrap();
    // The new one begins with most of the old notes, and looks like the old one without its `.minna`.
    for name in ["b.md", "c.md", "d.md"] {
        bench.write(name, fs::read(old.join(name)).unwrap());
    }
    let mut core = bench.ready();
    assert!(has_lived(&core));
    for name in ["b", "c", "d"] {
        core.set(name, "of this year");
    }
    drop(core);
    let core = open_ready(&bench, &old);
    assert!(has_lived(&core));
    assert_eq!(core.text("a"), "new text of a");
}

#[test]
fn a_copy_has_the_history_too_and_goes_its_own_way() {
    let bench = Bench::new("copied");
    let id = lived_in(&bench);
    let copy = bench.base.join("copy");
    fs::create_dir_all(copy.join(".minna")).unwrap();
    for name in ["a.md", "b.md", "c.md", ".minna/id"] {
        fs::copy(bench.root().join(name), copy.join(name)).unwrap();
    }
    fs::write(copy.join("c.md"), "other").unwrap();
    let mut two = open_ready(&bench, &copy);
    assert!(has_lived(&two) && two.folder_id != id);
    // What is different here is nobody's change.
    assert_eq!(two.authors(two.note("c")), ["found", "found"]);
    two.set("a", "in the copy");
    let one = bench.ready();
    assert!(has_lived(&one) && one.folder_id == id);
    assert!(!one.all_texts().contains(&b"in the copy"[..]));
    let id = two.folder_id.clone();
    drop((one, two));
    assert_eq!(open_ready(&bench, &copy).folder_id, id, "for good");
}

#[test]
fn an_emptied_folder_and_one_from_a_backup_keep_their_history() {
    let bench = Bench::new("emptied");
    let id = lived_in(&bench);
    for name in ["a", "b", "c", "d"] {
        bench.take_out(&format!("{name}.md"));
    }
    let core = bench.ready();
    assert!(has_lived(&core) && core.folder_id == id);
    drop(core);
    let minna = fs::read(bench.root().join(".minna/id")).unwrap();
    fs::rename(bench.root(), bench.base.join("broken")).unwrap();
    bench.write(".minna/id", minna);
    bench.write("a.md", "text of a");
    let _ = fs::remove_file(bench.base.join("broken/.minna/id"));
    let core = bench.ready();
    assert!(has_lived(&core) && core.folder_id == id);
    assert_eq!(core.text("a"), "text of a");
}

/// A cloud program fetches the notes a while after Minna has met an empty folder.
#[test]
fn notes_that_come_back_late_find_their_history() {
    let bench = Bench::new("late");
    let id = lived_in(&bench);
    let away = bench.base.join("away");
    fs::rename(bench.root(), &away).unwrap();
    fs::create_dir(bench.root()).unwrap();
    assert!(!has_lived(&bench.ready()));
    for name in ["a.md", "b.md", "c.md", "d.md"] {
        fs::copy(away.join(name), bench.root().join(name)).unwrap();
    }
    let core = bench.ready();
    assert!(has_lived(&core) && core.folder_id == id);
}

#[test]
fn an_id_from_somebody_who_shares_the_folder_stays() {
    let bench = Bench::new("shared");
    lived_in(&bench);
    bench.write(".minna/id", "0123456789abcdef");
    let core = bench.ready();
    assert!(has_lived(&core));
    assert_eq!(core.folder_id, "0123456789abcdef");
}

fn waiting(core: &Core) -> Vec<String> {
    let all = crate::underway::unsaved(&core.db).unwrap();
    all.into_iter().map(|u| u.text).collect()
}

#[test]
fn without_its_minna_a_folder_keeps_its_history_or_the_person_is_told() {
    for changed in ["line ends", "one", "three"] {
        let bench = Bench::new("no-minna");
        for name in ["a", "b", "c", "d"] {
            bench.write(&format!("{name}.md"), "one\ntwo\n");
        }
        lived_in_as_it_is(&bench);
        bench.take_out(".minna");
        let names = ["a", "b", "c", "d"];
        let count = [4, 1, 3][["line ends", "one", "three"]
            .iter()
            .position(|c| *c == changed)
            .unwrap()];
        for name in &names[..count] {
            let text = match changed {
                "line ends" => bench
                    .read(&format!("{name}.md"))
                    .unwrap()
                    .replace('\n', "\r\n"),
                _ => "something else, written by somebody".into(),
            };
            bench.write(&format!("{name}.md"), text);
        }
        let core = bench.ready();
        assert_eq!(has_lived(&core), changed != "three", "{changed}");
        assert_eq!(waiting(&core), ["typed"], "{changed}");
        drop(core);
        let core = bench.ready();
        assert_eq!(core.repaired, crate::types::Repaired::No, "told once");
        assert_eq!(waiting(&core), ["typed"], "{changed}");
    }
}

/// Used here and on another computer, which puts back the id from before the copy was made.
#[test]
fn a_stranger_with_one_name_in_common_is_not_ours() {
    let bench = Bench::new("one-name");
    for i in 0..10 {
        bench.write(&format!("{i}.md"), format!("mine {i}"));
    }
    let mut core = bench.ready();
    let known = core.files.len();
    let away = bench.base.join("away");
    fs::rename(bench.root(), &away).unwrap();
    for name in ["1.md", "x.md", "y.md"] {
        bench.write(name, "theirs");
    }
    assert_eq!(core.here().unwrap_err().code, Code::Folder);
    assert_eq!(core.look_now().unwrap_err().code, Code::Folder);
    assert!(!bench.root().join(".minna").exists());
    assert_eq!(core.files.len(), known);

    // But ours without its `.minna` is, also when a few of its notes are gone.
    fs::rename(bench.root(), bench.base.join("theirs")).unwrap();
    fs::rename(&away, bench.root()).unwrap();
    fs::rename(bench.root().join(".minna"), bench.base.join("minna")).unwrap();
    for i in 0..4 {
        fs::remove_file(bench.root().join(format!("{i}.md"))).unwrap();
    }
    core.here().unwrap();
    let id = store::read_id(&core.root).unwrap();
    assert_eq!(id.as_ref(), Some(&core.folder_id));
    assert!(core.set("9", "more").ok, "and can be written in at once");
}

#[test]
fn an_id_without_a_history_here_is_told() {
    use crate::types::Repaired;
    let bench = Bench::new("unknown-id");
    bench.write("a.md", "a");
    assert_eq!(bench.ready().repaired, Repaired::No, "a new folder");
    bench.write(".minna/id", "0123456789abcdef");
    let other = bench.base.join("other");
    let first = store::open(&other, &bench.root()).unwrap().repaired;
    let second = store::open(&other, &bench.root()).unwrap().repaired;
    assert_eq!((first, second), (Repaired::Empty, Repaired::No));
}

#[test]
fn a_folder_with_a_copys_id_goes_on_with_its_own_last_history() {
    let bench = Bench::new("newest");
    let old = lived_in(&bench);
    let copy = bench.base.join("copy");
    let away = bench.base.join("away");
    fs::create_dir_all(copy.join(".minna")).unwrap();
    for name in ["a.md", "b.md", "c.md", "d.md", ".minna/id"] {
        fs::copy(bench.root().join(name), copy.join(name)).unwrap();
    }
    fs::rename(bench.root(), &away).unwrap();
    assert_eq!(open_ready(&bench, &copy).folder_id, old);
    fs::rename(&away, bench.root()).unwrap();
    let core = bench.ready();
    let id = core.folder_id.clone();
    assert!(id != old && has_lived(&core));
    for i in 0..5 {
        store::log_append(&core.db, "cards", vec![serde_json::json!(i)]).unwrap();
    }
    drop(core);
    bench.write(".minna/id", &old);
    let core = bench.ready();
    let reviews = |core: &Core| store::log_read(&core.db, "cards", 0).unwrap().len();
    assert_eq!((reviews(&core), &core.folder_id), (6, &id));
    let copy = open_ready(&bench, &copy);
    assert_eq!((reviews(&copy), &copy.folder_id), (1, &old));
}

#[test]
fn somebody_elses_minna_does_not_take_over_their_history() {
    let bench = Bench::new("elses");
    let id = lived_in(&bench);
    let (away, other) = (bench.base.join("away"), bench.base.join("other"));
    fs::create_dir_all(other.join(".minna")).unwrap();
    fs::copy(bench.root().join(".minna/id"), other.join(".minna/id")).unwrap();
    fs::write(other.join("mine.md"), "another note").unwrap();
    fs::rename(bench.root(), &away).unwrap();
    let core = open_ready(&bench, &other);
    assert!(core.folder_id != id && has_lived(&core));
    let list = crate::changes::changes(&core.db, 0, None).unwrap().list;
    assert_eq!(list.len(), 1, "only what was changed there: {list:?}");
    drop(core);
    fs::rename(&away, bench.root()).unwrap();
    let core = bench.ready();
    assert!(core.folder_id == id && has_lived(&core));
    assert!(!core.all_texts().contains(&b"another note"[..]));
}

/// Made by the program at 6b29285, the last one with version 1.
#[test]
fn a_real_database_of_version_1_is_brought_up_to_date() {
    let bench = Bench::new("version-1");
    let id = "946c67d8b7e2a6f1";
    let dir = bench.data().join("folders").join(id);
    let open = || {
        let mut core = bench.open();
        core.recover().unwrap();
        while core.look_once().1 {}
        core
    };
    fs::create_dir_all(&dir).unwrap();
    let old = include_bytes!("../../tests/version-1.db");
    fs::write(dir.join("minna.db"), old).unwrap();
    bench.write(".minna/id", id);
    bench.write("m.md", "# m\n");
    bench.write("n.md", "typed while away");
    let mut core = open();
    assert_eq!(core.repaired, crate::types::Repaired::No);
    core.set("n", "after the change");
    let texts = |core: &Core| -> Vec<String> {
        let all = core.versions(core.note("n")).into_iter();
        all.map(|v| String::from_utf8(v.state.content).unwrap())
            .collect()
    };
    let all = ["after the change", "typed while away", "# n\none\n"];
    assert_eq!(texts(&core), all);
    assert_eq!(core.authors(core.note("n")), ["user", "user", "found"]);
    // Without it, each note that comes is looked for in all the others.
    let how: String = core
        .db
        .query_row(
            "EXPLAIN QUERY PLAN SELECT 1 FROM note g WHERE g.moved=1",
            [],
            |r| r.get(3),
        )
        .unwrap();
    assert!(how.contains("note_moved"), "{how}");
    drop(core);
    assert_eq!(texts(&open()), all);
}

// ---- a stop in the middle of a save, and no database that knows of it

#[derive(Clone, Copy, Debug, PartialEq)]
enum Lost {
    Damaged,
    Missing,
    Backup,
    /// Another computer, or everything in the data folder is gone.
    AllData,
}

#[test]
fn a_stop_in_a_save_and_a_lost_database_lose_no_text() {
    for lost in [Lost::Damaged, Lost::Missing, Lost::Backup, Lost::AllData] {
        for (step, theirs) in [(3, false), (4, false), (4, true), (5, false)] {
            let what = format!("{lost:?}, stopped at {step}, theirs {theirs}");
            let bench = Bench::new("lost");
            bench.write("The house/n.md", "in the morning");
            bench.write("other.md", "other");
            let mut core = bench.ready();
            if lost == Lost::Backup {
                crate::repair::daily(&core.dir).unwrap();
            }
            core.set("The house/n", "at noon");
            core.test.stop = step;
            let head = core.head_of("The house/n");
            core.write("The house/n", head, "typed").unwrap_err();
            let dir = core.dir.clone();
            drop(core);
            if theirs {
                bench.write("The house/n.md", "theirs");
            }
            match lost {
                Lost::Damaged | Lost::Backup => {
                    fs::write(dir.join("minna.db"), "no database ".repeat(1000)).unwrap()
                }
                Lost::Missing => fs::rename(dir.join("minna.db"), dir.join("lost")).unwrap(),
                Lost::AllData => {
                    fs::rename(bench.data(), bench.base.join("data-1")).unwrap();
                    // As if some time had gone.
                    let tmp = fs::read_dir(bench.root().join(".minna/tmp")).unwrap();
                    for file in tmp.flatten() {
                        let long_ago =
                            std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_500_000_000);
                        let file = fs::File::options().write(true).open(file.path()).unwrap();
                        file.set_modified(long_ago).unwrap();
                    }
                }
            }
            drop(bench.ready());
            // Once more: what the first start did not bring must not be tidied away by the next.
            let core = bench.ready();
            let texts = core.all_texts();
            let on_disk = bench.read("The house/n.md");
            assert!(on_disk.is_some(), "no file: {what}");
            for text in ["at noon", "typed", "theirs"] {
                let has = texts.contains(text.as_bytes());
                assert!(has || (text == "theirs" && !theirs), "{text}: {what}");
            }
            assert_eq!(core.text("The house/n"), on_disk.unwrap(), "{what}");
            assert_eq!(core.text("other"), "other", "{what}");
        }
    }
}

#[test]
fn texts_kept_as_files_come_back_when_there_is_no_database_at_all() {
    for how in ["missing", "empty"] {
        let bench = Bench::new("no-database");
        bench.write("a.md", "a");
        let mut core = bench.ready();
        core.hold("a.md", Some(b"a"), b"typed", true).unwrap();
        core.write_down_kept().unwrap();
        let path = core.dir.join("minna.db");
        drop(core);
        match how {
            "missing" => fs::rename(&path, bench.base.join("lost")).unwrap(),
            _ => fs::write(&path, "").unwrap(),
        }
        let mut core = bench.ready();
        core.write_down_kept().unwrap();
        let kept = crate::underway::unsaved(&core.db).unwrap();
        assert_eq!(kept.len(), 1, "{how}");
        assert_eq!(kept[0].text, "typed");
        assert_eq!(fs::read_dir(core.dir.join("kept")).unwrap().count(), 1);
    }
}

// ---- a real process, really killed

/// Saves without a pause, and writes down what it was told is saved. Only for the test below, which starts it.
#[test]
fn a_process_that_saves() {
    use std::io::Write;
    let Some(bench) = Bench::given() else {
        return;
    };
    let mut told = fs::File::options();
    let mut told = told.append(true).open(bench.base.join("told")).unwrap();
    let mut core = bench.ready();
    let start = std::process::id();
    for i in 0..usize::MAX {
        // So unlike the last one that it is a version of its own.
        let letter = ["a", "b", "c"][i % 3];
        let text = format!("mine {start} {i} {} end", letter.repeat(250));
        if core.set("n", &text).ok {
            writeln!(told, "{text}").unwrap();
        }
    }
}

/// Killed at any moment, most often while the note has no file, and sometimes again before it is put right.
/// `KILL_ROUNDS` for more of them.
#[test]
fn a_killed_process_loses_nothing() {
    use std::{process, thread, time::Instant};
    let rounds = std::env::var("KILL_ROUNDS").map_or(6, |r| r.parse().unwrap());
    let bench = Bench::new("killed");
    bench.write("n.md", "base end");
    drop(bench.ready());
    let mut without = 0;
    for round in 0..rounds {
        fs::write(bench.base.join("told"), "").unwrap();
        for kill in 0..=round % 3 {
            let mut child = bench
                .process("notes::tests::a_process_that_saves")
                .stdout(process::Stdio::null())
                .stderr(process::Stdio::null())
                .spawn()
                .unwrap();
            let start = Instant::now();
            let least = Duration::from_millis(200 + 37 * (round * 3 + kill) % 400);
            // Every fourth at any time. The others wait for a moment without a file, which may never be seen.
            while start.elapsed() < least
                || (round % 4 != 0
                    && start.elapsed() < Duration::from_secs(5)
                    && is_there(&bench.root().join("n.md")))
            {
                thread::yield_now();
            }
            child.kill().unwrap();
            child.wait().unwrap();
            without += u32::from(bench.read("n.md").is_none());
        }
        let core = bench.ready();
        let now = bench.read("n.md").expect("the note has its file");
        assert!(now.ends_with("end"), "{round}: half a text: {now}");
        assert_eq!(core.text("n"), now);
        let told = fs::read_to_string(bench.base.join("told")).unwrap();
        if let Some(last) = told.lines().last() {
            assert!(
                core.all_texts().contains(last.as_bytes()),
                "{round}: {last}"
            );
        }
        let others = core.authors(core.note("n"));
        assert!(!others.contains(&"outside".into()), "{round}: {others:?}");
        let left = fs::read_dir(bench.root().join(".minna/tmp")).unwrap();
        assert_eq!(left.count(), 0, "{round}");
    }
    println!("{rounds} rounds, {without} kills left no file");
}

/// A file that nobody else can open, neither with an answer nor with an error, for as long as this lives. Any program can
/// make one by asking Windows to be told before others open the file, and then not answering when it is told.
#[cfg(windows)]
pub struct Stuck {
    _file: fs::File,
}

#[cfg(windows)]
impl Stuck {
    pub fn new(path: &Path) -> Stuck {
        wait::as_in_the_app(path);
        use std::{
            ffi::c_void,
            os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
            ptr::null_mut,
        };
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn DeviceIoControl(
                file: *mut c_void,
                code: u32,
                input: *const c_void,
                input_size: u32,
                output: *mut c_void,
                output_size: u32,
                done: *mut u32,
                overlapped: *mut c_void,
            ) -> i32;
        }
        const OVERLAPPED: u32 = 0x4000_0000;
        const REQUEST_BATCH_OPLOCK: u32 = 0x9_0008;
        const PENDING: i32 = 997;
        let mut how = fs::File::options();
        let file = how.read(true).custom_flags(OVERLAPPED).open(path).unwrap();
        // The system writes there when the file is closed, so it is never given back.
        let overlapped = Box::leak(Box::new([0u64; 4])).as_mut_ptr().cast();
        // SAFETY: the handle is open, nothing goes in or out, and `overlapped` is as large as asked for and lives for ever.
        let done = unsafe {
            DeviceIoControl(
                file.as_raw_handle(),
                REQUEST_BATCH_OPLOCK,
                null_mut(),
                0,
                null_mut(),
                0,
                null_mut(),
                overlapped,
            )
        };
        let error = io::Error::last_os_error().raw_os_error();
        assert_eq!((done, error), (0, Some(PENDING)), "nobody else has it open");
        Stuck { _file: file }
    }
}

// ---- a disk that answers when nobody waits any more

/// A save of "typed first" that stands still before `step`, and the gate that holds it.
fn slow<'a>(
    core: &mut Core,
    id: &str,
    step: u8,
    gate: &'a Mutex<()>,
) -> std::sync::MutexGuard<'a, ()> {
    let held = gate.lock().unwrap();
    wait::as_in_the_app(&core.root);
    core.test.slow_at = step;
    let answer = match core.files.contains_key(&key(&names::path(id))) {
        true => core.write(id, core.head_of(id), "typed first"),
        false => core.create("", id),
    };
    assert_eq!(answer.unwrap_err().code, Code::Busy);
    core.test.slow_at = 0;
    held
}

/// Waits until nothing in this place is late any more.
pub fn over(path: &Path) {
    while wait::is_late(path) {
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Lets go of it and waits until it is over.
fn wake(core: &Core, id: &str, held: std::sync::MutexGuard<()>) {
    drop(held);
    over(&names::full(&core.root, &names::path(id)));
}

#[test]
fn a_save_that_wakes_up_late_never_writes_over_newer_text() {
    for step in [2, 3, 4] {
        let bench = Bench::new("wakes");
        bench.write("n.md", "first");
        bench.write("other.md", "other");
        let mut core = bench.ready();
        let gate = core.test.gate.clone();
        let head = core.head_of("n");
        let held = slow(&mut core, "n", step, &gate);
        // Meanwhile: the note is refused at once and stays in the list, and others are saved.
        let again = core.write("n", head, "typed first and then more");
        assert_eq!(again.unwrap_err().code, Code::Busy, "{step}");
        wait::forgive(&core.root);
        assert!(core.set("other", "changed").ok);
        assert!(core.put_back().unwrap());
        core.look_now().unwrap();
        assert!(core.files.contains_key("n.md"), "{step}");
        assert!(waiting(&core).contains(&"typed first and then more".into()));
        wake(&core, "n", held);
        // Before the two moves it has been called off. Between them it is carried through.
        let on_disk = if step == 4 { "typed first" } else { "first" };
        assert_eq!(bench.read("n.md").unwrap(), on_disk, "{step}");
        assert_eq!(core.finish_late().unwrap(), step == 4);
        assert_eq!(core.text("n"), on_disk);
        assert_eq!(waiting(&core), ["typed first and then more"], "{step}");
        // The page has the head from before.
        assert!(core.write("n", head, "typed last").unwrap().ok, "{step}");
        assert_eq!(bench.read("n.md").unwrap(), "typed last");
        assert_eq!(waiting(&core), [""; 0]);
        core.look_now().unwrap();
        assert!(!core.authors(core.note("n")).contains(&"outside".into()));
        core.check_all();
    }
}

#[test]
fn after_two_late_saves_the_page_is_not_in_conflict_with_itself() {
    let bench = Bench::new("late-twice");
    bench.write("n.md", "first");
    let mut core = bench.ready();
    let gate = core.test.gate.clone();
    let head = core.head_of("n");
    for text in ["typed 1", "typed 2"] {
        let held = gate.lock().unwrap();
        wait::as_in_the_app(&core.root);
        core.test.slow_at = 4;
        let answer = core.write("n", head, text);
        assert_eq!(answer.unwrap_err().code, Code::Busy);
        core.test.slow_at = 0;
        wake(&core, "n", held);
        assert!(core.finish_late().unwrap());
    }
    assert!(core.write("n", head, "typed 3").unwrap().ok);
    // But what somebody else has written since is not the page's own.
    bench.write("n.md", "theirs");
    core.look_now().unwrap();
    assert!(!core.write("n", head, "typed 4").unwrap().ok);
    assert_eq!(bench.read("n.md").unwrap(), "theirs");
    core.check_all();
}

#[test]
fn a_late_save_meets_what_another_program_has_written() {
    let bench = Bench::new("late-theirs");
    bench.write("n.md", "first");
    let mut core = bench.ready();
    let gate = core.test.gate.clone();
    let held = slow(&mut core, "n", 4, &gate);
    bench.write("n.md", "theirs");
    wake(&core, "n", held);
    core.finish_late().unwrap();
    assert_eq!(bench.read("n.md").unwrap(), "theirs");
    assert_eq!(core.text("n"), "theirs");
    assert_eq!(waiting(&core), ["typed first"]);
    core.check_all();
}

#[test]
fn a_program_that_ends_while_a_save_hangs_loses_nothing() {
    for (step, newer) in [(3, false), (4, false), (4, true)] {
        let bench = Bench::new("late-end");
        bench.write("n.md", "first");
        let mut core = bench.ready();
        let gate = core.test.gate.clone();
        let held = slow(&mut core, "n", step, &gate);
        if newer {
            let head = core.head_of("n");
            core.write("n", head, "typed last").unwrap_err();
        }
        // The next start finds the disk as the save has left it.
        wake(&core, "n", held);
        // A program that starts has not waited in vain for anything yet.
        wait::forgive(&core.root);
        drop(core);
        let mut core = bench.ready();
        let texts = core.all_texts();
        for text in ["first", "typed first", "typed last"] {
            let has = texts.contains(text.as_bytes());
            assert!(has || (text == "typed last" && !newer), "{step}: {text}");
        }
        assert_eq!(bench.read("n.md").unwrap(), "typed first");
        core.check_all();
    }
}

#[test]
fn a_new_note_that_comes_late_is_there_once() {
    let bench = Bench::new("late-new");
    let mut core = bench.ready();
    let gate = core.test.gate.clone();
    let held = slow(&mut core, "A new one", 3, &gate);
    wake(&core, "A new one", held);
    assert!(!core.finish_late().unwrap());
    assert_eq!(bench.read("A new one.md"), None, "called off");
    assert_eq!(waiting(&core).len(), 1);
    assert!(core.patiently(|c| c.create("", "A new one")).ok);
    assert_eq!(waiting(&core), [""; 0]);
    core.look_well();
    core.check_all();
}

#[cfg(windows)]
#[test]
fn a_note_is_not_removed_or_renamed_after_the_person_was_told_that_it_failed() {
    let bench = Bench::new("late-remove");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let mut core = bench.ready();
    let stuck = ["a.md", "b.md"].map(|name| Stuck::new(&bench.root().join(name)));
    let (a, b) = (core.remove("a", core.head_of("a")), core.rename("b", "c"));
    assert_eq!(a.unwrap_err().code, Code::Busy);
    assert_eq!(b.unwrap_err().code, Code::Busy);
    drop(stuck);
    over(&core.root);
    core.look_now().unwrap();
    assert_eq!(
        (bench.read("a.md"), bench.read("b.md")),
        (Some("a".into()), Some("b".into()))
    );
    core.check_all();
}
