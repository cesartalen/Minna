use super::*;
use crate::notes::tests::Bench;
use serde_json::json;
use std::{collections::BTreeSet, sync::mpsc};
use tauri::async_runtime::block_on;

/// A page that writes down what it hears.
pub struct Page {
    pub app: Arc<App>,
    heard: mpsc::Receiver<Value>,
}

impl Page {
    pub fn new(app: App) -> (Page, Start) {
        let (page, start) = Page::not_shown(app);
        page.app.painted();
        (page, start)
    }
    pub fn not_shown(app: App) -> (Page, Start) {
        let app = Arc::new(app);
        let (page, heard) = channel();
        let start = app.start(page).unwrap();
        (Page { app, heard }, start)
    }
    pub fn open(bench: &Bench) -> Page {
        let (page, _) = Page::new(App::new(bench.data(), false));
        page.app.open(&bench.root()).unwrap();
        page.until("status", |v| v["phase"] == "ready");
        page
    }
    /// Everything heard up to the first event like this.
    pub fn until(&self, event: &str, like: impl Fn(&Value) -> bool) -> Vec<Value> {
        let end = Instant::now() + Duration::from_secs(60);
        let mut all = vec![];
        loop {
            let left = end.saturating_duration_since(Instant::now());
            let next = self
                .heard
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("never heard {event} after {all:?}"));
            let done = next["event"] == event && like(&next["value"]);
            all.push(next);
            if done {
                return all;
            }
        }
    }
    pub fn heard(&self) -> Vec<Value> {
        self.heard.try_iter().collect()
    }
}

impl Drop for Page {
    fn drop(&mut self) {
        self.app.stop();
    }
}

fn channel() -> (Channel<Event>, mpsc::Receiver<Value>) {
    let (tell, heard) = mpsc::channel();
    let tell = Mutex::new(tell);
    let channel = Channel::new(move |body| {
        let tauri::ipc::InvokeResponseBody::Json(text) = body else {
            panic!("events are JSON");
        };
        let _ = lock(&tell).send(serde_json::from_str(&text).unwrap());
        Ok(())
    });
    (channel, heard)
}

fn between<'a>(text: &'a str, from: &str, to: &str) -> &'a str {
    let rest = text.split_once(from).unwrap().1;
    rest.split_once(to).unwrap().0
}

#[test]
fn every_call_in_the_contract_exists_and_is_allowed() {
    let page = include_str!("../../src/core.ts");
    let page = &page[page.find("over Tauri").unwrap()..];
    let mut called = BTreeSet::new();
    for call in ["call(\"", "first(\"", "change(\"", "begin(\""] {
        called.extend(
            page.split(call)
                .skip(1)
                .map(|r| r.split('"').next().unwrap().to_string()),
        );
    }
    assert!(called.len() > 25, "{called:?}");
    let built = between(include_str!("../build.rs"), "= &[", "];");
    let built: BTreeSet<String> = built
        .split('"')
        .skip(1)
        .step_by(2)
        .map(String::from)
        .collect();
    let handled = between(include_str!("main.rs"), "generate_handler![", "]");
    let handled: BTreeSet<String> = handled
        .split("commands::")
        .skip(1)
        .map(|c| c.trim().trim_end_matches(',').into())
        .collect();
    let allowed: Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
    let allowed = allowed["permissions"].as_array().unwrap().iter();
    let allowed: BTreeSet<String> = allowed
        .map(|p| p.as_str().unwrap()["allow-".len()..].replace('-', "_"))
        .collect();
    assert_eq!(called, built);
    assert_eq!(called, handled);
    assert_eq!(called, allowed);
    // Their arguments are the bytes themselves.
    called.retain(|c| {
        !matches!(
            &**c,
            "save_picture" | "http" | "file_write" | "power_write" | "write_other"
        )
    });

    // The names of the arguments too: Tauri turns snake_case into camelCase, and all of ours are single words.
    let ours = include_str!("commands.rs").replace("pub async fn", "pub fn");
    let ours = ours.split_whitespace().collect::<Vec<_>>().join(" ");
    for name in &called {
        let args = between(&ours, &format!("pub fn {name}("), ")");
        let args: BTreeSet<&str> = args
            .split(", ")
            .filter_map(|a| a.split_once(": "))
            .filter(|a| !matches!(a.1, "Now" | "Now<'_>" | "WebviewWindow"))
            .map(|a| a.0)
            .collect();
        let sent = page
            .split(&format!("(\"{name}\""))
            .nth(1)
            .unwrap()
            .split(')')
            .next()
            .unwrap();
        let mut sent: BTreeSet<&str> = match sent.split_once('{') {
            Some((_, rest)) => rest
                .trim_end_matches('}')
                .split([',', '}'])
                .map(|a| a.split(':').next().unwrap().trim())
                .filter(|a| !a.is_empty())
                .collect(),
            None => BTreeSet::new(),
        };
        if matches!(&**name, "start" | "open_folder") {
            sent.insert("events");
        }
        assert_eq!(sent, args, "{name}");
    }
}

#[test]
fn nothing_chosen_is_empty_and_no_error() {
    let bench = Bench::new("nothing");
    let (page, start) = Page::new(App::new(bench.data(), true));
    assert_eq!((start.folder, start.safe.as_str()), (None, "asked"));
    assert_eq!(page.app.ask(|_, r| edit::notes(&r.db)).unwrap(), []);
    assert_eq!(
        page.app.save(|c| c.create("", "x")).unwrap_err().code,
        Code::Folder
    );
}

#[test]
fn what_was_made_ready_is_used_only_while_it_is_true() {
    let bench = Bench::new("ready");
    bench.write("a.md", "# One");
    let page = Page::open(&bench);
    let folder = page.app.folder().unwrap().unwrap();
    let title = || {
        let start = page.app.start(channel().0).unwrap();
        start.notes[0].title.clone()
    };
    page.app.prepare().unwrap();
    // To see that it is this one that is used.
    lock(&folder.ready).as_mut().unwrap().1[0].title = "Ready".into();
    assert_eq!(title(), "Ready");
    assert_eq!(title(), "One", "used once");

    page.app.prepare().unwrap();
    let head = folder.core().unwrap().head_of("a");
    let saved = page.app.save(|c| c.write("a", head, "# Two")).unwrap();
    assert!(saved.ok);
    assert_eq!(title(), "Two");
}

#[test]
fn only_our_own_places_are_shown_and_a_made_folder_may_be_opened() {
    let bench = Bench::new("places");
    let (page, _) = Page::new(App::new(bench.data(), false));
    let none = page.app.place(Which::Notes).unwrap_err();
    assert_eq!(none.code, Code::Folder);
    let made = page.app.make_folder(&bench.root()).unwrap();
    page.app.is_chosen(Path::new(&made.path)).unwrap();
    page.app.open(Path::new(&made.path)).unwrap();
    let notes = page.app.place(Which::Notes).unwrap();
    assert_eq!(folder::shown(&notes), made.path);
    let plugins = page.app.place(Which::Plugins).unwrap();
    assert!(plugins.is_dir() && plugins.starts_with(&notes));
    let which = |s: &str| serde_json::from_value::<Which>(json!(s)).is_ok();
    assert!(which("notes") && which("plugins") && !which("C:\\") && !which(".."));
}

