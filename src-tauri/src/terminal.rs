//! `minna changes` in a terminal, for agents. The program asks the Minna that is open by leaving a file in Minna's own data
//! folder, where only the person's own programs can write, and waits for the answer beside it: nothing listens on any network, and
//! no web page reaches it. It can do what an agent with the files can, and nothing that a person has to say yes to.

use crate::{
    changes,
    commands::App,
    folder, names, plugins,
    search::{self, Words},
    store,
    types::*,
};
use notify::Watcher;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant},
};

const HELP: &str = "\
minna changes [20]       what was last done to the notes, newest first. Each line begins with the number of the change
minna undo NUMBER...     undoes changes that were made outside Minna, as under \"What changed\". Its answer has the number to redo it
minna search WORDS       finds notes
minna errors             how the plugins are doing: .minna/errors.txt
minna screenshot         a picture of the window in .minna/shot.png, while a plugin is being made
minna reload             loads the window again, while a plugin is being made

--json gives all there is to know, for changes, undo and search. In changes also the words before and after.
The answer is 0 when it was done, 1 when it was not, 2 when the command is wrong, and 3 when no Minna can answer.
undo, screenshot and reload need Minna to be open. The others then say how it was when it was closed.
";
const WRONG: i32 = 2;
const NOBODY: i32 = 3;

#[derive(Serialize, Deserialize)]
struct Question {
    words: Vec<String>,
    /// Where the terminal is.
    place: PathBuf,
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Answer {
    pub code: i32,
    pub text: String,
}

fn say(code: i32, text: impl Into<String>) -> Answer {
    let text = text.into();
    Answer { code, text }
}

impl From<CoreError> for Answer {
    fn from(e: CoreError) -> Answer {
        say(1, format!("{}\n", e.message))
    }
}

/// Is it a command, or how the window is opened?
pub fn is_meant(words: &[String]) -> bool {
    words
        .first()
        .is_some_and(|w| !w.starts_with('-') || ["--help", "-h", "--json"].contains(&w.as_str()))
}

pub fn run(data: &Path, words: Vec<String>, place: PathBuf) -> Answer {
    let (what, ..) = read(&words);
    match what {
        "help" => return say(0, HELP),
        "changes" | "undo" | "search" | "errors" | "screenshot" | "reload" => {}
        _ => return say(WRONG, HELP),
    }
    let question = Question { words, place };
    match is_open(data) {
        true => send(data, &question),
        false => alone(data, &question),
    }
}

/// The command, what comes after it, and whether the answer is to be JSON.
fn read(words: &[String]) -> (&str, Vec<&str>, bool) {
    let json = words.iter().any(|w| w == "--json");
    let mut rest = words.iter().map(String::as_str).filter(|w| *w != "--json");
    let what = match rest.next().unwrap_or("help") {
        "--help" | "-h" => "help",
        what => what,
    };
    (what, rest.collect(), json)
}

/// One Minna runs for each place where data is kept, and holds this.
fn is_open(data: &Path) -> bool {
    fs::File::open(data.join("app.lock")).is_ok_and(|lock| lock.try_lock_shared().is_err())
}

fn asked(data: &Path) -> PathBuf {
    data.join("asked")
}
/// Whoever waits for it never sees half of it.
fn put(path: &Path, what: &impl Serialize) -> R<()> {
    let new = path.with_extension("new");
    fs::write(&new, serde_json::to_vec(what)?)?;
    Ok(fs::rename(new, path)?)
}

fn send(data: &Path, question: &Question) -> Answer {
    let silent = || {
        say(
            NOBODY,
            "Minna is open but does not answer. Try again in a moment, or ask the person to close it and open it again.\n",
        )
    };
    let name = format!("{}-{}", std::process::id(), store::clock());
    let path = asked(data).join(name).with_extension("ask");
    let done = path.with_extension("done");
    if let Err(e) = fs::create_dir_all(asked(data))
        .map_err(CoreError::from)
        .and_then(|_| put(&path, question))
    {
        return say(NOBODY, format!("Minna cannot be asked: {}\n", e.message));
    }
    let start = Instant::now();
    loop {
        if let Ok(answer) = fs::read(&done) {
            let _ = fs::remove_file(done);
            return serde_json::from_slice(&answer).unwrap_or_else(|_| silent());
        }
        if start.elapsed() > Duration::from_secs(300) {
            return say(
                NOBODY,
                "Minna has not said how it went. See: minna changes\n",
            );
        }
        // One that has been taken may be an undo of hundreds, and is waited for.
        let late = start.elapsed() > Duration::from_secs(10) && fs::remove_file(&path).is_ok();
        if late || (!is_open(data) && !done.exists()) {
            let _ = fs::remove_file(path);
            return match late {
                true => silent(),
                false => say(NOBODY, "Minna was closed before it had answered.\n"),
            };
        }
        thread::sleep(Duration::from_millis(20));
    }
}

/// Answers for as long as Minna runs, one at a time.
pub fn listen(
    data: &Path,
    app: Arc<App>,
    take: impl Fn() -> R<Vec<u8>> + Send + 'static,
    again: impl Fn() -> R<()> + Send + 'static,
) -> R<()> {
    let place = asked(data);
    fs::create_dir_all(&place)?;
    let (tell, told) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |_| {
        let _ = tell.send(());
    })
    .map_err(store::odd)?;
    watcher
        .watch(&place, notify::RecursiveMode::NonRecursive)
        .map_err(store::odd)?;
    // From somebody who has given up.
    for old in fs::read_dir(&place)?.flatten() {
        let _ = fs::remove_file(old.path());
    }
    thread::spawn(move || {
        let _watcher = watcher;
        while told.recv().is_ok() {
            for file in fs::read_dir(&place).into_iter().flatten().flatten() {
                let path = file.path();
                if path.extension().is_none_or(|e| e != "ask") {
                    continue;
                }
                let question = fs::read(&path);
                // Taken away first: one that has given up has done so itself, and then nothing is done.
                if fs::remove_file(&path).is_err() {
                    continue;
                }
                let answer = match question.map(|q| serde_json::from_slice::<Question>(&q)) {
                    Ok(Ok(q)) => answer(&app, &q, &take, &again),
                    _ => say(WRONG, HELP),
                };
                let _ = put(&path.with_extension("done"), &answer);
            }
        }
    });
    Ok(())
}

