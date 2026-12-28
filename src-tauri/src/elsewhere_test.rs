use super::*;
use crate::notes::tests::Bench;
use std::{
    collections::BTreeSet,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
use tauri::async_runtime::block_on;

/// Notes, Minna's data and a folder beside them.
fn bench(name: &str) -> (Bench, Closed, PathBuf) {
    let bench = Bench::new(name);
    bench.write("Boat.md", "A note");
    fs::create_dir_all(bench.data()).unwrap();
    fs::write(bench.data().join("minna.db"), "kept").unwrap();
    let out = bench.base.join("out");
    fs::create_dir_all(&out).unwrap();
    let closed = Closed::new(&[&bench.root(), &bench.data()]);
    (bench, closed, out)
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into()
}

fn soon(what: &str, mut is: impl FnMut() -> bool) {
    let start = Instant::now();
    while !is() {
        assert!(start.elapsed() < Duration::from_secs(20), "never: {what}");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn files_outside_the_notes_are_written_read_and_listed() {
    let (_bench, closed, out) = bench("elsewhere");
    let at = |name: &str| text(&out.join(name));
    closed.write(&at("new/deep/l\u{e5}t.txt"), b"one").unwrap();
    assert_eq!(closed.read(&at("new/deep/l\u{e5}t.txt")).unwrap(), b"one");
    closed.write(&at("new/deep/l\u{e5}t.txt"), b"two").unwrap();
    closed.write(&at("new/10.txt"), &[0, 255, 13]).unwrap();
    closed.write(&at("new/9.txt"), b"").unwrap();
    assert_eq!(closed.read(&at("new/10.txt")).unwrap(), [0, 255, 13]);
    let list = closed.list(&at("new")).unwrap();
    let names: Vec<_> = list.iter().map(|f| (&*f.name, f.folder, f.size)).collect();
    assert_eq!(
        names,
        [("9.txt", false, 0), ("10.txt", false, 3), ("deep", true, 0)]
    );
    assert!(list[0].changed > 1_700_000_000_000 && !list[0].path.contains('?'));
    assert_eq!(closed.read(&list[1].path).unwrap(), [0, 255, 13]);
    assert_eq!(fs::read_dir(out.join("new/deep")).unwrap().count(), 1);

    // What cannot be done says why, and leaves what was there.
    let code = |done: R<()>| done.unwrap_err().code;
    assert_eq!(closed.read(&at("none")).unwrap_err().code, Code::Missing);
    assert_eq!(closed.list(&at("none")).unwrap_err().code, Code::Missing);
    assert_eq!(closed.read(&at("new")).unwrap_err().code, Code::Name);
    assert_eq!(code(closed.write(&at("new"), b"")), Code::Outside);
    assert!(closed.write(&at("new/9.txt/under"), b"").is_err());
    let locked = out.join("new/9.txt");
    let mut how = fs::metadata(&locked).unwrap().permissions();
    how.set_readonly(true);
    fs::set_permissions(&locked, how.clone()).unwrap();
    assert_eq!(code(closed.write(&at("new/9.txt"), b"x")), Code::Readonly);
    assert!(fs::read(&locked).unwrap().is_empty());
    #[expect(clippy::permissions_set_readonly_false)]
    how.set_readonly(false);
    fs::set_permissions(&locked, how).unwrap();
    for wrong in [
        "",
        "list.txt",
        "../list.txt",
        "/list.txt",
        "C:list.txt",
        "https://a.test/x",
        "~/x",
    ] {
        if cfg!(windows) || !wrong.starts_with('/') {
            assert_eq!(code(closed.write(wrong, b"")), Code::Name, "{wrong}");
        }
    }
    assert_eq!(fs::read_dir(out.join("new")).unwrap().count(), 3);
}

#[test]
#[cfg(windows)]
fn no_way_of_writing_a_path_leads_into_the_notes_or_minnas_own_data() {
    let (bench, closed, out) = bench("closed-ways");
    let junction = |name: &str, target: &Path| {
        bench.junction(name, target);
        // Made in the notes, and moved out.
        fs::rename(bench.root().join(name), out.join(name)).unwrap();
    };
    junction("to-notes", &bench.root());
    junction("to-data", &bench.data());
    junction("above", &bench.base);
    fs::create_dir(bench.root().join("Later")).unwrap();
    junction("to-later", &bench.root().join("Later"));
    fs::rename(bench.root().join("Later"), bench.base.join("moved")).unwrap(); // leads nowhere now

    let [root, data, out] = [bench.root(), bench.data(), out].map(|p| text(&p).replace('/', "\\"));
    let base = text(&bench.base).replace('/', "\\");
    let mut ways = vec![
        format!("{root}\\Boat.md"),
        format!("{root}\\new.md"),
        format!("{root}\\.minna\\plugins\\x\\main.js"),
        format!("{data}\\minna.db"),
        root.replace('\\', "/") + "/Boat.md",
        format!("{}\\BOAT.MD", root.to_uppercase()),
        format!("\\\\?\\{root}\\Boat.md"),
        format!("\\\\?\\{}\\new.md", root.to_uppercase()),
        format!("{out}\\..\\notes\\Boat.md"),
        format!("{out}\\none\\..\\..\\data\\minna.db"),
        format!("{base}\\notes.\\Boat.md"),
        format!("{base}\\notes \\Boat.md"),
        format!("{root}\\Boat.md::$DATA"),
        format!("{root}\\Boat.md:hidden"),
        format!("{root}::$INDEX_ALLOCATION\\Boat.md"),
        format!("\\\\.\\{root}\\Boat.md"),
        format!("\\\\?\\GLOBALROOT\\DosDevices\\{root}\\Boat.md"),
        format!("{out}\\to-notes\\Boat.md"),
        format!("{out}\\to-notes\\new.md"),
        format!("{out}\\to-data\\minna.db"),
        format!("{out}\\above\\notes\\Boat.md"),
        format!("{out}\\above\\data\\new"),
        format!("{out}\\to-later\\new.md"),
    ];
    // By way of the network: only where this account may use the hidden shares of its own computer.
    let share = format!("\\\\localhost\\{}$\\{}", &root[..1], &root[3..]);
    if fs::metadata(&share).is_ok() {
        println!("also by {share}");
        ways.push(format!("{share}\\Boat.md"));
        ways.push(format!("{share}\\new.md"));
    }
    if let Some(short) = short(&root) {
        println!("also by {short}");
        ways.push(format!("{short}\\Boat.md"));
        ways.push(format!("{short}\\new.md"));
    }
    for way in &ways {
        for (what, done) in [
            ("read", closed.read(way).map(|_| ())),
            ("write", closed.write(way, b"changed")),
            (
                "list",
                closed
                    .list(Path::new(way).parent().unwrap().to_str().unwrap())
                    .map(|_| ()),
            ),
            ("bin", closed.bin(way)),
        ] {
            // The folder above two of them is an ordinary one.
            let code = done.err().map(|e| e.code);
            if what == "list" && way.starts_with("\\\\.\\") {
                continue;
            }
            assert_eq!(code, Some(Code::Name), "{what} {way}");
        }
    }
    let news = Arc::new(News::settled());
    let watch = closed.watch(&root, true, news);
    assert_eq!(watch.err().unwrap().code, Code::Name);
    assert_eq!(bench.read("Boat.md").unwrap(), "A note");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1, "nothing new");
    assert_eq!(fs::read_dir(&data).unwrap().count(), 1);

    // Nor when the notes are away for a moment: a new folder must not take their place.
    fs::rename(&root, format!("{base}\\away")).unwrap();
    let closed = Closed::new(&[Path::new(&root), Path::new(&data)]);
    for way in [
        format!("{root}\\new.md"),
        format!("{}\\new.md", root.to_uppercase()),
    ] {
        assert_eq!(closed.write(&way, b"").unwrap_err().code, Code::Name);
    }
    assert!(!Path::new(&root).exists());
    fs::rename(format!("{base}\\away"), &root).unwrap();

    // Devices and names that Windows makes into others.
    for way in ["NUL", "x\\CON", "a.", "b ", "c?", "d\\\\?", "e|f"] {
        assert!(
            closed.write(&format!("{out}\\{way}"), b"x").is_err() || way.ends_with(['.', ' ']),
            "{way}"
        );
    }
    for way in [
        "\\\\.\\pipe\\x",
        "\\\\.\\C:",
        "\\\\.\\PhysicalDrive0",
        "NUL",
        "\\\\?\\Volume{0}\\x",
        // This computer's disks are there under other names.
        "\\\\wsl.localhost\\Ubuntu\\mnt\\c\\x",
        "\\\\WSL$\\Ubuntu\\mnt\\c\\x",
        "//wsl.localhost./Ubuntu/x",
        "\\\\?\\UNC\\wsl$\\Ubuntu\\x",
    ] {
        assert_eq!(closed.read(way).unwrap_err().code, Code::Name, "{way}");
    }
}

/// The short name that old programs use, where the drive makes them.
#[cfg(windows)]
fn short(path: &str) -> Option<String> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetShortPathNameW(from: *const u16, to: *mut u16, size: u32) -> u32;
    }
    let from: Vec<u16> = path.encode_utf16().chain([0]).collect();
    let mut to = [0; 1000];
    // SAFETY: the first ends with a zero, and the second has the room that is said.
    let size = unsafe { GetShortPathNameW(from.as_ptr(), to.as_mut_ptr(), 1000) };
    let short = String::from_utf16_lossy(&to[..size as usize]);
    (size > 0 && short != path).then_some(short)
}