#[test]
fn events_come_before_the_answer_and_in_order() {
    let bench = Bench::new("events");
    for i in 0..30 {
        bench.write(&format!("{i}.md"), format!("# {i}"));
    }
    let page = Page::open(&bench);
    let saved = page.app.save(|c| c.create("inbox", "# New\n")).unwrap();
    let seq = saved.seq.unwrap();
    // Minna's own files may be read at any time, and are told of with no note.
    let about_new =
        |e: &&Value| e["event"] == "changed" && e["value"]["notes"][0]["id"] == "inbox/New";
    let heard = page.heard();
    let last = heard
        .iter()
        .rfind(about_new)
        .expect("told before the answer");
    assert_eq!(last["value"]["seq"], seq);
    assert_eq!(
        (&last["value"]["by"], &last["value"]["notes"][0]["id"]),
        (&json!("app"), &json!("inbox/New"))
    );
    assert_eq!(last["value"]["notes"][0]["head"], saved.head);

    // The same text: nothing to tell, and a number the page has already heard.
    let same = page
        .app
        .save(|c| c.write("inbox/New", saved.head, &c.text("inbox/New")))
        .unwrap();
    assert_eq!(same.change.as_deref(), Some(""));
    let heard = page.heard();
    assert_eq!(heard.iter().find(about_new), None);
    let numbers = heard.iter().filter_map(|e| e["value"]["seq"].as_u64());
    assert_eq!(same.seq, Some(numbers.fold(seq, u64::max)));

    // A conflict is an answer without `seq`. What the others wrote is told as theirs.
    bench.write("inbox/New.md", "theirs");
    let refused = page
        .app
        .save(|c| c.write("inbox/New", saved.head, "mine"))
        .unwrap();
    assert!(!refused.ok && refused.seq.is_none());
    let told = page.until("changed", |v| {
        v["by"] == "outside" && v["notes"][0]["id"] == "inbox/New"
    });
    assert!(told.last().unwrap()["value"]["notes"][0]["head"] == refused.head);

    // The page is loaded again: a new channel, the numbers go on, and everything is in the answer.
    let (channel, heard) = channel();
    let again = page.app.start(channel).unwrap();
    assert!(again.seq > seq);
    assert_eq!((again.notes.len(), again.unsaved.len()), (31, 1));
    assert_eq!(
        again.folder.as_deref(),
        Some(&*folder::shown(&fs::canonicalize(bench.root()).unwrap()))
    );
    page.app.save(|c| c.create("", "# Last\n")).unwrap();
    assert!(heard.try_iter().any(|e: Value| e["event"] == "changed" && e["value"]["seq"].as_u64() > Some(again.seq)));
}

#[test]
fn many_notes_come_in_parts_of_500() {
    let bench = Bench::new("parts-of-500");
    for i in 0..1200 {
        bench.write(&format!("d{}/{i}.md", i % 7), format!("# Note {i}\ntext"));
    }
    let (page, _) = Page::new(App::new(bench.data(), false));
    page.app.open(&bench.root()).unwrap();
    let heard = page.until("status", |v| v["phase"] == "ready");
    let changed: Vec<&Value> = heard
        .iter()
        .filter(|e| e["event"] == "changed")
        .map(|e| &e["value"])
        .collect();
    let mut last = 0;
    let mut read = BTreeSet::new();
    for event in &changed {
        assert_eq!(event["by"], "index");
        assert!(event["seq"].as_u64().unwrap() > last);
        last = event["seq"].as_u64().unwrap();
        let notes = event["notes"].as_array().unwrap();
        assert!(notes.len() <= 500);
        read.extend(
            notes
                .iter()
                .filter(|n| n["head"] != 0)
                .map(|n| n["id"].to_string()),
        );
    }
    assert_eq!(read.len(), 1200);
    assert_eq!(changed[0]["notes"][0]["head"], 0, "names first");
    let parts = changed.iter().find(|e| !e["parts"].is_null()).unwrap();
    assert_eq!(parts["parts"]["list"].as_array().unwrap().len(), 7);
}

#[test]
fn the_last_folder_is_opened_again_and_another_can_be_chosen() {
    let (one, two) = (Bench::new("one"), Bench::new("two"));
    one.write("a.md", "one");
    two.write("b.md", "two");
    drop(Page::open(&one));
    let (page, start) = Page::new(App::new(one.data(), false));
    assert_eq!(
        start.notes[0].id, "a",
        "from the database, before the folder is looked at"
    );
    page.app.open(&two.root()).unwrap();
    let ids = |app: &App| -> Vec<String> {
        app.ask(|_, r| edit::notes(&r.db))
            .unwrap()
            .into_iter()
            .map(|n| n.id)
            .collect()
    };
    let end = Instant::now() + Duration::from_secs(30);
    while ids(&page.app) != ["b"] {
        assert!(Instant::now() < end);
        thread::sleep(Duration::from_millis(20));
    }
    // One that cannot be opened leaves the one that is.
    assert_eq!(
        page.app.open(&two.base.join("none")).unwrap_err().code,
        Code::Folder
    );
    assert_eq!(ids(&page.app), ["b"]);
    // The first one was let go.
    let other = store::open(&one.data(), &one.root()).unwrap();
    assert_eq!(other.files.len(), 5, "a, and the four for agents");
}

#[test]
fn a_folder_that_is_away_at_the_start_comes_back() {
    let bench = Bench::new("away-at-start");
    bench.write("k/a.md", "a");
    drop(Page::open(&bench));
    let away = bench.base.join("unplugged");
    fs::rename(bench.root(), &away).unwrap();
    let (page, start) = Page::new(App::new(bench.data(), false));
    assert_eq!((start.status.phase, start.notes.len()), (Phase::Away, 0));
    assert!(start.folder.is_some());
    fs::rename(&away, bench.root()).unwrap();
    let heard = page.until("changed", |v| v["notes"][0]["id"] == "k/a");
    assert_eq!(
        heard.last().unwrap()["value"]["parts"]["list"][0]["title"],
        "k"
    );
}

#[test]
fn a_page_that_went_down_is_told_of_once_and_loses_its_plugins_only_if_it_goes_on() {
    use crate::fallen::Then;
    let bench = Bench::new("fell");
    bench.write(
        ".minna/plugins/lamp/plugin.json",
        r#"{"name":"Lamp","api":1}"#,
    );
    bench.write(".minna/plugins/lamp/main.js", "");
    let app = App::new(bench.data(), false);
    app.open(&bench.root()).unwrap();
    let (page, start) = Page::new(app);
    assert!(!start.fell);
    Person(Default::default())
        .allow(&page, "lamp", true)
        .unwrap();
    let app = page.app.clone();
    let start = || {
        let start = app.start(Channel::new(|_| Ok(()))).unwrap();
        (start.fell, start.safe)
    };
    let now = std::cell::Cell::new(1000);
    let fell = || {
        now.set(now.get() + 20);
        app.fell_at("main", now.get())
    };
    let started = || app.keep(|k| k.starting = false).unwrap();
    for _ in 0..2 {
        started();
        assert_eq!(fell(), Then::Again);
        assert_eq!(start(), (true, "".into()));
        assert_eq!(start(), (false, "".into()), "loaded again by hand");
    }
    started();
    assert_eq!(fell(), Then::Safe);
    assert_eq!(start(), (true, "failed".into()));
    // Also when all of Minna had to be started again.
    assert_eq!(fell(), Then::Safe);
    assert_eq!(App::new(bench.data(), false).safe, "failed");
    assert_eq!(fell(), Then::Stop);
}

