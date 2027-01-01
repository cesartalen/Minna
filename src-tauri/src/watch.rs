//! One open folder: the core behind its lock, the reading side, and the thread that keeps up with what others do.

use crate::{
    commands::Events,
    look::BATCH,
    names::{self, key},
    notes::{Author, Delta},
    repair,
    search::Words,
    store::{self, Core},
    types::{By, CoreError, Note, Phase, Problem, R, Repaired, Status, Text},
    underway::{self, Page},
    wait,
};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use rusqlite::Connection;
use std::{
    collections::HashSet,
    fs::File,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, TryLockError,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

/// The page's questions, over a connection of its own.
pub struct Reader {
    pub db: Connection,
    pub words: Words,
}

pub struct Folder {
    pub root: PathBuf,
    pub dir: PathBuf,
    pub repaired: Repaired,
    core: Mutex<Core>,
    /// The page was loaded again, so it no longer has the texts it sent.
    pub forgot: AtomicBool,
    /// How many are in `keep_early`. The program does not end before they are done.
    pub early: AtomicUsize,
    /// How many of the page's calls wait for the core. An undo of many lets them in.
    pub waiting: AtomicUsize,
    reader: Mutex<Reader>,
    /// Made for `start` before the page asks for it, and the number of the last event by then.
    pub ready: Mutex<Option<(u64, Vec<Note>)>>,
    status: Mutex<Status>,
    /// Nobody else opens the folder while this is locked.
    lock: Arc<File>,
    pub events: Arc<Events>,
    pub wake: Sender<Wake>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

pub enum Wake {
    File(notify::Result<notify::Event>),
    Close,
    Look,
}

/// A thread that panicked while holding this left nothing half done that matters here.
pub fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(|e| e.into_inner())
}

impl Folder {
    /// Opens a folder and begins to look at it in the background.
    pub fn open(data: &Path, folder: &Path, events: Arc<Events>) -> R<Arc<Folder>> {
        let core = store::open(data, folder)?;
        let db = store::connect(&core.dir.join("minna.db"))?;
        let (wake, woken) = mpsc::channel();
        let folder = Arc::new(Folder {
            root: core.root.clone(),
            dir: core.dir.clone(),
            repaired: core.repaired,
            status: Mutex::new(count(&core, Phase::Names)),
            lock: core.lock.clone(),
            core: Mutex::new(core),
            forgot: AtomicBool::new(false),
            early: AtomicUsize::new(0),
            waiting: AtomicUsize::new(0),
            ready: Mutex::default(),
            reader: Mutex::new(Reader {
                db,
                words: Words::default(),
            }),
            events,
            wake,
            thread: Mutex::new(None),
        });
        let mine = folder.clone();
        let thread = thread::Builder::new()
            .name("watch".into())
            .spawn(move || Watching::new(mine, woken).run())?;
        *lock(&folder.thread) = Some(thread);
        Ok(folder)
    }

    /// Stops looking. The folder is let go when the last answer is given.
    pub fn close(&self) {
        let _ = self.wake.send(Wake::Close);
        if let Some(thread) = lock(&self.thread).take() {
            let _ = thread.join();
        }
    }

    /// The program ends, whatever still hangs. The next one must be able to open the folder.
    pub fn let_go(&self) {
        let _ = self.lock.unlock();
    }

    /// Keeps a text at once if somebody else is changing something and does not get done: the window may be closed before
    /// it is our turn. Gives its row in `unsaved`. None: it is our turn.
    pub fn keep_early(&self, id: Option<&str>, text: &str) -> R<Option<i64>> {
        self.early.fetch_add(1, Ordering::SeqCst);
        let kept = self.keep_if_busy(id, text);
        self.early.fetch_sub(1, Ordering::SeqCst);
        kept
    }

    fn keep_if_busy(&self, id: Option<&str>, text: &str) -> R<Option<i64>> {
        let start = Instant::now();
        while matches!(self.core.try_lock(), Err(TryLockError::WouldBlock)) {
            if start.elapsed() > Duration::from_millis(300) || wait::is_leaving() {
                return underway::early(&self.reader().db, id, text).map(Some);
            }
            thread::sleep(Duration::from_millis(10));
        }
        Ok(None)
    }

    /// As when the minute is over.
    #[cfg(test)]
    pub fn nudge(&self) {
        self.wake.send(Wake::Look).unwrap();
    }

    /// Somebody who writes waits for the core.
    pub fn is_wanted(&self) -> bool {
        self.waiting.load(Ordering::SeqCst) + self.early.load(Ordering::SeqCst) > 0
    }

    pub fn core(&self) -> R<MutexGuard<'_, Core>> {
        let mut core = match self.core.lock() {
            Ok(core) => core,
            Err(broken) => {
                // Something panicked in the middle of a change: back to what the database says.
                let mut core = broken.into_inner();
                if !core.db.is_autocommit() {
                    core.db.execute_batch("ROLLBACK")?;
                }
                core.delta = Delta::default();
                core.reload()?;
                self.core.clear_poison();
                core
            }
        };
        if self.forgot.swap(false, Ordering::SeqCst) {
            core.page = Page::default();
        }
        Ok(core)
    }

    pub fn reader(&self) -> MutexGuard<'_, Reader> {
        lock(&self.reader)
    }

    pub fn status(&self) -> Status {
        *lock(&self.status)
    }

    /// Tells the page what has changed. While the lock is held, so events come in the order things happened.
    /// Gives the number of the last event.
    pub fn tell(&self, core: &mut Core, by: By) -> R<u64> {
        for event in core.take_events(by)? {
            self.events.changed(event);
        }
        Ok(self.events.seq())
    }

    fn set_status(&self, status: Status) {
        let mut now = lock(&self.status);
        if *now != status {
            *now = status;
            self.events.status(status);
        }
    }

    /// A fault that nobody waits for the answer of. Damage is remembered, so the next start repairs it.
    pub fn trouble(&self, error: CoreError) {
        self.noticed(&error);
        self.events.trouble(error);
    }

    pub fn noticed(&self, error: &CoreError) {
        if repair::is_damage(error) {
            repair::mark(&self.dir);
        }
        if error.is_away() && self.status().phase != Phase::Away {
            self.set_away();
            // The thread waits for the folder to come back.
            let _ = self.wake.send(Wake::Look);
        }
    }

    fn set_away(&self) {
        let mut status = self.status();
        status.phase = Phase::Away;
        self.set_status(status);
    }

    /// Texts in the order asked for. Those not read yet are read now, without holding up anybody else.
    pub fn texts(&self, ids: &[String]) -> R<Vec<Option<Text>>> {
        let (texts, unread) = crate::edit::texts(&self.reader().db, ids)?;
        if unread.is_empty() {
            return Ok(texts);
        }
        let plan = self.core()?.plan_unread(&unread);
        let got = plan.read();
        {
            let mut core = self.core()?;
            core.take_in(plan, got, false)?;
            self.tell(&mut core, By::Index)?;
        }
        Ok(crate::edit::texts(&self.reader().db, ids)?.0)
    }
}