#[test]
#[cfg(windows)]
fn only_the_bin_takes_things_away_and_never_what_holds_the_notes() {
    let (bench, closed, out) = bench("bin");
    // A made-up name, which is looked for in the bin afterwards and taken out of it.
    let name = format!("minna-test-{}", std::process::id());
    fs::create_dir(out.join("kept")).unwrap();
    fs::write(out.join("kept/a.txt"), "a").unwrap();
    bench.junction("link", &out.join("kept"));
    fs::rename(bench.root().join("link"), out.join(format!("{name}-link"))).unwrap();
    fs::write(out.join(format!("{name}.txt")), "b").unwrap();
    for above in [&bench.base, bench.base.parent().unwrap(), Path::new("C:\\")] {
        let e = closed.bin(&text(above)).unwrap_err();
        assert_eq!(e.code, Code::Name, "{e:?}");
    }
    let none = closed.bin(&text(&out.join("none"))).unwrap_err();
    assert_eq!(none.code, Code::Missing);
    closed.bin(&text(&out.join(format!("{name}.txt")))).unwrap();
    closed
        .bin(&text(&out.join(format!("{name}-link"))))
        .unwrap();
    assert_eq!(fs::read_dir(&out).unwrap().count(), 1);
    assert!(
        out.join("kept/a.txt").exists(),
        "what a link leads to stays"
    );
    let ours = trash::os_limited::list().unwrap();
    let ours: Vec<_> = ours
        .into_iter()
        .filter(|i| i.name.to_string_lossy().starts_with(&name))
        .collect();
    assert_eq!(ours.len(), 2);
    trash::os_limited::purge_all(ours).unwrap();
}

