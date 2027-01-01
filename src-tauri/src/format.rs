//! Text to what the page shows: notes, questions, the index, parts, reasons and what changed.
//! Pure, no files and no database. Line based, so a line that cannot be understood affects only itself.
//! Nothing here may go back over text it has passed: files are up to 4 MB and written by anybody.

use crate::{
    names,
    types::{Asked, Kind, Meta, Note, Part, Parts, Picture, Problem, Question, Range, Span},
};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

const PICTURES: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"];

// ---------------------------------------------------------------- lines

struct Line<'a> {
    start: usize,
    end: usize,
    text: &'a str,
}

fn lines(t: &str, from: usize) -> impl Iterator<Item = Line<'_>> {
    let mut start = from;
    t[from..].split_inclusive('\n').map(move |raw| {
        let text = raw.strip_suffix('\n').unwrap_or(raw);
        let line = Line {
            start,
            end: start + raw.len(),
            text: text.strip_suffix('\r').unwrap_or(text),
        };
        start = line.end;
        line
    })
}

/// The lines outside ``` blocks.
fn prose(t: &str, from: usize) -> impl Iterator<Item = Line<'_>> {
    let outside = fenced(t, from).filter(|l| l.1 == [false, false]);
    outside.map(|l| l.0)
}

/// The lines, and whether each begins and ends in a ``` block. One that never ends goes on to the end of the note.
fn fenced(t: &str, from: usize) -> impl Iterator<Item = (Line<'_>, [bool; 2])> {
    let mut fence: Option<(char, usize)> = None;
    lines(t, from).map(move |l| {
        let before = fence.is_some();
        let s = l.text.trim_start();
        if let Some(mark) = s.chars().next().filter(|c| matches!(c, '`' | '~')) {
            let rest = s.trim_start_matches(mark);
            let count = s.len() - rest.len();
            match fence {
                Some((open, least)) if open == mark && count >= least && rest.trim().is_empty() => {
                    fence = None;
                }
                None if count >= 3 && !(mark == '`' && rest.contains('`')) => {
                    fence = Some((mark, count));
                }
                _ => {}
            }
        }
        (l, [before, fence.is_some()])
    })
}

/// Bytes to the units JavaScript counts in. Quick as long as the places come in order.
struct Units<'a> {
    text: &'a str,
    byte: usize,
    unit: usize,
}

impl<'a> Units<'a> {
    fn new(text: &'a str) -> Self {
        Units {
            text,
            byte: 0,
            unit: 0,
        }
    }
    fn at(&mut self, byte: usize) -> usize {
        if byte < self.byte {
            (self.byte, self.unit) = (0, 0);
        }
        self.unit += units(&self.text[self.byte..byte]);
        self.byte = byte;
        self.unit
    }
    fn range(&mut self, from: usize, to: usize) -> Range {
        [self.at(from), self.at(to)]
    }
}

/// Signs that turn the direction of writing, so that a text looks like another one.
pub fn turns(c: char) -> bool {
    matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

pub fn units(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

pub fn cut(s: &str, letters: usize) -> &str {
    s.char_indices().nth(letters).map_or(s, |(i, _)| &s[..i])
}

fn heading(l: &str) -> Option<(usize, &str)> {
    let rest = l.trim_start_matches('#');
    let level = l.len() - rest.len();
    let text = rest.trim().trim_end_matches('#').trim_end();
    ((1..=6).contains(&level) && rest.starts_with([' ', '\t']) && !text.is_empty())
        .then_some((level, text))
}

fn item(l: &str) -> Option<&str> {
    let s = l.trim_start();
    ["- ", "* ", "+ "]
        .iter()
        .find_map(|m| s.strip_prefix(m))
        .map(str::trim)
}

// ---------------------------------------------------------------- front matter

/// The page gets all fields of all notes at the start, so a data file must not fill it.
const MOST_FIELDS: usize = 1000;

/// A value and where it begins in the text.
type Value<'a> = (usize, &'a str);

#[derive(Default)]
struct Field<'a> {
    line: Vec<Value<'a>>,
    items: Vec<Value<'a>>,
}

impl<'a> Field<'a> {
    fn values(&self) -> impl Iterator<Item = Value<'a>> {
        let split = self.line.iter().flat_map(|(at, l)| {
            let own = commas(l).into_iter();
            own.map(move |(i, s)| (at + i, s))
        });
        split.chain(self.items.iter().copied())
    }
    fn all(&self) -> Vec<String> {
        let all = self.values().map(|(_, s)| bare(s));
        all.filter(|s| !s.is_empty()).collect()
    }
}

#[derive(Default)]
pub struct Front<'a> {
    fields: BTreeMap<String, Field<'a>>,
    /// Where the text begins.
    pub body: usize,
}

impl<'a> Front<'a> {
    fn one(&self, name: &str) -> String {
        let field = self.fields.get(name);
        field
            .and_then(|f| f.line.first().or(f.items.first()))
            .map_or(String::new(), |(_, s)| bare(s))
    }
    fn list(&self, name: &str) -> Vec<String> {
        self.fields.get(name).map_or(vec![], Field::all)
    }
    /// Takes one line: `name: value`, or `- value` under the name before it.
    fn take(&mut self, l: &Line<'a>, name: &mut String) -> bool {
        let at = |s: &str| l.start + (s.as_ptr() as usize - l.text.as_ptr() as usize);
        if let Some((key, value)) = field(l.text) {
            *name = key;
            let f = self.fields.entry(name.clone()).or_default();
            if !value.is_empty() {
                f.line.push((at(value), value));
            }
        } else if let (Some(value), Some(f)) = (item(l.text), self.fields.get_mut(name)) {
            f.items.push((at(value), value));
        } else {
            return l.text.trim().is_empty();
        }
        true
    }
}

/// A block that never ends with `---` is text.
pub fn front(t: &str) -> Front<'_> {
    let first = if t.starts_with('\u{feff}') { 3 } else { 0 };
    let mut out = Front {
        fields: BTreeMap::new(),
        body: first,
    };
    let mut all = lines(t, first);
    if all.next().is_none_or(|l| l.text.trim_end() != "---") {
        return out;
    }
    let mut name = String::new();
    for l in all {
        if l.text.trim_end() == "---" {
            out.body = l.end;
            return out;
        }
        out.take(&l, &mut name);
    }
    out.fields.clear();
    out
}

fn field(l: &str) -> Option<(String, &str)> {
    let (key, value) = l.split_once(':')?;
    let known = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | ' ');
    let ok = key.starts_with(|c: char| c.is_alphanumeric() || c == '_')
        && key.chars().all(known)
        && !value.starts_with("//");
    ok.then(|| (key.trim_end().to_lowercase(), value.trim()))
}

/// Without the quotes or the `[[ ]]` around it.
fn bare(s: &str) -> String {
    let (quote, s) = unquote(s.trim());
    match quote {
        Some('"') => s.replace("\\\"", "\""),
        Some(_) => s.replace("''", "'"),
        None => unlink(s).to_string(),
    }
}

/// Without the quotes, if all of it is quoted: `"One" and "two"` only begins and ends with them.
fn unquote(s: &str) -> (Option<char>, &str) {
    for q in ['"', '\''] {
        let Some(inner) = s.strip_prefix(q).and_then(|s| s.strip_suffix(q)) else {
            continue;
        };
        let escaped = if q == '"' { "\\\"" } else { "''" };
        if unlink(inner).len() < inner.len() {
            return (None, inner);
        }
        if !inner.replace(escaped, "").contains(q) {
            return (Some(q), inner);
        }
    }
    (None, s)
}

fn unlink(s: &str) -> &str {
    match s
        .trim()
        .strip_prefix("[[")
        .and_then(|s| s.strip_suffix("]]"))
    {
        Some(inner) if !inner.contains("]]") => target(inner),
        _ => s,
    }
}

/// What `[[target#heading|shown]]` leads to. In "C# notes" the mark is part of the name.
fn target(inner: &str) -> &str {
    let name = inner.split('|').next().unwrap_or(inner);
    let mark = |(i, _): &(usize, &str)| *i > 0 && name[i + 1..].starts_with(|c| c != ' ');
    let end = name
        .match_indices('#')
        .find(mark)
        .map_or(name.len(), |(i, _)| i);
    name[..end].trim()
}

/// `a, b`, `[a, 'b, c']` or `[[a, b]], [[c]]`, with where each begins.
fn commas(s: &str) -> Vec<Value<'_>> {
    let listed = s.starts_with('[') && (!s.starts_with("[[") || s.starts_with("[[["));
    let inner = s.strip_prefix('[').and_then(|x| x.strip_suffix(']'));
    let (mut at, s) = match inner {
        Some(inner) if listed => (1, inner),
        _ => (0, s),
    };
    let mut out = vec![];
    let mut rest = s;
    // Once an end is missing it is missing for everything after it too.
    let mut open = HashSet::from(['"', '\'', '[']);
    loop {
        at += rest.len() - rest.trim_start().len();
        rest = rest.trim_start();
        let Some(first) = rest.chars().next() else {
            return out;
        };
        let mut end = None;
        if matches!(first, '"' | '\'') && open.contains(&first) {
            end = rest[1..]
                .match_indices(first)
                .map(|(i, _)| i + 2)
                .find(|i| matches!(rest[*i..].trim_start().chars().next(), None | Some(',')));
        } else if rest.starts_with("[[") && open.contains(&'[') {
            end = rest.find("]]").map(|i| i + 2);
        }
        if end.is_none() {
            open.remove(&first);
        }
        let from = end.unwrap_or(0);
        let comma = rest[from..].find(',').map_or(rest.len(), |i| i + from);
        if !rest[..comma].trim().is_empty() {
            out.push((at, rest[..comma].trim_end()));
        }
        at += comma + 1;
        rest = rest.get(comma + 1..).unwrap_or("");
    }
}

/// "2026-12-22" first in the text, if there is such a day.
pub fn day(s: &str) -> Option<&str> {
    let d = s.get(..10)?;
    let b = d.as_bytes();
    let shape = b.iter().enumerate().all(|(i, c)| match i {
        4 | 7 => *c == b'-',
        _ => c.is_ascii_digit(),
    });
    if !shape || s[10..].starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let year: u32 = d[..4].parse().ok()?;
    let month: usize = d[5..7].parse().ok()?;
    let day: u32 = d[8..].parse().ok()?;
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let feb = if leap { 29 } else { 28 };
    let most = *[31, feb, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].get(month.checked_sub(1)?)?;
    (year > 0 && (1..=most).contains(&day)).then_some(d)
}

// ---------------------------------------------------------------- links

struct Found<'a> {
    to: &'a str,
    shown: &'a str,
    wiki: bool,
    image: bool,
    start: usize,
    end: usize,
}

/// Whether the sign at `i` is only a sign, since there is a `\` before it that has none itself.
fn shielded(l: &str, i: usize) -> bool {
    let before = &l[..i];
    (before.len() - before.trim_end_matches('\\').len()) % 2 == 1
}