fn count(core: &Core, phase: Phase) -> Status {
    let read = |r: &&&store::Row| r.head > 0 || r.problem != Problem::None;
    let notes: Vec<_> = core
        .files
        .values()
        .filter(|r| !names::own(&r.path))
        .collect();
    Status {
        phase,
        done: notes.iter().filter(read).count(),
        total: notes.len(),
    }
}

/// The longest that the first frame of the page is waited for.
const FIRST_FRAME: Duration = Duration::from_secs(3);

/// The thread.
struct Watching {
    folder: Arc<Folder>,
    woken: Receiver<Wake>,
    watcher: Option<RecommendedWatcher>,
    /// Files that somebody has done something to.
    keys: HashSet<String>,
    plugins: bool,
    /// Still to be compared letter by letter, a few at a time, since a file can change without its size and time doing so.
    compare: Vec<String>,
    begun: Instant,
    told: Instant,
    copied: Option<Instant>,
    copying: Option<JoinHandle<()>>,
    /// Looks more that the first reading has taken for files that were being written.
    waited: u8,
    closed: bool,
    /// Looks put off because a note could not get its file back, see `Core::put_back`.
    held: u8,
}

impl Watching {
    fn new(folder: Arc<Folder>, woken: Receiver<Wake>) -> Watching {
        Watching {
            folder,
            woken,
            watcher: None,
            keys: HashSet::new(),
            plugins: false,
            compare: vec![],
            begun: Instant::now(),
            told: Instant::now(),
            copied: None,
            copying: None,
            waited: 0,
            closed: false,
            held: 0,
        }
    }

