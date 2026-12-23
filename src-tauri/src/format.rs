//! Builder B. Text to meaning, pure functions only: no files, no database. Signatures are what `notes.rs` compiles against;
//! the bodies here are placeholders.

use crate::types::{Note, Part, Parts, Question};

pub struct Parsed {
    /// `id`, `was` and `head` empty. `near` as written (front matter first, then links in the text), but a relative Markdown
    /// link is already turned into a path from the top. `meta` holds all front matter, also what has a field of its own.
    pub note: Note,
    /// `id` and `note` empty, `near` as written.
    pub questions: Vec<Question>,
}

/// `id` decides folder, kind, date and the title of an empty note. `born` is the day to use when nothing else gives a date.
pub fn parse(id: &str, text: &str, born: &str) -> Parsed {
    let name = id.rsplit('/').next().unwrap_or(id);
    let first = text.lines().find(|l| !l.trim().is_empty());
    let title: String = first
        .unwrap_or(name)
        .trim_start_matches('#')
        .trim()
        .chars()
        .take(200)
        .collect();
    let note = Note {
        title,
        folder: id
            .rsplit_once('/')
            .map_or(String::new(), |x| x.0.to_string()),
        date: born.into(),
        ..Note::default()
    };
    Parsed {
        note,
        questions: vec![],
    }
}

/// One reference in a text, for `rename`.
#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    /// Bytes in the text: the target alone, without brackets, quotes or `#heading`.
    pub at: std::ops::Range<usize>,
    /// What it leads to, as a path from the top. For a note without ".md"; for other files (pictures) with its ending.
    pub to: String,
    /// `[text](../other.md)`: written from the note's own folder and with %20. False for `[[ ]]`, `near:` and the like.
    pub relative: bool,
}

/// Every reference in a note, the index or parts, in order. Outside ``` only.
pub fn links(_id: &str, _text: &str) -> Vec<Link> {
    vec![]
}

/// `.minna/parts.md`. None: no such file, one part per folder at the top (given in order).
pub fn parts(text: Option<&str>, top: &[String]) -> Parts {
    if text.is_some() {
        return Parts::default();
    }
    let one = |name: &String| Part {
        id: name.to_lowercase(),
        title: name.clone(),
        folders: vec![name.clone()],
        ..Part::default()
    };
    Parts {
        list: top.iter().map(one).collect(),
        ..Parts::default()
    }
}

/// The new text of `.minna/parts.md`: known lines are replaced, everything else stays.
pub fn write_parts(old: &str, _list: &[Part]) -> String {
    old.into()
}
