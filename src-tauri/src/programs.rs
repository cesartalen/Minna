//! One program that a plugin has started, and everything that program starts in its turn. They end together: on Windows they lie
//! in a job that the system empties when Minna's handle to it closes, also when Minna crashes.

use crate::{
    types::{Code, R, fail},
    watch::lock,
};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Mutex,
        atomic::{AtomicU8, Ordering},
    },
    thread,
};
use tokio::sync::watch;

#[derive(Deserialize)]
pub struct What {
    pub file: String,
    pub args: Vec<String>,
    /// From the notes folder, if it is not a whole path. "": an empty one, outside the notes.
    #[serde(default)]
    pub folder: String,
    /// Added to Minna's own. None takes one away.
    #[serde(default)]
    pub env: BTreeMap<String, Option<String>>,
}

#[derive(Default)]
struct Pipe {
    from: Mutex<Option<Box<dyn Read + Send>>>,
    /// How many times something was read that nobody waited for before the program had ended.
    after: AtomicU8,
}
impl Pipe {
    fn new(from: Option<impl Read + Send + 'static>) -> Pipe {
        Pipe {
            from: Mutex::new(from.map(|p| Box::new(p) as _)),
            ..Pipe::default()
        }
    }
}

pub struct Program {
    pub pid: u32,
    out: Pipe,
    err: Pipe,
    input: Mutex<Option<ChildStdin>>,
    /// None while it runs, then its number, which one that was ended by the system may lack.
    pub ended: watch::Receiver<Option<Option<i32>>>,
    all: tree::Tree,
}

impl Drop for Program {
    fn drop(&mut self) {
        self.end();
    }
}

/// An empty folder of our own. Windows and many programs look for other programs where they work before they look anywhere else, and
/// agents read files with instructions there. Notes may come from other people, so nothing works among them unless a plugin says so.
/// One in which a program has left something is not used again.
fn empty(data: &Path) -> R<PathBuf> {
    let all = data.join("programs");
    let mut each = (1..).map(|n| all.join(n.to_string()));
    let one = each.find_map(|one| {
        let there = fs::create_dir_all(&one).and_then(|_| fs::read_dir(&one));
        match there.map(|mut inside| inside.next().is_none()) {
            Ok(false) => None,
            Ok(true) => Some(Ok(one)),
            Err(e) => Some(Err(e)),
        }
    });
    Ok(one.expect("the numbers do not end")?)
}

impl Program {
    /// Never through a shell: each of `args` reaches the program as it is. `data`: Minna's own.
    pub fn start(what: &What, notes: &Path, data: &Path) -> R<Program> {
        let folder = match &*what.folder {
            "" => empty(data)?,
            folder => notes.join(folder),
        };
        if !folder.is_dir() {
            let missing = format!("there is no folder {}", folder.display());
            return Err(fail(Code::Missing, missing));
        }
        // "./tool" is meant from the folder it runs in, not from wherever Minna was started.
        let file = match what.file.contains(['/', '\\']) {
            true => folder.join(&what.file).into_os_string(),
            false => what.file.clone().into(),
        };
        let mut run = Command::new(file);
        run.args(&what.args).current_dir(folder);
        // The second belt: cmd, and what asks Windows as it should, then look only in PATH.
        run.env("NoDefaultCurrentDirectoryInExePath", "1");
        for (name, value) in &what.env {
            match value {
                Some(value) => run.env(name, value),
                None => run.env_remove(name),
            };
        }
        run.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (mut child, all) = tree::start(&mut run).map_err(|e| match e.kind() {
            ErrorKind::NotFound => {
                fail(Code::Missing, format!("there is no program {}", what.file))
            }
            _ => fail(
                Code::Outside,
                format!("{} could not be started: {e}", what.file),
            ),
        })?;
        let (tell, ended) = watch::channel(None);
        let program = Program {
            pid: child.id(),
            out: Pipe::new(child.stdout.take()),
            err: Pipe::new(child.stderr.take()),
            input: Mutex::new(child.stdin.take()),
            ended,
            all,
        };
        thread::spawn(move || {
            let code = child.wait().ok().and_then(|status| status.code());
            let _ = tell.send(Some(code));
        });
        Ok(program)
    }

    fn pipe(&self, err: bool) -> &Pipe {
        if err { &self.err } else { &self.out }
    }

    /// Has all been read that the program itself wrote, though what it started may still write? A pipe holds no more than one or
    /// two pieces, so whatever comes after those is not from the program.
    pub fn has_told(&self, err: bool) -> bool {
        self.pipe(err).after.load(Ordering::Relaxed) >= 3
    }

    /// Waits for the next piece. Empty: the program has closed it.
    pub fn read(&self, err: bool) -> R<Vec<u8>> {
        let of = self.pipe(err);
        let mut pipe = lock(&of.from);
        let after = self.ended.borrow().is_some();
        let mut piece = vec![0; 1 << 16];
        let length = match &mut *pipe {
            Some(pipe) => loop {
                match pipe.read(&mut piece) {
                    Err(e) if e.kind() == ErrorKind::Interrupted => {}
                    // Windows calls the end a broken pipe at times.
                    Err(_) => break 0,
                    Ok(length) => break length,
                }
            },
            None => 0,
        };
        if length == 0 {
            *pipe = None;
        } else if after {
            let count = of.after.load(Ordering::Relaxed); // nobody else counts, since we hold `pipe`
            of.after.store(count.saturating_add(1), Ordering::Relaxed);
        }
        piece.truncate(length);
        Ok(piece)
    }