/// `[[note]]`, `[[note|shown]]`, `[shown](note.md)`, and pictures with `!` before.
fn marked(l: &str) -> Vec<Found<'_>> {
    let mut out = vec![];
    if !l.contains('[') {
        return out;
    }
    let (mut from, mut wiki_ends) = (0, true);
    let last_round = l.rfind(')').unwrap_or(0);
    while let Some(i) = l[from..].find('[').map(|i| i + from) {
        from = i + 1;
        if shielded(l, i) {
            continue;
        }
        let image = l[..i].ends_with('!') && !shielded(l, i - 1);
        let start = if image { i - 1 } else { i };
        if wiki_ends && l[i..].starts_with("[[") {
            let Some(n) = l[i + 2..].find("]]") else {
                wiki_ends = false;
                continue;
            };
            let inner = l[i + 2..i + 2 + n].rsplit("[[").next().unwrap_or("");
            from = i + n + 4;
            out.push(Found {
                to: target(inner),
                shown: inner.rsplit('|').next().unwrap_or(inner).trim(),
                wiki: true,
                image,
                start: if inner.len() == n {
                    start
                } else {
                    from - inner.len() - 4
                },
                end: from,
            });
            continue;
        }
        let ends = l[from..].match_indices(['[', ']']).map(|(n, _)| from + n);
        let Some(close) = ends.into_iter().find(|&n| !shielded(l, n)) else {
            break;
        };
        if last_round < close || !l[close..].starts_with("](") {
            from = if l[close..].starts_with('[') {
                close
            } else {
                close + 1
            };
            continue;
        }
        let Some(n) = round(&l[close + 2..]) else {
            from = close + 2;
            continue;
        };
        let to = l[close + 2..close + 2 + n].trim();
        let to = match to.strip_prefix('<').and_then(|s| s.split_once('>')) {
            Some((inside, _)) => inside,
            None => to.split(" \"").next().unwrap_or(to).trim_end(),
        };
        from = close + n + 3;
        out.push(Found {
            to,
            shown: &l[i + 1..close],
            wiki: false,
            image,
            start,
            end: from,
        });
    }
    out
}

/// The end of `(...)`, with at most one pair inside. Deeper ones would let a hostile line be read many times.
fn round(s: &str) -> Option<usize> {
    let mut inside = false;
    for (i, c) in s.char_indices() {
        match c {
            '(' if inside => return None,
            '(' => inside = true,
            ')' if inside => inside = false,
            ')' => return Some(i),
            _ => {}
        }
    }
    None
}

fn picture(l: &Found) -> Option<Picture> {
    let ending = l.to.rsplit_once('.')?.1.to_lowercase();
    let ok = l.image && PICTURES.contains(&ending.as_str()) && !l.to.contains("://");
    ok.then(|| Picture {
        link: l.to.to_string(),
        text: if l.shown == l.to { "" } else { l.shown }.to_string(),
    })
}

/// The id a link in the text may lead to. Not looked up yet.
fn leads_to(l: &Found, folder: &str) -> Option<String> {
    if l.wiki {
        return (!l.to.is_empty() && picture(l).is_none()).then(|| names::id(l.to).to_string());
    }
    let path = path_of(l.to, folder)?;
    (names::id(&path).len() < path.len()).then(|| names::id(&path).to_string())
}

/// A relative address as a path from the top, with its ending.
fn path_of(to: &str, folder: &str) -> Option<String> {
    let path = unescape(to.split('#').next()?);
    if path.is_empty() || path.contains(':') || path.starts_with("//") {
        return None;
    }
    join(folder, &path)
}