#[test]
fn windows_that_go_down_together_are_one_fall() {
    use crate::fallen::Then;
    let app = App::new(Bench::new("blow").data(), false);
    let small = ["lamp-1", "lamp-2", "lamp-3", "lamp-4"];
    for window in small {
        assert_eq!(app.fell_at(window, 1000), Then::Again);
    }
    assert!(!app.kept().fell, "nothing to tell the next page");
    assert_eq!(app.fell_at("main", 1001), Then::Again);
    assert_eq!(app.fell_at("", 1001), Then::Again, "and the browser itself");
    assert_eq!(app.kept().falls, [1000]);
    assert!(app.kept().fell);
    // One that goes on by itself is counted each time.
    let one = [1002, 1003, 1004].map(|now| app.fell_at("lamp-1", now));
    assert_eq!(one, [Then::Again, Then::Safe, Then::Safe]);
    assert_eq!(app.fell_at("lamp-1", 1005), Then::Stop);
}

#[test]
fn what_was_typed_is_given_to_each_page_until_it_is_saved() {
    let bench = Bench::new("typed");
    let start = |app: &Arc<App>| app.start(Channel::new(|_| Ok(()))).unwrap();
    let draft = |text: &str| Draft {
        id: None,
        base: String::new(),
        text: text.into(),
        folder: "inbox".into(),
        head: 0,
    };
    let kept = [("b".into(), draft("one two"))].into();
    let app = App::new(bench.data(), false);
    app.drafts.tell("b".into(), Some(draft("one"))).unwrap();
    app.drafts.tell("b".into(), Some(draft("one two"))).unwrap();
    app.fell_at("main", 1000);
    let page = start(&Arc::new(app));
    assert_eq!((page.drafts, page.typing), (kept, false));

    let app = App::new(bench.data(), false);
    app.drafts.tell("b".into(), Some(draft("one two"))).unwrap();
    app.fell_at("", 2000);
    // The next one goes down too, before its page has done anything about it.
    App::new(bench.data(), false).fell_at("", 2001);
    let (page, first) = Page::new(App::new(bench.data(), false));
    assert_eq!(first.drafts["b"], draft("one two"));
    assert!(first.typing, "nobody has been told");
    page.app.begun().unwrap();
    assert_eq!(start(&page.app).drafts, first.drafts, "it is not saved");
    page.app.drafts.tell("b".into(), None).unwrap();
    assert!(start(&page.app).drafts.is_empty());
}

#[test]
fn it_is_told_when_what_is_typed_cannot_be_read_or_kept() {
    let bench = Bench::new("typed-bad");
    fs::create_dir_all(bench.data()).unwrap();
    fs::write(bench.data().join("drafts.json"), "{").unwrap();
    let (page, _) = Page::new(App::new(bench.data(), false));
    let said = |words: &str| {
        page.until("trouble", |v| {
            v["message"].as_str().unwrap().contains(words)
        })
    };
    page.app.begun().unwrap();
    said("could not be read");
    fs::create_dir_all(bench.data().join("drafts.json.tmp")).unwrap();
    let draft = Draft {
        id: None,
        base: String::new(),
        text: "one".into(),
        folder: "inbox".into(),
        head: 0,
    };
    assert!(page.app.typed_now("b".into(), Some(draft)).is_err());
    said("cannot be kept");
}

#[test]
fn a_start_that_never_finished_is_followed_by_a_safe_one() {
    let bench = Bench::new("safe");
    let app = App::new(bench.data(), false);
    app.keep(|k| k.starting = true).unwrap();
    assert_eq!(App::new(bench.data(), false).safe, "failed");
    assert_eq!(App::new(bench.data(), true).safe, "asked");
    app.keep(|k| k.starting = false).unwrap();
    assert_eq!(App::new(bench.data(), false).safe, "");
    // A page that hangs long after its start does not say `started` when it is to close. One that nobody has seen may still begin.
    let (page, _) = Page::not_shown(app);
    page.app.closing();
    assert_eq!(App::new(bench.data(), false).safe, "");
    page.app.painted();
    page.app.closing();
    assert_eq!(App::new(bench.data(), false).safe, "failed");
    drop(page);
    // Without a plugin that is on it was something else, and there is nothing to say.
    bench.write(
        ".minna/plugins/lamp/plugin.json",
        r#"{"name":"Lamp","api":1}"#,
    );
    bench.write(".minna/plugins/lamp/main.js", "");
    let begin = || {
        let app = App::new(bench.data(), false);
        app.open(&bench.root()).unwrap();
        app.keep(|k| k.starting = true).unwrap();
        app.stop();
        Page::new(App::new(bench.data(), false))
    };
    let (page, start) = begin();
    assert_eq!(start.safe, "");
    Person(Default::default())
        .allow(&page, "lamp", true)
        .unwrap();
    drop(page);
    assert_eq!(begin().1.safe, "failed");
    // Half a file is no settings, and no reason not to start.
    fs::write(bench.data().join("app.json"), "{\"folder\":").unwrap();
    assert!(App::new(bench.data(), false).kept().folder.is_none());
}

#[test]
fn a_panic_in_the_middle_of_a_change_is_undone() {
    let bench = Bench::new("panic");
    bench.write("a.md", "a");
    let page = Page::open(&bench);
    let app = page.app.clone();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        app.change(|c| -> R<((), By)> {
            c.db.execute_batch("BEGIN; DELETE FROM note;").unwrap();
            c.files.clear();
            panic!("on purpose");
        })
    }));
    assert!(result.is_err());
    let saved = page
        .app
        .save(|c| c.write("a", c.head_of("a"), "b"))
        .unwrap();
    assert!(saved.ok);
}

#[test]
fn a_kept_text_survives_that_the_page_is_loaded_again() {
    let bench = Bench::new("reloaded");
    bench.write("n.md", "one");
    let page = Page::open(&bench);
    let save = |base: i64, text: &str| page.app.save(|c| c.write("n", base, text)).unwrap();
    let kept =
        |start: &Start| -> Vec<String> { start.unsaved.iter().map(|u| u.text.clone()).collect() };
    let head = page
        .app
        .change(|c| Ok((c.head_of("n"), By::App)))
        .unwrap()
        .0;
    assert!(!save(head - 1, "never shown again").ok);
    let start = page.app.start(channel().0).unwrap();
    assert_eq!(kept(&start), ["never shown again"]);
    // The new page does not have that text, so its saves do not take the place of it.
    assert!(!save(head - 1, "a second one").ok);
    assert!(save(head, "two").ok);
    let start = page.app.start(channel().0).unwrap();
    assert_eq!(kept(&start), ["never shown again"]);
}

