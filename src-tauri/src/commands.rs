//! What the page can call, one command for each call in `src/core.ts`, and the events it hears.

use crate::{
    ask,
    calls::{Call, Calls},
    changes,
    desktop::{self, How, Small},
    drafts::{Draft, Drafts},
    edit,
    elsewhere::{Closed, Listed},
    fallen, files, folder, format,
    listen::{self, Listener},
    names, others, pictures, plugins,
    powers::{self, Answer, Ask, News, Powers, Thing},
    programs::{Program, What},
    search, secrets, shot,
    store::{self, Core},
    types::*,
    underway, wait,
    watch::{Folder, Reader, Wake, lock},
    web::{self, Spot},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    borrow::Cow,
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{
    Manager, State, WebviewWindow,
    http::HeaderMap,
    ipc::{Channel, InvokeBody, Request, Response},
};
use tokio::sync::Semaphore;

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "value", rename_all = "lowercase")]
pub enum Event {
    Changed(Changed),
    Status(Status),
    Trouble(CoreError),
    /// There is something in `calls`.
    Asked,
}

/// The way to the page. One counter for the whole program, so numbers never go back when another folder is opened.
#[derive(Default)]
pub struct Events {
    page: Mutex<(u64, Option<Channel<Event>>)>,
    /// The page has had its first frame.
    pub shown: AtomicBool,
}

impl Events {
    pub fn seq(&self) -> u64 {
        lock(&self.page).0
    }
    pub fn changed(&self, mut event: Changed) {
        let mut to = lock(&self.page);
        to.0 += 1;
        event.seq = to.0;
        send(&to.1, Event::Changed(event));
    }
    pub fn status(&self, status: Status) {
        send(&lock(&self.page).1, Event::Status(status));
    }
    pub fn trouble(&self, error: CoreError) {
        eprintln!("{}", error.message);
        send(&lock(&self.page).1, Event::Trouble(error));
    }
    pub fn asked(&self) {
        send(&lock(&self.page).1, Event::Asked);
    }
    /// The page is new, or was loaded again. What has happened until now is in what `start` gives.
    fn listen(&self, page: Channel<Event>) -> u64 {
        let mut to = lock(&self.page);
        to.1 = Some(page);
        to.0
    }
}

fn send(page: &Option<Channel<Event>>, event: Event) {
    if let Some(page) = page {
        // A page that is gone asks for everything again when it is back.
        let _ = page.send(event);
    }
}

/// Kept between starts, whatever folder is open.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Kept {
    pub folder: Option<PathBuf>,
    pub paper: String,
    pub ink: String,
    /// `start` was called and `started` not yet.
    pub starting: bool,
    /// When the page has gone down, in seconds, and whether the one after it has not begun yet.
    pub falls: Vec<u64>,
    pub fell: bool,
    /// Somebody was typing just then.
    pub typing: bool,
}

/// Windows that go down in the same moment have one cause, which counts once.
#[derive(Default)]
struct Blow {
    at: u64,
    windows: Vec<String>,
}
const BLOW: u64 = 5;

pub struct App {
    pub(crate) data: PathBuf,
    /// "", "failed" or "asked"
    safe: &'static str,
    kept: Mutex<Kept>,
    /// Folders the person has pointed at in the system's dialog since the start.
    picked: Mutex<Vec<PathBuf>>,
    now: Mutex<Option<Arc<Folder>>>,
    pub events: Arc<Events>,
    /// What plugins have going outside Minna.
    pub powers: Powers,
    pub calls: Calls,
    /// Held while a person is asked. How many times in a row they have said no to each plugin that made Minna ask, and when last.
    /// "": to what was pressed in Settings.
    asked: tokio::sync::Mutex<HashMap<String, (u8, Instant)>>,
    /// Held while they choose a file or folder for a plugin.
    choosing: tokio::sync::Mutex<()>,
    /// A thread is waiting for the folder to come back.
    waiting: AtomicBool,
    blow: Mutex<Blow>,
    pub(crate) drafts: Drafts,
}

impl App {
    pub fn new(data: PathBuf, asked: bool) -> App {
        let kept = fs::read(data.join("app.json")).ok();
        let kept: Kept = kept
            .and_then(|k| serde_json::from_slice(&k).ok())
            .unwrap_or_default();
        App {
            safe: match (asked, kept.starting) {
                (true, _) => "asked",
                (_, true) => "failed",
                _ => "",
            },
            drafts: Drafts::new(&data),
            data,
            kept: Mutex::new(kept),
            picked: Mutex::default(),
            now: Mutex::new(None),
            events: Arc::default(),
            powers: Powers::default(),
            calls: Calls::default(),
            asked: Default::default(),
            choosing: Default::default(),
            waiting: AtomicBool::new(false),
            blow: Mutex::default(),
        }
    }

    pub fn kept(&self) -> Kept {
        lock(&self.kept).clone()
    }

    fn keep(&self, change: impl FnOnce(&mut Kept)) -> R<()> {
        let mut kept = lock(&self.kept);
        change(&mut kept);
        fs::create_dir_all(&self.data)?;
        let new = self.data.join("app.json.tmp");
        files::write_flushed(&new, &serde_json::to_vec(&*kept)?)?;
        Ok(fs::rename(new, self.data.join("app.json"))?)
    }

    /// The folder that is open. The one from last time is opened now if it is not yet. None: never chosen.
    pub fn folder(&self) -> R<Option<Arc<Folder>>> {
        let mut now = lock(&self.now);
        if now.is_none()
            && let Some(last) = self.kept().folder
        {
            *now = Some(Folder::open(&self.data, &last, self.events.clone())?);
        }
        Ok(now.clone())
    }

    pub(crate) fn chosen(&self) -> R<Arc<Folder>> {
        self.folder()?
            .ok_or_else(|| fail(Code::Folder, "no folder has been chosen"))
    }

    /// The page can be asked by a plugin, so it only gets folders that the person has chosen.
    fn is_chosen(&self, path: &Path) -> R<()> {
        let real = fs::canonicalize(path).ok();
        let same = |p: &PathBuf| p == path || (real.is_some() && fs::canonicalize(p).ok() == real);
        if lock(&self.picked).iter().any(same) || self.kept().folder.iter().any(same) {
            return Ok(());
        }
        Err(fail(Code::Folder, "nobody has chosen this folder"))
    }

    fn make_folder(&self, documents: &Path) -> R<Made> {
        let made = folder::make(documents)?;
        lock(&self.picked).push(made.path.clone().into());
        Ok(made)
    }