/// A link as seen from a folder, or from the top if it begins with "/", as a path from the top. None if it leads out.
pub fn join(folder: &str, link: &str) -> Option<String> {
    let mut parts: Vec<&str> = match link.starts_with('/') {
        true => vec![],
        false => folder.split('/').filter(|s| !s.is_empty()).collect(),
    };
    for part in link.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// `%20` and the like. What is not a whole letter stays as written.
pub fn unescape(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = s
            .get(i + 1..i + 3)
            .filter(|h| b[i] == b'%' && !h.starts_with('+'));
        match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(n) => {
                out.push(n);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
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
pub fn links(id: &str, t: &str) -> Vec<Link> {
    let folder = names::folder(id);
    let f = front(t);
    let mut out = vec![];
    for (at, value) in f.fields.get("near").iter().flat_map(|f| f.values()) {
        let name = unlink(unquote(value).1);
        let from = at + (name.as_ptr() as usize - value.as_ptr() as usize);
        out.push(Link {
            at: from..from + names::id(name).len(),
            to: bare(names::id(name)),
            relative: false,
        });
    }
    out.sort_by_key(|l| l.at.start);
    for l in prose(t, f.body) {
        for k in marked(l.text) {
            let from = l.start + (k.to.as_ptr() as usize - l.text.as_ptr() as usize);
            let (to, end) = match k.wiki {
                true => (Some(names::id(k.to).to_string()), names::id(k.to).len()),
                false => (path_of(k.to, folder), k.to.find('#').unwrap_or(k.to.len())),
            };
            if let Some(to) = to.filter(|to| !to.is_empty()) {
                out.push(Link {
                    at: from..from + end,
                    to: names::id(&to).to_string(),
                    relative: !k.wiki,
                });
            }
        }
    }
    out
}

/// One line without Markdown marks. Only for showing, so the end of a very long one is left out.
pub fn plain(l: &str) -> String {
    let mut s = cut(l.trim(), 2000);
    loop {
        let was = s;
        if let Some((_, text)) = heading(s) {
            s = text;
        }
        s = s.strip_prefix('>').unwrap_or(s).trim_start();
        s = item(s).unwrap_or(s);
        for box_ in ["[ ] ", "[x] ", "[X] "] {
            s = s.strip_prefix(box_).unwrap_or(s);
        }
        let number = s.trim_start_matches(|c: char| c.is_ascii_digit());
        if number.len() < s.len() {
            s = number.strip_prefix(". ").unwrap_or(s);
        }
        if s.len() == was.len() {
            break;
        }
    }
    if s.chars()
        .all(|c| matches!(c, '-' | '*' | '_' | '|' | ':' | '=' | ' '))
    {
        return String::new();
    }
    let row = s.strip_prefix('|').and_then(|s| s.strip_suffix('|'));
    let cells = row.map(|row| {
        let cells = row.split('|').map(str::trim);
        cells
            .filter(|c| !c.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    });
    let s = cells.as_deref().unwrap_or(s);
    let mut text = String::with_capacity(s.len());
    let mut from = 0;
    for k in marked(s) {
        text.push_str(&s[from..k.start]);
        if !(k.wiki && k.image) {
            text.push_str(if k.wiki {
                names::leaf(k.shown)
            } else {
                k.shown
            });
        }
        from = k.end;
    }
    text.push_str(&s[from..]);
    unmark(&text)
}

fn unmark(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut before = ' ';
    let mut rest = s.chars().peekable();
    while let Some(c) = rest.next() {
        if c == '\\' && rest.peek().is_some_and(char::is_ascii_punctuation) {
            before = rest.next().unwrap_or(c);
            out.push(before);
            continue;
        }
        if !matches!(c, '*' | '_' | '`' | '~' | '=') {
            out.push(c);
            before = c;
            continue;
        }
        let mut n = 1;
        while rest.peek() == Some(&c) {
            rest.next();
            n += 1;
        }
        let after = rest.peek().copied().unwrap_or(' ');
        let alone = before.is_whitespace() && after.is_whitespace();
        let mark = match c {
            '`' => true,
            '*' => !alone && n <= 3,
            '_' => !alone && n <= 3 && !(before.is_alphanumeric() && after.is_alphanumeric()),
            _ => !alone && n == 2,
        };
        if !mark {
            out.extend(std::iter::repeat_n(c, n));
            before = c;
        }
    }
    out
}

// ---------------------------------------------------------------- questions

/// Bytes [from, to) of the lines that are questions, beside the questions themselves.
type Places = Vec<(usize, usize)>;

const ABOUT: usize = 50;

fn questions(t: &str, body: usize, title: Option<usize>, folder: &str) -> (Vec<Question>, Places) {
    let mut out: Vec<Question> = vec![];
    let mut places = vec![];
    let mut units = Units::new(t);
    let mut when = String::new();
    // The paragraph being read, and the last whole one.
    let mut para: Vec<&str> = vec![];
    let mut held = String::new();
    // Questions about it so far. Every one has a copy, and one long paragraph must not become gigabytes.
    let mut about = 0;
    let mut asked: Option<(&str, usize)> = None;
    for l in prose(t, body) {
        if let Some((_, text)) = heading(l.text) {
            if title != Some(l.start) {
                when = cut(&plain(text), 200).to_string();
            }
            para.clear();
            held.clear();
            asked = None;
            continue;
        }
        let s = item(l.text).unwrap_or(l.text.trim());
        if let Some(q) = letter(s, 'Q') {
            if !para.is_empty() {
                held = cut(&para.join(" "), 1000).to_string();
                about = 0;
                para.clear();
            }
            asked = Some((q, l.start));
            continue;
        }
        let end = l.start + l.text.len();
        if let Some((q, start)) = asked.take()
            && let Some(a) = letter(s, 'A')
        {
            places.push((start, end));
            about += 1;
            let (back, near) = answer(a, folder);
            out.push(Question {
                kind: Asked::Asked,
                front: q.to_string(),
                back,
                when: when.clone(),
                from: if about < ABOUT {
                    held.clone()
                } else {
                    String::new()
                },
                near,
                at: Some(units.range(start, end)),
                ..Question::default()
            });
            continue;
        }
        if let Some((front, back)) = pair(s) {
            places.push((l.start, end));
            let (back, near) = answer(back, folder);
            out.push(Question {
                kind: Asked::Pair,
                front: front.to_string(),
                back,
                when: when.clone(),
                near,
                at: Some(units.range(l.start, end)),
                ..Question::default()
            });
            para.clear();
            continue;
        }
        if !l.text.trim().is_empty() {
            if para.is_empty() {
                held.clear();
            }
            para.push(l.text.trim());
        } else if !para.is_empty() {
            held = cut(&para.join(" "), 1000).to_string();
            about = 0;
            para.clear();
        }
    }
    (out, places)
}

fn letter(s: &str, mark: char) -> Option<&str> {
    let rest = s.strip_prefix(mark)?.strip_prefix(':')?;
    let text = rest.trim();
    (rest.starts_with([' ', '\t']) && !text.is_empty()).then_some(text)
}

fn pair(s: &str) -> Option<(&str, &str)> {
    let (front, back) = s.split_once(" :: ")?;
    let (front, back) = (front.trim(), back.trim());
    // Inside `code` it is code.
    let code = front.matches('`').count() % 2 == 1;
    (!front.is_empty() && !back.is_empty() && !code).then_some((front, back))
}

/// The answer without its links, unless the link is the answer.
fn answer(s: &str, folder: &str) -> (String, Vec<String>) {
    let found: Vec<Found> = marked(s)
        .into_iter()
        .filter(|l| l.wiki && !l.image)
        .collect();
    let near = found.iter().filter_map(|l| leads_to(l, folder)).collect();
    let mut text = String::new();
    let mut from = 0;
    for l in &found {
        text.push_str(s[from..l.start].trim_end());
        from = l.end;
    }
    text.push_str(&s[from..]);
    let text = text.trim();
    let back = match (text.is_empty(), found.first()) {
        (true, Some(l)) => names::leaf(l.shown),
        _ => text,
    };
    (back.to_string(), near)
}

// ---------------------------------------------------------------- a note

pub struct Parsed {
    /// `id`, `was` and `head` empty. `near` as written (front matter first, then links in the text), but a relative
    /// link is already a path from the top. `meta` holds all front matter, also what has a field of its own.
    pub note: Note,
    /// `id` and `note` empty, `near` as written.
    pub questions: Vec<Question>,
}

/// `id` decides folder, kind, date and the title of an empty note. `born` is the day to use when nothing else says one.
pub fn parse(id: &str, t: &str, born: &str) -> Parsed {
    let f = front(t);
    let (folder, name) = (names::folder(id), names::leaf(id));
    let named = f.one("title");
    let head = prose(t, f.body).find(|l| l.text.starts_with("# ") && heading(l.text).is_some());
    let first = || prose(t, f.body).find(|l| !plain(l.text).is_empty());
    let mut untitled = false;
    // The line that is the title, and where the text after it begins.
    let (title, title_line, after) = match (&head, named.is_empty()) {
        (Some(l), false) if plain(l.text) == named => (named, Some(l.start), l.end),
        (_, false) => (named, None, f.body),
        (Some(l), true) => (plain(l.text), Some(l.start), l.end),
        (None, true) => match first() {
            Some(l) => {
                untitled = true;
                (plain(l.text), None, l.end)
            }
            None => (name.to_string(), None, t.len()),
        },
    };
    let (mut asked, places) = questions(t, f.body, title_line, folder);

    // The title is the first line, but a very long line goes on after it, from the beginning of a word.
    let rest = match untitled {
        true if cut(&title, 200).len() < title.len() => {
            let most = cut(&title, 201);
            title[most
                .rfind(char::is_whitespace)
                .unwrap_or(cut(&title, 200).len())..]
                .trim()
        }
        true => "",
        false => "",
    };
    let start = beginning(rest, t, after, &places);

    let mut near = f.list("near");
    let mut first_picture = None;
    for l in prose(t, f.body) {
        for k in marked(l.text) {
            if first_picture.is_none() {
                first_picture = picture(&k);
            }
            near.extend(leads_to(&k, folder));
        }
    }
    let mut seen = HashSet::new();
    near.retain(|n| seen.insert(n.to_lowercase()));

    let source = f.one("source");
    let inbox = folder
        .split('/')
        .next()
        .unwrap_or("")
        .eq_ignore_ascii_case("inbox");
    let written = f.one("date");
    let (question, gist) = (f.one("question"), f.one("gist"));
    if !question.is_empty() && !gist.is_empty() {
        let own = Question {
            kind: Asked::Note,
            front: question.clone(),
            back: gist.clone(),
            ..Question::default()
        };
        asked.insert(0, own);
    }
    let note = Note {
        id: String::new(),
        was: vec![],
        head: 0,
        title: cut(&title, 200).trim_end().to_string(),
        untitled,
        folder: folder.to_string(),
        date: day(&written).or(day(name)).unwrap_or(born).to_string(),
        kind: match () {
            _ if inbox => Kind::Note,
            _ if !source.is_empty() => Kind::News,
            _ if day(name).is_some() => Kind::Day,
            _ => Kind::Note,
        },
        span: span(&f),
        question,
        gist,
        source,
        because: f.one("because"),
        near,
        meta: f
            .fields
            .iter()
            .take(MOST_FIELDS)
            .map(|(k, v)| (k.clone(), meta(v)))
            .collect(),
        start,
        words: t[f.body..]
            .split_whitespace()
            .filter(|w| w.contains(char::is_alphanumeric))
            .count(),
        picture: first_picture,
        problem: Problem::None,
    };
    Parsed {
        note,
        questions: asked,
    }
}

/// The first 200 letters of `already` and the text from `from`, without marks and questions.
fn beginning(already: &str, t: &str, from: usize, questions: &Places) -> String {
    let mut out = already.to_string();
    let mut letters = out.chars().count();
    let mut questions = questions.iter().peekable();
    for l in prose(t, from) {
        if letters >= 200 {
            break;
        }
        while questions.next_if(|q| q.1 <= l.start).is_some() {}
        if questions.peek().is_some_and(|q| q.0 <= l.start) {
            continue;
        }
        let text = plain(l.text);
        if !text.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(&text);
            letters += text.chars().count() + 1;
        }
    }
    cut(&out, 200).trim_end().to_string()
}

fn span(f: &Front) -> Option<Span> {
    let from = day(&f.one("from"))?.to_string();
    let to = day(&f.one("to")).map(str::to_string);
    (to.as_ref().is_none_or(|to| *to >= from)).then_some(Span { from, to })
}

fn meta(f: &Field) -> Meta {
    match f.line.as_slice() {
        [] if f.items.is_empty() => Meta::One(String::new()),
        [(_, one)] if f.items.is_empty() && (!one.starts_with('[') || one.starts_with("[[")) => {
            // A list of links on one line stays as written.
            Meta::One(if one.starts_with('[') {
                one.to_string()
            } else {
                bare(one)
            })
        }
        _ => Meta::Many(f.all()),
    }
}

// ---------------------------------------------------------------- the index

#[derive(Debug, Default, PartialEq)]
pub struct Word {
    pub term: String,
    pub refs: Vec<Place>,
    pub see: Vec<String>,
}

#[derive(Debug, PartialEq)]
pub struct Place {
    pub to: String,
    pub label: String,
    pub quote: String,
    pub line: usize,
}

/// `- Boiler: error code E4 [[The house/Boiler service]] "The boiler showed E4 again."` and
/// `- Boiler: see Lena`. Also gives the lines that are neither, from 1.
pub fn index(t: &str) -> (Vec<Word>, Vec<usize>) {
    let mut out: Vec<Word> = vec![];
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut bad = vec![];
    for (i, l) in lines(t, 0).enumerate() {
        let Some(s) = item(l.text) else { continue };
        let line = i + 1;
        let parts = s.split_once(": ").map(|(a, b)| (a.trim(), b.trim()));
        let Some((term, rest)) = parts.filter(|(a, b)| !a.is_empty() && !b.is_empty()) else {
            bad.push(line);
            continue;
        };
        let mut see = others(rest);
        let mut refs = if see.is_empty() {
            places(rest, line)
        } else {
            vec![]
        };
        if see.is_empty() && refs.is_empty() {
            bad.push(line);
            continue;
        }
        let n = *at.entry(term.to_lowercase()).or_insert_with(|| {
            out.push(Word {
                term: term.to_string(),
                ..Word::default()
            });
            out.len() - 1
        });
        out[n].refs.append(&mut refs);
        out[n].see.append(&mut see);
    }
    (out, bad)
}

/// `see Lena, [[Boiler]]`, but not `see the valve [[note]]`, which is a place.
fn others(rest: &str) -> Vec<String> {
    let all = match rest.split_once(' ') {
        Some((word, more)) if word.eq_ignore_ascii_case("see") => commas(more),
        _ => return vec![],
    };
    match all.iter().any(|(_, s)| s.find("[[").is_some_and(|i| i > 0)) {
        true => vec![],
        false => all
            .iter()
            .map(|(_, s)| bare(s))
            .filter(|s| !s.is_empty())
            .collect(),
    }
}

fn places(rest: &str, line: usize) -> Vec<Place> {
    let mut out: Vec<Place> = vec![];
    // Every link has a copy, so a long one would fill the memory.
    let label = cut(rest.split("[[").next().unwrap_or("").trim(), 200).trim_end();
    for l in marked(rest).iter().filter(|l| l.wiki) {
        let after = rest[l.end..].trim();
        // Only looked for when it is there: to the end of the line for every link takes seconds.
        let quote = after.strip_prefix(['"', '“', '”', '„']).map(|q| {
            let q = q.trim_start_matches(['"', '“', '”', '„']);
            q.rfind(['"', '“', '”']).map_or("", |i| q[..i].trim())
        });
        out.push(Place {
            to: names::id(l.to).to_string(),
            label: label.to_string(),
            quote: quote.unwrap_or("").to_string(),
            line,
        });
        // The words in a quotation may hold links of their own.
        if quote.is_some() {
            break;
        }
    }
    out
}

/// Finds quoted words in a note, whatever their capital letters and spaces.
pub struct Finder<'a> {
    text: &'a str,
    folded: String,
    /// Where in the text each letter of `folded` came from: (byte in `folded`, byte in the text).
    from: Vec<(usize, usize)>,
}

impl<'a> Finder<'a> {
    pub fn new(text: &'a str) -> Self {
        let mut out = Finder {
            text,
            folded: String::with_capacity(text.len()),
            from: vec![],
        };
        let body = front(text).body;
        let mut space = false;
        for (i, c) in text[body..].char_indices() {
            if c.is_whitespace() {
                space = true;
                continue;
            }
            if std::mem::take(&mut space) && !out.folded.is_empty() {
                out.from.push((out.folded.len(), body + i));
                out.folded.push(' ');
            }
            out.from.push((out.folded.len(), body + i));
            out.folded.extend(c.to_lowercase());
        }
        out
    }
    pub fn find(&self, quote: &str) -> Option<Range> {
        let quote = quote
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if quote.is_empty() {
            return None;
        }
        let at = self.folded.find(&quote)?;
        let from = self.from[self.from.partition_point(|x| x.0 < at)..]
            .first()?
            .1;
        let last = self.from[..self.from.partition_point(|x| x.0 < at + quote.len())]
            .last()?
            .1;
        let last = last + self.text[last..].chars().next().map_or(0, char::len_utf8);
        let start = units(self.text.get(..from)?);
        Some([start, start + units(self.text.get(from..last)?)])
    }
}

// ---------------------------------------------------------------- parts

fn written_parts(t: &str) -> (Vec<Part>, Vec<usize>) {
    let mut out: Vec<(Part, Front)> = vec![];
    let mut bad = vec![];
    let mut name = String::new();
    for (i, l) in lines(t, 0).enumerate() {
        if let Some((level, title)) = heading(l.text) {
            if level == 2 {
                let part = Part {
                    title: title.to_string(),
                    ..Part::default()
                };
                out.push((part, Front::default()));
                name.clear();
            }
            continue;
        }
        let Some((_, f)) = out.last_mut() else {
            continue;
        };
        if !f.take(&l, &mut name) {
            bad.push(i + 1);
        }
    }
    let mut ids = HashMap::new();
    let list = out.into_iter().map(|(mut p, f)| {
        let id = f.one("id");
        let id = if id.is_empty() {
            p.title.to_lowercase()
        } else {
            id
        };
        p.id = free(&id, &mut ids);
        p.folders = f.list("folders");
        for folder in &mut p.folders {
            *folder = folder.trim_matches('/').to_string();
        }
        p.about = f.one("about");
        p.form = f.one("form");
        p.why = f.one("why");
        p.lang = f.one("lang");
        p
    });
    (list.collect(), bad)
}

/// `taken`: the ids so far, each with the number to try next. From 2 every time, thousands of the same take minutes.
fn free(id: &str, taken: &mut HashMap<String, usize>) -> String {
    let mut out = id.to_string();
    let mut n = taken.get(id).copied().unwrap_or(2);
    while taken.contains_key(&out) {
        out = format!("{id}-{n}");
        n += 1;
    }
    taken.insert(out.clone(), 2);
    taken.insert(id.to_string(), n);
    out
}

/// `.minna/parts.md`. None: no such file, one part per folder at the top. Every folder must belong somewhere,
/// also the inbox, so what no part names is "Everything else". `top` are the folders that hold notes, in order; "" is the top itself.
pub fn parts(text: Option<&str>, top: &[String]) -> Parts {
    let (mut list, bad) = written_parts(text.unwrap_or(""));
    let part = |id: String, title: &str, folder: &str| Part {
        id,
        title: title.to_string(),
        folders: vec![folder.to_string()],
        ..Part::default()
    };
    if list.is_empty() {
        let named = top
            .iter()
            .filter(|f| !matches!(&*f.to_lowercase(), "" | "inbox"));
        list = named.map(|f| part(f.to_lowercase(), f, f)).collect();
    }
    let folders = list.iter().flat_map(|p| &p.folders);
    let named: HashSet<String> = folders.map(|f| f.to_lowercase()).collect();
    let left = top.iter().any(|f| !named.contains(&f.to_lowercase()));
    if !named.contains("*") && (left || list.is_empty()) {
        let mut ids = list.iter().map(|p| (p.id.clone(), 2)).collect();
        list.push(part(free("rest", &mut ids), "Everything else", "*"));
    }
    Parts { head: 0, list, bad }
}

/// `parts.md` with these parts. The lines we know are replaced; the beginning, and other lines in a part
/// that stays, are kept.
pub fn write_parts(t: &str, list: &[Part]) -> String {
    let eol = if t.contains("\r\n") { "\r\n" } else { "\n" };
    let (old, _) = written_parts(t);
    let mut top = String::new();
    let mut own: Vec<Vec<&str>> = vec![];
    for l in lines(t, 0) {
        if heading(l.text).is_some_and(|(level, _)| level == 2) {
            own.push(vec![]);
        } else if let Some(part) = own.last_mut() {
            part.push(l.text);
        } else {
            top.push_str(l.text);
            top.push_str(eol);
        }
    }
    if t.is_empty() {
        top = format!("# Parts{eol}{eol}");
    }
    let known = ["id", "folders", "about", "form", "why", "lang"];
    let mut out = top;
    for (n, p) in list.iter().enumerate() {
        let folders: Vec<String> = p.folders.iter().map(|f| quoted(f)).collect();
        let folders = folders.join(", ");
        let values = [&p.id, &folders, &p.about, &p.form, &p.why, &p.lang];
        out.push_str(&format!("## {}{eol}", one_line(&p.title)));
        for (key, value) in known.iter().zip(values) {
            let value = one_line(value);
            if !value.is_empty() {
                out.push_str(&format!("{key}: {value}{eol}"));
            }
        }
        let mut rest: Vec<&str> = vec![];
        let mut ours = false;
        let before = old.iter().position(|o| o.id == p.id);
        for l in before.map_or(&[][..], |i| &own[i]) {
            match field(l) {
                Some((key, _)) => ours = known.contains(&key.as_str()),
                None => ours &= item(l).is_some(),
            }
            if !ours {
                rest.push(l);
            }
        }
        while rest.last().is_some_and(|l| l.trim().is_empty()) {
            rest.pop();
        }
        for l in rest.iter().skip_while(|l| l.trim().is_empty()) {
            out.push_str(l);
            out.push_str(eol);
        }
        if n + 1 < list.len() {
            out.push_str(eol);
        }
    }
    out
}

fn one_line(s: &str) -> String {
    s.split(['\r', '\n'])
        .map(str::trim)
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

fn quoted(s: &str) -> String {
    match s.contains(',') || s.starts_with(['[', '\'']) {
        true => format!("\"{s}\""),
        false => s.to_string(),
    }
}

// ---------------------------------------------------------------- for search

/// What a note can be found by, beside its title: its question and gist, and everything else in it.
/// Names of front matter are left out, or every note would have the word "date", and so is `near`.
pub fn searchable(t: &str) -> (String, String) {
    let f = front(t);
    let (mut first, mut rest) = (vec![], vec![]);
    for (name, field) in &f.fields {
        match name.as_str() {
            "near" | "date" | "from" | "to" | "title" => {}
            "question" | "gist" => first.extend(field.all()),
            _ => rest.extend(field.all()),
        }
    }
    rest.push(t[f.body..].to_string());
    (first.join("\n"), rest.join("\n"))
}

/// The sentences of a note without its first heading, as they stand in the text and where that is.
pub fn sentences(t: &str) -> Vec<(&str, Range)> {
    let mut units = Units::new(t);
    let mut out = vec![];
    let mut title = true;
    for l in lines(t, front(t).body) {
        if std::mem::take(&mut title) {
            title = l.text.trim().is_empty();
            if l.text.starts_with("# ") {
                continue;
            }
        }
        let mut from = 0;
        let mut links = marked(l.text).into_iter().peekable();
        let ends = l.text.match_indices(['.', '?', '!']).map(|(i, _)| i + 1);
        for to in ends.chain([l.text.len()]) {
            while links.next_if(|k| k.end <= to).is_some() {}
            let inside = links.peek().is_some_and(|k| k.start < to);
            let whole = to == l.text.len() || l.text[to..].starts_with(' ') && !inside;
            if whole && !l.text[from..to].trim().is_empty() {
                let at = units.range(l.start + from, l.start + to);
                out.push((&l.text[from..to], at));
            }
            if whole {
                from = to;
            }
        }
    }
    out
}

// ---------------------------------------------------------------- why, and what changed

/// `- [[note]]: reason`
pub fn reasons(t: &str) -> Vec<(String, String)> {
    let one = |l: Line| {
        let s = item(l.text).filter(|s| s.starts_with("[["))?;
        let link = marked(s).into_iter().next().filter(|k| k.wiki)?;
        let why = s[link.end..]
            .trim_start()
            .trim_start_matches([':', '-', '–', '—'])
            .trim();
        (!why.is_empty()).then(|| (names::id(link.to).to_string(), why.to_string()))
    };
    lines(t, 0).filter_map(one).collect()
}

/// Whole paragraphs of the text, with where they begin.
pub fn paragraphs(t: &str) -> Vec<(usize, &str)> {
    let mut out = vec![];
    let mut open: Option<(usize, usize)> = None;
    for l in lines(t, front(t).body) {
        let end = l.start + l.text.len();
        if !l.text.trim().is_empty() {
            open = Some((open.map_or(l.start, |o| o.0), end));
        } else if let Some((a, b)) = open.take() {
            out.push((a, b));
        }
    }
    out.extend(open);
    let trim = |(a, b): (usize, usize)| {
        let s = t[a..b].trim_start();
        (b - s.len(), s.trim_end())
    };
    out.into_iter().map(trim).collect()
}

/// A paragraph before and after. None: it was not there.
pub type Changed = (Option<String>, Option<String>);

/// Paragraphs that differ, as before and after. `moved` came from other notes: they stand by themselves
/// instead of looking like a new wording of what was there. When only front matter differs, its lines are given.
pub fn pieces(a: &str, b: &str, moved: &HashSet<&str>) -> Vec<Changed> {
    let texts = |t| paragraphs(t).into_iter().map(|p| p.1).collect::<Vec<_>>();
    let out = differ(&texts(a), &texts(b), moved);
    match out.is_empty() {
        true => front_pieces(a, b),
        false => out,
    }
}

/// The lines of front matter that differ.
pub fn front_pieces(a: &str, b: &str) -> Vec<Changed> {
    differ(&fields(a), &fields(b), &HashSet::new())
}

pub fn same_front(a: &str, b: &str) -> bool {
    a[..front(a).body] == b[..front(b).body]
}

/// Whether one of the `pieces`, by its place among them, can be undone now, or done again if it is one of `undone`. That is
/// a promise: no words that are in the note both before and after would be gone or there more often than in either, so the
/// phrases of the note as it would be are counted. Not lines of front matter, nor what came from another note, nor a part
/// of a ``` block with empty lines in it, nor what would come into one.
pub fn alone<'a>(
    before: &'a str,
    after: &'a str,
    moved: &'a HashSet<&str>,
    pieces: &'a [Changed],
    undone: &'a [bool],
) -> impl Fn(usize) -> bool + 'a {
    let both = [before, after].map(parted);
    let texts = |p: &Parted<'a>| -> Vec<&'a str> { p.all.iter().map(|p| p.text.trim()).collect() };
    let front = texts(&both[0]) == texts(&both[1]);
    let split: HashSet<&str> = both
        .iter()
        .flat_map(|p| &p.all)
        .filter(|p| p.split)
        .map(|p| p.text.trim_start())
        .collect();
    let code = both.iter().flat_map(|p| &p.all).any(|p| p.code || p.split);
    let (each, all) = counted(before, after, pieces, undone);
    let few: Vec<[Vec<Vec<u64>>; 2]> = pieces
        .iter()
        .map(|(old, new)| [old, new].map(|side| few_words(side.as_deref().unwrap_or(""))))
        .collect();
    // A short line has no three words in a row left when one of them is changed. So it may not go when what was nearly the
    // same on the other side would not be there either.
    let nowhere = move |i: usize| {
        let there = |line: &Vec<u64>| {
            let mut sides = few.iter().zip(undone).enumerate();
            sides.any(|(j, (f, undone))| f[usize::from(*undone == (i == j))].contains(line))
        };
        let goes = usize::from(!undone[i]);
        few[i][goes].iter().filter(|line| !there(line)).any(|line| {
            let others = few.iter().flat_map(|f| &f[1 - goes]);
            let mut like = others.filter(|other| alike(line, other)).peekable();
            like.peek().is_some() && !like.any(there)
        })
    };
    move |i| {
        let (old, new) = &pieces[i];
        let [was, is] = &each[i];
        let kept = |phrase: &u64| {
            let [a, b, now] = all[phrase];
            let [was, is] = [was, is].map(|c| c.get(phrase).copied().unwrap_or(0));
            within(&[a, b, now + if undone[i] { is - was } else { was - is }])
        };
        let which = || -> Vec<usize> {
            (0..pieces.len())
                .filter(|j| undone[*j] != (*j == i))
                .collect()
        };
        !front
            && !new.as_ref().is_some_and(|p| moved.contains(&**p))
            && !old.iter().chain(new).any(|p| split.contains(&**p))
            && was.keys().chain(is.keys()).all(kept)
            && !nowhere(i)
            // What is there now and is no part of a block does not stand in one.
            && (!code || new.is_some() || without(before, after, moved, &which()).is_some())
    }
}

/// Whether that promise holds for the note as it is with these undone.
pub fn keeps(before: &str, after: &str, pieces: &[Changed], undone: &[bool]) -> bool {
    counted(before, after, pieces, undone)
        .1
        .values()
        .all(within)
}

fn within([was, is, now]: &[i32; 3]) -> bool {
    (was.min(is)..=was.max(is)).contains(&now)
}

/// The phrases on both sides of each piece, and how often each is there in all: before, after, and with these undone.
fn counted(
    before: &str,
    after: &str,
    pieces: &[Changed],
    undone: &[bool],
) -> (Vec<[Phrases; 2]>, HashMap<u64, [i32; 3]>) {
    // Every other paragraph is in all of them, so it makes no difference.
    let lines = front_pieces(before, after);
    let mut short = HashSet::new();
    for text in pieces
        .iter()
        .chain(&lines)
        .flat_map(|p| [&p.0, &p.1])
        .flatten()
    {
        let all = text.lines().map(words).filter(|w| matches!(w.len(), 1 | 2));
        short.extend(all.map(|w| phrase(SOME, &w)));
    }
    let count = |side: &Option<String>| phrases(side.as_deref().unwrap_or(""), &short);
    let counts = |all: &[Changed]| -> Vec<[Phrases; 2]> {
        all.iter()
            .map(|(old, new)| [count(old), count(new)])
            .collect()
    };
    let [each, lines] = [pieces, &lines].map(counts);
    let mut all: HashMap<u64, [i32; 3]> = HashMap::new();
    let still = lines.iter().map(|l| (l, false));
    for (sides, undone) in each.iter().zip(undone.iter().copied()).chain(still) {
        for (side, phrases) in sides.iter().enumerate() {
            for (phrase, n) in phrases {
                let [was, is, now] = all.entry(*phrase).or_default();
                *(if side == 0 { was } else { is }) += n;
                *now += if (side == 0) == undone { *n } else { 0 };
            }
        }
    }
    (each, all)
}

pub type Phrases = HashMap<u64, i32>;

/// The lines of a few words, in which one may have been changed.
fn few_words(t: &str) -> Vec<Vec<u64>> {
    let all = t.lines().map(words);
    all.filter(|w| (2..=6).contains(&w.len())).collect()
}

/// Is one word more, less or another all that differs, and two or more the same?
fn alike(a: &[u64], b: &[u64]) -> bool {
    let (short, long) = (a.len().min(b.len()), a.len().max(b.len()));
    let first = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    let ends = a.iter().rev().zip(b.iter().rev());
    let last = ends.take(short - first).take_while(|(a, b)| a == b);
    let same = first + last.count();
    same >= 2 && same + 1 == long
}

/// Kinds of phrases, which are counted each for itself.
const RUN: u64 = 1;
const ACROSS: u64 = 2;
const WHOLE: u64 = 3;
const SOME: u64 = 4;

fn phrase(kind: u64, words: &[u64]) -> u64 {
    let one =
        |hash: u64, word: &u64| (hash.rotate_left(5) ^ word).wrapping_mul(0x517c_c1b7_2722_0a95);
    words.iter().fold(kind, one)
}

/// How often each run of three words is in a paragraph, line by line and across them. A shorter line counts as a whole, and
/// wherever it is a part of another line, if it is one of the `short`.
fn phrases(t: &str, short: &HashSet<u64>) -> Phrases {
    let mut out = Phrases::new();
    let mut add = |phrase| *out.entry(phrase).or_default() += 1;
    let mut all = vec![];
    for line in t.lines() {
        let words = words(line);
        // Such as ```js, which many blocks begin with.
        if words.len() < 2 && line.trim_start().starts_with(['`', '~']) {
            continue;
        }
        words.windows(3).for_each(|w| add(phrase(RUN, w)));
        if matches!(words.len(), 1 | 2) {
            add(phrase(WHOLE, &words));
        }
        let some = [1, 2].into_iter().flat_map(|n| words.windows(n));
        some.map(|w| phrase(SOME, w))
            .filter(|w| short.contains(w))
            .for_each(&mut add);
        all.extend(words);
    }
    all.windows(3).for_each(|w| add(phrase(ACROSS, w)));
    out
}

/// What words are known by in another note, and how often: four in a row, since three are often there by chance in a long
/// run, a line of one, and wherever they are the lines of two or three that are among the `short`.
pub fn known(t: &str, short: &HashSet<u64>) -> Phrases {
    let mut out = Phrases::new();
    let mut add = |phrase| *out.entry(phrase).or_default() += 1;
    for words in t.lines().map(words) {
        words.windows(4).for_each(|w| add(phrase(RUN, w)));
        if words.len() == 1 {
            add(phrase(WHOLE, &words));
        }
        let some = [2, 3].into_iter().flat_map(|n| words.windows(n));
        some.map(|w| phrase(SOME, w))
            .filter(|w| short.contains(w))
            .for_each(&mut add);
    }
    out
}

/// The lines of two or three words, for `known`.
pub fn short_lines(t: &str) -> impl Iterator<Item = u64> {
    let all = t.lines().map(words).filter(|w| matches!(w.len(), 2 | 3));
    all.map(|w| phrase(SOME, &w))
}

/// The words of a line, small or capital, as numbers. Without what makes it a list, a task, a quote or a heading. Signs that
/// stand for themselves, and letters of languages without spaces, are a word each.
fn words(line: &str) -> Vec<u64> {
    let s = line.trim_start_matches([' ', '\t', '-', '*', '+', '>', '#']);
    let rest = s.trim_start_matches(|c: char| c.is_ascii_digit());
    let numbered = rest.len() < s.len() && (rest.starts_with(". ") || rest.starts_with(") "));
    let s = if numbered { rest[1..].trim_start() } else { s };
    let s = ["[x] ", "[X] "]
        .iter()
        .find_map(|x| s.strip_prefix(x))
        .unwrap_or(s);
    let alone = |c: char| matches!(c as u32, 0xe00..0x1100 | 0x1780..0x1800 | 0x2190..);
    let mut out = vec![];
    let mut word = 0;
    for c in s.chars().flat_map(char::to_lowercase) {
        if (alone(c) || !c.is_alphanumeric()) && word != 0 {
            out.push(std::mem::take(&mut word));
        }
        if alone(c) {
            out.push(phrase(0, &[c as u64]));
        } else if c.is_alphanumeric() {
            word = phrase(word + 1, &[c as u64]);
        }
    }
    out.extend(Some(word).filter(|w| *w != 0));
    out
}

fn fields(t: &str) -> Vec<&str> {
    let own = lines(&t[..front(t).body], 0).map(|l| l.text.trim_end());
    own.filter(|l| *l != "---" && !l.is_empty()).collect()
}

fn differ(a: &[&str], b: &[&str], moved: &HashSet<&str>) -> Vec<Changed> {
    let mut out = vec![];
    for Gap { was, now } in gaps(a, b) {
        let mut old = a[was].iter();
        for new in &b[now] {
            let before = if moved.contains(new) {
                None
            } else {
                old.next()
            };
            out.push((before.map(|s| s.to_string()), Some(new.to_string())));
        }
        out.extend(old.map(|s| (Some(s.to_string()), None)));
    }
    out
}

/// Where two lists differ: `now` stands in the second where `was` stood in the first.
struct Gap {
    was: std::ops::Range<usize>,
    now: std::ops::Range<usize>,
}

fn gaps(a: &[&str], b: &[&str]) -> Vec<Gap> {
    let pre = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[pre..], &b[pre..]);
    let suf = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (a, b) = (&a[..a.len() - suf], &b[..b.len() - suf]);
    let same = if a.len() * b.len() <= 1_000_000 {
        in_order(a, b)
    } else {
        by_name(a, b)
    };
    let mut out = vec![];
    let (mut i, mut j) = (0, 0);
    for (x, y) in same.into_iter().chain([(a.len(), b.len())]) {
        if i < x || j < y {
            out.push(Gap {
                was: pre + i..pre + x,
                now: pre + j..pre + y,
            });
        }
        (i, j) = (x + 1, y + 1);
    }
    out
}

