//! What the words after `minna` are for. Both programs ask this, see `bin/minna-command.rs`.

use std::path::Path;

const COMMANDS: [&str; 11] = [
    "changes",
    "undo",
    "search",
    "errors",
    "screenshot",
    "reload",
    "run",
    "help",
    "--help",
    "-h",
    "--json",
];

/// A link from another program, as Windows gives it. It can come from any page on the web.
#[allow(dead_code)] // only `minna.exe` asks
pub fn is_link(word: &str) -> bool {
    let first = word.get(..6);
    first.is_some_and(|w| w.eq_ignore_ascii_case("minna:")) && word.len() <= 20_000
}

/// Is it a command, also a misspelt one? Otherwise it is how the window is opened, such as with a file or a folder.
pub fn is_meant(words: &[String]) -> bool {
    words.first().is_some_and(|w| {
        let is_place = w.starts_with('-') || w.contains(['/', '\\', ':', '.']);
        COMMANDS.contains(&&**w) || !(w.is_empty() || is_place || Path::new(w).exists())
    })
}
