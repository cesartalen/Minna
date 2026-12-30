//! A person, an agent, undo, restarts and crashes in any order. Whatever happens, no text that was once on the disk
//! or sent by the person may be gone: it is in a file, in the history or among the texts that were kept.

use super::*;
use crate::{
    edit,
    notes::tests::{Bench, Rng},
    underway,
};
use std::{
    fmt::Write,
    fs, io,
    path::PathBuf,
    time::{Duration, Instant},
};

/// The app's own texts, in `.minna` and at the top.
fn for_agents(path: &str) -> bool {
    ["AGENTS.md", "PLUGINS.md", "PLUGINS-MORE.md"]
        .iter()
        .any(|own| path.ends_with(own))
}

const NAMES: [&str; 12] = [
    "a",
    "b",
    "c",
    "x/a",
    "x/b",
    "x/a 2",
    "y/c",
    "y/z/d",
    "Å ö",
    "inbox/e",
    "x/B",
    ".minna/index",
];

struct World {
    bench: Bench,
    r: Rng,
    clock: i64,
    count: usize,
    /// Texts that must be found.
    must: BTreeSet<Vec<u8>>,
    /// Texts that another in the same sitting took the place of. Hardly anything in them may be gone.
    near: BTreeSet<Vec<u8>>,
    /// Texts that met a conflict, for the page's next one to replace.
    waiting: HashMap<i64, Vec<u8>>,
    /// The person's last text for a note, which the next in the same sitting may replace.
    mine: HashMap<i64, (i64, Vec<u8>)>,
    log: String,
}

impl World {
    fn text(&mut self) -> String {
        self.count += 1;
        let mut out = String::new();
        if self.r.below(4) == 0 {
            let _ = writeln!(out, "---\ngist: g{}\nnear: a, [[x/b]]\n---", self.count);
        }
        for i in 0..self.r.below(5) + 1 {
            let _ = match self.r.below(5) {
                0 => writeln!(out, "See [[{}]] and [it](b.md).", NAMES[self.r.below(12)]),
                1 => writeln!(out, "- word {} :: ord {i}", self.r.below(9)),
                2 => writeln!(out, "{}\r", "A long line å 😀 ".repeat(self.r.below(30))),
                _ => writeln!(
                    out,
                    "A line that is long enough to count, {}.\n",
                    self.r.below(40)
                ),
            };
        }
        out + &format!("{}", self.count)
    }

    /// An outside program's change to a text.
    fn edited(&mut self, old: &str) -> String {
        let mut lines: Vec<String> = old.split('\n').map(str::to_string).collect();
        let at = self.r.below(lines.len());
        self.count += 1;
        match self.r.below(3) {
            0 => lines[at] = format!("changed {}", self.count),
            1 => lines.insert(at, format!("came {}", self.count)),
            _ => lines.push(format!("last {}", self.count)),
        }
        lines.join("\n")
    }

    fn files(&self) -> Vec<(String, Vec<u8>)> {
        let mut out = vec![];
        let mut open = vec![self.bench.root()];
        while let Some(dir) = open.pop() {
            for e in fs::read_dir(dir).unwrap().flatten() {
                let path = e.path();
                let short = path
                    .strip_prefix(self.bench.root())
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if path.is_dir() {
                    if short != ".minna/tmp" {
                        open.push(path);
                    }
                } else if short.ends_with(".md") {
                    out.push((short, fs::read(path).unwrap()));
                }
            }
        }
        // The text for agents is the app's own and is written again at every start.
        out.retain(|f| !for_agents(&f.0));
        out.sort();
        out
    }

    fn outside(&mut self) {
        let files = self.files();
        let name = format!("{}.md", NAMES[self.r.below(12)]);
        let old = self.r.of(&files).cloned();
        let free = !files.iter().any(|f| names::key(&f.0) == names::key(&name));
        match (self.r.below(6), old) {
            (0, Some((path, _))) => self.bench.take_out(&path),
            (1, Some((path, _))) if free => self.bench.rename(&path, &name),
            (2, Some((path, text))) if free => {
                let text = self.edited(&String::from_utf8_lossy(&text));
                self.bench.take_out(&path);
                self.bench.write(&name, text);
            }
            (3 | 4, Some((path, text))) => {
                let text = self.edited(&String::from_utf8_lossy(&text));
                self.bench.write(&path, text);
            }
            _ => {
                let text = self.text();
                self.bench.write(&name, text);
            }
        }
    }