    fn run(mut self) {
        let mut recovered = false;
        let mut ready = false;
        let mut faults = 0;
        loop {
            let looked = self.look(&mut recovered);
            let wait = match looked {
                Ok(again) => {
                    faults = 0;
                    let hold = self.holds_back();
                    if !hold {
                        if !ready && self.folder.status().phase == Phase::Ready {
                            ready = true;
                            self.when_ready();
                        }
                        self.copy_now_and_then();
                    }
                    match again {
                        true => Duration::from_millis(250),
                        // `painted` wakes this thread before that.
                        false if hold => FIRST_FRAME,
                        false if !self.compare.is_empty() => Duration::from_millis(500),
                        // Nobody tells when a file that did not answer does.
                        false if wait::is_late(&self.folder.root) => Duration::from_secs(2),
                        // Some drives never tell. Listing the folder is quick.
                        false => Duration::from_secs(60),
                    }
                }
                Err(e) if e.is_away() => {
                    self.watcher = None;
                    self.folder.set_away();
                    Duration::from_secs(2)
                }
                Err(e) => {
                    // Told once, not every time it is tried.
                    faults += 1;
                    if faults == 1 {
                        self.folder.trouble(e);
                    }
                    Duration::from_secs(5)
                }
            };
            if self.closed || self.wait(wait) {
                // Closed before the page was up. Who only has a quick look each day must have a copy too.
                match self.copying.take() {
                    Some(begun) => drop(begun.join()),
                    None if self.copied.is_none() => copy(&self.folder.dir, &self.folder.events),
                    None => {}
                }
                return;
            }
        }
    }

    /// Records what is new in the folder. True: look again soon.
    fn look(&mut self, recovered: &mut bool) -> R<bool> {
        let folder = self.folder.clone();
        if self.watcher.is_none() {
            // Before the look, so nothing falls in between. Without it there is still the look once a minute.
            self.watcher = self.listen().ok();
        }
        let back = {
            let mut core = folder.core()?;
            if core.finish_late()? {
                folder.tell(&mut core, By::App)?;
            }
            core.put_back()?
        };
        if !back && self.held < 80 {
            // A note without its file must not look removed. After 20 seconds the others are looked at all the same.
            self.held += 1;
            return Ok(true);
        }
        if back {
            self.held = 0;
        }
        if !*recovered {
            let mut core = folder.core()?;
            core.recover()?;
            core.write_down_kept()?;
            folder.tell(&mut core, By::App)?;
            *recovered = true;
            if core.indexed {
                self.compare = core.files.keys().cloned().collect();
            }
        }
        let mut force = std::mem::take(&mut self.keys);
        if force.is_empty() {
            let rest = self.compare.len().saturating_sub(BATCH);
            force.extend(self.compare.drain(rest..));
        }
        let mut again = false;
        let hold = self.holds_back();
        loop {
            let plan = {
                let mut core = folder.core()?;
                core.pictures.hold = hold;
                let plan = core.plan(&force, BATCH)?;
                folder.tell(&mut core, By::Index)?;
                if plan.more {
                    self.report(count(&core, Phase::Reading), false);
                }
                plan
            };
            let more = plan.more;
            // The slow part, and nobody waits for it.
            let got = plan.read();
            let mut core = folder.core()?;
            let by = if core.author() == Author::Found {
                By::Index
            } else {
                By::Outside
            };
            core.delta.stale.plugins |= std::mem::take(&mut self.plugins);
            again |= core.take_in(plan, got, true)?;
            folder.tell(&mut core, by)?;
            if !more {
                if !core.indexed {
                    // What was here from the start must not look like somebody's change a moment later. But a file that
                    // is written all the time does not hold up the rest.
                    if again && self.waited < 10 {
                        self.waited += 1;
                        return Ok(true);
                    }
                    core.set_indexed()?;
                }
                self.report(count(&core, Phase::Ready), true);
                return Ok(again || core.pictures.more);
            }
            force.clear();
            drop(core);
            if self.closing() {
                return Ok(true);
            }
        }
    }