fn answer(
    app: &App,
    question: &Question,
    take: impl FnOnce() -> R<Vec<u8>>,
    again: impl FnOnce() -> R<()>,
) -> Answer {
    let (what, rest, json) = read(&question.words);
    let run = || -> R<Answer> {
        let folder = app.chosen()?;
        if let Some(no) = elsewhere(&question.place, &folder.root) {
            return Ok(no);
        }
        // Only while the person has allowed it, and a line in the window says that it goes on.
        let made = || {
            let all = app.ask(|f, r| plugins::list(&r.db, &f.root))?;
            let one = all.into_iter().find(|p| p.making);
            one.map(|p| p.id).ok_or_else(|| {
                fail(Code::Power, "No plugin is being made. Only the person can allow this: in Settings, under a plugin that is on, with \"Run each save at once\".")
            })
        };
        match what {
            "undo" => undo(app, &rest, json),
            "screenshot" => {
                app.picture(&made()?, take)?;
                let path = folder.root.join(".minna").join("shot.png");
                Ok(say(0, format!("{}\n", folder::shown(&path))))
            }
            "reload" => {
                made()?;
                again()?;
                Ok(say(
                    0,
                    "The window is loaded again as soon as the person does not write. Then see: minna errors\n",
                ))
            }
            _ => {
                if what == "changes" {
                    // What was written a moment ago is there too.
                    app.change(|c| Ok((c.look_now()?, By::Outside)))?;
                }
                app.ask(|f, r| known(what, &rest, json, &r.db, &mut r.words, &f.root))
            }
        }
    };
    run().unwrap_or_else(Answer::from)
}

/// Without a Minna: what it knew when it was closed.
fn alone(data: &Path, question: &Question) -> Answer {
    let (what, rest, json) = read(&question.words);
    if ["undo", "screenshot", "reload"].contains(&what) {
        return say(NOBODY, "Minna is not open. Start it first.\n");
    }
    let run = || -> R<Answer> {
        let none = || {
            Ok(say(
                NOBODY,
                "Minna has no notes folder yet. Start it first.\n",
            ))
        };
        let Some(root) = App::new(data.into(), false).kept().folder else {
            return none();
        };
        let root = fs::canonicalize(root)?;
        if let Some(no) = elsewhere(&question.place, &root) {
            return Ok(no);
        }
        let Some(id) = store::read_id(&root)? else {
            return none();
        };
        let db = data.join("folders").join(id).join("minna.db");
        if !db.exists() {
            return none();
        }
        let mut answer = known(
            what,
            &rest,
            json,
            &store::connect(&db)?,
            &mut Words::default(),
            &root,
        )?;
        if !json {
            answer.text += "Minna is not open, so this is how it was when it was closed.\n";
        }
        Ok(answer)
    };
    run().unwrap_or_else(Answer::from)
}

/// Whoever stands in one folder of notes does not mean another.
fn elsewhere(place: &Path, root: &Path) -> Option<Answer> {
    let place = fs::canonicalize(place).ok()?;
    let mine = place
        .ancestors()
        .find(|p| p.join(".minna").join("id").exists())?;
    (mine != root).then(|| {
        let [root, mine] = [root, mine].map(folder::shown);
        say(NOBODY, format!("Minna has another folder open: {root}\nThis is {mine}. The person can change that in Settings.\n"))
    })
}

