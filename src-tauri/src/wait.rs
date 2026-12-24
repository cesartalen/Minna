//! Files that never open: a virus scanner, or a drive that went, can keep a call to the system from ever coming back.

use crate::watch::lock;
use std::{
    io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant},
};

/// How long anybody waits for one file.
const PATIENCE: Duration = Duration::from_secs(5);
/// The same when the window has been closed and only has a few seconds left.
const HURRY: Duration = Duration::from_secs(1);
static LEAVING: AtomicBool = AtomicBool::new(false);
/// Work on files that nobody waits for any more, and that has not come back. Until it has, everybody else who asks for the
/// same file is refused at once, so nothing old can happen to it after something new.
static LATE: Mutex<Vec<(PathBuf, Arc<AtomicU8>)>> = Mutex::new(vec![]);

/// Asked just before the first change to a file. After a yes the work is done to its end, however long that takes. A no
/// means that somebody has been told that nothing was changed.
#[derive(Clone, Default)]
pub struct Go(Arc<AtomicU8>);
const WAITING: u8 = 0;
const GONE_ON: u8 = 1;
const GIVEN_UP: u8 = 2;

impl Go {
    pub fn on(&self) -> io::Result<()> {
        match self.become_(GONE_ON) {
            true => Ok(()),
            false => Err(late()),
        }
    }
    fn become_(&self, what: u8) -> bool {
        let was = self
            .0
            .compare_exchange(WAITING, what, Ordering::SeqCst, Ordering::SeqCst);
        was.map_or_else(|was| was == what, |_| true)
    }
}

pub enum Work<T> {
    Done(io::Result<T>),
    /// It had begun to change files when nobody could wait any longer. What became of it comes here.
    Late(Receiver<io::Result<T>>),
}

type Job = Box<dyn FnOnce() + Send>;
/// Threads that have nothing to do. A new one for every file would cost more than most of the work.
static IDLE: Mutex<Vec<Sender<Job>>> = Mutex::new(vec![]);

fn on_a_thread(mut job: Job) -> io::Result<()> {
    let idle = lock(&IDLE).pop();
    if let Some(idle) = idle {
        match idle.send(job) {
            Ok(()) => return Ok(()),
            Err(back) => job = back.0,
        }
    }
    let run = move || {
        let (tell, told) = mpsc::channel();
        loop {
            job();
            lock(&IDLE).push(tell.clone());
            let Ok(next) = told.recv() else { return };
            job = next;
        }
    };
    let thread = thread::Builder::new().name("file".into()).spawn(run);
    thread.map(|_| ())
}

/// Runs something on another thread, since a call to the system cannot be taken back, and waits only so long. For all that
/// opens a file: to ask what is there, as `is_there` does, waits for nobody.
pub fn work<T: Send + 'static>(
    path: &Path,
    run: impl FnOnce(&Go) -> io::Result<T> + Send + 'static,
) -> Work<T> {
    if is_late(path) {
        return Work::Done(Err(late()));
    }
    let go = Go::default();
    let (tell, told) = mpsc::channel();
    let theirs = go.clone();
    let job = move || {
        let run = std::panic::AssertUnwindSafe(|| run(&theirs));
        let result = std::panic::catch_unwind(run);
        // Both at once: whoever sees that it is over also gets the answer.
        let mut all = lock(&LATE);
        all.retain(|x| !Arc::ptr_eq(&x.1, &theirs.0));
        let _ = tell.send(result.unwrap_or_else(|_| Err(io::Error::other("panicked"))));
    };
    if let Err(e) = on_a_thread(Box::new(job)) {
        return Work::Done(Err(e));
    }
    let mut result = wait(&told);
    let given_up = result.is_none() && go.become_(GIVEN_UP);
    if result.is_none() && !given_up {
        // Between two moves, most likely. It is better to know.
        result = wait(&told);
    }
    let mut all = lock(&LATE);
    if let Some(result) = result.or_else(|| told.try_recv().ok()) {
        return Work::Done(result);
    }
    all.push((path.into(), go.0));
    match given_up {
        true => Work::Done(Err(late())),
        false => Work::Late(told),
    }
}

/// `work` that nobody needs to hear of when it is late.
pub fn timed<T: Send + 'static>(
    path: &Path,
    run: impl FnOnce(&Go) -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    match work(path, run) {
        Work::Done(result) => result,
        Work::Late(_) => Err(late()),
    }
}

fn wait<T>(told: &Receiver<T>) -> Option<T> {
    let start = Instant::now();
    loop {
        let most = match LEAVING.load(Ordering::Relaxed) {
            true => HURRY,
            false => PATIENCE,
        };
        let left = most.saturating_sub(start.elapsed());
        let got = told.recv_timeout(left.min(Duration::from_millis(100)));
        if got.is_ok() || left.is_zero() {
            return got.ok();
        }
    }
}

pub fn late() -> io::Error {
    let why = "the file does not answer, since another program or the drive holds it";
    io::Error::new(io::ErrorKind::TimedOut, why)
}

/// Is there work on this file, or on any in this folder, that has not come back?
pub fn is_late(path: &Path) -> bool {
    lock(&LATE).iter().any(|x| x.0.starts_with(path))
}

/// The window is closed: from now on nobody waits for long.
pub fn hurry() {
    LEAVING.store(true, Ordering::Relaxed);
}