    /// Whatever the app takes away from the disk itself must be kept, also what it had not seen before.
    fn person(&mut self, core: &mut Core) {
        let before = self.files();
        let mine = self.mine.clone();
        self.act(core);
        let after: HashSet<Vec<u8>> = self.files().into_iter().map(|f| f.1).collect();
        let gone = before
            .into_iter()
            .map(|f| f.1)
            .filter(|t| !after.contains(t));
        let sitting: Vec<&Vec<u8>> = mine
            .values()
            .filter(|m| self.clock - m.0 < 600_000)
            .map(|m| &m.1)
            .collect();
        let (near, gone): (Vec<_>, Vec<_>) = gone.partition(|t| sitting.contains(&t));
        self.near.extend(near);
        self.must.extend(gone);
    }

    fn act(&mut self, core: &mut Core) {
        let mut all: Vec<(String, i64, i64)> = core
            .files
            .values()
            .filter(|r| !for_agents(&r.path))
            .map(|r| (names::id(&r.path).to_string(), r.id, r.head))
            .collect();
        all.sort();
        let one = self.r.of(&all).cloned();
        let what = if one.is_some() { self.r.below(9) } else { 2 };
        let (id, note, head) = one.unwrap_or_default();
        let result = match what {
            0 => core.remove(&id, head).map(|_| ()),
            // Also with a crash in the middle.
            8 => {
                let all = changes(&core.db, 0, None).unwrap().list;
                let id = self.r.of(&all).map_or(String::new(), |c| {
                    c.undone.as_ref().unwrap_or(&c.id).clone()
                });
                undo(core, &[id]).map(|_| ())
            }
            1 => core.rename(&id, NAMES[self.r.below(12)]).map(|_| ()),
            2 => {
                let text = self.text();
                let folder = ["", "inbox", "x"][self.r.below(3)];
                core.create(folder, &text).map(|saved| {
                    let note = core.files[&names::key(&names::path(&saved.id))].id;
                    let made = core.state(note).unwrap().0.content;
                    self.must.insert(made.clone());
                    self.mine.insert(note, (self.clock, made));
                })
            }
            _ => {
                let old = text(&core.state(note).unwrap().0);
                let text = if self.r.below(4) == 0 {
                    self.text()
                } else {
                    self.edited(&old)
                };
                // Sometimes the page is behind.
                let base = if self.r.below(6) == 0 { head - 1 } else { head };
                self.must.insert(text.clone().into());
                let other = (self.r.below(3) == 0).then(|| {
                    // What was there is seen first, or the other one's save would be what loses it.
                    core.look_now().unwrap();
                    self.count += 1;
                    let theirs = format!("theirs {} {}", self.count, "t".repeat(300));
                    let path = self.bench.root().join(names::path(&id));
                    let (way, wait, pause) = (
                        self.r.below(WAYS),
                        self.r.below(2500) as u64,
                        self.r.below(1000) as u64,
                    );
                    (
                        other_program(path, theirs.clone(), way, wait, pause),
                        theirs,
                    )
                });
                // In the same sitting, or after another thing.
                let last = core.change_of(head).ok().filter(|_| self.r.below(3) > 0);
                let result = core.write_on(&id, base, &text, last);
                if let Some((other, theirs)) = other
                    && other.join().unwrap()
                {
                    if core.test.stop == 0 {
                        core.look_now().unwrap();
                    }
                    let _ = writeln!(self.log, "at the same time: {}", &theirs[..12]);
                    self.must.insert(theirs.into());
                }
                // It may just have been found under another name and with other words, and is another row then.
                let now = result.as_ref().ok();
                let now = now.and_then(|s| core.files.get(&names::key(&names::path(&s.id))));
                let (was, note) = (note, now.map_or(note, |r| r.id));
                // The page's next text for a note takes the place of one that waits, and in one sitting of the last one.
                for note in [was, note] {
                    if let Some(old) = self.waiting.remove(&note)
                        && old != text.as_bytes()
                    {
                        self.must.remove(&old);
                    }
                }
                if matches!(&result, Ok(saved) if !saved.ok) {
                    self.waiting.insert(note, text.clone().into());
                } else if let Some((at, had)) =
                    self.mine.insert(note, (self.clock, text.clone().into()))
                    && self.clock - at < 600_000
                {
                    self.replaced(had);
                }
                let _ = writeln!(
                    self.log,
                    "{} -> ok {:?}: {:?}",
                    base == head,
                    result.as_ref().map(|s| s.ok).ok(),
                    text.replace("A long line å 😀 ", "~")
                );
                result.map(|_| ())
            }
        };
        let _ = writeln!(
            self.log,
            "person {what} {id}: {:?}",
            result.map_err(|e| e.message)
        );
    }