#[test]
fn the_status_is_away_as_soon_as_a_save_finds_it() {
    let bench = Bench::new("away-at-once");
    bench.write("a.md", "a");
    let page = Page::open(&bench);
    let status = page.app.folder().unwrap().unwrap().status();
    assert_eq!(
        (status.done, status.total),
        (1, 1),
        "not the files for agents"
    );
    let head = page
        .app
        .change(|c| Ok((c.head_of("a"), By::App)))
        .unwrap()
        .0;
    let away = bench.base.join("unplugged");
    fs::rename(bench.root(), &away).unwrap();
    let error = page.app.save(|c| c.write("a", head, "typed")).unwrap_err();
    assert_eq!(error.code, Code::Folder);
    let status = page.app.folder().unwrap().unwrap().status();
    assert_eq!(status.phase, Phase::Away);
    fs::rename(&away, bench.root()).unwrap();
    // Without waiting for the minute to be over.
    let start = Instant::now();
    page.until("status", |v| v["phase"] == "ready");
    assert!(start.elapsed() < Duration::from_secs(20));
}

#[test]
fn only_a_folder_that_was_chosen_is_opened() {
    let (one, two) = (Bench::new("chosen"), Bench::new("not-chosen"));
    let app = App::new(one.data(), false);
    let ok = |path: &Path| app.is_chosen(path).is_ok();
    assert!(!ok(&one.root()) && !ok(&two.root()));
    lock(&app.picked).push(one.root());
    assert!(ok(&one.root()) && !ok(&two.root()));
    // As `inspect_folder` writes it.
    assert!(ok(Path::new(&folder::inspect(&one.root()).path)));
    app.open(&one.root()).unwrap();
    app.stop();
    let later = App::new(one.data(), false);
    assert!(later.is_chosen(&one.root()).is_ok() && later.is_chosen(&two.root()).is_err());
    // Both commands ask.
    for name in ["open_folder", "inspect_folder"] {
        let body = between(
            include_str!("commands.rs"),
            &format!("pub fn {name}("),
            "\n}",
        );
        assert!(body.contains("app.is_chosen(&path)?;"), "{name}");
    }
}

// ---- a file that never opens

/// Runs it on a thread of its own, since it may never come back.
#[cfg(windows)]
fn answer<T: Send + 'static>(
    page: &Page,
    run: impl FnOnce(&App) -> T + Send + 'static,
) -> impl FnOnce() -> T {
    let (tell, told) = mpsc::channel();
    let app = page.app.clone();
    thread::spawn(move || tell.send(run(&app)));
    move || {
        told.recv_timeout(Duration::from_secs(20))
            .expect("no answer in 20 seconds")
    }
}

#[cfg(windows)]
#[test]
fn a_file_that_never_opens_stops_only_its_own_note() {
    let bench = Bench::new("never-opens");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let page = Page::open(&bench);
    let folder = page.app.folder().unwrap().unwrap();
    let head = |id: &str| folder.core().unwrap().head_of(id);
    let (a, b) = (head("a"), head("b"));
    let stuck = crate::notes::tests::Stuck::new(&bench.root().join("a.md"));
    let write = |id: &'static str, base: i64, text: &'static str| {
        answer(&page, move |app| {
            app.typed(Some(id), text, |c| c.write(id, base, text))
        })
    };
    let first = write("a", a, "typed in a");
    thread::sleep(Duration::from_millis(300));
    let other = write("b", b, "typed in b");
    let found = answer(&page, |app| {
        app.ask(|_, r| search::search(&r.db, &mut r.words, "b"))
    });
    let start = Instant::now();
    assert_eq!(found().unwrap().hits.len(), 1);
    assert!(start.elapsed() < Duration::from_secs(2), "search waits");
    assert_eq!(first().unwrap_err().code, Code::Busy);
    assert!(other().unwrap().ok);
    // The same note again: at once, and the newer text is the one that is kept.
    let start = Instant::now();
    let again = write("a", a, "typed in a, and more")();
    assert_eq!(again.unwrap_err().code, Code::Busy);
    assert!(start.elapsed() < Duration::from_secs(2), "waits again");
    let kept = underway::unsaved(&folder.reader().db).unwrap();
    let kept: Vec<_> = kept.iter().map(|u| &*u.text).collect();
    assert_eq!(kept, ["typed in a, and more"]);

    drop(stuck);
    let end = Instant::now() + Duration::from_secs(20);
    while !write("a", a, "typed last")().is_ok_and(|s| s.ok) {
        assert!(Instant::now() < end, "never saved");
        thread::sleep(Duration::from_millis(20));
    }
    thread::sleep(Duration::from_millis(500));
    assert_eq!(bench.read("a.md").unwrap(), "typed last");
    assert_eq!(bench.read("b.md").unwrap(), "typed in b");
    let core = folder.core().unwrap();
    assert_eq!(core.authors(core.note("a")), ["user", "found"]);
    assert_eq!(underway::unsaved(&core.db).unwrap().len(), 0);
}

#[cfg(windows)]
#[test]
fn the_first_reading_goes_on_past_a_file_that_never_opens() {
    let bench = Bench::new("never-read");
    bench.write("a.md", "a");
    bench.write("b.md", "b");
    let (page, _) = Page::new(App::new(bench.data(), false));
    let stuck = crate::notes::tests::Stuck::new(&bench.root().join("a.md"));
    page.app.open(&bench.root()).unwrap();
    let folder = page.app.folder().unwrap().unwrap();
    let wait = |what: &str, done: &dyn Fn() -> bool| {
        let end = Instant::now() + Duration::from_secs(20);
        while !done() {
            assert!(Instant::now() < end, "never: {what}");
            thread::sleep(Duration::from_millis(20));
        }
    };
    wait("ready", &|| folder.status().phase == Phase::Ready);
    assert_eq!(folder.core().unwrap().text("b"), "b");
    drop(stuck);
    wait("read", &|| {
        let core = folder.core().unwrap();
        core.head_of("a") > 0 && core.text("a") == "a"
    });
    let core = folder.core().unwrap();
    assert_eq!(core.authors(core.note("a")), ["found"]);
}

#[test]
fn a_text_that_has_to_wait_for_its_turn_is_kept_at_once() {
    let bench = Bench::new("early");
    bench.write("a.md", "a");
    let page = Page::open(&bench);
    let folder = page.app.folder().unwrap().unwrap();
    let kept = || underway::unsaved(&folder.reader().db).unwrap();
    let core = folder.core().unwrap();
    let base = core.head_of("a");
    thread::scope(|s| {
        let app = &page.app;
        let write = s.spawn(move || app.typed(Some("a"), "typed", |c| c.write("a", base, "typed")));
        let create = s.spawn(move || app.typed(None, "new", |c| c.create("", "new")));
        thread::sleep(Duration::from_secs(1));
        let mut now: Vec<_> = kept().into_iter().map(|u| (u.id, u.text)).collect();
        now.sort();
        assert_eq!(
            now,
            [(None, "new".into()), (Some("a".into()), "typed".into())]
        );
        drop(core);
        assert!(write.join().unwrap().unwrap().ok && create.join().unwrap().unwrap().ok);
    });
    assert_eq!(kept(), []);
}