fn line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn known(
    what: &str,
    rest: &[&str],
    json: bool,
    db: &Connection,
    words: &mut Words,
    root: &Path,
) -> R<Answer> {
    let none = |some: &str, none: &str| match some {
        "" => format!("{none}\n"),
        some => some.into(),
    };
    Ok(match what {
        "changes" => {
            let Ok(most) = rest.first().map_or(Ok(20), |n| n.parse()) else {
                return Ok(say(WRONG, HELP));
            };
            let mut all = changes::changes(db, 0, None)?;
            all.more |= all.list.len() > most;
            all.list.truncate(most);
            if json {
                return Ok(say(0, serde_json::to_string(&all)? + "\n"));
            }
            let mut out = String::new();
            for c in &all.list {
                let by = match c.by {
                    By::App => "in Minna",
                    _ => "outside ",
                };
                let kind = serde_json::to_string(&c.kind)?;
                out += &format!(
                    "{}  {}  {by}  {:8} {}",
                    c.id,
                    store::minute(db, c.at)?,
                    kind.trim_matches('"'),
                    line(&c.note)
                );
                let undone = match c.terminal {
                    true => "undone, redo with",
                    false => "undone by the person, by",
                };
                for (label, more) in [("was", &c.from), (undone, &c.undone)] {
                    if let Some(more) = more {
                        out += &format!("  ({label} {})", line(more));
                    }
                }
                if !c.strays.is_empty() {
                    out += &format!(
                        "  (words that {} moved here went with it: undo that too)",
                        c.strays.join(" ")
                    );
                }
                if !c.why.is_empty() {
                    out += &format!("  {}", line(&c.why));
                }
                out.push('\n');
            }
            say(0, none(&out, "Nothing has been changed."))
        }
        "search" => {
            if rest.is_empty() {
                return Ok(say(WRONG, HELP));
            }
            let found = search::search(db, words, &rest.join(" "))?;
            if json {
                return Ok(say(0, serde_json::to_string(&found)? + "\n"));
            }
            let mut out = String::new();
            for hit in &found.hits {
                out += line(&format!("{}: {}", hit.note, hit.text)).trim_end_matches(':');
                out.push('\n');
            }
            if found.total > found.hits.len() {
                out += &format!("and {} more\n", found.total - found.hits.len());
            }
            say(0, none(&out, "Nothing found."))
        }
        _ => {
            let told = fs::read_to_string(names::inside(root, ".minna/errors.txt")?);
            say(
                0,
                none(
                    &told.unwrap_or_default(),
                    "There are no plugins in the folder.",
                ),
            )
        }
    })
}

fn undo(app: &App, rest: &[&str], json: bool) -> R<Answer> {
    if rest.is_empty() {
        return Ok(say(WRONG, HELP));
    }
    let mut free = vec![];
    let mut own = vec![];
    let last = app.ask(|_, r| {
        for id in rest {
            match changes::is_free(&r.db, id)? {
                true => free.push(id.to_string()),
                false => own.push(id.to_string()),
            }
        }
        changes::last(&r.db)
    })?;
    let mut all = match free.is_empty() {
        true => Undone::default(),
        false => app.undo(&free)?,
    };
    let new = |d: &UndoneOne| d.by.parse::<i64>().is_ok_and(|by| by > last);
    app.change(|c| {
        for done in all.done.iter().filter(|d| new(d)) {
            changes::from_terminal(&c.db, &done.by)?;
        }
        Ok(((), By::App))
    })?;
    all.refused.extend(own.into_iter().map(|change| Refused {
        change,
        note: String::new(),
        why: "person".into(),
        before: None,
        now: None,
    }));
    let code = i32::from(!all.refused.is_empty());
    if json {
        return Ok(say(code, serde_json::to_string(&all)? + "\n"));
    }
    let mut out = String::new();
    for d in &all.done {
        out += &match new(d) {
            true => format!(
                "{}: done. {}. To take that back: minna undo {}\n",
                d.change,
                line(&d.note),
                d.by
            ),
            false => format!("{}: was undone already. {}\n", d.change, line(&d.note)),
        };
    }
    for r in &all.refused {
        out += &format!(
            "{}: not done. {} {}\n",
            r.change,
            line(&r.note),
            why(&r.why)
        )
        .replace("  ", " ");
    }
    Ok(say(code, out))
}

/// As the page says it, under "What changed".
fn why(why: &str) -> &'static str {
    match why {
        "person" => "The person did this in Minna, and only they can undo it.",
        "touched" => "The same place has been changed since.",
        "words" => {
            "Some words would then be gone, or there twice. Undo or redo what they belong with first."
        }
        "gone" => "It is gone already.",
        "taken" => "Something else has its old name now.",
        "busy" => "Another program is using the file. Try again in a moment.",
        "lost" => "There is no copy of the picture.",
        "readonly" => "The file may not be changed.",
        "full" => "The disk is full. It may have been done all the same: see minna changes",
        "outside" => "Its place leads out of the folder now.",
        "copy" => "No copy of the picture that is there now could be kept.",
        _ => "Something went wrong. It may have been done all the same: see minna changes",
    }
}

#[cfg(test)]
#[path = "terminal_test.rs"]
mod tests;