    fn replaced(&mut self, text: Vec<u8>) {
        self.must.remove(&text);
        self.near.insert(text);
    }

    fn undo(&mut self, core: &mut Core) {
        let all = changes(&core.db, 0, None).unwrap().list;
        let Some(one) = self.r.of(&all) else { return };
        let mut id = one.undone.as_ref().unwrap_or(&one.id).clone();
        let paragraphs = one
            .pieces
            .iter()
            .filter_map(|p| p.undone.as_ref().or(p.id.as_ref()));
        let steps = one.steps.iter().filter_map(|s| s.id.as_ref());
        let parts: Vec<&String> = paragraphs
            .chain(steps)
            .chain(one.back.iter().map(|b| &b.by))
            .collect();
        if one.undone.is_none() && self.r.below(2) == 0 {
            id = self.r.of(&parts).map_or(id, |p| p.to_string());
        }
        core.look_now().unwrap();
        self.see();
        let was = self.files();
        let answer = undo(core, std::slice::from_ref(&id)).unwrap();
        let _ = writeln!(
            self.log,
            "undo {id} of {} {:?}: {answer:?}",
            one.note, one.kind
        );
        if let ([], [done]) = (&answer.refused[..], &answer.done[..]) {
            self.check(core);
            if self.r.below(2) == 0 {
                let again = undo(core, std::slice::from_ref(&done.by)).unwrap();
                assert_eq!(again.refused, [], "{}", self.log);
                assert_eq!(self.files(), was, "undone and redone\n{}", self.log);
            }
        } else {
            assert_eq!(
                self.files(),
                was,
                "refused, and yet something changed\n{}",
                self.log
            );
        }
    }

    /// Like `Bench::ready`, but recovery happens at our time too.
    fn start(&mut self) -> Core {
        // Now they wait for the person to say what to do.
        self.waiting.clear();
        let mut core = self.bench.open();
        core.test.clock = Some(self.clock);
        core.recover().unwrap();
        while core.look_once().1 {}
        core.set_indexed().unwrap();
        core
    }

    /// A text saved at the start is the person's: in one sitting it replaces their last one, and the next replaces it.
    fn recovered(&mut self, core: &Core, before: &[(String, Vec<u8>)]) {
        for r in core.files.values() {
            let text = core.state(r.id).unwrap().0.content;
            if !before.iter().any(|f| f.1 == text)
                && let Some((at, had)) = self.mine.insert(r.id, (self.clock, text))
                && self.clock - at < 600_000
            {
                self.replaced(had);
            }
        }
    }

    /// The core has looked: what is on the disk now must never be lost. Before that, others may well replace each
    /// other's texts without anybody knowing.
    fn see(&mut self) {
        for (_, text) in self.files() {
            self.must.insert(text);
        }
    }