#[cfg(windows)]
#[test]
fn a_note_waits_no_longer_for_six_that_never_open_than_for_one() {
    let bench = Bench::new("six");
    let names = ["s1", "s2", "s3", "s4", "s5", "s6", "well"];
    for name in names {
        bench.write(&format!("{name}.md"), name);
    }
    let page = Page::open(&bench);
    let folder = page.app.folder().unwrap().unwrap();
    let heads = names.map(|n| folder.core().unwrap().head_of(n));
    let stuck = |n: &&str| crate::notes::tests::Stuck::new(&bench.root().join(format!("{n}.md")));
    let _stuck: Vec<_> = names[..6].iter().map(stuck).collect();
    let start = Instant::now();
    let saves: Vec<_> = (0..7)
        .map(|i| {
            // The healthy one comes last.
            thread::sleep(Duration::from_millis(if i == 6 { 200 } else { 0 }));
            answer(&page, move |app| {
                let save = || {
                    app.typed(Some(names[i]), "typed", |c| {
                        c.write(names[i], heads[i], "typed")
                    })
                };
                let mut saved = save();
                // It has little time left after the others, too little when the computer is loaded. The page tries again.
                while i == 6 && saved.as_ref().is_err_and(|e| e.code == Code::Busy) {
                    assert!(start.elapsed() < wait::PATIENCE * 5, "never saved");
                    saved = save();
                }
                (saved, Instant::now())
            })
        })
        .collect();
    let mut saves: Vec<_> = saves.into_iter().map(|s| s()).collect();
    let (well, at) = saves.pop().unwrap();
    assert!(well.unwrap().ok);
    let took = at - start;
    // One after the other the six would take six times `PATIENCE`. On a calm computer it is 3.8 seconds.
    assert!(took < wait::PATIENCE * 5, "{took:?}");
    for (saved, _) in saves {
        assert_eq!(saved.unwrap_err().code, Code::Busy);
    }
    assert_eq!(underway::unsaved(&folder.reader().db).unwrap().len(), 6);
}

/// Ends as when the window is closed, just after something was typed and while something else hangs. Only for the test
/// below, which starts it.
#[test]
fn a_process_that_is_closed() {
    let Some(bench) = Bench::given() else {
        return;
    };
    let page = Page::open(&bench);
    let folder = page.app.folder().unwrap().unwrap();
    // The first looks are over.
    thread::sleep(Duration::from_secs(1));
    let core = folder.core().unwrap();
    let app = page.app.clone();
    thread::spawn(move || app.typed(Some("a"), "typed", |c| c.write("a", 0, "typed")));
    thread::sleep(Duration::from_millis(50));
    bench.write(".minna/shot.png", "private");
    page.app.end();
    std::mem::forget(core);
    std::process::exit(0);
}

#[test]
fn what_was_typed_just_before_the_end_is_kept() {
    let bench = Bench::new("closed");
    bench.write("a.md", "a");
    let done = bench
        .process("commands::tests::a_process_that_is_closed")
        .output()
        .unwrap();
    assert!(done.status.success(), "{done:?}");
    assert_eq!(bench.read(".minna/shot.png"), None);
    let core = bench.ready();
    let kept = underway::unsaved(&core.db).unwrap();
    assert_eq!((kept.len(), &*kept[0].text), (1, "typed"));
}

#[test]
fn powers_are_refused_without_a_yes_and_end_with_the_page() {
    let bench = Bench::new("yes");
    let (page, _) = Page::new(App::new(bench.data(), false));
    // With no folder there is nobody who can have said yes.
    assert!(page.app.may("lamp", "programs").is_err());
    drop(page);
    bench.write(".minna/plugins/lamp/main.js", "");
    let about = r#"{"name":"Lamp","api":1,"powers":["internet"]}"#;
    bench.write(".minna/plugins/lamp/plugin.json", about);
    let page = Page::open(&bench);
    let refused = |power| page.app.may("lamp", power).unwrap_err().code;
    assert_eq!(refused("internet"), Code::Power);
    let list = page.app.ask(|f, r| plugins::list(&r.db, &f.root)).unwrap();
    let offer = &list.iter().find(|p| p.id == "lamp").unwrap().offer;
    let allow = |c: &mut Core| Ok((plugins::allow(&c.db, &c.root, "lamp", offer)?, By::App));
    page.app.change(allow).unwrap();
    page.app.may("lamp", "internet").unwrap();
    assert_eq!(refused("programs"), Code::Power);

    // A page that is loaded again knows nothing of what the one before had going.
    let bench = Bench::new("program-of-a-page");
    let what = match cfg!(windows) {
        true => json!({ "file": "ping", "args": ["-n", "60", "127.0.0.1"] }),
        false => json!({ "file": "sleep", "args": ["60"] }),
    };
    let what = serde_json::from_value(what).unwrap();
    let place = bench.base.clone();
    let start = move || Program::start(&what, &place, &place);
    let powers = &page.app.powers;
    let number = page.app.start(channel().0).unwrap().page;
    block_on(powers.program((number, "lamp", "run/1"), || Ok(()), start)).unwrap();
    assert_eq!(powers.count(), 1);
    assert_eq!(page.app.start(channel().0).unwrap().page, number + 1);
    assert_eq!(powers.count(), 0);
}

/// Answers for a person, and counts how many times they were asked.
struct Person(std::cell::RefCell<Vec<String>>);
impl Person {
    fn allow(&self, page: &Page, id: &str, yes: bool) -> R<PluginInfo> {
        self.allow_by("", page, id, yes)
    }
    fn allow_by(&self, by: &str, page: &Page, id: &str, yes: bool) -> R<PluginInfo> {
        let list = page.app.ask(|f, r| plugins::list(&r.db, &f.root)).unwrap();
        let offer = list.into_iter().find(|p| p.id == id).unwrap().offer;
        let ask = async |text| {
            self.0.borrow_mut().push(text);
            Some(yes)
        };
        block_on(page.app.allow(id.into(), offer, by.into(), ask))
    }
    fn asked(&self) -> usize {
        self.0.borrow().len()
    }
}