    /// The notes, or the plugins among them.
    pub(crate) fn place(&self, which: Which) -> R<PathBuf> {
        let folder = self.chosen()?;
        let here = folder.core()?.here();
        here.inspect_err(|e| folder.noticed(e))?;
        if matches!(which, Which::Notes) {
            return Ok(folder.root.clone());
        }
        let plugins = names::inside(&folder.root, ".minna/plugins")?;
        fs::create_dir_all(&plugins)?;
        Ok(plugins)
    }

    pub fn open(&self, path: &Path) -> R<()> {
        if !folder::refused(path).is_empty() {
            return Err(fail(
                Code::Folder,
                format!("{} cannot be used", path.display()),
            ));
        }
        let real = fs::canonicalize(path)?;
        {
            let mut now = lock(&self.now);
            if now.as_ref().is_some_and(|f| f.root == real) {
                return Ok(());
            }
            // The old one is left only when the new one has opened.
            let new = Folder::open(&self.data, path, self.events.clone())?;
            if let Some(old) = now.replace(new) {
                old.close();
            }
        }
        self.keep(|k| k.folder = Some(path.into()))
    }

    /// Reads the notes while the window is being made, so that `start` need not.
    pub fn prepare(&self) -> R<()> {
        if let Some(folder) = self.folder()? {
            // Held all the while: if the page is that quick, it waits for this rather than do it again.
            let mut ready = lock(&folder.ready);
            let seq = self.events.seq();
            *ready = Some((seq, edit::notes(&folder.reader().db)?));
        }
        Ok(())
    }

    /// The page says `started` when it hears that it is to close. If it hangs it cannot, and then the next start is a safe one.
    pub(crate) fn closing(&self) {
        if self.events.shown.load(Ordering::SeqCst) {
            let _ = self.keep(|k| k.starting = true);
        }
    }

    /// The page in this window has gone down. "": the browser has, and all windows with it.
    pub(crate) fn fell(&self, window: &str) -> fallen::Then {
        let now = SystemTime::UNIX_EPOCH.elapsed().unwrap_or_default();
        self.fell_at(window, now.as_secs())
    }

    pub(crate) fn fell_at(&self, window: &str, now: u64) -> fallen::Then {
        let mut blow = lock(&self.blow);
        // The same one again is another fall, however soon.
        let counted = now.abs_diff(blow.at) < BLOW && !blow.windows.iter().any(|w| w == window);
        if !counted {
            *blow = Blow {
                at: now,
                ..Blow::default()
            };
        }
        blow.windows.push(window.into());
        let mut then = fallen::Then::Again;
        let _ = self.keep(|k| {
            if !counted {
                then = fallen::then(&mut k.falls, now, k.starting);
                k.starting = then != fallen::Then::Again;
            }
            // Nobody needs to be told of a small window that is there again.
            k.fell |= matches!(window, "" | "main") || then != fallen::Then::Again;
            if window.is_empty() {
                k.typing |= self.drafts.typing();
            }
        });
        then
    }

    /// The next Minna is not to think that this one still shows a window, and give way to it.
    pub(crate) fn no_window(&self) {
        let _ = fs::write(self.data.join("window"), "");
    }

    /// About what is typed, see `drafts.rs`.
    fn tell_news(&self) {
        if let Some(words) = self.drafts.news() {
            self.events.trouble(fail(Code::Inside, words));
        }
    }

    pub(crate) fn typed_now(&self, key: String, draft: Option<Draft>) -> R<()> {
        let kept = self.drafts.tell(key, draft);
        if kept.is_err() {
            self.tell_news();
        }
        Ok(kept?)
    }

    /// The page has begun, and has said what it had to say.
    pub(crate) fn begun(&self) -> R<()> {
        self.tell_news();
        match self.kept().starting {
            true => self.keep(|k| k.starting = false),
            false => Ok(()),
        }
    }

    pub(crate) fn is_painted(&self) -> bool {
        self.events.shown.load(Ordering::SeqCst)
    }

    /// What waited for the first frame can begin.
    pub(crate) fn painted(&self) {
        self.events.shown.store(true, Ordering::SeqCst);
        if let Some(folder) = &*lock(&self.now) {
            let _ = folder.wake.send(Wake::Look);
        }
    }

    fn start(self: &Arc<App>, page: Channel<Event>) -> R<Start> {
        // The page that began it has gone.
        let number = self.powers.new_page();
        self.calls.new_page();
        // First the number, then the notes: what happens in between is told again, which does no harm.
        let seq = self.events.listen(page);
        let Kept {
            fell,
            starting,
            typing,
            ..
        } = self.kept();
        if fell {
            self.keep(|k| (k.fell, k.typing) = (false, false))?;
        }
        let why = match self.safe {
            "" if fell && starting => "failed",
            safe => safe,
        };
        let safe = |on: bool| match (why, on) {
            ("failed", false) => "", // then it was no plugin's fault
            (safe, _) => safe,
        };
        let empty = Start {
            seq,
            page: number,
            safe: safe(false).into(),
            fell,
            typing,
            drafts: self.drafts.all(),
            ..Start::default()
        };
        let folder = match self.folder() {
            Ok(Some(folder)) => folder,
            Ok(None) => return Ok(empty),
            Err(e) if e.code == Code::Folder => {
                self.wait_for_folder();
                let folder = self.kept().folder.map(|f| f.to_string_lossy().into_owned());
                let status = Status {
                    phase: Phase::Away,
                    ..Status::default()
                };
                return Ok(Start {
                    folder,
                    status,
                    ..empty
                });
            }
            Err(e) => return Err(e),
        };
        // Not done here: a save may hold the core for seconds, and the start waits for nothing.
        folder.forgot.store(true, Ordering::SeqCst);
        let on = {
            let reader = folder.reader();
            plugins::any_on(&reader.db)?
        };
        if self.safe.is_empty() && on && !self.kept().starting {
            self.keep(|k| k.starting = true)?;
        }
        plugins::forget_picture(&folder.root); // the last one may have ended without
        let repaired = folder.repaired;
        // Whatever was made ready is right as long as nothing has been told since.
        let ready = lock(&folder.ready).take().filter(|r| r.0 == seq);
        let reader = folder.reader();
        let notes = match ready {
            Some((_, notes)) => notes,
            None => edit::notes(&reader.db)?,
        };
        let parts = store::parts(&reader.db, notes.iter().map(|n| &*n.id))?;
        Ok(Start {
            folder: Some(folder::shown(&folder.root)),
            status: folder.status(),
            notes,
            parts,
            unsaved: underway::unsaved(&reader.db)?,
            repaired,
            safe: safe(on).into(),
            ..empty
        })
    }