    fn check(&mut self, core: &mut Core) {
        core.look_now().unwrap();
        let disk = self.files();
        let mut known: Vec<(String, Vec<u8>)> = core
            .files
            .values()
            .filter(|r| !for_agents(&r.path))
            .map(|r| (r.path.clone(), core.state(r.id).unwrap().0.content))
            .collect();
        known.sort();
        let short = |all: &[(String, Vec<u8>)]| -> Vec<(String, String)> {
            all.iter()
                .map(|f| (f.0.clone(), String::from_utf8_lossy(&f.1).into()))
                .collect()
        };
        assert_eq!(
            short(&disk),
            short(&known),
            "the core and the disk\n{}",
            self.log
        );

        let mut found: HashSet<Vec<u8>> = disk.into_iter().map(|f| f.1).collect();
        let list = |sql: &str| -> Vec<i64> {
            let mut q = core.db.prepare(sql).unwrap();
            q.query_map([], |r| r.get(0))
                .unwrap()
                .map(|r| r.unwrap())
                .collect()
        };
        for note in list("SELECT id FROM note") {
            let state = state(&core.db, note).unwrap();
            found.insert(state.content);
            walk(&core.db, note, 0, |step| {
                found.insert(step.before.content);
                true
            })
            .unwrap();
        }
        let mut q = core.db.prepare("SELECT content FROM unsaved").unwrap();
        found.extend(
            q.query_map([], |r| r.get::<_, Vec<u8>>(0))
                .unwrap()
                .map(|r| r.unwrap()),
        );
        for text in &self.must {
            assert!(
                found.contains(text),
                "lost: {:?}\n{}",
                String::from_utf8_lossy(text),
                self.log
            );
        }

        for text in self.near.iter().filter(|t| !found.contains(*t)) {
            // 200 bytes may go away in a sitting, and each time a word that is cut in two at either end.
            let least = found.iter().map(|f| missing(text, f)).min().unwrap();
            assert!(
                least < 300,
                "{least} bytes gone in a sitting: {:?}\n{}",
                String::from_utf8_lossy(text),
                self.log
            );
        }

        let notes = edit::notes(&core.db).unwrap().len() as i64;
        assert_eq!(
            list("SELECT count(*) FROM find"),
            [notes],
            "search has every note once\n{}",
            self.log
        );
        core.db
            .execute_batch("INSERT INTO find(find) VALUES('integrity-check')")
            .unwrap();
        assert_eq!(
            list(
                "SELECT count(*) FROM question q JOIN note n ON n.id=q.note WHERE q.gone=0 AND n.gone=1"
            ),
            [0]
        );
    }
}

/// Bytes in the words of `old` that `new` does not have.
fn missing(old: &[u8], new: &[u8]) -> usize {
    let mut has: HashMap<&[u8], i32> = HashMap::new();
    for word in new.split(u8::is_ascii_whitespace) {
        *has.entry(word).or_default() += 1;
    }
    let mut gone = 0;
    for word in old.split(u8::is_ascii_whitespace) {
        let left = has.entry(word).or_default();
        *left -= 1;
        if *left < 0 {
            gone += word.len();
        }
    }
    gone
}

fn play(seed: u64, steps: usize) {
    let mut w = World {
        bench: Bench::new("random"),
        r: Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1),
        clock: 1_766_400_000_000,
        count: 0,
        must: BTreeSet::new(),
        near: BTreeSet::new(),
        mine: HashMap::new(),
        waiting: HashMap::new(),
        log: format!("seed {seed}\n"),
    };
    for _ in 0..6 {
        w.outside();
    }
    let mut core = w.start();
    for step in 0..steps {
        w.clock += [1000, 60_000, 700_000][w.r.below(3)];
        core.test.clock = Some(w.clock);
        let _ = writeln!(w.log, "-- {step}");
        match w.r.below(20) {
            0..=5 => {
                w.outside();
                let _ = writeln!(
                    w.log,
                    "outside: {:?}",
                    w.files().iter().map(|f| &f.0).collect::<Vec<_>>()
                );
                if w.r.below(3) > 0 {
                    core.look_now().unwrap();
                    w.see();
                }
            }
            6..=12 => w.person(&mut core),
            13..=16 => w.undo(&mut core),
            17 => {
                drop(core);
                core = w.start();
                let _ = writeln!(w.log, "restart");
            }
            _ => {
                // The program dies in the middle of something.
                core.test.stop = 1 + w.r.below(7) as u8;
                let _ = writeln!(w.log, "crash at {}", core.test.stop);
                let before = w.files();
                w.person(&mut core);
                drop(core);
                core = w.start();
                w.recovered(&core, &before);
            }
        }
        if step % 5 == 4 || step + 1 == steps {
            w.check(&mut core);
        }
    }
}