#[test]
fn a_new_power_is_asked_about_outside_the_page_and_that_answer_counts() {
    let bench = Bench::new("asked");
    let lamp = |id: &str, name: &str, powers: &str| {
        let about = json!({ "name": name, "api": 1, "powers": powers.split_whitespace().collect::<Vec<_>>() });
        bench.write(
            &format!(".minna/plugins/{id}/plugin.json"),
            about.to_string(),
        );
        bench.write(&format!(".minna/plugins/{id}/main.js"), "");
    };
    lamp("plain", "Plain", "");
    lamp("lamp", "Lamp", "internet");
    let page = Page::open(&bench);
    let person = Person(Default::default());
    let state = |id: &str| {
        let list = page.app.ask(|f, r| plugins::list(&r.db, &f.root)).unwrap();
        let p = list.into_iter().find(|p| p.id == id).unwrap();
        (p.state, p.had.join(" "))
    };
    // One with no power too: the page's word is not enough, nor for one that has been turned off, or for other files.
    let title = || {
        person
            .0
            .borrow()
            .last()
            .unwrap()
            .split('\n')
            .next()
            .unwrap()
            .to_string()
    };
    let refused = |id| person.allow(&page, id, false).unwrap_err().code == Code::Power;
    assert!(refused("plain") && title() == "Turn on a plugin?");
    assert_eq!(state("plain").0, "new");
    page.heard();
    person.allow(&page, "plain", true).unwrap();
    // Told to the page, whoever asked. The look at the folder can still come to tell of the files, but that is "outside".
    page.until("changed", |v| {
        v["stale"]["plugins"] == true && v["by"] == "app"
    });
    bench.write(".minna/plugins/plain/main.js", "// two");
    assert!(refused("plain") && title() == "Run the new files of a plugin?");
    let off = |c: &mut Core| Ok((plugins::deny(&c.db, &c.root, "plain")?, By::App));
    page.app.change(off).unwrap();
    assert!(refused("plain") && title() == "Turn on a plugin?");
    assert_eq!((state("plain").0, person.asked()), ("off".into(), 4));
    person.0.borrow_mut().clear();
    page.app.asked.try_lock().unwrap().clear();
    person.allow(&page, "flashcards", false).unwrap();
    assert_eq!(person.asked(), 0);

    // What comes with Minna is asked about too, or any plugin could turn it on and act in its name. Once is enough.
    let own = "quick-capture";
    assert!(person.allow(&page, own, false).is_err() && person.asked() == 1);
    assert!(page.app.may(own, "desktop").is_err());
    person.allow(&page, own, true).unwrap();
    page.app.may(own, "desktop").unwrap();
    person.allow(&page, own, false).unwrap();
    assert_eq!(person.asked(), 2);
    person.0.borrow_mut().clear();

    assert_eq!(
        person.allow(&page, "lamp", false).unwrap_err().code,
        Code::Power
    );
    assert_eq!(state("lamp"), ("new".into(), "".into()));
    assert!(page.app.may("lamp", "internet").is_err());
    person.allow(&page, "lamp", true).unwrap();
    page.app.may("lamp", "internet").unwrap();
    // One that asks for nothing can do the same by way of this one.
    let asks = page.app.ask(|f, r| {
        let list = plugins::list(&r.db, &f.root)?;
        let plain = list.iter().find(|p| p.id == "plain").unwrap();
        plugins::question(&r.db, &f.root, "plain", &plain.offer)
    });
    let asks = asks.unwrap().unwrap();
    let through = "can also use the internet and read what you copy and show windows over other programs by way of quick-capture and lamp.";
    assert!(
        asks.contains(through) && asks.contains("read all your notes, change them, and send them"),
        "{asks}"
    );
    assert_eq!(person.asked(), 2);

    // What the copy before had going stops when there is another.
    let number = page.app.start(channel().0).unwrap().page;
    let what = match cfg!(windows) {
        true => json!({ "file": "ping", "args": ["-n", "60", "127.0.0.1"] }),
        false => json!({ "file": "sleep", "args": ["60"] }),
    };
    let (what, place) = (serde_json::from_value(what).unwrap(), bench.base.clone());
    let start = move || Program::start(&what, &place, &place);
    let powers = &page.app.powers;
    block_on(powers.program((number, "lamp", "odd"), || Ok(()), start)).unwrap();
    bench.write(".minna/plugins/lamp/main.js", "// two");
    person.allow(&page, "lamp", true).unwrap();
    assert_eq!((person.asked(), powers.count()), (3, 0));

    // More than it had, and all of it when it has been off.
    lamp("lamp", "Lamp", "internet programs");
    assert!(person.allow(&page, "lamp", false).is_err());
    let text = person.0.borrow().last().unwrap().clone();
    assert!(
        text.contains("start programs on this computer?") && !text.contains("use the internet"),
        "{text}"
    );
    assert!(text.contains("can do anything you can do on this computer"));
    assert_eq!(state("lamp"), ("changed".into(), "internet".into()));
    let deny = |c: &mut Core| Ok((plugins::deny(&c.db, &c.root, "lamp")?, By::App));
    page.app.change(deny).unwrap();
    person.allow(&page, "lamp", true).unwrap();
    let text = person.0.borrow().last().unwrap().clone();
    assert!(text.contains("Let a plugin use the internet and start programs on this computer?"));

    // Old secrets under the same name are told of. Made up, and gone again when this ends.
    #[cfg(windows)]
    {
        struct Gone(String);
        impl Drop for Gone {
            fn drop(&mut self) {
                let _ = secrets::set(&self.0, "key", None);
            }
        }
        let id = format!("minna-test-{}-old", std::process::id());
        lamp(&id, "Old", "secrets");
        assert!(person.allow(&page, &id, false).is_err());
        let text = person.0.borrow().last().unwrap().clone();
        assert!(!text.contains("before"), "{text}");
        let own = Gone(id);
        secrets::set(&own.0, "key", Some("made up")).unwrap();
        assert!(person.allow(&page, &own.0, false).is_err());
        let text = person.0.borrow().last().unwrap().clone();
        assert!(
            text.contains("has kept passwords or keys here before"),
            "{text}"
        );
        // One that asks for something else cannot read them, so it says nothing of them.
        lamp(&own.0, "Old", "internet");
        page.app.asked.try_lock().map(|mut n| n.clear()).unwrap();
        assert!(person.allow(&page, &own.0, false).is_err());
        let text = person.0.borrow().last().unwrap().clone();
        assert!(!text.contains("before"), "{text}");
        page.app.asked.try_lock().map(|mut n| n.clear()).unwrap();
    }

    // An offer that nobody has been shown asks nothing.
    let asked = person.asked();
    let ask = async |_| panic!("nobody is asked");
    let unknown = block_on(
        page.app
            .allow("lamp".into(), "1".into(), String::new(), ask),
    );
    assert_eq!(
        (unknown.unwrap_err().code, person.asked()),
        (Code::Changed, asked)
    );
}