    fn listen(&self) -> notify::Result<RecommendedWatcher> {
        let wake = self.folder.wake.clone();
        let mut watcher = notify::recommended_watcher(move |event| {
            let _ = wake.send(Wake::File(event));
        })?;
        watcher.watch(&self.folder.root, RecursiveMode::Recursive)?;
        Ok(watcher)
    }

    /// At most five a second, but always the last one.
    fn report(&mut self, status: Status, last: bool) {
        let changed = self.folder.status().phase != status.phase;
        if last || changed || self.told.elapsed() >= Duration::from_millis(200) {
            self.told = Instant::now();
            self.folder.set_status(status);
        }
    }

    /// What can wait leaves the computer to the page until its first frame is there. Looking cannot.
    fn holds_back(&self) -> bool {
        !self.folder.events.shown.load(Ordering::SeqCst) && self.begun.elapsed() < FIRST_FRAME
    }

    /// The first search should not have to wait for the list of words, nor a note that is opened meanwhile: that takes seconds with many
    /// notes, so it is made on a connection of its own.
    fn when_ready(&self) {
        let made = store::connect(&self.folder.dir.join("minna.db")).and_then(|db| {
            let mut words = Words::default();
            words.refresh(&db)?;
            Ok(words)
        });
        match made {
            Ok(words) => self.folder.reader().words.newer(words),
            Err(e) => self.folder.noticed(&e),
        }
    }

    fn copy_now_and_then(&mut self) {
        let hour = Duration::from_secs(3600);
        if self.copied.is_none_or(|t| t.elapsed() > hour) {
            self.copied = Some(Instant::now());
            // Without the folder itself, which must be free to close.
            let (dir, events) = (self.folder.dir.clone(), self.folder.events.clone());
            self.copying = Some(thread::spawn(move || copy(&dir, &events)));
        }
    }

    fn closing(&mut self) -> bool {
        while !self.closed
            && let Ok(wake) = self.woken.try_recv()
        {
            self.closed = self.take(wake) == Taken::Close;
        }
        self.closed
    }

    /// Until something happens and then is quiet for a moment, or the time is out. True: close.
    fn wait(&mut self, most: Duration) -> bool {
        let end = Instant::now() + most;
        let first = loop {
            match self
                .woken
                .recv_timeout(end.saturating_duration_since(Instant::now()))
            {
                Ok(wake) => match self.take(wake) {
                    Taken::Close => return true,
                    Taken::Look => break Instant::now(),
                    Taken::Nothing => {}
                },
                Err(RecvTimeoutError::Timeout) => return false,
                Err(RecvTimeoutError::Disconnected) => return true,
            }
        };
        while first.elapsed() < Duration::from_secs(1) {
            match self.woken.recv_timeout(Duration::from_millis(150)) {
                Ok(wake) => {
                    if self.take(wake) == Taken::Close {
                        return true;
                    }
                }
                Err(_) => break,
            }
        }
        false
    }

    fn take(&mut self, wake: Wake) -> Taken {
        let event = match wake {
            Wake::Close => return Taken::Close,
            Wake::Look => return Taken::Look,
            // Events were lost, or the folder itself went: a look finds out.
            Wake::File(Err(_)) => return Taken::Look,
            Wake::File(Ok(event)) => event,
        };
        let mut result = if event.need_rescan() {
            Taken::Look
        } else {
            Taken::Nothing
        };
        for full in &event.paths {
            let Ok(rest) = full.strip_prefix(&self.folder.root) else {
                continue;
            };
            let name = key(&rest.to_string_lossy().replace('\\', "/"));
            // What Minna writes for agents is nothing to look at.
            let told = [".minna/errors.txt", ".minna/pages.txt", ".minna/shot.png"];
            let own = name.starts_with(".minna/tmp") || told.contains(&&*name);
            if name.is_empty() || own || name.starts_with(".git/") {
                continue;
            }
            self.plugins |= name.starts_with(".minna/plugins");
            self.keys.insert(name);
            result = Taken::Look;
        }
        result
    }
}

/// If it is cut off by the end of the program, the copy from before is still there.
fn copy(dir: &Path, events: &Events) {
    if let Err(e) = repair::daily(dir) {
        if repair::is_damage(&e) {
            repair::mark(dir);
        }
        events.trouble(e);
    }
}

#[derive(PartialEq)]
enum Taken {
    Look,
    Nothing,
    Close,
}

#[cfg(test)]
#[path = "watch_test.rs"]
mod tests;