/// The process is ended in the middle, again and again: the file is always one of the whole ones.
#[test]
fn a_file_is_the_old_or_the_new_one_whenever_it_stops() {
    const SIZE: usize = 3 << 20;
    if let Some(bench) = Bench::given() {
        let closed = Closed::new(&[&bench.root()]);
        for n in (0..=u8::MAX).cycle() {
            closed
                .write(&text(&bench.base.join("out/big")), &vec![n; SIZE])
                .unwrap();
        }
    }
    let (bench, _, out) = bench("halfway");
    fs::write(out.join("big"), vec![7; SIZE]).unwrap();
    for round in 0..8 {
        let mut other = bench
            .process("elsewhere::tests::a_file_is_the_old_or_the_new_one_whenever_it_stops")
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        thread::sleep(Duration::from_millis(300 + round * 37));
        other.kill().unwrap();
        other.wait().unwrap();
        let now = fs::read(out.join("big")).unwrap();
        assert!(now.len() == SIZE && now.iter().all(|b| *b == now[0]));
    }
    // What was left goes with the next, and nothing that only looks like it, nor one that is being written.
    let left = |name: &str, bytes: &str| fs::write(out.join(name), bytes).unwrap();
    let ours = files::half_name(77, 3);
    left(&ours, "half");
    let writing = files::half_name(77, 4);
    left(&writing, "half");
    let open = fs::File::open(out.join(&writing)).unwrap();
    for theirs in ["minna-77-3.tmp", "minna-77-3-00000000.tmp", "minna.tmp"] {
        left(theirs, "theirs");
    }
    fs::create_dir(out.join(files::half_name(77, 5))).unwrap();
    let closed = Closed::new(&[&bench.root()]);
    closed.write(&text(&out.join("big")), b"new").unwrap();
    let names = || -> Vec<_> {
        fs::read_dir(&out)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().into_string().unwrap())
            .collect()
    };
    let there = names();
    assert_eq!(there.len(), 6, "{there:?}");
    assert!(
        there.contains(&writing) && !there.contains(&ours),
        "{there:?}"
    );
    // Whoever writes it can still put it in its place.
    let [half, whole] = [out.join(&writing), out.join("whole")];
    fs::rename(&half, &whole).unwrap();
    fs::rename(&whole, &half).unwrap();
    drop(open);
    closed.write(&text(&out.join("big")), b"new").unwrap();
    assert_eq!(names().len(), 5);
}