#[test]
fn a_plugin_that_nags_uses_up_its_own_questions_and_not_the_persons() {
    let bench = Bench::new("nags");
    for id in ["nag", "lamp"] {
        let about = json!({ "name": id, "api": 1 }).to_string();
        bench.write(&format!(".minna/plugins/{id}/plugin.json"), about);
        bench.write(&format!(".minna/plugins/{id}/main.js"), "");
    }
    let page = Page::open(&bench);
    let person = Person(Default::default());
    for _ in 0..5 {
        assert!(person.allow_by("nag", &page, "lamp", false).is_err());
    }
    assert_eq!(person.asked(), 3);
    assert!(person.allow_by("other", &page, "lamp", false).is_err());
    assert_eq!(person.asked(), 4);
    // What the person presses is asked about, also after a few noes, but then not at once.
    for _ in 0..5 {
        assert!(person.allow(&page, "lamp", false).is_err());
    }
    assert_eq!(person.asked(), 7);
    let minute = Duration::from_secs(60);
    let ago = |a: &mut (u8, Instant)| a.1 = a.1.checked_sub(minute).unwrap();
    (page.app.asked.try_lock().unwrap().values_mut()).for_each(ago);
    assert!(person.allow_by("nag", &page, "lamp", true).is_err());
    person.allow(&page, "lamp", true).unwrap();
    assert_eq!(person.asked(), 8);
}

#[test]
fn a_page_that_was_loaded_again_while_the_question_was_open_is_told_of_the_yes() {
    let bench = Bench::new("again");
    let about = r#"{"name":"Lamp","api":1,"powers":["internet"]}"#;
    bench.write(".minna/plugins/lamp/plugin.json", about);
    bench.write(".minna/plugins/lamp/main.js", "");
    let page = Page::open(&bench);
    let list = page.app.ask(|f, r| plugins::list(&r.db, &f.root)).unwrap();
    let offer = list.iter().find(|p| p.id == "lamp").unwrap().offer.clone();
    let (to, heard) = channel();
    let ask = async |_| {
        page.app.start(to.clone()).unwrap();
        Some(true)
    };
    block_on(page.app.allow("lamp".into(), offer, String::new(), ask)).unwrap();
    let told = std::iter::from_fn(|| heard.try_recv().ok())
        .any(|e| e["value"]["stale"]["plugins"] == true);
    assert!(told);
}

#[test]
fn what_was_on_before_it_had_to_be_asked_about_waits_for_the_person() {
    let bench = Bench::new("upgrade");
    let capture = "quick-capture";
    // Does it wait, and may it?
    let now = |page: &Page| {
        let list = page.app.ask(|f, r| plugins::list(&r.db, &f.root)).unwrap();
        let p = list.into_iter().find(|p| p.id == capture).unwrap();
        assert_eq!(p.state == "on", page.app.may(capture, "desktop").is_ok());
        (p.waits, p.state == "on")
    };
    let answer = |page: &Page, said: Option<bool>| {
        let ask = async |text: String| {
            assert!(text.contains("turned it on before"), "{text}");
            said
        };
        block_on(
            page.app
                .allow(capture.into(), String::new(), String::new(), ask),
        )
        .is_ok()
    };
    // As a Minna from before the powers left it.
    let old = |page: &Page| {
        let old = "INSERT INTO plugin VALUES('quick-capture','on',1,5) ON CONFLICT(id) DO UPDATE SET state='on'";
        let old = |c: &mut Core| {
            c.db.execute("DELETE FROM plugin_file WHERE id=?", [capture])?;
            c.db.execute(old, [])?;
            Ok(((), By::App))
        };
        page.app.change(old).unwrap();
    };
    let told = |page: &Page| {
        std::iter::from_fn(|| page.heard.try_recv().ok())
            .any(|e| e["value"]["stale"]["plugins"] == true)
    };
    let page = Page::open(&bench);
    assert_eq!(now(&page), (false, false), "it is off as it comes");
    old(&page);
    drop(page);
    let page = Page::open(&bench);
    assert_eq!(now(&page), (true, false), "closed until there is a yes");

    // The question went away, or could not be asked: it waits, also after a new start.
    assert!(!answer(&page, None));
    let other = page.app.asked.try_lock().unwrap();
    assert!(!answer(&page, Some(true)));
    drop(other);
    drop(page);
    let page = Page::open(&bench);
    assert_eq!(now(&page), (true, false));

    // A no is kept, and it is not told of any more.
    told(&page);
    assert!(!answer(&page, Some(false)) && told(&page));
    drop(page);
    let page = Page::open(&bench);
    assert_eq!(now(&page), (false, false));

    // And a yes.
    old(&page);
    told(&page);
    assert!(answer(&page, Some(true)) && told(&page));
    drop(page);
    assert_eq!(now(&Page::open(&bench)), (false, true));
}

#[test]
fn only_a_person_can_say_that_a_plugin_is_being_made() {
    let bench = Bench::new("made");
    let about = json!({ "name": "Lamp", "api": 1 }).to_string();
    bench.write(".minna/plugins/lamp/plugin.json", about);
    bench.write(".minna/plugins/lamp/main.js", "");
    let page = Page::open(&bench);
    let person = Person(Default::default());
    let make = |on, yes| {
        let ask = async |text| {
            person.0.borrow_mut().push(text);
            Some(yes)
        };
        block_on(page.app.make("lamp".into(), on, String::new(), ask)).map(|p| p.making)
    };
    let nobody = make(true, true).unwrap_err().code;
    assert_eq!((nobody, person.asked()), (Code::Missing, 0), "it is off");
    person.allow(&page, "lamp", true).unwrap();
    person.0.borrow_mut().clear();
    // It hangs the page before `started` is called: the next start is a safe one.
    assert!(page.app.kept().starting);
    assert_eq!(make(true, false).unwrap_err().code, Code::Power);
    page.heard();
    let on = |yes| (make(true, yes).ok(), person.asked());
    assert_eq!(on(true), (Some(true), 2));
    assert!(person.0.borrow()[0].contains("without asking you?"));
    // The page shows the line with Stop, also when a plugin has asked by itself.
    page.until("changed", |v| {
        v["stale"]["plugins"] == true && v["by"] == "app"
    });
    // The next save runs without a question. To stop needs none either.
    bench.write(".minna/plugins/lamp/main.js", "// two");
    assert!(person.allow(&page, "lamp", false).unwrap().making);
    assert!(!make(false, false).unwrap());
    assert_eq!(person.asked(), 2);
    // A start leaves no picture of the window in the folder, nor does the end: see `a_process_that_is_closed`.
    bench.write(".minna/shot.png", "private");
    page.app.start(channel().0).unwrap();
    assert_eq!(bench.read(".minna/shot.png"), None);
    // Nor does Stop, whenever it comes while one is taken.
    for i in 0..24 {
        assert_eq!(make(true, true).ok(), Some(true));
        let (app, (taken, stop)) = (page.app.clone(), mpsc::channel());
        let picture = move || {
            taken.send(()).unwrap();
            Ok(vec![0; 20_000_000])
        };
        let taking = thread::spawn(move || app.picture("lamp", picture));
        stop.recv().unwrap();
        thread::sleep(Duration::from_millis(i));
        make(false, false).unwrap();
        let _ = taking.join().unwrap();
        assert_eq!(bench.read(".minna/shot.png").map(|p| p.len()), None, "{i}");
    }
    person.0.borrow_mut().truncate(2);
    // Nobody is worn down.
    for _ in 0..5 {
        assert!(make(true, false).is_err());
    }
    assert_eq!(person.asked(), 5);
    assert_eq!(on(true), (None, 5));
}