    /// The drive is not there at the start. When it is, the page is told everything.
    fn wait_for_folder(self: &Arc<App>) {
        if self.waiting.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = self.clone();
        thread::spawn(move || {
            loop {
                thread::sleep(Duration::from_secs(2));
                match app.folder() {
                    Err(e) if e.code == Code::Folder => continue,
                    Err(e) => app.events.trouble(e),
                    Ok(None) => {}
                    Ok(Some(folder)) => {
                        let told = folder.core().and_then(|mut core| {
                            core.touch_all();
                            folder.tell(&mut core, By::Index)
                        });
                        if let Err(e) = told {
                            folder.trouble(e);
                        }
                        app.events.status(folder.status());
                    }
                }
                app.waiting.store(false, Ordering::SeqCst);
                return;
            }
        });
    }

    /// The end of the program. It waits for `stop`, but not for long, since a file may never answer. The system cannot end
    /// a program that waits for one, so what the next start needs is let go by hand.
    pub fn end(self: &Arc<App>) {
        wait::hurry();
        self.powers.stop_all();
        self.drafts.end();
        let folder = self.now.try_lock().ok().and_then(|now| now.clone());
        let app = self.clone();
        let stopping = thread::spawn(move || app.stop());
        let start = Instant::now();
        let early = || {
            folder
                .as_ref()
                .is_some_and(|f| f.early.load(Ordering::SeqCst) > 0)
        };
        while (early() || !stopping.is_finished()) && start.elapsed() < Duration::from_secs(3) {
            thread::sleep(Duration::from_millis(10));
        }
        if let Some(folder) = folder {
            plugins::forget_picture(&folder.root);
            folder.let_go();
        }
    }

    pub fn stop(&self) {
        if let Some(folder) = lock(&self.now).take() {
            folder.close();
        }
    }

    /// Answers from what is known. Without a folder there is nothing, which is no error.
    pub(crate) fn ask<T: Default>(&self, run: impl FnOnce(&Folder, &mut Reader) -> R<T>) -> R<T> {
        let Some(folder) = self.folder()? else {
            return Ok(T::default());
        };
        let answer = run(&folder, &mut folder.reader());
        answer.inspect_err(|e| folder.noticed(e))
    }

    /// Changes something, tells the page, and gives the number of that event with the answer.
    pub(crate) fn change<T>(&self, run: impl FnOnce(&mut Core) -> R<(T, By)>) -> R<(T, u64)> {
        self.change_in(&*self.chosen()?, run)
    }

    fn change_in<T>(
        &self,
        folder: &Folder,
        run: impl FnOnce(&mut Core) -> R<(T, By)>,
    ) -> R<(T, u64)> {
        folder.waiting.fetch_add(1, Ordering::SeqCst);
        let core = folder.core();
        folder.waiting.fetch_sub(1, Ordering::SeqCst);
        let mut core = core?;
        if core.finish_late()? {
            folder.tell(&mut core, By::App)?;
        }
        let answer = run(&mut core);
        let by = answer.as_ref().map_or(By::Outside, |a| a.1);
        // Also after an error: what others had done may have been found on the way.
        let seq = folder.tell(&mut core, by);
        if let Err(e) = core.write_down_kept() {
            folder.trouble(e);
        }
        let (answer, _) = answer.inspect_err(|e| folder.noticed(e))?;
        Ok((answer, seq.inspect_err(|e| folder.noticed(e))?))
    }

    /// Hundreds of changes take long, and nobody who writes waits for that: they are let in between two of them.
    pub(crate) fn undo(&self, changes: &[String]) -> R<Undone> {
        let folder = self.chosen()?;
        let mut undoing: Option<changes::Undoing> = None;
        loop {
            let some = self.change_in(&folder, |core| {
                let all = match undoing.as_mut() {
                    Some(all) => all,
                    None => undoing.insert(changes::Undoing::new(core, changes)?),
                };
                while all.next(core)? {
                    if folder.is_wanted() {
                        return Ok((true, By::App));
                    }
                }
                Ok((false, By::App))
            });
            let another = || !Arc::ptr_eq(&folder, &self.chosen().unwrap_or(folder.clone()));
            let done = undoing.as_ref().is_some_and(|u| !u.out.done.is_empty());
            let seq = match some {
                Ok((true, seq)) if another() => seq,
                Ok((true, _)) => {
                    // A lock that is let go and taken at once may never be given to anybody else.
                    while folder.is_wanted() {
                        thread::sleep(Duration::from_millis(1));
                    }
                    continue;
                }
                Ok((false, seq)) => seq,
                // What is done is done and must be told.
                Err(_) if done => self.events.seq(),
                Err(e) => return Err(e),
            };
            let mut out = undoing.map(|u| u.out).unwrap_or_default();
            out.seq = seq;
            return Ok(out);
        }
    }

    fn save(&self, run: impl FnOnce(&mut Core) -> R<Saved>) -> R<Saved> {
        let (mut saved, seq) = self.change(|c| {
            let saved = run(c)?;
            let by = if saved.ok { By::App } else { By::Outside };
            Ok((saved, by))
        })?;
        if saved.ok {
            saved.seq = Some(seq);
        }
        Ok(saved)
    }

    /// `save` for what somebody has typed, see `keep_early`.
    fn typed(
        &self,
        id: Option<&str>,
        text: &str,
        run: impl FnOnce(&mut Core) -> R<Saved>,
    ) -> R<Saved> {
        let early = self.chosen()?.keep_early(id, text)?;
        self.save(|c| {
            let saved = run(c);
            if let Some(row) = early {
                // `run` has kept it itself, if it has to be kept.
                c.drop_kept(row)?;
            }
            saved
        })
    }

    /// The draft with this key is from now on only about what was typed after `text`.
    fn has(&self, draft: Option<String>, saved: R<Saved>, text: &str, is_new: bool) -> R<Saved> {
        if let (Some(key), Ok(saved)) = (draft, &saved)
            && saved.ok
        {
            self.drafts.saved(key, &saved.id, saved.head, text, is_new);
        }
        saved
    }