#[derive(Clone, Copy)]
struct Paragraph<'a> {
    text: &'a str,
    /// What stands between it and the next: None after the last.
    gap: Option<&'a str>,
    /// It begins in a ``` block, or with one.
    code: bool,
    /// It is a part of such a block, which goes on before it or after it.
    split: bool,
}

/// A text in paragraphs, so that some can be exchanged and every other byte stays.
struct Parted<'a> {
    front: &'a str,
    /// What stands before the first paragraph.
    head: &'a str,
    all: Vec<Paragraph<'a>>,
    tail: &'a str,
}

fn parted(t: &str) -> Parted<'_> {
    let body = front(t).body;
    // From the beginning of its line, with the spaces there.
    let line = |at: usize| t[body..at].rfind('\n').map_or(body, |i| body + i + 1);
    let at = paragraphs(t);
    let at: Vec<_> = at.iter().map(|(a, s)| (line(*a), a + s.len())).collect();
    let fenced: HashMap<usize, [bool; 2]> = fenced(t, body).map(|l| (l.0.start, l.1)).collect();
    let fenced = |at: usize| fenced.get(&at).copied().unwrap_or_default();
    let next = at.iter().skip(1).map(|n| Some(n.0)).chain([None]);
    Parted {
        front: &t[..body],
        head: &t[body..at.first().map_or(t.len(), |p| p.0)],
        all: at
            .iter()
            .zip(next)
            .map(|(p, next)| Paragraph {
                text: &t[p.0..p.1],
                gap: next.map(|n| &t[p.1..n]),
                code: fenced(p.0) != [false, false],
                split: fenced(p.0)[0] || fenced(line(p.1))[1],
            })
            .collect(),
        tail: at.last().map_or("", |p| &t[p.1..]),
    }
}