#[test]
fn nothing_is_lost_whatever_happens() {
    let from = |name: &str, or: u64| {
        let set = std::env::var(name).ok().and_then(|v| v.parse().ok());
        set.unwrap_or(or)
    };
    let first = from("RANDOM_FROM", 1);
    for seed in first..first + from("RANDOM_ROUNDS", 4) {
        play(seed, 60);
    }
}

/// The page's list of steps, one for each change, against what the folder was after each of them. As on the page: each has
/// the change that it was at first, and what was undone without the page knowing is no step once something else is written.
#[test]
fn undo_and_redo_go_through_the_same_texts_both_ways() {
    let folder = |core: &Core| -> BTreeSet<(String, Vec<u8>)> {
        let own = core.files.values().filter(|r| !r.path.contains("outside"));
        own.map(|r| (r.path.clone(), core.state(r.id).unwrap().0.content))
            .collect()
    };
    for seed in 1..=8u64 {
        let bench = Bench::patient(&format!("steps{seed}"));
        for name in ["a", "b", "c", "outside"] {
            bench.write(&format!("{name}.md"), "Begun. [[a]]\n");
        }
        let mut core = bench.ready();
        let (mut r, mut clock) = (Rng(seed * 7919), 1_766_400_000_000);
        let mut steps: Vec<(String, i64)> = vec![];
        let mut undone: Vec<(String, i64)> = vec![];
        // Where the folder is in `states`, and if the last step is undone without the page knowing.
        let (mut at, mut unknown) = (0, false);
        let mut states = vec![folder(&core)];
        // The note that is open for writing, and the change of its last save.
        let mut open: Option<(i64, i64)> = None;
        for i in 0..120 {
            clock += [1000, 1000, 100_000, 700_000][r.below(4)];
            core.test.clock = Some(clock);
            let mut own: Vec<(String, i64, i64)> = core
                .files
                .values()
                .filter(|f| !f.path.contains("outside") && !names::own(&f.path))
                .map(|f| (names::id(&f.path).into(), f.id, f.head))
                .collect();
            own.sort();
            let (id, note, head) = r.of(&own).cloned().unwrap_or_default();
            let change = match r.below(13) {
                0..=4 if note > 0 => {
                    let same = open.filter(|_| r.below(4) > 0);
                    let (id, note, head) = same
                        .and_then(|o| own.iter().find(|n| n.1 == o.0).cloned())
                        .unwrap_or((id, note, head));
                    let on = same.filter(|o| {
                        o.0 == note
                            && undone.is_empty()
                            && steps.last().is_some_and(|s| s.0 == o.1.to_string())
                    });
                    let old = text(&core.state(note).unwrap().0);
                    let new = match r.below(5) {
                        0 => format!("Anew {i}.\n"),
                        _ => format!("{old}More {i}.\n"),
                    };
                    let saved = core.patiently(|c| c.write_on(&id, head, &new, on.map(|o| o.1)));
                    let change = saved.change.unwrap();
                    open = Some((note, change.parse().unwrap()));
                    change
                }
                5 | 6 => core
                    .patiently(|c| c.create("inbox", &format!("# Quick {i}\n")))
                    .change
                    .unwrap(),
                7 if note > 0 => {
                    core.patiently(|c| c.rename(&id, &format!("x/moved {i}")))
                        .change
                }
                8 if own.len() > 2 => core.patiently(|c| c.remove(&id, head)).unwrap(),
                9 => {
                    bench.write("outside.md", format!("Theirs {i}. [[a]]\n"));
                    core.look_well();
                    continue;
                }
                // The program dies before the page has kept its steps, or an answer never comes.
                10 if at > 0 && !unknown => {
                    let last = steps.last().unwrap().0.clone();
                    assert_eq!(tests::patient_undo(&mut core, &[last]).refused, []);
                    (at, unknown) = (at - 1, true);
                    assert_eq!(folder(&core), states[at], "seed {seed}, {i}");
                    continue;
                }
                _ => {
                    let back = unknown || r.below(2) == 0;
                    let mut presses = r.below(6);
                    while presses > 0 {
                        let from = if back { &mut steps } else { &mut undone };
                        let Some((one, first)) = from.pop() else {
                            break;
                        };
                        let done = tests::patient_undo(&mut core, &[one]);
                        assert_eq!(done.refused, [], "seed {seed}, {i}");
                        let by = done.done[0].by.clone();
                        let id: i64 = by.parse().unwrap();
                        if undone.iter().any(|u| u.1 > id) {
                            continue;
                        }
                        let to = if back { &mut undone } else { &mut steps };
                        to.push((by, first));
                        presses -= 1;
                        match (std::mem::take(&mut unknown), back) {
                            (true, _) => {}
                            (_, true) => at -= 1,
                            _ => at += 1,
                        }
                        assert_eq!(folder(&core), states[at], "seed {seed}, {i}");
                    }
                    continue;
                }
            };
            if steps.last().is_none_or(|s| s.0 != change) {
                assert!(!steps.iter().chain(&undone).any(|s| s.0 == change));
                let first = change.parse().unwrap();
                steps.push((change, first));
                undone.clear();
                (at, unknown) = (at + 1, false);
                states.truncate(at);
                states.push(folder(&core));
            } else {
                *states.last_mut().unwrap() = folder(&core);
            }
        }
        core.check_all();
    }
}