    /// A person says yes to an offer. The page's word is not enough: any plugin can call this or press what the page shows. So `ask`
    /// asks them outside the page, see `plugins::question`. It cannot be used to bother somebody.
    /// None: they gave no answer.
    async fn allow<Answer: Future<Output = Option<bool>>>(
        self: &Arc<App>,
        id: String,
        offer: String,
        by: String,
        ask: impl FnOnce(String) -> Answer,
    ) -> R<PluginInfo> {
        let asks = {
            let folder = self.chosen()?;
            let reader = folder.reader();
            plugins::question(&reader.db, &folder.root, &id, &offer)?
        };
        let yes = asks.is_some();
        if let Some(asks) = asks {
            self.asks(&id, by, ask(asks)).await?;
        }
        let app = self.clone();
        let allow = move |c: &mut Core| {
            // It may have been turned off just now, and then it is more than what was looked at.
            if !yes && plugins::question(&c.db, &c.root, &id, &offer)?.is_some() {
                return Err(fail(Code::Changed, "it was turned off meanwhile").about(&id));
            }
            let allowed = plugins::allow(&c.db, &c.root, &id, &offer)?;
            // Not only to whoever asked: the page says when a plugin has done it by itself.
            c.delta.stale.plugins = true;
            Ok((allowed, By::App))
        };
        powers::off(move || {
            let (allowed, _) = app.change(allow)?;
            if !allowed.bundled {
                // As at a start: if it hangs the page, which says `started` when it has not, the next start is a safe one.
                app.keep(|k| k.starting = true)?;
            }
            app.powers.stop_plugin(&allowed.id); // what the copy before had going
            Ok(allowed)
        })
        .await
    }

    /// One that was on and waited for a yes has got a no, which is kept.
    async fn keep_off(self: &Arc<App>, id: String) -> R<()> {
        let app = self.clone();
        let off = move |c: &mut Core| {
            if plugins::waits(&c.db, &id)? {
                plugins::deny(&c.db, &c.root, &id)?;
                c.delta.stale.plugins = true; // it is not told of any more
            }
            Ok(((), By::App))
        };
        powers::off(move || app.change(off)).await.map(|_| ())
    }

    /// One question at a time. A plugin that has got three noes in a row can ask no more. That takes nothing from the person, who can
    /// always turn one on: after three noes only a minute has to go, since anything in the page can press what is in Settings.
    async fn asks(
        self: &Arc<App>,
        id: &str,
        by: String,
        answer: impl Future<Output = Option<bool>>,
    ) -> R<()> {
        let not = |why: &str| fail(Code::Power, why).about(id);
        let mut asked = self
            .asked
            .try_lock()
            .map_err(|_| not("Another question waits for your answer."))?;
        let person = by.is_empty();
        let (refused, last) = asked.entry(by).or_insert((0, Instant::now()));
        if *refused >= 3 && !person {
            return Err(not("It has got no for an answer three times."));
        }
        if *refused >= 3 && last.elapsed() < Duration::from_secs(60) {
            return Err(not(
                "You have said no three times. Wait a minute, and press again.",
            ));
        }
        let said = answer.await;
        if said != Some(true) {
            (*refused, *last) = (refused.saturating_add(1), Instant::now());
            if said.is_some() {
                self.keep_off(id.into()).await?;
            }
            return Err(not(match said {
                Some(_) => "You said no, so nothing was changed.",
                None => "The question went away without an answer, so nothing was changed.",
            }));
        }
        *refused = 0;
        Ok(())
    }

    /// Another question, that is not about turning something on. Only one waits at a time, and anything but a yes is a no.
    #[cfg_attr(not(windows), expect(dead_code))]
    pub async fn asks_too(&self, answer: impl Future<Output = Option<bool>>) -> bool {
        match self.asked.try_lock() {
            Ok(_one) => answer.await == Some(true),
            Err(_) => false,
        }
    }

    /// Whether what is saved in a plugin's folder runs at once. Only a person can say yes, outside the page, and no needs no question.
    async fn make<Answer: Future<Output = Option<bool>>>(
        self: &Arc<App>,
        id: String,
        on: bool,
        by: String,
        ask: impl FnOnce(String) -> Answer,
    ) -> R<PluginInfo> {
        if on {
            let question = {
                let folder = self.chosen()?;
                let reader = folder.reader();
                plugins::making_question(&reader.db, &folder.root, &id)?
            };
            self.asks(&id, by, ask(question)).await?;
        }
        let app = self.clone();
        let make = move |c: &mut Core| {
            let made = plugins::make(&c.db, &c.root, &id, on)?;
            c.delta.stale.plugins = true; // the page shows a line with Stop, whoever asked
            Ok((made, By::App))
        };
        powers::off(move || app.change(make).map(|m| m.0)).await
    }

    /// What a plugin cannot reach as files.
    pub(crate) fn closed(&self) -> R<Closed> {
        Ok(Closed::new(&[&self.chosen()?.root, &self.data]))
    }

    /// Not `ask`: without a folder nobody has said yes to anything.
    pub(crate) fn may(&self, plugin: &str, power: &str) -> R<()> {
        plugins::may(&self.chosen()?.reader().db, plugin, power)
    }

    pub(crate) fn picture(&self, id: &str, take: impl FnOnce() -> R<Vec<u8>>) -> R<()> {
        let folder = self.chosen()?;
        if !plugins::making(&folder.reader().db, id)? {
            return Err(fail(Code::Power, "nobody is making this plugin").about(id));
        }
        let picture = take()?;
        // Held until it is there, so that Stop comes either before it, or after it and takes it away.
        let core = folder.core()?;
        if !plugins::making(&core.db, id)? {
            return Err(fail(Code::Power, "it was stopped meanwhile").about(id));
        }
        // Whoever waits for it never sees half of it.
        let new = names::inside(&folder.root, ".minna/tmp/shot.tmp")?;
        files::write_flushed(&new, &picture)?;
        Ok(fs::rename(
            new,
            names::inside(&folder.root, ".minna/shot.png")?,
        )?)
    }

    /// For the wrapper around the app's own files in `main.rs`.
    pub fn plugin_file(&self, path: &str) -> Option<Vec<u8>> {
        let there = self.ask(|_, r| plugins::serve(&r.db, path)).ok()?;
        // Otherwise it would be answered with the app's page, and the error would be about a "<".
        there.or_else(|| {
            let missing = path
                .ends_with(".js")
                .then(|| format!("the plugin has no file {path}"))?;
            Some(format!("throw new Error({})", serde_json::json!(missing)).into())
        })
    }
}

type Now<'a> = State<'a, Arc<App>>;

#[tauri::command(async)]
pub fn start(app: Now, events: Channel<Event>) -> R<Start> {
    app.start(events)
}

#[tauri::command(async)]
pub fn started(app: Now) -> R<()> {
    app.begun()
}