/// Reads it all the while as another is put in its place: never missing, never half.
#[test]
fn others_see_a_whole_file_all_the_while() {
    let (_bench, closed, out) = bench("while");
    let at = out.join("list.txt");
    closed.write(&text(&at), &[0; 200_000]).unwrap();
    let over = AtomicBool::new(false);
    thread::scope(|s| {
        s.spawn(|| {
            while !over.load(Ordering::Relaxed) {
                if let Ok(now) = fs::read(&at) {
                    assert!(now.len() == 200_000 && now.iter().all(|b| *b == now[0]));
                }
            }
        });
        let writers: Vec<_> = (0..3)
            .map(|w| {
                let (closed, at) = (&closed, &at);
                s.spawn(move || {
                    for n in 0..20 {
                        closed.write(&text(at), &vec![w * 50 + n; 200_000]).unwrap();
                    }
                })
            })
            .collect();
        let done: Vec<_> = writers.into_iter().map(|w| w.join()).collect();
        over.store(true, Ordering::Relaxed);
        assert!(done.iter().all(Result::is_ok));
    });
    assert_eq!(
        fs::read_dir(&out).unwrap().count(),
        1,
        "nothing left beside it"
    );
}

#[test]
fn what_changes_is_told_and_the_notes_are_not_heard_from_above() {
    let (bench, _, out) = bench("watch");
    let closed = || Closed::new(&[&bench.root(), &bench.data()]);
    let (all, one) = (Arc::new(News::settled()), Arc::new(News::settled()));
    fs::write(out.join("one.txt"), "").unwrap();
    let from_above = closed()
        .watch(&text(&bench.base), true, all.clone())
        .unwrap();
    let _file = closed()
        .watch(&text(&out.join("ONE.txt")), true, one.clone())
        .unwrap();
    bench.write("Boat.md", "changed");
    fs::write(bench.data().join("x"), "").unwrap();
    fs::write(out.join("two.txt"), "").unwrap();
    closed().write(&text(&out.join("one.txt")), b"new").unwrap();
    let mut heard = BTreeSet::new();
    soon("both files", || {
        heard.extend(block_on(all.read()));
        heard.iter().any(|p| p.ends_with("two.txt")) && heard.iter().any(|p| p.ends_with("one.txt"))
    });
    let half = |p: &&String| p.ends_with(".tmp");
    assert_eq!(heard.iter().filter(half).count(), 0, "{heard:?}");
    let closed_ones = |p: &&String| p.contains("Boat") || p.contains("data");
    assert_eq!(heard.iter().filter(closed_ones).count(), 0, "{heard:?}");
    let only: Vec<_> = block_on(one.read());
    assert!(
        only.len() == 1 && only[0].ends_with("one.txt") && !only[0].contains('?'),
        "{only:?}"
    );

    // By way of the network they have another name.
    let base = text(&bench.base).replace('/', "\\");
    let share = format!("\\\\localhost\\{}$\\{}", &base[..1], &base[3..]);
    if fs::metadata(&share).is_ok() {
        println!("also by {share}");
        let far = Arc::new(News::settled());
        let _far = closed().watch(&share, true, far.clone()).unwrap();
        bench.write("Boat.md", "again");
        bench.write("Boat two.md", "again");
        fs::remove_file(bench.root().join("Boat two.md")).unwrap();
        fs::write(bench.data().join("y"), "").unwrap();
        thread::sleep(Duration::from_millis(100));
        fs::write(out.join("far.txt"), "").unwrap();
        let mut heard = BTreeSet::new();
        soon("the far one", || {
            heard.extend(block_on(far.read()));
            heard.iter().any(|p| p.ends_with("far.txt"))
        });
        assert_eq!(heard.iter().filter(closed_ones).count(), 0, "{heard:?}");
    }

    drop(from_above);
    thread::sleep(Duration::from_millis(200));
    all.tell("last".into());
    fs::write(out.join("three.txt"), "").unwrap();
    thread::sleep(Duration::from_millis(200));
    assert!(!block_on(all.read()).iter().any(|p| p.contains("three")));
    let none = closed().watch(&text(&out.join("none")), false, one);
    assert_eq!(none.err().unwrap().code, Code::Missing);
}