/// `after` with some of its `pieces` as they were before, by their places among them.
/// None: there are no such pieces, or it cannot be done, see `take_back`.
pub fn without(
    before: &str,
    after: &str,
    moved: &HashSet<&str>,
    which: &[usize],
) -> Option<String> {
    let [b, a] = [before, after].map(parted);
    // The same paragraphs as `pieces` compares.
    let [old, new] = [&b, &a].map(|p| {
        p.all
            .iter()
            .map(|p| p.text.trim_start())
            .collect::<Vec<_>>()
    });
    let mut all = vec![];
    let mut at = 0;
    let mut count = 0;
    let mut wanted = || {
        count += 1;
        which.contains(&(count - 1))
    };
    for Gap { was, now } in gaps(&old, &new) {
        all.extend_from_slice(&a.all[at..now.start]);
        at = now.end;
        let mut was = b.all[was].iter();
        for (p, text) in a.all[now.clone()].iter().zip(&new[now]) {
            let old = if moved.contains(text) {
                None
            } else {
                was.next()
            };
            match wanted() {
                true => all.extend(old),
                false => all.push(*p),
            }
        }
        all.extend(was.filter(|_| wanted()));
    }
    all.extend_from_slice(&a.all[at..]);
    if which.iter().any(|i| *i >= count) {
        return None;
    }
    let tail = if a.all.is_empty() { b.tail } else { a.tail };
    joined([a.front, a.head].concat(), &all, tail, between(after))
}