/// What is typed and not saved yet, see `drafts.rs`.
#[tauri::command(async)]
pub fn draft(app: Now, key: String, draft: Option<Draft>) -> R<()> {
    app.typed_now(key, draft)
}

/// What other programs want, see `calls.rs`. Each is given once.
#[tauri::command(async)]
pub fn asked(app: Now) -> Vec<Call> {
    app.calls.take()
}

#[tauri::command(async)]
pub fn answered(app: Now, number: u64, code: i32, text: String) {
    app.calls.answer(number, code, text);
}

/// The page's first frame is ready, so the window never flashes white.
#[tauri::command(async)]
pub fn painted(app: Now, window: WebviewWindow) {
    crate::show(&window);
    app.painted();
}

#[tauri::command(async)]
pub fn closed(window: WebviewWindow) {
    let _ = window.destroy();
}

/// See `session.rs`.
#[tauri::command(async)]
pub fn saved() {
    #[cfg(windows)]
    crate::session::SAVED.store(true, Ordering::SeqCst);
}

#[tauri::command(async)]
pub fn colours(app: Now, window: WebviewWindow, paper: String, ink: String) -> R<()> {
    let (Some(p), Some(i)) = (crate::colour(&paper), crate::colour(&ink)) else {
        return Err(fail(Code::Name, "colours are written #rrggbb"));
    };
    crate::paint(&window, p, i);
    app.keep(|k| (k.paper, k.ink) = (paper, ink))
}

#[tauri::command(async)]
pub fn pick_folder(app: Now, window: WebviewWindow) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let dialog = window.dialog().file().set_parent(&window);
    let path = dialog.blocking_pick_folder()?.into_path().ok()?;
    lock(&app.picked).push(path.clone());
    Some(path.to_string_lossy().into())
}

#[tauri::command(async)]
pub fn inspect_folder(app: Now, path: PathBuf) -> R<Look> {
    app.is_chosen(&path)?;
    Ok(folder::inspect(&path))
}

#[tauri::command(async)]
pub fn open_folder(app: Now, path: PathBuf, events: Channel<Event>) -> R<Start> {
    app.is_chosen(&path)?;
    app.open(&path)?;
    app.start(events)
}