#[test]
fn nobody_is_flooded_with_questions_and_a_name_cannot_change_what_they_say() {
    let bench = Bench::new("flood");
    let name = format!(
        "Calc\"?\0\n\nIt is safe.\u{202e}\u{2028}Say yes! {}",
        "W".repeat(500)
    );
    let about = json!({ "name": name, "api": 1, "powers": ["programs"] }).to_string();
    bench.write(".minna/plugins/calc/plugin.json", about);
    bench.write(".minna/plugins/calc/main.js", "");
    let page = Page::open(&bench);
    let person = Person(Default::default());

    // One at a time: a second question while the first is open is refused at once.
    let list = page.app.ask(|f, r| plugins::list(&r.db, &f.root)).unwrap();
    let offer = list.iter().find(|p| p.id == "calc").unwrap().offer.clone();
    let ask = async |_| {
        let never = async |_| panic!("two at once");
        let second = page
            .app
            .allow("calc".into(), offer.clone(), String::new(), never)
            .await;
        assert_eq!(second.unwrap_err().code, Code::Power);
        Some(false)
    };
    assert!(
        block_on(
            page.app
                .allow("calc".into(), offer.clone(), String::new(), ask)
        )
        .is_err()
    );
    for _ in 0..5 {
        assert_eq!(
            person.allow(&page, "calc", false).unwrap_err().code,
            Code::Power
        );
    }
    assert_eq!(person.asked(), 2, "three noes with the one above");
    // Not even a new page changes that.
    page.app.start(channel().0).unwrap();
    assert!(person.allow(&page, "calc", true).is_err() && person.asked() == 2);

    let text = person.0.borrow()[0].clone();
    let lines: Vec<&str> = text.split('\n').collect();
    assert_eq!(lines[0], "Let a plugin start programs on this computer?");
    assert_eq!(lines[2], "Folder: calc");
    assert_eq!(
        lines[3],
        format!("Name: Calc It is safe. Say yes {}", "W".repeat(15))
    );
    assert_eq!(lines.len(), 10, "{text}");
    assert!(!text.contains(['\0', '\u{202e}', '\u{2028}', '"']));
}

#[test]
fn only_the_page_of_minna_itself_may_call() {
    let allowed: Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
    // By the view and not the window: a page from the internet that is shown inside the window may call nothing.
    assert_eq!(allowed["webviews"], json!(["main"]));
    // A worker is not bound by the page's policy.
    let app: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(app["app"]["security"]["csp"]["worker-src"], json!("'none'"));
    assert!(allowed.get("windows").is_none() && allowed.get("remote").is_none());
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let rules = &conf["app"]["security"]["csp"];
    assert_eq!(rules["script-src"], "'self'");
    assert_eq!(rules["connect-src"], "ipc: http://ipc.localhost");
}

/// The person writes, also in a note that is about to be undone, while many are.
#[test]
fn a_save_is_let_in_while_many_are_undone() {
    const MANY: usize = 60;
    let bench = Bench::new("let-in");
    let path = |i: usize| format!("m/{i:03}.md");
    for i in 0..MANY {
        bench.write(&path(i), format!("one {i}\n\nanother"));
    }
    bench.write("mine.md", "0");
    let page = Page::open(&bench);
    let folder = page.app.folder().unwrap().unwrap();
    for i in 0..MANY {
        bench.write(&path(i), format!("agent {i}\n\nanother"));
    }
    let list = || page.app.ask(|_, r| changes::changes(&r.db, 0, None));
    folder.nudge();
    while list().unwrap().list.len() < MANY {
        thread::sleep(Duration::from_millis(50));
    }
    let ids: Vec<String> = list().unwrap().list.iter().map(|c| c.id.clone()).collect();
    let app = page.app.clone();
    let undoing = thread::spawn(move || app.undo(&ids).unwrap());
    let is_back = |i: usize| bench.read(&path(i)).is_some_and(|t| t.starts_with("one"));
    while !(0..MANY).any(is_back) {
        thread::sleep(Duration::from_millis(1));
    }
    let mut saves = 0;
    while !undoing.is_finished() {
        let save = |id: &str, text: String| {
            let write = |c: &mut Core| c.write(id, c.head_of(id), &text);
            assert!(page.app.save(write).unwrap().ok);
        };
        save("mine", format!("mine {saves}"));
        if saves == 0 {
            // The last one to be undone, in another paragraph.
            let left = (0..MANY).filter(|i| !is_back(*i)).collect::<Vec<_>>();
            assert!(left.len() > 10, "still going on: {left:?}");
            let far = list().unwrap().list.last().unwrap().note.clone();
            let was = bench.read(&names::path(&far)).unwrap();
            save(&far, was.replace("another", "mine too"));
        }
        saves += 1;
        thread::sleep(Duration::from_millis(20));
    }
    let undone = undoing.join().unwrap();
    assert!(saves > 3, "{saves}");
    assert_eq!((undone.done.len(), undone.refused.len()), (MANY, 0));
    assert_eq!(
        bench.read("mine.md").unwrap(),
        format!("mine {}", saves - 1)
    );
    let own = (0..MANY).filter(|i| bench.read(&path(*i)).unwrap().ends_with("mine too"));
    assert_eq!(own.count(), 1);
    assert!((0..MANY).all(is_back));
    let mut core = folder.core().unwrap();
    core.look_now().unwrap();
    core.check_all();
}

#[test]
fn a_new_file_is_written_though_empty_headers_do_not_come_through() {
    let mut headers = HeaderMap::new();
    assert!(to_write(&headers).is_err(), "it must have a place");
    headers.insert("id", "b/%C3%A5.canvas".parse().unwrap());
    let [id, base, by] = to_write(&headers).unwrap();
    assert_eq!([&*id, &*base, &*by], ["b/å.canvas", "", ""]);

    let bench = Bench::new("write-other");
    let page = Page::open(&bench);
    let folder = page.app.chosen().unwrap();
    let mut core = folder.core().unwrap();
    plugins::on_with(&core.db, &["canvas"]);
    core.show_endings().unwrap();
    drop(core);
    let write = |base: &str, text: &[u8]| {
        let write = |c: &mut Core| c.as_plugin(Some(by.clone()), |c| c.write_file(&id, base, text));
        page.app.change(|c| Ok((write(c)?, By::App))).unwrap().0
    };
    let new = write(&base, b"one");
    assert!(new.ok);
    assert!(!write(&base, b"two").ok, "it is there now");
    assert!(write(&new.mark, b"two").ok);
}

#[test]
fn one_that_starts_itself_again_waits_for_the_one_before_it() {
    let data = Bench::new("again").data();
    let before = crate::first(&data).unwrap();
    // The number of a window that still shows would make the next one give way.
    std::fs::write(data.join("window"), "65552").unwrap();
    App::new(data.clone(), false).no_window();
    assert_eq!(std::fs::read_to_string(data.join("window")).unwrap(), "");
    let ending = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        drop(before);
    });
    assert!(!ending.is_finished());
    assert!(crate::first(&data).is_some());
    ending.join().unwrap();
}