fn between(text: &str) -> &'static str {
    match text.contains("\r\n") {
        true => "\r\n\r\n",
        false => "\n\n",
    }
}

/// `now` without what was done between `before` and `after`, and with all that was done since. None: both are in the same
/// paragraph, or in the same place between two, or a paragraph would come into a ``` block or out of one.
pub fn take_back(before: &str, after: &str, now: &str) -> Option<String> {
    let [b, a, n] = [before, after, now].map(parted);
    let front = match () {
        _ if a.front == n.front => b.front,
        _ if a.front == b.front => n.front,
        _ => return None,
    };
    let [old, base, new] = [&b, &a, &n].map(|p| p.all.iter().map(|p| p.text).collect::<Vec<_>>());
    let (back, since) = (gaps(&base, &old), gaps(&base, &new));
    let mut all = n.all;
    // Last first, so that earlier places hold.
    for Gap { was, now } in back.iter().rev() {
        let touches = |s: &&Gap| {
            let (more, s) = (s.now.len() != s.was.len(), &s.was);
            // What comes back beside something new could belong before or after it.
            let beside = was.is_empty() && more && (s.start..=s.end).contains(&was.start);
            beside || s.start < was.end && was.start < s.end
        };
        if since.iter().any(|s| touches(&s)) {
            return None;
        }
        let earlier = since.iter().filter(|s| s.was.end <= was.start);
        let (more, less) = earlier.fold((0, 0), |n, s| (n.0 + s.now.len(), n.1 + s.was.len()));
        let from = was.start + more - less;
        let same = |i: usize| all[from + i].code == a.all[was.start + i].code;
        if !(0..was.len()).all(same) {
            return None;
        }
        all.splice(from..from + was.len(), b.all[now.clone()].iter().copied());
    }
    let between = between(now);
    joined([front, n.head].concat(), &all, n.tail, between)
}

/// None: a paragraph would come into a ``` block or out of one.
fn joined(mut out: String, all: &[Paragraph], tail: &str, between: &str) -> Option<String> {
    let last = all.len().saturating_sub(1);
    for (i, p) in all.iter().enumerate() {
        out += p.text;
        out += if i < last {
            p.gap.unwrap_or(between)
        } else {
            tail
        };
    }
    let same = parted(&out)
        .all
        .iter()
        .map(|p| p.code)
        .eq(all.iter().map(|p| p.code));
    same.then_some(out)
}

/// The longest run of paragraphs both have, in order.
fn in_order(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let w = b.len() + 1;
    let mut most = vec![0u32; (a.len() + 1) * w];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            most[i * w + j] = match a[i] == b[j] {
                true => most[(i + 1) * w + j + 1] + 1,
                false => most[(i + 1) * w + j].max(most[i * w + j + 1]),
            };
        }
    }
    let (mut i, mut j, mut out) = (0, 0, vec![]);
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            out.push((i, j));
            (i, j) = (i + 1, j + 1);
        } else if most[i * w + j + 1] >= most[(i + 1) * w + j] {
            j += 1;
        } else {
            i += 1;
        }
    }
    out
}