/// Tests say where with `MINNA_DOCUMENTS`, and those that only say where the data is get no folder.
#[tauri::command(async)]
pub fn make_folder(app: Now, window: WebviewWindow) -> R<Made> {
    let documents = match std::env::var_os("MINNA_DOCUMENTS") {
        Some(there) => there.into(),
        None if is_test() => return Err(fail(Code::Folder, "a test makes no folder")),
        // The system knows: it may have been moved, or be in OneDrive.
        None => window
            .path()
            .document_dir()
            .map_err(|e| fail(Code::Folder, e.to_string()))?,
    };
    app.make_folder(&documents)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Which {
    Notes,
    Plugins,
}

#[tauri::command(async)]
pub fn show_folder(app: Now, which: Which) -> R<()> {
    let place = app.place(which)?;
    match is_test() {
        true => Ok(()),
        false => folder::show(&place),
    }
}

pub fn is_test() -> bool {
    cfg!(test) || std::env::var_os("MINNA_DATA").is_some()
}

#[tauri::command(async)]
pub fn read(app: Now, ids: Vec<String>) -> R<Vec<Option<Text>>> {
    match app.folder()? {
        Some(folder) => folder.texts(&ids).inspect_err(|e| folder.noticed(e)),
        None => Ok(ids.iter().map(|_| None).collect()),
    }
}

#[derive(Deserialize)]
pub struct Of {
    note: String,
    link: String,
}

#[tauri::command(async)]
pub fn pictures(app: Now, of: Vec<Of>) -> R<Vec<Option<String>>> {
    let Some(folder) = app.folder()? else {
        return Ok(of.iter().map(|_| None).collect());
    };
    let picture = |of: &Of| files::picture(&folder.root, &of.note, &of.link);
    Ok(of.iter().map(picture).collect())
}

/// The body is the picture itself, since a list of numbers takes seconds for a big one, and the header `note` the note's id
/// as `encodeURIComponent` writes it.
#[tauri::command(async)]
pub fn save_picture(app: Now, request: Request<'_>) -> R<String> {
    // Nothing for a page, and a header with nothing in it does not come through.
    let note = told(request.headers(), "note").unwrap_or_default();
    let bytes = body(&request)?;
    let saved = app.change(|c| Ok((c.save_picture(&note, &bytes)?, By::App)));
    saved.map(|s| s.0)
}

/// What plugins that are on show besides notes and pictures. Their files are met in a moment.
#[tauri::command(async)]
pub fn show_endings(app: Now) -> R<()> {
    let folder = app.chosen()?;
    folder.core()?.show_endings()?;
    let _ = folder.wake.send(Wake::Look);
    Ok(())
}

#[tauri::command(async)]
pub fn others(app: Now) -> R<Vec<File>> {
    app.ask(|_, r| others::list(&r.db))
}

#[tauri::command(async)]
pub fn read_other(app: Now, id: String) -> R<Response> {
    // Not with the reader held, since a large file takes a while.
    let folder = app.chosen()?;
    others::may_read(&folder.reader().db, &id)?;
    Ok(Response::new(others::read(&folder.root, &id)?))
}

/// `id`, `base` and `by`. A header with nothing in it does not come through, as for a new file.
fn to_write(headers: &HeaderMap) -> R<[String; 3]> {
    let [base, by] = ["base", "by"].map(|name| told(headers, name).unwrap_or_default());
    Ok([told(headers, "id")?, base, by])
}

/// The body is the file, and the headers `id`, `base` and `by` are as in `write`.
#[tauri::command(async)]
pub fn write_other(app: Now, request: Request<'_>) -> R<Wrote> {
    let ([id, base, by], bytes) = (to_write(request.headers())?, body(&request)?);
    let (mut wrote, seq) = app.change(|c| {
        let wrote = c.as_plugin(Some(by), |c| c.write_file(&id, &base, &bytes))?;
        let by = if wrote.ok { By::App } else { By::Outside };
        Ok((wrote, by))
    })?;
    wrote.seq = seq;
    Ok(wrote)
}

/// Without `to` it goes to the bin.
#[tauri::command(async)]
pub fn move_other(app: Now, id: String, to: Option<String>, by: Option<String>) -> R<Gone> {
    let (change, seq) = app.change(|c| {
        let moved = c.as_plugin(by, |c| c.move_file(&id, to.as_deref()))?;
        Ok((moved, By::App))
    })?;
    Ok(Gone { seq, change })
}

#[tauri::command(async)]
pub fn new_folder(app: Now, path: String) -> R<()> {
    app.change(|c| Ok((c.new_folder(&path)?, By::App)))?;
    Ok(())
}

/// A header, as `encodeURIComponent` writes it.
fn told(headers: &HeaderMap, name: &str) -> R<String> {
    let value = headers.get(name).and_then(|n| n.to_str().ok());
    let value = value.ok_or_else(|| fail(Code::Missing, format!("no {name}")))?;
    Ok(format::unescape(value))
}
fn body<'a>(request: &'a Request<'_>) -> R<Cow<'a, [u8]>> {
    Ok(match request.body() {
        InvokeBody::Raw(bytes) => bytes.into(),
        // What Tauri makes of it when its quick way is closed.
        InvokeBody::Json(list) => Vec::<u8>::deserialize(list)?.into(),
    })
}

#[tauri::command(async)]
pub fn questions(app: Now) -> R<Vec<Question>> {
    app.ask(|_, r| edit::questions(&r.db))
}

#[tauri::command(async)]
pub fn index(app: Now) -> R<Index> {
    app.ask(|_, r| search::index(&r.db))
}

#[tauri::command(async)]
pub fn gather(app: Now, about: Vec<String>) -> R<Vec<Gathered>> {
    app.ask(|_, r| search::gather(&r.db, &mut r.words, &about))
}

#[tauri::command(async)]
pub fn search(app: Now, query: String) -> R<Found> {
    app.ask(|_, r| search::search(&r.db, &mut r.words, &query))
}

#[tauri::command(async)]
pub fn related(app: Now, text: String, count: usize, except: Option<String>) -> R<Vec<String>> {
    app.ask(|_, r| search::related(&r.db, &mut r.words, &text, count, except.as_deref()))
}

#[tauri::command(async)]
pub fn write(
    app: Now,
    id: String,
    base: i64,
    text: String,
    on: Option<String>,
    by: Option<String>,
    draft: Option<String>,
) -> R<Saved> {
    let saved = match by {
        Some(_) => app.save(|c| c.as_plugin(by, |c| c.write(&id, base, &text))),
        None => {
            let on = on.and_then(|c| c.parse().ok());
            app.typed(Some(&id), &text, |c| c.write_on(&id, base, &text, on))
        }
    };
    app.has(draft, saved, &text, false)
}

#[tauri::command(async)]
pub fn create(
    app: Now,
    folder: String,
    text: String,
    by: Option<String>,
    draft: Option<String>,
    exact: Option<bool>,
) -> R<Saved> {
    let make = |c: &mut Core| match exact {
        Some(true) => c.create_as(&folder, &text),
        _ => c.create(&folder, &text),
    };
    let saved = match by {
        Some(_) => app.save(|c| c.as_plugin(by, make)),
        None => app.typed(None, &text, make),
    };
    app.has(draft, saved, &text, true)
}

#[tauri::command(async)]
pub fn rename(app: Now, id: String, to: String, by: Option<String>) -> R<Renamed> {
    let rename = |c: &mut Core| c.as_plugin(by, |c| c.rename(&id, &to));
    let (mut done, seq) = app.change(|c| Ok((rename(c)?, By::App)))?;
    done.seq = seq;
    Ok(done)
}

#[tauri::command(async)]
pub fn remove(app: Now, id: String, base: i64, by: Option<String>) -> R<Removed> {
    let (done, seq) = app.change(|c| {
        let done = c.as_plugin(by, |c| c.remove(&id, base))?;
        let by = if done.is_ok() { By::App } else { By::Outside };
        Ok((done, by))
    })?;
    Ok(match done {
        Ok(change) => Removed::Done {
            seq,
            ok: true,
            change,
        },
        Err(saved) => Removed::Not(saved),
    })
}

#[tauri::command(async)]
pub fn set_parts(app: Now, base: i64, list: Vec<Part>) -> R<Saved> {
    app.save(|c| c.set_parts(base, &list))
}

#[tauri::command(async)]
pub fn forget(app: Now, key: String) -> R<()> {
    app.change(|c| Ok((c.forget(&key)?, By::App))).map(|_| ())
}

#[tauri::command(async)]
pub fn changes(app: Now, since: i64, by: Option<String>) -> R<Changes> {
    app.ask(|_, r| changes::changes(&r.db, since, by.as_deref()))
}

#[tauri::command(async)]
pub fn picture_sides(app: Now, change: String) -> R<Vec<Option<String>>> {
    app.ask(|f, r| pictures::sides(&r.db, &f.dir, &change))
}

#[tauri::command(async)]
pub fn undo(app: Now, changes: Vec<String>) -> R<Undone> {
    app.undo(&changes)
}

#[tauri::command(async)]
pub fn history(app: Now, id: String) -> R<Vec<Version>> {
    app.ask(|_, r| changes::history(&r.db, &id))
}

#[tauri::command(async)]
pub fn version_text(app: Now, version: i64) -> R<String> {
    app.ask(|_, r| changes::version_text(&r.db, version))
}

#[tauri::command(async)]
pub fn settings(app: Now, owner: String) -> R<Map<String, Value>> {
    app.ask(|_, r| store::settings(&r.db, &owner))
}

#[tauri::command(async)]
pub fn set_setting(app: Now, owner: String, key: String, value: Value) -> R<()> {
    let set = |c: &mut Core| Ok((store::set_setting(&c.db, &owner, &key, &value)?, By::App));
    app.change(set).map(|_| ())
}

#[tauri::command(async)]
pub fn log_append(app: Now, owner: String, data: Vec<Value>) -> R<Vec<LogEntry>> {
    let add = |c: &mut Core| Ok((store::log_append(&c.db, &owner, data)?, By::App));
    app.change(add).map(|x| x.0)
}

#[tauri::command(async)]
pub fn log_read(app: Now, owner: String, after: Option<i64>) -> R<Vec<LogEntry>> {
    app.ask(|_, r| store::log_read(&r.db, &owner, after.unwrap_or(0)))
}

#[tauri::command(async)]
pub fn plugins(app: Now) -> R<Vec<PluginInfo>> {
    app.ask(|f, r| plugins::list(&r.db, &f.root))
}

#[tauri::command]
pub async fn plugin_allow(
    app: Now<'_>,
    window: WebviewWindow,
    id: String,
    offer: String,
    by: Option<String>,
) -> R<PluginInfo> {
    app.allow(id, offer, by.unwrap_or_default(), async |question| {
        ask::ask(&window, question).await
    })
    .await
}

#[tauri::command]
pub async fn plugin_make(
    app: Now<'_>,
    window: WebviewWindow,
    id: String,
    on: bool,
    by: Option<String>,
) -> R<PluginInfo> {
    app.make(id, on, by.unwrap_or_default(), async |question| {
        ask::ask(&window, question).await
    })
    .await
}

/// A picture of the window in `.minna/shot.png`, for whoever makes this plugin.
#[tauri::command(async)]
pub fn plugin_shot(app: Now, window: WebviewWindow, id: String) -> R<()> {
    app.picture(&id, || shot::take(&window))
}

#[tauri::command(async)]
pub fn plugin_deny(app: Now, id: String) -> R<PluginInfo> {
    let deny = |c: &mut Core| {
        let denied = plugins::deny(&c.db, &c.root, &id)?;
        c.show_endings()?;
        Ok((denied, By::App))
    };
    let denied = app.change(deny);
    app.powers.stop_plugin(&id); // now nothing new can begin
    denied.map(|x| x.0)
}

#[tauri::command(async)]
pub fn plugin_report(app: Now, text: String, which: Option<String>) -> R<()> {
    let pages = which.is_some_and(|w| w == "pages");
    app.ask(|f, _| plugins::report(&f.root, &text, pages))
}

/// The body is what is sent, and the header `ask` the rest, as JSON.
#[tauri::command]
pub async fn http(app: Now<'_>, request: Request<'_>) -> R<Answer> {
    let ask: Ask = serde_json::from_str(&told(request.headers(), "ask")?)?;
    let plugin = ask.plugin.clone();
    let may = || app.may(&plugin, "internet");
    app.powers.http(ask, body(&request)?.into(), may).await
}

#[tauri::command]
pub async fn socket(app: Now<'_>, ask: Ask, page: u64) -> R<String> {
    let plugin = ask.plugin.clone();
    let may = || app.may(&plugin, "internet");
    app.powers.socket(Ask { page, ..ask }, may).await
}

#[tauri::command]
pub async fn program(app: Now<'_>, page: u64, plugin: String, id: String, what: What) -> R<u32> {
    let notes = PathBuf::from(folder::shown(&app.chosen()?.root));
    let data = PathBuf::from(folder::shown(&app.data));
    let may = || app.may(&plugin, "programs");
    let start = move || Program::start(&what, &notes, &data);
    app.powers.program((page, &plugin, &id), may, start).await
}

/// Gives the key, which stays the same until a new one is asked for, so that other programs can keep it. `powerRead` gives each
/// question and `powerWrite` takes the answer, see `listen.rs`.
#[tauri::command]
pub async fn listen(
    app: Now<'_>,
    page: u64,
    plugin: String,
    id: String,
    port: u16,
    fresh: bool,
) -> R<String> {
    app.may(&plugin, "listen")?;
    let by = plugin.clone();
    let key = powers::off(move || {
        let had = match fresh {
            true => None,
            false => secrets::get(&by, LISTENS)?,
        };
        if let Some(key) = had.filter(|key| key.len() >= 32) {
            return Ok(key);
        }
        let key = listen::key();
        secrets::set(&by, LISTENS, Some(&key))?;
        Ok(key)
    })
    .await?;
    let may = || app.may(&plugin, "listen");
    let its = key.clone();
    let make = move || Ok(Thing::Listener(Box::new(Listener::start(port, its)?)));
    app.powers.begin((page, &plugin, &id), may, make).await?;
    Ok(key)
}
const LISTENS: &str = "the key for other programs";

// Files outside the notes. A slow or lost network drive holds a thread, so there is an end to how many.
static FILES: Semaphore = Semaphore::const_new(32);
async fn elsewhere<T: Send + 'static>(
    app: Now<'_>,
    plugin: &str,
    work: impl FnOnce(Closed) -> R<T> + Send + 'static,
) -> R<T> {
    app.may(plugin, "disk")?;
    let app = app.inner().clone();
    let turn = FILES.acquire().await;
    let turn = turn.map_err(|e| fail(Code::Inside, e.to_string()))?;
    powers::off(move || {
        let _turn = turn;
        work(app.closed()?)
    })
    .await
}

