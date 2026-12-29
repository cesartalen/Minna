//! `minna` in a terminal, on Windows. Minna itself is a program with a window, so a terminal neither waits for it nor shows what it
//! says. This one lies beside it as `minna.com`, which Windows takes before `minna.exe`, and does nothing but pass on. See `terminal.rs`.

use std::{
    env,
    io::{Write, stderr, stdout},
    process::{Command, exit},
};

fn main() {
    let mut words: Vec<_> = env::args_os().skip(1).collect();
    if words.is_empty() {
        words.push("--help".into());
    }
    let minna = env::current_exe().map(|me| me.with_file_name("minna.exe"));
    match minna.and_then(|minna| Command::new(minna).args(words).output()) {
        Ok(done) => {
            let _ = stdout().write_all(&done.stdout);
            let _ = stderr().write_all(&done.stderr);
            exit(done.status.code().unwrap_or(3));
        }
        Err(e) => {
            eprintln!("Minna could not be started: {e}");
            exit(3);
        }
    }
}