    /// None: there is no more.
    pub fn write(&self, bytes: Option<&Vec<u8>>) -> R<()> {
        let mut input = lock(&self.input);
        let Some(bytes) = bytes else {
            *input = None;
            return Ok(());
        };
        let closed = || fail(Code::Outside, "the program does not listen any more");
        let pipe = input.as_mut().ok_or_else(closed)?;
        pipe.write_all(bytes)
            .and_then(|_| pipe.flush())
            .map_err(|_| closed())
    }

    pub fn end(&self) {
        self.all.end();
    }
}

#[cfg(windows)]
pub mod tree {
    use super::{Child, Command};
    use std::{
        io,
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
            process::CommandExt,
        },
        ptr,
    };

    /// JOBOBJECT_EXTENDED_LIMIT_INFORMATION, whole but for the fields we leave at zero.
    #[repr(C)]
    #[derive(Default)]
    struct Limits {
        times: [i64; 2],
        flags: u32,
        rest: [u64; 15],
    }
    const _: () = assert!(size_of::<Limits>() == 144);
    /// THREADENTRY32
    #[repr(C)]
    #[derive(Default)]
    struct Thread {
        size: u32,
        uses: u32,
        id: u32,
        process: u32,
        rest: [u32; 3],
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(security: *const u8, name: *const u16) -> RawHandle;
        fn SetInformationJobObject(
            job: RawHandle,
            kind: i32,
            info: *const Limits,
            size: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
        fn TerminateJobObject(job: RawHandle, code: u32) -> i32;
        fn CreateToolhelp32Snapshot(what: u32, process: u32) -> RawHandle;
        fn Thread32First(all: RawHandle, thread: *mut Thread) -> i32;
        fn Thread32Next(all: RawHandle, thread: *mut Thread) -> i32;
        fn OpenThread(access: u32, inherit: i32, id: u32) -> RawHandle;
        fn ResumeThread(thread: RawHandle) -> u32;
    }
    const EXTENDED_LIMITS: i32 = 9;
    const END_ON_CLOSE: u32 = 0x2000;
    const THREADS: u32 = 4;
    const MAY_RESUME: u32 = 2;
    const SUSPENDED: u32 = 4;
    const NO_WINDOW: u32 = 0x0800_0000;

    pub struct Tree(OwnedHandle);

    impl Tree {
        pub fn end(&self) {
            // SAFETY: the handle is ours as long as `self` is.
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
        }
    }

    fn ok(answer: i32) -> io::Result<()> {
        match answer {
            0 => Err(io::Error::last_os_error()),
            _ => Ok(()),
        }
    }

    /// It stands still until it lies in the job, so nothing it starts can get away.
    pub fn start(run: &mut Command) -> io::Result<(Child, Tree)> {
        // SAFETY: no name and no security are allowed, `limits` is as large as told, and a handle that is not null is ours.
        let job = unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(job);
            let limits = Limits {
                flags: END_ON_CLOSE,
                ..Limits::default()
            };
            let size = size_of::<Limits>() as u32;
            ok(SetInformationJobObject(
                job.as_raw_handle(),
                EXTENDED_LIMITS,
                &limits,
                size,
            ))?;
            job
        };
        let mut child = run.creation_flags(SUSPENDED | NO_WINDOW).spawn()?;
        // SAFETY: both handles live.
        let inside =
            ok(unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) });
        if let Err(e) = inside.and_then(|_| resume(child.id())) {
            let _ = child.kill();
            return Err(e);
        }
        Ok((child, Tree(job)))
    }

    /// The standard library does not give the handle of its first thread, so it is looked up: the one that stands still. A virus
    /// scanner may have put one of its own in there already.
    pub fn resume(process: u32) -> io::Result<()> {
        // SAFETY: `thread` says its own size, and the handles are closed when they are dropped.
        unsafe {
            let all = CreateToolhelp32Snapshot(THREADS, 0);
            if all as isize == -1 {
                return Err(io::Error::last_os_error());
            }
            let all = OwnedHandle::from_raw_handle(all);
            let mut thread = Thread {
                size: size_of::<Thread>() as u32,
                ..Thread::default()
            };
            ok(Thread32First(all.as_raw_handle(), &mut thread))?;
            loop {
                if thread.process == process {
                    let its = OpenThread(MAY_RESUME, 0, thread.id);
                    if !its.is_null() {
                        let its = OwnedHandle::from_raw_handle(its);
                        // How many times it had been told to stand still.
                        if !matches!(ResumeThread(its.as_raw_handle()), 0 | u32::MAX) {
                            return Ok(());
                        }
                    }
                }
                ok(Thread32Next(all.as_raw_handle(), &mut thread))?;
            }
        }
    }
}

/// Without the promise about a crash.
#[cfg(not(windows))]
mod tree {
    use super::{Child, Command};
    use std::{io, os::unix::process::CommandExt};

    pub struct Tree(u32);
    impl Tree {
        pub fn end(&self) {
            let group = format!("-{}", self.0);
            let _ = Command::new("kill").args(["-KILL", "--", &group]).status();
        }
    }
    pub fn start(run: &mut Command) -> io::Result<(Child, Tree)> {
        let child = run.process_group(0).spawn()?;
        let tree = Tree(child.id());
        Ok((child, tree))
    }
}