#[tauri::command]
pub async fn file_read(app: Now<'_>, plugin: String, path: String) -> R<Response> {
    let bytes = elsewhere(app, &plugin, move |c| c.read(&path)).await?;
    Ok(Response::new(bytes))
}

/// The body is what is written, with the headers `plugin` and `path`.
#[tauri::command]
pub async fn file_write(app: Now<'_>, request: Request<'_>) -> R<()> {
    let (plugin, path) = (
        told(request.headers(), "plugin")?,
        told(request.headers(), "path")?,
    );
    let bytes = body(&request)?.into_owned();
    elsewhere(app, &plugin, move |c| c.write(&path, &bytes)).await
}

#[tauri::command]
pub async fn file_list(app: Now<'_>, plugin: String, path: String) -> R<Vec<Listed>> {
    elsewhere(app, &plugin, move |c| c.list(&path)).await
}

#[tauri::command]
pub async fn file_bin(app: Now<'_>, plugin: String, path: String) -> R<()> {
    elsewhere(app, &plugin, move |c| c.bin(&path)).await
}

#[tauri::command]
pub async fn file_watch(
    app: Now<'_>,
    page: u64,
    plugin: String,
    id: String,
    path: String,
    deep: bool,
) -> R<()> {
    let may = || app.may(&plugin, "disk");
    let closed = app.closed()?;
    let make = move || {
        let news = Arc::new(News::settled());
        let watching = closed.watch(&path, deep, news.clone())?;
        Ok(Thing::Teller(news, watching))
    };
    app.powers.begin((page, &plugin, &id), may, make).await
}

/// `what`: "file", "folder" or "save", which only gives a path. None: the person chose nothing.
#[tauri::command]
pub async fn file_choose(
    app: Now<'_>,
    window: WebviewWindow,
    plugin: String,
    what: String,
    name: String,
) -> R<Option<String>> {
    app.may(&plugin, "disk")?;
    let _one = app
        .choosing
        .try_lock()
        .map_err(|_| fail(Code::Busy, "another choice waits for the person"))?;
    powers::off(move || {
        use tauri_plugin_dialog::DialogExt;
        let ask = window.dialog().file().set_parent(&window);
        let path = match &*what {
            "folder" => ask.blocking_pick_folder(),
            "save" => ask.set_file_name(name).blocking_save_file(),
            _ => ask.blocking_pick_file(),
        };
        let path = path.and_then(|p| p.into_path().ok());
        Ok(path.map(|p| folder::shown(&p)))
    })
    .await
}