/// The same for thousands of paragraphs, where the table would be too large: each is looked for ahead only.
fn by_name(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let mut at: HashMap<&str, VecDeque<usize>> = HashMap::new();
    for (i, s) in a.iter().enumerate() {
        at.entry(s).or_default().push_back(i);
    }
    let mut from = 0;
    let mut out = vec![];
    for (j, s) in b.iter().enumerate() {
        let Some(places) = at.get_mut(s) else {
            continue;
        };
        while places.front().is_some_and(|i| *i < from) {
            places.pop_front();
        }
        if let Some(i) = places.pop_front() {
            out.push((i, j));
            from = i + 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(t: &str) -> Note {
        parse("Folder/file", t, "2026-01-01").note
    }
    fn asked(t: &str) -> Vec<Question> {
        parse("Folder/file", t, "2026-01-01").questions
    }
    fn js(t: &str, r: Range) -> String {
        String::from_utf16(&t.encode_utf16().collect::<Vec<_>>()[r[0]..r[1]]).unwrap()
    }

    #[test]
    fn one_part_is_taken_back_and_the_rest_stays() {
        let before = "---\ngist: old\n---\n# Tea\n\nGreen.\n\n  Two\tcups. \n\nLast.\n";
        let after = "---\ngist: new\n---\n# Tea\n\nGreen or black.\n\n  Two\tcups. \n\nLast.\n";
        let back = |now: &str| take_back(before, after, now);
        let mine = after.replace("Last.", "Last, says Lena.\n\n   Mine.  ");
        let want = before.replace("Last.", "Last, says Lena.\n\n   Mine.  ");
        assert_eq!(back(&mine), Some(want));
        assert_eq!(back(after).as_deref(), Some(before));
        assert_eq!(back(&after.replace("black", "white")), None);
        // Only further in: that is a change too.
        let left = take_back("- a\n\nb\n", "  - a\n\nb\n", "  - a\n\nb\n\nMine.\n");
        assert_eq!(left.as_deref(), Some("- a\n\nb\n\nMine.\n"));
        assert_eq!(back(&after.replace("gist: new", "gist: mine")), None);
        // Added last, and the person went on after it, or in it.
        let (one, two) = ("One.", "One.\r\n\r\nAgent.\r\n");
        let mine = "One.\r\n\r\nAgent.\r\n\r\nMine.\r\n";
        let left = take_back(one, two, mine);
        assert_eq!(left.as_deref(), Some("One.\r\n\r\nMine.\r\n"));
        assert_eq!(take_back(one, two, "One.\r\n\r\nAgent. Mine.\r\n"), None);
        // Taken away from the end, where the person wrote on: nobody knows which was to be first.
        assert_eq!(take_back("One.\n\nTwo.", "One.", "One.\n\nMine."), None);
        let first = take_back("One.\n\nTwo.", "One.", "Mine.\n\nOne.\n");
        assert_eq!(first.as_deref(), Some("Mine.\n\nOne.\n\nTwo.\n"));
    }

    /// The person has put a code block round what was there: nothing comes into it, and nothing leaves it.
    #[test]
    fn nothing_is_taken_back_into_a_code_block_or_out_of_one() {
        let five = "One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.\n";
        let four = five.replace("Three.\n\n", "");
        let fenced = format!("```\n{four}```\n");
        assert_eq!(take_back(five, &four, &fenced), None);
        // Moved by the agent, and fenced where it is now.
        let moved = format!("{four}\nThree.\n");
        let fenced = format!("{four}\n```\n\nThree.\n\n```\n");
        assert_eq!(take_back(five, &moved, &fenced), None);
        // A block somewhere else is in nobody's way.
        let beside = format!("{four}\n```\n\nMine.\n\n```\n");
        let want = format!("{five}\n```\n\nMine.\n\n```\n");
        assert_eq!(take_back(five, &four, &beside), Some(want));

        let mut x = 88172645463325252u64;
        let mut below = |n: usize| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 9) as usize % n
        };
        let code = |all: &[String]| -> BTreeMap<String, bool> {
            let mut inside = false;
            let mut out = BTreeMap::new();
            for p in all {
                match p == "```" {
                    true => inside = !inside,
                    false => _ = out.insert(p.clone(), inside),
                }
            }
            out
        };
        let mut done = 0;
        for _ in 0..20_000 {
            let before: Vec<String> = (0..6).map(|i| format!("Paragraph {i}.")).collect();
            let mut after = before.clone();
            let one = after.remove(below(6));
            if below(2) == 0 {
                after.insert(below(6), one);
            }
            let mut now = after.clone();
            let from = below(now.len());
            now.insert(from, "```".into());
            now.insert(from + 2 + below(now.len() - from - 1), "```".into());
            let [b, a, n] = [&before, &after, &now].map(|p| p.join("\n\n"));
            if let Some(got) = take_back(&b, &a, &n) {
                let got: Vec<String> = got.split("\n\n").map(String::from).collect();
                let (was, is) = (code(&now), code(&got));
                for (p, inside) in is {
                    let old = was.get(&p).unwrap_or(&false);
                    assert_eq!(inside, *old, "{p}\n{b:?}\n{a:?}\n{n:?}\n{got:?}");
                }
                done += 1;
            }
        }
        assert!(done > 4_000, "{done}");
    }

    /// Two write in one text, each in paragraphs of their own.
    #[test]
    fn whatever_two_have_written_only_one_is_taken_back() {
        let mut x = 88172645463325252u64;
        let mut below = |n: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 9) % n
        };
        let mut done = 0;
        for _ in 0..20_000 {
            let [mut before, mut after, mut now, mut want] = [const { vec![] }; 4];
            for i in 0..1 + below(8) {
                let p = format!("Paragraph {i}.");
                let new = match below(3) {
                    0 => vec![],
                    1 => vec![format!("Other {i}.")],
                    _ => vec![p.clone(), format!("More {i}.")],
                };
                let old = vec![p];
                let (agent, me) = [(false, false), (true, false), (false, true)][below(3) as usize];
                before.extend(old.clone());
                after.extend(if agent { new.clone() } else { old.clone() });
                now.extend(if agent || me {
                    new.clone()
                } else {
                    old.clone()
                });
                want.extend(if me { new } else { old });
            }
            let [before, after, now, want] = [before, after, now, want].map(|p| p.join("\n\n"));
            if let Some(got) = take_back(&before, &after, &now) {
                // What comes back may stand on either side of a paragraph that the person put in place of another.
                let sorted = |t: &str| {
                    let mut all: Vec<_> = t.split("\n\n").map(String::from).collect();
                    all.sort();
                    all
                };
                let known = |t: &str| {
                    let all = t
                        .split("\n\n")
                        .filter(|p| after.contains(p) || now.contains(p));
                    all.map(String::from).collect::<Vec<_>>()
                };
                let told = format!("{before:?}\n{after:?}\n{now:?}\n{got:?}");
                assert_eq!(sorted(&got), sorted(&want), "{told}");
                assert_eq!(known(&got), known(&want), "{told}");
                done += 1;
            }
        }
        assert!(done > 15_000, "{done}");
    }

    #[test]
    fn a_link_with_a_backslash_is_none() {
        let near = |text: &str| parse("a", text, "").note.near;
        assert_eq!(
            near(r"\[a\](Diary/x.md) \[a](Diary/x.md) [a\](Diary/x.md) \[\[y\]\] \[[z]\]").len(),
            0
        );
        assert_eq!(near(r"\\[a](Diary/x.md)"), ["Diary/x"]);
        assert_eq!(
            near(r"[a \[b\] c](Diary/x.md) and \![d](Diary/y.md)"),
            ["Diary/x", "Diary/y"]
        );
        assert!(parse("a", r"\![d](y.png)", "").note.picture.is_none());
        // Many of them take no time.
        parse("a", &r"\[".repeat(100_000), "");
        parse("a", &"\\".repeat(200_000), "");
    }

    /// As the browser writes what a stranger's page says, with all that it would like to be.
    #[test]
    fn words_from_the_web_are_only_words() {
        let text = "# Tram \\<28\\> a \\:: b\n\n![Picture of the page](../pictures/a.jpg)\n\nQ\\: Who?\nA\\: You.\n\none \\:: two\n\n- Q\\: again\n- A\\: no\n\n\\[\\[Diary/x\\]\\] and \\<b>\n\n```\na :: b\n```\n";
        let read = parse("inbox/Tram", text, "2026-12-30");
        assert_eq!(read.note.title, "Tram <28> a :: b");
        assert_eq!((read.questions.len(), read.note.near.len()), (0, 0));
        assert_eq!(read.note.picture.unwrap().link, "../pictures/a.jpg");
    }

    #[test]
    fn titles_and_beginnings() {
        for (text, title, untitled, start) in [
            ("---\nnever closed\n# T", "T", false, ""),
            ("", "file", false, ""),
            ("---\n---\n", "file", false, ""),
            ("\u{feff}---\ngist: x\n---\r\n# A\r\nb\r\n", "A", false, "b"),
            (
                "Just a line.\n\nMore **of** it.",
                "Just a line.",
                true,
                "More of it.",
            ),
            ("```\n# not a title\n```\ntext", "text", true, ""),
            (
                "- [ ] Buy *milk*\n- [x] and [[Food/Eggs|eggs]], [bread](b.md)",
                "Buy milk",
                true,
                "and eggs, bread",
            ),
            (
                "# snake_case and 2 * 3 is **so** `x`",
                "snake_case and 2 * 3 is so x",
                false,
                "",
            ),
            (
                "---\ntitle: \"One: \\\"two\\\"\"\n---\n# Other\ntext",
                "One: \"two\"",
                false,
                "Other text",
            ),
            ("# T\n\nQ: a?\nA: b\n\n- x :: y\n\ntext", "T", false, "text"),
            ("#tag and text", "#tag and text", true, ""),
            (
                "***\n\n![A cat](cat.png)\n![](b.png)\nend",
                "A cat",
                true,
                "end",
            ),
        ] {
            let n = note(text);
            assert_eq!(
                (n.title.as_str(), n.untitled, n.start.as_str()),
                (title, untitled, start),
                "{text:?}"
            );
        }
        let long = "å".repeat(150) + " " + &"ö".repeat(150);
        let n = note(&long);
        assert_eq!(
            (n.title.chars().count(), n.start.chars().count()),
            (200, 150)
        );
        assert!(note(&"word ".repeat(80)).start.starts_with("word "));
        assert_eq!(note(&format!("# x\n{long}")).start.chars().count(), 200);
        assert_eq!(note("One two, 3 -- four\n---").words, 4);
    }

    /// The page writes them, see `front.ts`. Its own test has the same list.
    #[test]
    fn what_the_page_writes_in_front_matter_is_read_as_it_was() {
        let all: Vec<(serde_json::Value, String)> =
            serde_json::from_str(include_str!("../../tests/front.json")).unwrap();
        assert!(all.len() > 20);
        for (value, line) in all {
            let text = format!("---\n{line}\n---\nA");
            let read = meta(&front(&text).fields["x"]);
            match value {
                serde_json::Value::Array(some) => {
                    let some = some.iter().map(|v| v.as_str().unwrap().to_string());
                    assert_eq!(read, Meta::Many(some.collect()), "{line}");
                }
                serde_json::Value::String(one) => assert_eq!(read, Meta::One(one), "{line}"),
                other => assert_eq!(read, Meta::One(other.to_string()), "{line}"),
            }
        }
    }

    #[test]
    fn front_matter_from_others() {
        let near = |t: &str| note(&format!("---\nnear: {t}\n---\n")).near;
        assert_eq!(near("\n  - \"[[a, b]]\"\n  - c, d\n"), ["a, b", "c, d"]);
        assert_eq!(near("[[a/b]], [[c|shown]]"), ["a/b", "c"]);
        assert_eq!(near("\"[[a]]\", '[[b, c]]', d"), ["a", "b, c", "d"]);
        assert_eq!(
            near("[x, 'y, z', Giulia's, \"open]"),
            ["x", "y, z", "Giulia's", "\"open"]
        );
        assert_eq!(
            near("[[C# notes]], [[a#Part one]], [[a]]"),
            ["C# notes", "a"]
        );
        let n = note(
            "---\nTags: [x, 'y z']\nreading time: 5\nurl: https://a.b/c\nempty:\nsaid: \"a\" and \"b\"\n---\n",
        );
        let one = |s: &str| Meta::One(s.into());
        // As the guide for plugins says: a link alone stays as it is written, and in a list it is what it leads to.
        let links = note(
            "---\na: [[X/Y]]\nb: ['[[X/Y]]', \"[[Z|z]]\", B]\nc:\n  - \"[[Y]]\"\n  - [[Z]]\nd: \"[[Y]]\"\n---\n",
        );
        let many = |all: &[&str]| Meta::Many(all.iter().map(|s| s.to_string()).collect());
        assert_eq!(links.meta["a"], one("[[X/Y]]"));
        assert_eq!(links.meta["b"], many(&["X/Y", "Z", "B"]));
        assert_eq!(links.meta["c"], many(&["Y", "Z"]));
        assert_eq!(links.meta["d"], one("Y"));
        assert_eq!(n.meta["tags"], Meta::Many(vec!["x".into(), "y z".into()]));
        assert_eq!(
            (&n.meta["reading time"], &n.meta["url"]),
            (&one("5"), &one("https://a.b/c"))
        );
        assert_eq!(
            (&n.meta["empty"], &n.meta["said"]),
            (&one(""), &one("\"a\" and \"b\""))
        );
    }

    #[test]
    fn dates_kinds_and_spans() {
        let p = |id: &str, t: &str| parse(id, t, "2020-02-02").note;
        assert_eq!(p("Diary/2026-12-22", "x").date, "2026-12-22");
        assert_eq!(p("Diary/2026-12-22", "x").kind, Kind::Day);
        assert_eq!(p("2026-02-30 x", "x").date, "2020-02-02");
        assert_eq!(
            p("a", "---\ndate: 2024-02-29T10:00\n---").date,
            "2024-02-29"
        );
        assert_eq!(p("a", "---\ndate: 14 October\n---").date, "2020-02-02");
        assert_eq!(p("a", "---\nsource: S\n---").kind, Kind::News);
        assert_eq!(
            p("Inbox/2026-12-22", "---\nsource: S\n---").kind,
            Kind::Note
        );
        assert_eq!(p("a", "---\nfrom: Anna\n---").span, None);
        assert_eq!(
            p("a", "---\nfrom: 2026-01-02\nto: 2026-01-01\n---").span,
            None
        );
        assert_eq!(
            p("a", "---\nfrom: 2026-01-02\nto: Now\n---")
                .span
                .unwrap()
                .to,
            None
        );
    }

    #[test]
    fn questions_almost_right() {
        for t in [
            "Q: no answer\n\ntext",
            "A: alone",
            "a::b",
            "```\nx :: y\n```",
            " :: ",
            "std::vec is a type",
            "Q: a\n\nA: b",
            "~~~\nQ: a\nA: b",
            "type `a :: b` here",
            "# x :: y",
        ] {
            assert_eq!(asked(t), [], "{t:?}");
        }
        let t = "# Cars\n\nOne 🚗\ntwo.\n\nQ: a?\nA: b [[c]]\nQ: d\nA: [[X/Essere|essere]]\n## When\n* å :: ö\n```rust\n``\n```\n- e :: f [[g]] h";
        let q = asked(t);
        assert_eq!(q.len(), 4);
        assert_eq!(
            (q[0].from.as_str(), q[1].from.as_str(), q[2].from.as_str()),
            ("One 🚗 two.", "One 🚗 two.", "")
        );
        assert_eq!(
            (q[0].back.as_str(), q[1].back.as_str(), q[3].back.as_str()),
            ("b", "essere", "f h")
        );
        assert_eq!((q[0].when.as_str(), q[2].when.as_str()), ("", "When"));
        assert_eq!(
            (q[0].near[0].as_str(), q[1].near[0].as_str()),
            ("c", "X/Essere")
        );
        assert_eq!(js(t, q[0].at.unwrap()), "Q: a?\nA: b [[c]]");
        assert_eq!(js(t, q[2].at.unwrap()), "* å :: ö");
    }

    #[test]
    fn every_reference() {
        let t = "---\nnear: The house/Paint, \"[[a, b|x]]\"\n---\n[[c#part|shown]] [d](../Other%20one/d.md#x) ![p](p.png) [w](https://a.b/c.md) [up](../../e.md)\n```\n[[no]]\n```\n[[Folder/e.md]]";
        let got = links("Folder/file", t);
        let all: Vec<(&str, &str, bool)> = got
            .iter()
            .map(|l| (&t[l.at.clone()], l.to.as_str(), l.relative))
            .collect();
        assert_eq!(
            all,
            [
                ("The house/Paint", "The house/Paint", false),
                ("a, b", "a, b", false),
                ("c", "c", false),
                ("../Other%20one/d.md", "Other one/d", true),
                ("p.png", "Folder/p.png", true),
                ("Folder/e", "Folder/e", false),
            ]
        );
        let near = note(t).near;
        assert_eq!(
            near,
            ["The house/Paint", "a, b", "c", "Other one/d", "Folder/e"]
        );
        assert_eq!(
            note("![[cat.png]] [[ [[x]] [a [b](c(1).md) ![](d.PNG \"t\")").near,
            ["x", "Folder/c(1)"]
        );
        assert_eq!(note("![[cat.png]]").picture.unwrap().link, "cat.png");
    }

    #[test]
    fn index_lines() {
        let (w, bad) = index(
            "# Index\n- Boiler: E4 [[a]] \"It showed [[E4]].\"\n- boiler: See Lena, [[Dad]]\n- no colon\n- x: nothing\ntext\n* Lisbon: [[b]], [[c|C]]\n- y: “z” [[d]] “curly”\n- : [[a]]\n",
        );
        assert_eq!(bad, [4, 5, 9]);
        assert_eq!(
            (w[0].term.as_str(), w[0].see.as_slice()),
            ("Boiler", &["Lena".to_string(), "Dad".into()][..])
        );
        assert_eq!(
            (w[0].refs[0].quote.as_str(), w[0].refs[0].label.as_str()),
            ("It showed [[E4]].", "E4")
        );
        assert_eq!(
            w[1].refs.iter().map(|r| r.to.as_str()).collect::<Vec<_>>(),
            ["b", "c"]
        );
        assert_eq!(
            (w[2].refs[0].label.as_str(), w[2].refs[0].quote.as_str()),
            ("“z”", "curly")
        );
        let long = index(&format!("- x: {} [[a]]", "å".repeat(300))).0;
        assert_eq!(long[0].refs[0].label, "å".repeat(200));
        let t = "---\ngist: the boiler\n---\n😀 The   BOILER\n showed İ E4.";
        assert_eq!(
            js(t, Finder::new(t).find("the boiler showed").unwrap()),
            "The   BOILER\n showed"
        );
        assert_eq!(js(t, Finder::new(t).find("i̇ e4.").unwrap()), "İ E4.");
        assert!(
            Finder::new(t).find("gist").is_none()
                && Finder::new("").find("x").is_none()
                && Finder::new(t).find(" ").is_none()
        );
    }

    #[test]
    fn parts_written_and_read() {
        let old = "# Parts\r\nMy own words.\r\n\r\n## News\r\nfolders: News\r\ncolour: red\r\nwhy: x\r\n\r\n## Old\r\nfolders: o\r\n## House\r\nid: home\r\nfolders:\r\n- The house\r\n- Paris, France\r\nkeep me\r\n";
        let Parts { mut list, bad, .. } = parts(Some(old), &[]);
        assert_eq!(bad, [16]);
        assert_eq!(list[2].folders, ["The house", "Paris, France"]);
        list.remove(1);
        list.swap(0, 1);
        list[0].title = "Home\n## Trick".into();
        list[1].title = "Daily".into();
        let new = write_parts(old, &list);
        let back = parts(Some(&new), &[]).list;
        list[0].title = "Home ## Trick".into();
        assert_eq!(back, list);
        assert!(
            new.starts_with("# Parts\r\nMy own words.")
                && new.contains("keep me")
                && new.contains("colour: red")
                && !new.contains("## Old")
        );
        assert_eq!(write_parts(&new, &list), new);
        // A note belongs somewhere also when it is the first of all, or only in the inbox.
        assert_eq!(
            parts(None, &["B".into(), "inbox".into()]).list[1].id,
            "rest"
        );
        assert_eq!(parts(None, &[]).list[0].folders, ["*"]);
        assert_eq!(parts(None, &["".into(), "B".into()]).list[1].folders, ["*"]);
        assert_eq!(parts(Some(&write_parts("", &list)), &[]).list, list);
        let twice = parts(Some("## A\n## A-2\n## a\n## A\n## a-2"), &[]).list;
        assert_eq!(
            twice.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["a", "a-2", "a-3", "a-4", "a-2-2"]
        );
    }

    #[test]
    fn what_changed() {
        let none = HashSet::new();
        let show = |a, b, m: &HashSet<&str>| {
            pieces(a, b, m)
                .into_iter()
                .map(|(a, b)| format!("{}>{}", a.unwrap_or_default(), b.unwrap_or_default()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            show("a\n\nb\n\nc", "a\r\n\r\nB\r\n\r\nc\n\nd", &none),
            ["b>B", ">d"]
        );
        assert_eq!(
            show("a\n\nold", "a\n\nmoved\n\nnew", &HashSet::from(["moved"])),
            [">moved", "old>new"]
        );
        assert_eq!(
            show(
                "---\ngist: a\nx: y\n---\nt",
                "---\ngist: b\nx: y\n---\nt",
                &none
            ),
            ["gist: a>gist: b"]
        );
        assert_eq!(show("same", "same\n", &none), Vec::<String>::new());
        let many = |k: usize| {
            (0..3000)
                .map(|i| format!("p{}\n\n", i * k % 7919))
                .collect::<String>()
        };
        let out = pieces(&many(1), &many(3), &none);
        let kept = 3000 - out.iter().filter(|p| p.0.is_some()).count();
        assert_eq!(kept, 3000 - out.iter().filter(|p| p.1.is_some()).count());
    }

    #[test]
    fn a_long_paragraph_is_not_copied_for_ever() {
        let t = format!(
            "{}\n\n{}",
            "word ".repeat(200_000),
            "Q: a\nA: b\n".repeat(50_000)
        );
        let all = parse("a", &t, "").questions;
        assert_eq!(all.len(), 50_000);
        assert!(all.iter().map(|q| q.from.len()).sum::<usize>() <= 50_000);
    }

    /// What this thread itself has done, whatever else the computer does: in cycles of the processor, elsewhere in nanoseconds.
    #[cfg(windows)]
    fn work_done() -> u64 {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCurrentThread() -> *mut std::ffi::c_void;
            fn QueryThreadCycleTime(thread: *mut std::ffi::c_void, cycles: *mut u64) -> i32;
        }
        let mut cycles = 0;
        // SAFETY: the thread is this one, and the number is there to be written.
        assert_ne!(
            unsafe { QueryThreadCycleTime(GetCurrentThread(), &mut cycles) },
            0
        );
        cycles
    }
    #[cfg(not(windows))]
    fn work_done() -> u64 {
        static START: std::sync::LazyLock<std::time::Instant> =
            std::sync::LazyLock::new(std::time::Instant::now);
        START.elapsed().as_nanos() as u64
    }

    /// A text that takes much is read again beside one an eighth as long. A parser that goes back over what it has passed
    /// needs 64 times as much for the long one, and others about 8.
    #[test]
    fn hostile_lines_are_quick() {
        // Unoptimised code takes many times as long, and gets a shorter text. 100 million cycles are 30 to 50 ms.
        let n = if cfg!(debug_assertions) {
            2_000
        } else {
            20_000
        };
        const MUCH: u64 = 100_000_000;
        let texts = |n: usize| -> Vec<String> {
            let texts = [
                " ".repeat(4 * n) + "x",
                "a: ".repeat(n),
                "[[".repeat(n),
                "[[a".repeat(n),
                "[[a]]".repeat(n),
                "a :: ".repeat(n),
                "[x](".repeat(n),
                "[x](a".repeat(n) + "))",
                "![".repeat(n),
                "[]".repeat(n),
                "](".repeat(n),
                "*".repeat(4 * n),
                "* ".repeat(n),
                "> ".repeat(n),
                "1. ".repeat(n),
                "- [ ] ".repeat(n),
                "`".repeat(4 * n),
                "\\".repeat(4 * n),
                "'a, ".repeat(n),
                "\"a,".repeat(n),
                "\"a\",".repeat(n),
                "[a, ".repeat(n),
                "x\n\n".repeat(n),
                "Q: a\n".repeat(n),
                "Q: a\nA: b\n".repeat(n),
                "```\n".repeat(n),
                "# a\n".repeat(n),
                "%41".repeat(n),
                "#a".repeat(n),
                "\"".repeat(4 * n),
                "((".repeat(n),
                "å".repeat(n),
                "|a".repeat(n),
                (0..n).map(|i| format!("k{i}: v\n")).collect(),
                "## a\n".repeat(n),
                "a".repeat(4 * n) + &"[[a]]".repeat(n),
                format!("[{}{}]", "a,".repeat(n), " ".repeat(4 * n)),
            ];
            let inside = |t: &String| {
                [
                    t.clone(),
                    format!("- {t}"),
                    format!("- x: {t}"),
                    format!("- [[a]] {t}"),
                    format!("---\nnear: {t}\n---\n"),
                    format!("## {t}"),
                    format!("---\n{t}"),
                    format!("[a]({t})"),
                ]
            };
            texts.iter().flat_map(inside).collect()
        };
        type Step = (&'static str, fn(&str));
        let steps: [Step; 6] = [
            ("parse", |t| drop(parse("a", t, ""))),
            ("links", |t| drop(links("a", t))),
            ("index", |t| drop(index(t))),
            ("parts", |t| drop(parts(Some(t), &[]))),
            ("reasons", |t| drop(reasons(t))),
            ("pieces", |t| {
                drop(pieces(t, &format!("{t}\n\nb"), &HashSet::new()))
            }),
        ];
        for (long, short) in texts(n).iter().zip(texts(n / 8)) {
            for (name, step) in steps {
                let cost = |t: &str| {
                    let before = work_done();
                    step(t);
                    work_done() - before
                };
                let first = cost(long);
                if first < MUCH {
                    continue;
                }
                // Not five times more: what takes a minute would take ten to fail.
                assert!(
                    first < MUCH * 100,
                    "{name} never ends: {:.20}, {first}",
                    long
                );
                let least = |t: &str| (0..5).map(|_| cost(t)).min().unwrap();
                let (much, little) = (least(long), least(&short));
                let start: String = long.chars().take(20).collect();
                assert!(
                    much < MUCH || (much < little * 30 && much < MUCH * 10),
                    "{name} is slow: {start:?}, {much} and {little}"
                );
            }
        }
    }

    #[test]
    fn any_text_at_all() {
        let bits = [
            "[[",
            "]]",
            "](",
            "[",
            "(",
            ")",
            "!",
            "#",
            " ",
            "\n",
            "\r\n",
            "- ",
            "Q: ",
            "A: ",
            " :: ",
            "---\n",
            "```\n",
            "\"",
            "'",
            ",",
            ":",
            "å",
            "😀",
            "İ",
            "e\u{301}",
            "near: ",
            "|",
            "a.md",
            "%C3",
            "%",
            "\\",
            "\u{feff}",
            "x",
            "see ",
            "> ",
            "2026-12-22",
        ];
        let mut seed = 7u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % bits.len() as u64) as usize
        };
        for _ in 0..20_000 {
            let t: String = (0..24).map(|_| bits[next()]).collect();
            let u: String = (0..24).map(|_| bits[next()]).collect();
            let p = parse("a/b", &t, "2026-01-01");
            for q in p.questions.iter().filter_map(|q| q.at) {
                js(&t, q);
            }
            for l in links("a/b", &t) {
                let _ = &t[l.at.clone()];
            }
            for w in index(&t).0.iter().flat_map(|w| &w.refs) {
                let _ = Finder::new(&u).find(&w.quote).map(|r| js(&u, r));
            }
            let list = parts(Some(&t), &[]).list;
            let _ = (write_parts(&u, &list), reasons(&t));
            for (a, b) in pieces(&t, &u, &HashSet::new()) {
                assert!(a.is_none_or(|a| t.contains(&a)) && b.is_none_or(|b| u.contains(&b)));
            }
        }
    }
}