/// Found by `nothing_is_lost_whatever_happens`: another note takes the name of one that has a text waiting.
#[test]
fn a_waiting_text_is_not_replaced_by_another_note() {
    for by_app in [false, true] {
        let bench = Bench::new("waiting");
        bench.write("b.md", "one");
        bench.write("c.md", "another note");
        let mut core = bench.ready();
        let head = |core: &Core, id: &str| core.files[&names::key(&names::path(id))].head;
        let base = head(&core, "b");
        bench.take_out("b.md");
        assert!(!core.write("b", base, "mine").unwrap().ok);
        if by_app {
            let _ = core.rename("c", "b");
        } else {
            bench.rename("c.md", "b.md");
            core.look_now().unwrap();
        }
        if core.files.contains_key("b.md") {
            let base = head(&core, "b");
            assert!(core.write("b", base, "another text").unwrap().ok);
        }
        let waits = underway::unsaved(&core.db).unwrap();
        assert!(waits.iter().any(|u| u.text == "mine"), "{by_app}");
    }
}

/// How other programs save a file: in place, slowly, emptied first, by a new file over the old one, or with the old one moved away.
const WAYS: usize = 5;

/// Another program saves a file `wait` from now, and tries again when it is refused. True: it was told that it worked.
fn other_program(
    path: PathBuf,
    text: String,
    way: usize,
    wait: u64,
    pause: u64,
) -> std::thread::JoinHandle<bool> {
    use std::io::{Seek, Write};
    // Sleeping is far too long for this.
    let spin = |micros: u64| {
        let start = Instant::now();
        while start.elapsed() < Duration::from_micros(micros) {
            std::hint::spin_loop();
        }
    };
    let save = move || -> io::Result<()> {
        let beside = path.with_extension("x");
        match way {
            0 => fs::write(&path, &text),
            1 => {
                let mut file = fs::File::create(&path)?;
                file.write_all(&text.as_bytes()[..text.len() / 2])?;
                spin(pause);
                file.write_all(&text.as_bytes()[text.len() / 2..])
            }
            2 => {
                let mut file = fs::File::options()
                    .create(true)
                    .truncate(false)
                    .write(true)
                    .open(&path)?;
                file.set_len(0)?;
                spin(pause);
                file.rewind()?;
                file.write_all(text.as_bytes())
            }
            3 => {
                fs::write(&beside, &text)?;
                fs::rename(&beside, &path)
            }
            _ => {
                let _ = fs::rename(&path, &beside);
                fs::write(&path, &text)
            }
        }
    };
    std::thread::spawn(move || {
        spin(wait);
        (0..400).any(|_| {
            let done = save().is_ok();
            if !done {
                std::thread::sleep(Duration::from_millis(3));
            }
            done
        })
    })
}