/// `file` is a page of the plugin's own. `powerWrite` then shows and hides it.
#[tauri::command]
pub async fn desktop_window(
    app: Now<'_>,
    window: WebviewWindow,
    page: u64,
    plugin: String,
    id: String,
    file: String,
    how: How,
) -> R<()> {
    let may = || app.may(&plugin, "desktop");
    let (app2, by) = (app.inner().clone(), plugin.clone());
    let make = move || {
        let path = app2.ask(|_, r| plugins::page(&r.db, &by, &file))?;
        let small = Small::new(window.app_handle(), &app2.data, &path, how)?;
        Ok(Thing::Window(Box::new(small)))
    };
    app.powers.begin((page, &plugin, &id), may, make).await
}

/// `powerRead` tells "pressed" each time.
#[tauri::command]
pub async fn desktop_key(
    app: Now<'_>,
    page: u64,
    plugin: String,
    id: String,
    key: String,
) -> R<()> {
    let may = || app.may(&plugin, "desktop");
    let make = move || {
        let news = Arc::new(News::default());
        let waiting = desktop::take(&key, news.clone())?;
        Ok(Thing::Teller(news, Box::new(waiting)))
    };
    app.powers.begin((page, &plugin, &id), may, make).await
}

/// `powerRead` tells "pressed", which brings Minna forward too, or "gone".
#[tauri::command]
pub async fn desktop_notify(
    app: Now<'_>,
    window: WebviewWindow,
    page: u64,
    plugin: String,
    id: String,
    title: String,
    text: String,
) -> R<()> {
    let may = || app.may(&plugin, "desktop");
    let make = move || {
        let news = Arc::new(News::default());
        let pressed = move || crate::show(&window);
        let waiting = desktop::notify(&title, &text, news.clone(), pressed)?;
        Ok(Thing::Teller(news, Box::new(waiting)))
    };
    app.powers.begin((page, &plugin, &id), may, make).await
}

#[tauri::command]
pub async fn desktop_copy(app: Now<'_>, plugin: String, text: String) -> R<()> {
    app.may(&plugin, "desktop")?;
    powers::off(move || desktop::copy(&text)).await
}

#[tauri::command]
pub async fn desktop_copied(app: Now<'_>, plugin: String) -> R<String> {
    app.may(&plugin, "desktop")?;
    powers::off(desktop::copied).await
}

#[tauri::command]
pub async fn desktop_open(app: Now<'_>, plugin: String, what: String) -> R<()> {
    app.may(&plugin, "desktop")?;
    powers::off(move || desktop::open(&what)).await
}

/// A page from the internet in the window, not seen yet. `keys`: what Minna takes before the page gets it. `powerRead` tells what
/// happens in it, as a list of [what, more].
#[tauri::command]
pub async fn web_open(
    app: Now<'_>,
    window: WebviewWindow,
    page: u64,
    plugin: String,
    id: String,
    url: String,
    keys: Vec<String>,
) -> R<()> {
    let may = || app.may(&plugin, "web");
    let (data, of) = (app.data.clone(), (plugin.clone(), id.clone()));
    let make = move || {
        let made = web::open(window.app_handle(), data, of, &url, keys);
        tauri::async_runtime::block_on(made)
    };
    app.powers.begin((page, &plugin, &id), may, make).await
}

#[tauri::command]
pub async fn web_place(app: Now<'_>, window: WebviewWindow, spots: Vec<(String, Spot)>) -> R<()> {
    // One that has been closed meanwhile is passed over.
    let there = |(id, spot): (String, Spot)| Some((app.powers.thing(&id).ok()?, spot));
    let spots = spots.into_iter().filter_map(there).collect();
    web::place(window.app_handle(), spots).await
}

/// What it does is in `web.rs`.
#[tauri::command]
pub async fn web_act(app: Now<'_>, id: String, what: String, arg: String) -> R<serde_json::Value> {
    match &*app.powers.thing(&id)? {
        Thing::Web(web) => {
            if what == "read" {
                app.may(&web.plugin, "webwords")?;
            }
            web.act(&what, arg).await
        }
        _ => Err(fail(Code::Name, "it is not a web page")),
    }
}

/// For a person who wants no site to know them any more. It needs no yes, and the plugin may be off.
#[tauri::command]
pub async fn web_forget(app: Now<'_>, window: WebviewWindow, plugin: String) -> R<()> {
    app.ask(|f, r| plugins::there(&r.db, &f.root, &plugin))?;
    web::forget(window.app_handle(), app.data.clone(), plugin).await
}

/// Something of Minna's own lies over the page, or has gone.
#[tauri::command]
pub async fn web_cover(window: WebviewWindow, on: bool) -> R<()> {
    web::cover(window.app_handle(), on).await
}

#[tauri::command]
pub async fn secret_get(app: Now<'_>, plugin: String, name: String) -> R<Option<String>> {
    app.may(&plugin, "secrets")?;
    powers::off(move || secrets::get(&plugin, &name)).await
}

#[tauri::command]
pub async fn secret_set(
    app: Now<'_>,
    plugin: String,
    name: String,
    value: Option<String>,
) -> R<()> {
    app.may(&plugin, "secrets")?;
    powers::off(move || secrets::set(&plugin, &name, value.as_deref())).await
}

// These need no question: they only reach what was begun with a yes, under an id that nobody else knows.

#[tauri::command]
pub async fn power_read(app: Now<'_>, id: String, which: String, timeout: u64) -> R<Response> {
    let piece = app.powers.read(&id, &which, timeout).await?;
    Ok(Response::new(piece))
}

/// The body is what is written, with the headers `id` and `how`.
#[tauri::command]
pub async fn power_write(app: Now<'_>, request: Request<'_>) -> R<()> {
    let (id, how) = (
        told(request.headers(), "id")?,
        told(request.headers(), "how")?,
    );
    app.powers.write(&id, &how, body(&request)?.into()).await
}

#[tauri::command]
pub async fn power_wait(app: Now<'_>, id: String) -> R<Option<i32>> {
    app.powers.wait(&id).await
}

#[tauri::command(async)]
pub fn power_stop(app: Now, id: String) {
    app.powers.stop(&id);
}

#[cfg(test)]
#[path = "commands_test.rs"]
pub mod tests;
