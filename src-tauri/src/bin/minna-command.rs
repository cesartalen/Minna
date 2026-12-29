//! `minna` in a terminal, on Windows. Minna itself is a program with a window, so a terminal neither waits for it nor shows what it
//! says. This one lies beside it as `minna.com`, which Windows takes before `minna.exe`, and passes on. See `terminal.rs`.
//! The installer uses it too, to add its folder to the person's own PATH and to take it away. See `path.rs`.

use std::{
    env,
    io::{self, Write, stderr, stdout},
    process::{Command, Stdio, exit},
};

#[path = "../meant.rs"]
mod meant;
#[cfg(windows)]
#[path = "../path.rs"]
mod path;

fn main() {
    match run() {
        Ok(code) => exit(code),
        Err(e) => {
            eprintln!("Minna could not be started: {e}");
            exit(3);
        }
    }
}

fn run() -> io::Result<i32> {
    let mut args: Vec<_> = env::args_os().skip(1).collect();
    if args.is_empty() {
        args.push("--help".into());
    }
    let me = env::current_exe()?;
    let words: Vec<String> = args.iter().map(|a| a.to_string_lossy().into()).collect();
    #[cfg(windows)]
    if let ([what], Some(folder)) = (&*words, me.parent())
        && ["--path-add", "--path-remove"].contains(&&**what)
    {
        return path::change(folder, what == "--path-add").map(|_| 0);
    }
    let mut minna = Command::new(me.with_file_name("minna.exe"));
    minna.args(args);
    if !meant::is_meant(&words) {
        // The window stays, and the terminal does not wait for it.
        // Nor does a program that reads what this one says: it would wait for as long as the window has the other end.
        #[cfg(windows)]
        keep_own();
        let none = Stdio::null;
        minna.stdin(none()).stdout(none()).stderr(none()).spawn()?;
        return Ok(0);
    }
    let done = minna.output()?;
    let _ = stdout().write_all(&done.stdout);
    let _ = stderr().write_all(&done.stderr);
    Ok(done.status.code().unwrap_or(3))
}

/// Windows gives a new program all that may be inherited, also what it is not to have.
#[cfg(windows)]
fn keep_own() {
    use std::os::windows::io::{AsRawHandle, RawHandle};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetHandleInformation(handle: RawHandle, which: u32, to: u32) -> i32;
    }
    const INHERIT: u32 = 1;
    let all = [
        io::stdin().as_raw_handle(),
        stdout().as_raw_handle(),
        stderr().as_raw_handle(),
    ];
    for one in all {
        // SAFETY: changes only whether it is inherited. One that is not there is an error, which does no harm.
        unsafe { SetHandleInformation(one, INHERIT, 0) };
    }
}