/// The person and another program save the same note at the same moment, and sometimes the app dies in the middle of it.
#[test]
fn both_texts_are_kept_when_two_save_at_once() {
    let rounds = std::env::var("SWAP_ROUNDS").map_or(300, |r| r.parse().unwrap());
    let bench = Bench::new("at-once");
    let mut r = Rng(std::env::var("RANDOM_FROM").map_or(7, |r| r.parse().unwrap()));
    let mut core = bench.ready();
    let (mut lost, mut conflicts, mut saved, mut crashed) = (vec![], 0, 0, 0);
    let mut errors = BTreeSet::new();
    for i in 0..rounds {
        let (id, way) = (format!("d{}/n{i}", i / 200), i % WAYS);
        let path = format!("{id}.md");
        bench.write(&path, format!("base {i}"));
        core.look_at(&path).unwrap();
        let note = core.note(&id);
        let mine = format!("mine {i} {}", "m".repeat(500));
        let theirs = format!("theirs {i} {}", "t".repeat(500));
        let (wait, pause) = (r.below(3000) as u64, r.below(1500) as u64);
        core.test.stop = if r.below(4) == 0 {
            1 + r.below(6) as u8
        } else {
            0
        };
        let full = bench.root().join(&path);
        let other = other_program(full, theirs.clone(), way, wait, pause);
        std::thread::sleep(Duration::from_micros(r.below(2000) as u64));
        let result = core.write(&id, core.files[&names::key(&path)].head, &mine);
        let stopped = core.test.stop > 0;
        if stopped {
            crashed += 1;
            drop(core);
            core = bench.open();
            core.recover().unwrap();
            core.set_indexed().unwrap();
        } else {
            match &result {
                Ok(s) if s.ok => saved += 1,
                Ok(_) => conflicts += 1,
                Err(e) => {
                    errors.insert(format!("{e:?}"));
                }
            }
        }
        let wrote = other.join().unwrap();
        core.look_at(&path).unwrap();
        let mut found: HashSet<Vec<u8>> = core
            .versions(note)
            .into_iter()
            .map(|v| v.state.content)
            .collect();
        for r in core.files.values().filter(|r| r.path == path) {
            found.extend(core.versions(r.id).into_iter().map(|v| v.state.content));
        }
        found.extend(
            underway::unsaved(&core.db)
                .unwrap()
                .into_iter()
                .map(|u| u.text.into_bytes()),
        );
        core.db.execute("DELETE FROM unsaved", []).unwrap();
        if !found.contains(mine.as_bytes()) {
            lost.push(format!("mine {i}, way {way}, {result:?}"));
        }
        if wrote && !found.contains(theirs.as_bytes()) {
            lost.push(format!(
                "theirs {i}, way {way}, stopped {stopped}, {result:?}"
            ));
        }
        if !bench.root().join(&path).exists() {
            lost.push(format!(
                "no file {i}, way {way}, stopped {stopped}, {result:?}"
            ));
        }
    }
    println!(
        "{rounds} rounds: {saved} saved, {conflicts} conflicts, {crashed} crashes, {errors:?}"
    );
    assert!(lost.is_empty(), "{} lost\n{}", lost.len(), lost.join("\n"));
    assert!(errors.is_empty(), "{errors:?}");
}
