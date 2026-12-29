//! What the words after `minna` are for. Both programs ask this, see `bin/minna-command.rs`.

use std::path::Path;

const COMMANDS: [&str; 10] = [
    "changes",
    "undo",
    "search",
    "errors",
    "screenshot",
    "reload",
    "help",
    "--help",
    "-h",
    "--json",
];

/// Is it a command, also a misspelt one? Otherwise it is how the window is opened, such as with a file or a folder.
pub fn is_meant(words: &[String]) -> bool {
    words.first().is_some_and(|w| {
        let is_place = w.starts_with('-') || w.contains(['/', '\\', ':', '.']);
        COMMANDS.contains(&&**w) || !(w.is_empty() || is_place || Path::new(w).exists())
    })
}
