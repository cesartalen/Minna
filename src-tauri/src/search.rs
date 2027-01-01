//! Finding: search, the agent's index, gather and related.
//! Reading functions take the reading connection, so they never wait for a save.

use crate::{
    encoding, files, format,
    names::{self, Names},
    store::{self, Core},
    types::{
        Code, Found, Gathered, Hit, Index, Kind, Meta, Note, Question, R, Range, Ref, Term, Via,
        fail,
    },
    when::{self, Asked, When},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap, HashSet},
};

/// Run by `store::connect` when a database is made. `find` has the note's row id as rowid, `indexed` what the index says about it.
pub const SCHEMA: &str =
    "CREATE VIRTUAL TABLE find USING fts5(title, words, body, content='', contentless_delete=1,
  prefix='1 2 3', tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE vocab USING fts5vocab(find, 'row');
CREATE TABLE indexed(note INTEGER PRIMARY KEY, words TEXT NOT NULL);";

const HITS: usize = 50;

// ---------------------------------------------------------------- writing

/// Called inside the transaction for every note that was changed or renamed, never for Minna's own files.
pub fn put(core: &Core, note: i64, title: &str, text: &str) -> R<()> {
    let db = &core.db;
    let said: Option<String> = db
        .prepare_cached("SELECT words FROM indexed WHERE note=?")?
        .query_row([note], |r| r.get(0))
        .optional()?;
    let path: String = db
        .prepare_cached("SELECT path FROM note WHERE id=?")?
        .query_row([note], |r| r.get(0))?;
    // The folder too: "The kitchen" is what the notes in it are about.
    let folder = names::folder(&path);
    let (first, rest) = format::searchable(text);
    let rest = format!("{folder}\n{rest}");
    let words = format!("{first}\n{}", said.unwrap_or_default());
    db.prepare_cached("INSERT OR REPLACE INTO find(rowid,title,words,body) VALUES(?,?,?,?)")?
        .execute(params![note, title, words, rest])?;
    Ok(())
}

/// Called inside the transaction when a note is gone.
pub fn drop_note(core: &Core, note: i64) -> R<()> {
    core.db
        .prepare_cached("DELETE FROM find WHERE rowid=?")?
        .execute([note])?;
    Ok(())
}

/// Called inside the transaction, once, when an index file changed or when names changed so that references may lead elsewhere.
pub fn reindex(core: &Core) -> R<()> {
    let db = &core.db;
    let mut new: HashMap<i64, String> = HashMap::new();
    for text in index_files(db)? {
        for word in format::index(&text).0 {
            for place in word.refs {
                let id = core.names.resolve(&place.to);
                let row = id.and_then(|id| core.files.get(&names::key(&names::path(id))));
                if let Some(row) = row {
                    let said = new.entry(row.id).or_default();
                    said.push_str(&format!(
                        "{}: {}\n",
                        format::cut(&word.term, 200),
                        place.label
                    ));
                }
            }
        }
    }
    let mut old: HashMap<i64, String> = HashMap::new();
    let mut query = db.prepare_cached("SELECT note,words FROM indexed")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        old.insert(row.get(0)?, row.get(1)?);
    }
    let all: HashSet<i64> = new.keys().chain(old.keys()).copied().collect();
    for note in all.into_iter().filter(|n| new.get(n) != old.get(n)) {
        match new.get(&note) {
            Some(words) => db
                .prepare_cached("INSERT OR REPLACE INTO indexed VALUES(?,?)")?
                .execute(params![note, words])?,
            None => db
                .prepare_cached("DELETE FROM indexed WHERE note=?")?
                .execute([note])?,
        };
        let there: Option<(String, Vec<u8>)> = db
            .prepare_cached("SELECT info,content FROM note WHERE id=? AND gone=0 AND head>0")?
            .query_row([note], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        if let Some((info, content)) = there {
            let info: Note = serde_json::from_str(&info)?;
            put(core, note, &info.title, &encoding::text(&content))?;
        }
    }
    Ok(())
}

/// `.minna/index.md` first, then `index-a.md` and so on.
fn index_files(db: &Connection) -> R<Vec<String>> {
    let mut query = db.prepare_cached(
        "SELECT content FROM note WHERE gone=0 AND key LIKE '.minna/index%.md' AND key NOT LIKE '.minna/%/%'
         ORDER BY key<>'.minna/index.md', key",
    )?;
    let all = query.query_map([], |r| r.get::<_, Vec<u8>>(0))?;
    all.map(|content| Ok(encoding::text(&content?))).collect()
}

// ---------------------------------------------------------------- words

/// What one reading connection keeps in memory. One per process, behind the reader's lock.
#[derive(Default)]
pub struct Words {
    /// Every word in the notes: how many notes have it, and which letters it has.
    all: HashMap<String, (u32, u32)>,
    /// The newest version these words are from. 0: nothing read yet.
    newest: i64,
    /// How the tokenizer of the database sees a letter outside a to z. None: it parts words.
    letters: HashMap<char, Option<char>>,
    names: Names,
    index: Vec<Entry>,
    /// When notes are from, and if they say so themselves. Without a date of its own a note has the day of its file.
    /// Last whether it is news.
    dates: BTreeMap<i64, (Order, String, bool)>,
    /// What the index says about each note, and the words it quotes there.
    said: HashMap<String, Vec<(String, String)>>,
}

struct Entry {
    word: format::Word,
    tokens: Vec<String>,
}

fn letters(w: &str) -> u32 {
    w.chars().fold(0, |a, c| a | 1 << (c as u32 % 32))
}

impl Words {
    /// Takes the place of these, unless somebody has searched meanwhile and so has read what is newer.
    pub fn newer(&mut self, made: Words) {
        if made.newest > self.newest {
            *self = made;
        }
    }

    /// Takes in what has changed. The first time it reads all words, a quarter of a second for 5,000 notes,
    /// so call it in the background before anybody searches.
    pub fn refresh(&mut self, db: &Connection) -> R<()> {
        let newest: i64 = db
            .prepare_cached("SELECT coalesce(max(id),0) FROM version")?
            .query_row([], |r| r.get(0))?;
        if newest == self.newest {
            return Ok(());
        }
        // Only a new name or a new index changes where the index leads.
        let changed: Vec<(i64, bool)> = db
            .prepare_cached(
                "SELECT v.note, max(v.old_gone<>n.gone OR v.old_path IS NOT n.path OR n.key LIKE '.minna/index%')
                 FROM version v JOIN note n ON n.id=v.note WHERE v.id>? GROUP BY v.note LIMIT 501",
            )?
            .query_map([self.newest], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let mut names = changed.iter().any(|c| c.1);
        if self.newest == 0 || newest < self.newest || changed.len() > 500 {
            names = true;
            self.all.clear();
            let mut query = db.prepare_cached("SELECT term,doc FROM vocab")?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                let word: String = row.get(0)?;
                let mask = letters(&word);
                self.all.insert(word, (row.get(1)?, mask));
            }
            self.dates.clear();
            self.read_dates(db, None)?;
        } else {
            for (note, _) in changed {
                self.dates.remove(&note);
                self.read_dates(db, Some(note))?;
                let content: Vec<u8> = db
                    .prepare_cached("SELECT content FROM note WHERE id=?")?
                    .query_row([note], |r| r.get(0))?;
                for (_, word) in self.split(db, &encoding::text(&content))? {
                    let mask = letters(&word);
                    self.all.entry(word).or_insert((1, mask));
                }
            }
        }
        if !names {
            self.newest = newest;
            return Ok(());
        }
        self.names = Names::load(db)?;
        self.index.clear();
        self.said.clear();
        for text in index_files(db)? {
            for word in format::index(&text).0 {
                let tokens = told(self.tokens(db, &word.term)?);
                for r in word.refs.iter().filter(|r| !r.quote.is_empty()) {
                    if let Some(id) = self.names.resolve(&r.to) {
                        let said = format!("{}: {}", format::cut(&word.term, 200), r.label);
                        let all = self.said.entry(id.to_string()).or_default();
                        all.push((said, r.quote.clone()));
                    }
                }
                self.index.push(Entry { word, tokens });
            }
        }
        self.newest = newest;
        Ok(())
    }

    /// Of one note, or of all.
    fn read_dates(&mut self, db: &Connection, note: Option<i64>) -> R<()> {
        let which = match note {
            Some(_) => "id=?",
            None => "? IS NULL",
        };
        let mut query = db.prepare_cached(&format!(
            "SELECT id,path,info FROM note WHERE {which} AND gone=0 AND head>0"
        ))?;
        let mut rows = query.query([note])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(1)?;
            let info: Note = serde_json::from_str(row.get_ref(2)?.as_str().unwrap_or("{}"))?;
            if names::own(&path) {
                continue;
            }
            let own = info.meta.contains_key("date") || format::day(names::leaf(&path)).is_some();
            let order = match info.kind {
                _ if !own => Order::File,
                Kind::Day => Order::Day,
                Kind::Note => Order::Note,
                Kind::News => Order::News,
            };
            self.dates
                .insert(row.get(0)?, (order, info.date, info.kind == Kind::News));
        }
        Ok(())
    }

    /// Asks the database's own tokenizer once per letter, so both always agree.
    fn letter(&mut self, db: &Connection, c: char) -> R<Option<char>> {
        if c.is_ascii() {
            return Ok(c.is_ascii_alphanumeric().then_some(c.to_ascii_lowercase()));
        }
        if let Some(known) = self.letters.get(&c) {
            return Ok(*known);
        }
        db.execute_batch(
            "CREATE VIRTUAL TABLE IF NOT EXISTS temp.letter USING fts5(t, tokenize='unicode61 remove_diacritics 2');
             CREATE VIRTUAL TABLE IF NOT EXISTS temp.letterv USING fts5vocab(temp, letter, 'instance');
             DELETE FROM temp.letter;",
        )?;
        db.prepare_cached("INSERT INTO temp.letter(rowid,t) VALUES(1,?)")?
            .execute([c.to_string()])?;
        let seen: Option<String> = db
            .prepare_cached("SELECT term FROM temp.letterv")?
            .query_row([], |r| r.get(0))
            .optional()?;
        let seen = seen.and_then(|s| s.chars().next());
        self.letters.insert(c, seen);
        Ok(seen)
    }

    /// The words of a text as the database has them, and the bytes they stand at.
    fn each(&mut self, db: &Connection, t: &str, mut f: impl FnMut(usize, usize, &str)) -> R<()> {
        let mut word = String::new();
        let mut from = 0;
        for (i, c) in t.char_indices() {
            // An accent of its own belongs to the letter before it.
            if !word.is_empty() && ('\u{300}'..='\u{36f}').contains(&c) {
                continue;
            }
            match self.letter(db, c)? {
                Some(c) => {
                    if word.is_empty() {
                        from = i;
                    }
                    word.push(c);
                }
                None if !word.is_empty() => {
                    f(from, i, &word);
                    word.clear();
                }
                None => {}
            }
        }
        if !word.is_empty() {
            f(from, t.len(), &word);
        }
        Ok(())
    }

    fn split(&mut self, db: &Connection, t: &str) -> R<Vec<((usize, usize), String)>> {
        let mut out = vec![];
        self.each(db, t, |from, to, w| out.push(((from, to), w.to_string())))?;
        Ok(out)
    }

    fn tokens(&mut self, db: &Connection, t: &str) -> R<Vec<String>> {
        Ok(self.split(db, t)?.into_iter().map(|w| w.1).collect())
    }

    /// Words that hold this one inside them: "panna" leads to "varmepanna".
    fn holding(&self, t: &str) -> Vec<String> {
        let long = t.chars().count() >= if t.is_ascii() { 3 } else { 2 };
        let mine = letters(t);
        let mut found: Vec<(Reverse<u32>, &str)> = match long {
            true => self
                .all
                .iter()
                .filter(|(w, (_, has))| mine & !has == 0 && *w != t && w.contains(t))
                .map(|(w, (count, _))| (Reverse(*count), w.as_str()))
                .collect(),
            false => vec![],
        };
        found.sort();
        found.iter().take(12).map(|x| x.1.to_string()).collect()
    }

    /// The nearest words by spelling: one mistake from 4 letters, two from 8.
    fn similar(&self, t: &str, prefix: bool) -> Vec<String> {
        let q: Vec<char> = t.chars().collect();
        let most = match q.len() {
            0..=3 => return vec![],
            4..=7 => 1,
            _ => 2,
        };
        let mine = letters(t);
        let mut found: Vec<(usize, bool, Reverse<u32>, &str)> = vec![];
        let mut chars = vec![];
        for (w, (count, has)) in &self.all {
            let missing = (mine & !has).count_ones() as usize;
            let long = !prefix && w.len() > t.len() + 2 * most + 4;
            if missing > most || w == t || w.len() + most < t.len() || long {
                continue;
            }
            chars.clear();
            chars.extend(w.chars());
            if let Some((mistakes, whole)) = distance(&q, &chars, most, prefix) {
                found.push((mistakes, !whole, Reverse(*count), w));
            }
        }
        let best = found.iter().map(|x| x.0).min();
        found.retain(|x| Some(x.0) == best);
        found.sort();
        found.iter().take(12).map(|x| x.3.to_string()).collect()
    }
}

/// Mistakes between two words (a letter more, less, other, or two swapped), at most `most`, and whether that is for the
/// whole word. `prefix`: for the best beginning of `w`.
fn distance(q: &[char], w: &[char], most: usize, prefix: bool) -> Option<(usize, bool)> {
    const LONGEST: usize = 48;
    let n = q.len();
    if n >= LONGEST {
        return None;
    }
    let (mut before, mut last, mut now) = ([0u8; LONGEST], [0u8; LONGEST], [0u8; LONGEST]);
    for (i, x) in last.iter_mut().enumerate().take(n + 1) {
        *x = i as u8;
    }
    let mut best = if prefix { n } else { usize::MAX };
    let mut whole = usize::MAX;
    for j in 1..=w.len() {
        if j > n + most {
            whole = usize::MAX;
            break;
        }
        now[0] = j as u8;
        let mut least = now[0];
        for i in 1..=n {
            let other = u8::from(q[i - 1] != w[j - 1]);
            let mut x = (last[i] + 1).min(now[i - 1] + 1).min(last[i - 1] + other);
            if i > 1 && j > 1 && q[i - 1] == w[j - 2] && q[i - 2] == w[j - 1] {
                x = x.min(before[i - 2] + 1);
            }
            now[i] = x;
            least = least.min(x);
        }
        if prefix {
            best = best.min(now[n] as usize);
        }
        whole = now[n] as usize;
        if least as usize > most {
            whole = usize::MAX;
            break;
        }
        before = last;
        last = now;
    }
    let best = if prefix { best } else { whole };
    (best <= most).then_some((best, whole <= most))
}

// ---------------------------------------------------------------- search

/// One word asked for, and what counts as it.
struct Wanted {
    word: String,
    /// The last word may be half typed.
    prefix: bool,
    others: Vec<String>,
}

impl Wanted {
    fn is(&self, w: &str) -> bool {
        w == self.word
            || (self.prefix && w.starts_with(&self.word))
            || self.others.iter().any(|o| o == w)
    }
    fn query(&self) -> String {
        let star = if self.prefix { "*" } else { "" };
        let mut any = format!("\"{}\"{star}", self.word);
        for o in &self.others {
            any.push_str(&format!(" OR \"{o}\""));
        }
        format!("({any})")
    }
    fn list(tokens: Vec<String>, open: bool) -> Vec<Wanted> {
        let last = tokens.len().saturating_sub(1);
        let one = |(i, word): (usize, String)| Wanted {
            word,
            prefix: open && i == last,
            others: vec![],
        };
        tokens.into_iter().enumerate().map(one).collect()
    }
    fn together(all: &[Wanted], how: &str) -> String {
        let all: Vec<String> = all.iter().map(Wanted::query).collect();
        all.join(how)
    }
}

/// The best first, and the newest of those that are about as good, since how long a note is changes its points a little.
/// What a person wrote comes before news that says as much.
fn matching(db: &Connection, words: &Words, text: &str) -> R<Vec<i64>> {
    // Both come in the order of the rows. The titles are asked for by themselves, since a second bm25 takes as long as the first.
    // One of the words in it is enough.
    let one = text.replace(" AND ", " OR ");
    let titled = rows_of(db, &format!("title : ({one})"))?;
    let mut query = db.prepare_cached(
        "SELECT rowid, -rank FROM find WHERE find MATCH ? AND rank MATCH 'bm25(10,8,1)'",
    )?;
    let mut rows = query.query([text])?;
    let mut found: Vec<(f64, bool, u32, i64)> = vec![];
    while let Some(row) = rows.next()? {
        let (note, points): (i64, f64) = (row.get(0)?, row.get(1)?);
        if let Some((_, date, news)) = words.dates.get(&note) {
            let points = if *news { points * 0.7 } else { points };
            let digits = date.bytes().filter(u8::is_ascii_digit);
            let date = digits.fold(0, |all, d| all * 10 + u32::from(d - b'0'));
            found.push((points, titled.binary_search(&note).is_ok(), date, note));
        }
    }
    found.sort_unstable_by(|a, b| b.0.total_cmp(&a.0));
    let mut from = 0;
    while from < found.len() {
        let least = found[from].0 * 0.8;
        let to = from + found[from..].partition_point(|n| n.0 >= least);
        found[from..to].sort_unstable_by_key(|n| (Reverse((n.1, n.2)), n.3));
        from = to;
    }
    Ok(found.into_iter().map(|n| n.3).collect())
}

/// Words that only hold a sentence together. "may" is not one: it is also a month.
const SMALL: &str = " a an the is are was were be been am of to in on at by from with about as or if so do does did \
    have has had can could would should will shall what when where how why who which whose i me my mine we us our you your \
    he him his she her it its they them their for and but that this these those there here any some please s t ll re ve ";

/// Which words say what is sought: only "boiler" in "what did I write about the boiler" and in "find boiler".
fn telling(tokens: &[String]) -> Vec<bool> {
    let mut keep: Vec<bool> = vec![];
    for (i, word) in tokens.iter().enumerate() {
        let next = tokens.get(i + 1).map_or("", String::as_str);
        let before = if i > 0 { &*tokens[i - 1] } else { "" };
        let small = SMALL.contains(&format!(" {word} "))
            || match &**word {
                "find" | "show" | "search" | "look" | "get" | "give" | "tell" => {
                    !keep.contains(&true) && !next.is_empty()
                }
                "write" | "wrote" | "written" | "say" | "said" | "noted" => {
                    matches!(before, "i" | "we" | "have")
                }
                "note" | "notes" | "anything" | "everything" | "something" | "all" => {
                    matches!(next, "about" | "on" | "from" | "in" | "for" | "of")
                }
                _ => false,
            };
        keep.push(!small);
    }
    keep
}

/// Those that say what is sought, or all if none does.
fn told(tokens: Vec<String>) -> Vec<String> {
    let keep = telling(&tokens);
    let any = keep.contains(&true);
    let both = tokens.into_iter().zip(keep);
    both.filter(|(_, keep)| *keep || !any)
        .map(|(word, _)| word)
        .collect()
}

pub fn search(db: &Connection, words: &mut Words, query: &str) -> R<Found> {
    let now = files::nanos(std::time::SystemTime::now()) / 1_000_000_000;
    search_on(db, words, query, &store::day(db, now)?)
}

fn search_on(db: &Connection, words: &mut Words, query: &str, today: &str) -> R<Found> {
    let now = db.unchecked_transaction()?;
    let db: &Connection = &now;
    words.refresh(db)?;
    // Nobody types more than this, and a pasted page must not be split.
    let query = format::cut(query, 500);
    let mut tokens = words.tokens(db, query)?;
    tokens.truncate(20);
    let open = query
        .trim_end_matches(['?', '!', '.'])
        .ends_with(char::is_alphanumeric);
    let mut asked = when::asked(db, &tokens, open, today)?;
    let from_then = match &asked {
        Some(asked) => by_date(db, words, &tokens, asked, open)?,
        None => None,
    };
    let timed = from_then.is_some();
    let mut got = match from_then {
        Some(got) => got,
        None => by_words(db, words, told(tokens.clone()), open)?,
    };
    // Nothing from that time and nothing that says so: then without the time.
    if let Some(Asked { at, .. }) = &asked
        && !timed
        && (got.notes.is_empty() || got.loose)
        && at.len() < tokens.len()
    {
        tokens.drain(at.clone());
        asked = None;
        got = by_words(db, words, told(tokens), open)?;
        got.loose = true;
    }
    let mut seen = HashSet::new();
    got.notes.retain(|n| seen.insert(*n));
    let mut total = got.notes.len();
    let mut hits = vec![];
    for note in got.notes.into_iter().take(HITS) {
        match hit(db, words, &got.all, asked.as_ref().map(|a| &a.when), note)? {
            Some(hit) => hits.push(hit),
            None => total -= 1,
        }
    }
    let loose = got.loose && !hits.is_empty();
    if loose {
        total = hits.len(); // what only resembles it is not counted
    }
    let via = got.via;
    Ok(Found {
        hits,
        total,
        via,
        loose,
    })
}

/// Rows of notes, the best first, and what was looked for in the end.
#[derive(Default)]
struct Got {
    notes: Vec<i64>,
    all: Vec<Wanted>,
    via: Option<Via>,
    loose: bool,
}

/// The notes of a time, the diary first, with those that name it in the text. If there are other words too, those that
/// have them. None: there are none, and the words may mean something else.
fn by_date(
    db: &Connection,
    words: &Words,
    tokens: &[String],
    asked: &Asked,
    open: bool,
) -> R<Option<Got>> {
    let last = asked.at.end == tokens.len();
    let phrase = tokens[asked.at.clone()].join(" ");
    let half = open && last && !asked.sure;
    let star = if half { "*" } else { "" };
    let phrase = format!("\"{phrase}\"{star}");
    let named = Wanted::list(tokens[asked.at.clone()].to_vec(), half);
    let keep = telling(tokens);
    let rest = (0..tokens.len()).filter(|i| keep[*i] && !asked.at.contains(i));
    let rest: Vec<String> = rest.map(|i| tokens[i].clone()).collect();
    let dated = dated(words, asked);
    let of = |some: &[Order]| -> Vec<i64> {
        let of = dated.iter().filter(|n| some.contains(&n.0));
        of.map(|n| n.1).collect()
    };
    let files: HashSet<i64> = of(&[Order::File]).into_iter().collect();
    let mut got = Got::default();
    if rest.is_empty() {
        let text = matching(db, words, &phrase)?;
        let days = of(&[Order::Day]).into_iter();
        let others = of(&[Order::Note, Order::News, Order::File]).into_iter();
        got.notes = match asked.sure {
            true => days.chain(text).chain(others).collect(),
            false => text.into_iter().chain(days).chain(others).collect(),
        };
        got.all = named;
        return Ok(Some(got).filter(|g| asked.sure || !g.notes.is_empty()));
    }
    got.all = Wanted::list(rest, open && !last);
    let query = Wanted::together(&got.all, " AND ");
    let then: HashSet<i64> = dated.iter().map(|n| n.1).collect();
    got.notes = matching(db, words, &query)?;
    got.notes.retain(|n| then.contains(n));
    got.notes.sort_by_key(|n| files.contains(n));
    if !got.notes.is_empty() {
        let telling = format!("({query}) AND {phrase}");
        got.notes.extend(matching(db, words, &telling)?);
        got.all.extend(named);
    }
    Ok(Some(got).filter(|g| !g.notes.is_empty()))
}

/// How the notes of a time stand: the diary, other notes, news, and last those that only have the day of their file.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Order {
    Day,
    Note,
    News,
    File,
}

/// More files than this from one day were copied then, and nobody who asks for "today" means them.
const COPIED: usize = 10;

/// Notes from then, in order and the newest first.
fn dated(words: &Words, asked: &Asked) -> Vec<(Order, i64)> {
    let then = words.dates.iter().filter(|(_, d)| asked.when.has(&d.1));
    let mut out: Vec<_> = then
        .map(|(row, (order, date, _))| (*order, Reverse(date), *row))
        .collect();
    out.sort_unstable();
    if asked.near {
        let mut files: HashMap<&str, usize> = HashMap::new();
        for n in out.iter().filter(|n| n.0 == Order::File) {
            *files.entry(n.1.0).or_default() += 1;
        }
        out.retain(|n| n.0 != Order::File || files[n.1.0.as_str()] <= COPIED);
    }
    out.into_iter().map(|n| (n.0, n.2)).collect()
}

fn by_words(db: &Connection, words: &mut Words, tokens: Vec<String>, open: bool) -> R<Got> {
    if tokens.is_empty() {
        return Ok(Got::default());
    }
    let mut all = Wanted::list(tokens, open);
    all.truncate(8);
    let mut notes = matching(db, words, &Wanted::together(&all, " AND "))?;
    let mut via = None;
    if let Some((term, see, ids)) = by_index(db, words, &all, notes.is_empty())? {
        // What the index leads to comes first, and its words are what to mark.
        let mut more = Wanted::list(words.tokens(db, &see.join(" "))?, false);
        notes = ids.into_iter().chain(notes).collect();
        notes.extend(matching(db, words, &Wanted::together(&more, " OR "))?);
        all.append(&mut more);
        via = Some(Via { term, see });
    }
    if notes.len() < 5 {
        for w in &mut all {
            w.others = words.holding(&w.word);
        }
        notes.extend(matching(db, words, &Wanted::together(&all, " AND "))?);
    }
    if notes.is_empty() && all.len() > 1 {
        // Small words in other languages: nearly every note has them.
        let count: u32 = db
            .prepare_cached("SELECT count(*) FROM find")?
            .query_row([], |r| r.get(0))?;
        let usual = (count / 5).max(8);
        let rare = |w: &Wanted| words.all.get(&w.word).is_none_or(|w| w.0 <= usual);
        if all.iter().any(rare) && !all.iter().all(rare) {
            all.retain(rare);
            notes = matching(db, words, &Wanted::together(&all, " AND "))?;
        }
    }
    let loose = notes.is_empty();
    if loose {
        let unknown = all.iter().any(|w| !words.all.contains_key(&w.word));
        for w in all
            .iter_mut()
            .filter(|w| !unknown || !words.all.contains_key(&w.word))
            .take(4)
        {
            w.others.extend(words.similar(&w.word, w.prefix));
        }
        // What no note has, nor anything like it, says nothing about the others.
        all.retain(|w| words.all.contains_key(&w.word) || !w.others.is_empty());
        if all.is_empty() {
            return Ok(Got::default());
        }
        notes = matching(db, words, &Wanted::together(&all, " AND "))?;
        if notes.is_empty() && all.len() > 1 {
            notes = matching(db, words, &Wanted::together(&all, " OR "))?;
        }
    }
    Ok(Got {
        notes,
        all,
        via,
        loose,
    })
}

type Led = (String, Vec<String>, Vec<i64>);

/// A word that is in the index only as "see others", asked for as a whole, or when nothing else has it.
fn by_index(db: &Connection, words: &Words, all: &[Wanted], nothing: bool) -> R<Option<Led>> {
    let asked = |e: &&Entry| {
        let every = all.iter().all(|w| e.tokens.iter().any(|t| w.is(t)));
        let whole = e.tokens.iter().all(|t| all.iter().any(|w| w.word == *t));
        e.word.refs.is_empty() && every && (whole || nothing)
    };
    let Some(entry) = words.index.iter().find(asked) else {
        return Ok(None);
    };
    let see = &entry.word.see;
    let led = words.index.iter().filter(|e| {
        see.iter()
            .any(|s| names::key(s) == names::key(&e.word.term))
    });
    let refs = led.flat_map(|e| e.word.refs.iter().map(|r| r.to.as_str()));
    let mut ids = vec![];
    for name in refs.chain(see.iter().map(String::as_str)) {
        if let Some(id) = words.names.resolve(name) {
            ids.extend(row_of(db, id)?);
        }
    }
    Ok(Some((entry.word.term.clone(), see.clone(), ids)))
}

fn row_of(db: &Connection, id: &str) -> R<Option<i64>> {
    let key = names::key(&names::path(id));
    let mut query = db.prepare_cached("SELECT id FROM note WHERE key=? AND gone=0")?;
    Ok(query.query_row([key], |r| r.get(0)).optional()?)
}

/// How a note is shown among the answers. None: nothing in it would show why it was found.
fn hit(
    db: &Connection,
    words: &mut Words,
    all: &[Wanted],
    when: Option<&When>,
    note: i64,
) -> R<Option<Hit>> {
    let row: Option<(String, String, Vec<u8>)> = db
        .prepare_cached("SELECT path,info,content FROM note WHERE id=? AND gone=0")?
        .query_row([note], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((path, info, content)) = row else {
        return Ok(None);
    };
    let mut info: Note = serde_json::from_str(&info)?;
    info.id = names::id(&path).to_string();
    let best = best_place(db, words, all, note, &info, &encoding::text(&content))?;
    let titled = score(db, words, all, &info.title)? > 0;
    let mut text = format::plain(&best.text);
    if best.score == 0
        && !titled
        && let Some(why) = beside_text(db, words, all, &info, &text)?
    {
        text = why;
    }
    let day = when.filter(|w| w.has(&info.date));
    if let Some(day) = day.and_then(|_| when::said(&info.date)) {
        text = led(&day, &text);
    }
    let (text, marks) = shown(db, words, all, &text)?;
    if marks.is_empty() && day.is_none() && !titled {
        return Ok(None);
    }
    Ok(Some(Hit {
        note: info.id,
        question: best.question,
        text,
        marks,
        at: best.at,
    }))
}

struct Place {
    score: usize,
    text: String,
    at: Option<Range>,
    question: Option<String>,
}

/// The place in a note that says most of what was asked for: a question, a sentence, or what the index says of it.
fn best_place(
    db: &Connection,
    words: &mut Words,
    all: &[Wanted],
    note: i64,
    info: &Note,
    text: &str,
) -> R<Place> {
    let mut best = Place {
        score: 0,
        text: match info.gist.is_empty() {
            true => info.start.clone(),
            false => info.gist.clone(),
        },
        at: None,
        question: None,
    };
    let mut asked: Vec<Range> = vec![];
    let mut query = db.prepare_cached("SELECT id,info FROM question WHERE note=? AND gone=0")?;
    let mut rows = query.query([note])?;
    while let Some(row) = rows.next()? {
        let q: Question = serde_json::from_str(row.get_ref(1)?.as_str().unwrap_or_default())?;
        asked.extend(q.at);
        let text = format!("{} {}", q.front, q.back);
        let score = score(db, words, all, &text)?;
        if score > best.score {
            best = Place {
                score,
                text,
                at: q.at,
                question: Some(row.get::<_, i64>(0)?.to_string()),
            };
        }
    }
    // The note's own question has no place in the text, so a sentence that says as much is better to show.
    if best.question.is_some() && best.at.is_none() {
        best.score -= 1;
    }
    asked.sort_unstable();
    for (sentence, at) in format::sentences(text) {
        let i = asked.partition_point(|q| q[0] <= at[0]);
        if i > 0 && at[0] < asked[i - 1][1] {
            continue;
        }
        let score = score(db, words, all, sentence)?;
        if score > best.score {
            best = Place {
                score,
                text: sentence.to_string(),
                at: Some(at),
                question: None,
            };
        }
    }
    // Found by the agent's words for it: show the place the agent quoted.
    for (said, quote) in words.said.get(&info.id).cloned().unwrap_or_default() {
        let score = score(db, words, all, &said)?;
        if score > best.score {
            let at = format::Finder::new(text).find(&quote);
            // As the note has it, with its own capitals.
            let own = |[a, b]: Range| {
                let units: Vec<u16> = text.encode_utf16().skip(a).take(b - a).collect();
                String::from_utf16_lossy(&units)
            };
            let quote = at.map_or(quote, own);
            best = Place {
                score,
                text: format!("{said}. {quote}"),
                at,
                question: None,
            };
        }
    }
    Ok(best)
}

/// Not in what is read. Then in the lines before it, as `because`, or in the folder's name.
fn beside_text(
    db: &Connection,
    words: &mut Words,
    all: &[Wanted],
    info: &Note,
    text: &str,
) -> R<Option<String>> {
    let read = |name: &str| !matches!(name, "near" | "date" | "from" | "to" | "title");
    let lines = info.meta.iter().filter(|m| read(m.0));
    let lines = lines.flat_map(|(_, m)| match m {
        Meta::One(one) => std::slice::from_ref(one),
        Meta::Many(many) => many,
    });
    for why in lines.chain([&led(&info.folder, text)]) {
        if score(db, words, all, why)? > 0 {
            return Ok(Some(format::plain(why)));
        }
    }
    Ok(None)
}

fn led(by: &str, text: &str) -> String {
    match text.is_empty() {
        true => by.to_string(),
        false => format!("{by}: {text}"),
    }
}

/// How many of the words asked for a text has.
fn score(db: &Connection, words: &mut Words, all: &[Wanted], text: &str) -> R<usize> {
    let mut has = vec![false; all.len()];
    words.each(db, text, |_, _, word| {
        for (has, w) in has.iter_mut().zip(all) {
            *has = *has || w.is(word);
        }
    })?;
    Ok(has.into_iter().filter(|h| *h).count())
}

/// The sentence to show, at most 300 letters around the first word that matched, and where such words are in it.
fn shown(
    db: &Connection,
    words: &mut Words,
    all: &[Wanted],
    text: &str,
) -> R<(String, Vec<Range>)> {
    let mut text = text;
    let own = words.split(db, text)?;
    let first = own.iter().find(|(_, t)| all.iter().any(|w| w.is(t)));
    if let Some(((at, _), _)) = first
        && text[..*at].chars().count() > 200
    {
        let back = text[..*at]
            .char_indices()
            .rev()
            .nth(80)
            .map_or(0, |(i, _)| i);
        text = text[back..].split_once(' ').map_or(&text[back..], |x| x.1);
    }
    let text = format::cut(text, 300);
    let mut marks: Vec<Range> = vec![];
    let (mut byte, mut unit) = (0, 0);
    for ((from, to), word) in words.split(db, text)? {
        if all.iter().any(|w| w.is(&word)) {
            let start = unit + format::units(&text[byte..from]);
            unit = start + format::units(&text[from..to]);
            byte = to;
            marks.push([start, unit]);
        }
    }
    Ok((text.to_string(), marks))
}

// ---------------------------------------------------------------- the index

/// Every word in the agent's index with its places. Lines that lead nowhere are in `bad`; line numbers are only
/// given for `index.md` itself.
pub fn index(db: &Connection) -> R<Index> {
    let now = db.unchecked_transaction()?;
    let names = Names::load(&now)?;
    let mut out = Index::default();
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut quotes: Vec<(String, String, usize, usize)> = vec![];
    for (n, text) in index_files(&now)?.into_iter().enumerate() {
        let (list, bad) = format::index(&text);
        if n == 0 {
            out.bad = bad;
        }
        for word in list {
            let i = *places.entry(names::key(&word.term)).or_insert_with(|| {
                out.list.push(Term {
                    term: word.term.clone(),
                    ..Term::default()
                });
                out.list.len() - 1
            });
            for r in word.refs {
                let Some(id) = names.resolve(&r.to) else {
                    if n == 0 {
                        out.bad.push(r.line);
                    }
                    continue;
                };
                let refs = &mut out.list[i].refs;
                refs.push(Ref {
                    note: id.to_string(),
                    label: r.label,
                    at: None,
                });
                if !r.quote.is_empty() {
                    quotes.push((id.to_string(), r.quote, i, refs.len() - 1));
                }
            }
            out.list[i].see.extend(word.see);
        }
    }
    out.bad.sort_unstable();
    out.bad.dedup();
    // One note at a time, so its text is made ready once.
    quotes.sort();
    for same in quotes.chunk_by(|a, b| a.0 == b.0) {
        let content: Option<Vec<u8>> = now
            .prepare_cached("SELECT content FROM note WHERE key=? AND gone=0")?
            .query_row([names::key(&names::path(&same[0].0))], |r| r.get(0))
            .optional()?;
        let text = encoding::text(&content.unwrap_or_default());
        let finder = format::Finder::new(&text);
        for (_, quote, term, place) in same {
            out.list[*term].refs[*place].at = finder.find(quote);
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- gather and related

/// What `gather` needs of a `Note`. To read all of every note takes twice as long.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Brief {
    id: String,
    kind: Kind,
    date: String,
    near: Vec<String>,
}

/// Everything about some words. The words must all be there, as beginnings when they are longer than three letters.
pub fn gather(db: &Connection, words: &mut Words, about: &[String]) -> R<Vec<Gathered>> {
    if about.len() > 100 {
        return Err(fail(Code::Big, "at most 100 at once"));
    }
    let now = db.unchecked_transaction()?;
    let db: &Connection = &now;
    words.refresh(db)?;
    let mut notes: HashMap<i64, Brief> = HashMap::new();
    let mut query = db.prepare_cached("SELECT id,path,info FROM note WHERE gone=0")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let path: String = row.get(1)?;
        if !names::own(&path) {
            let mut note: Brief = serde_json::from_str(row.get_ref(2)?.as_str().unwrap_or("{}"))?;
            note.id = names::id(&path).to_string();
            if note.kind != Kind::Note {
                note.near = words.names.resolve_all(&note.near, &note.id);
            }
            notes.insert(row.get(0)?, note);
        }
    }
    let mut questions: Vec<(String, Vec<String>)> = vec![];
    let mut query = db.prepare_cached("SELECT id,info FROM question WHERE gone=0 ORDER BY id")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let q: Question = serde_json::from_str(row.get_ref(1)?.as_str().unwrap_or("{}"))?;
        let text = format!("{} {} {}", q.front, q.back, q.when);
        questions.push((row.get::<_, i64>(0)?.to_string(), words.tokens(db, &text)?));
    }
    let ids: HashMap<&str, i64> = notes.iter().map(|(row, n)| (n.id.as_str(), *row)).collect();
    let mut out = vec![];
    for about in about {
        let all: Vec<Wanted> = told(words.tokens(db, format::cut(about, 500))?)
            .into_iter()
            .take(8)
            .map(|word| Wanted {
                prefix: word.chars().count() > 3,
                word,
                others: vec![],
            })
            .collect();
        if all.is_empty() {
            out.push(Gathered::default());
            continue;
        }
        let query = Wanted::together(&all, " AND ");
        // The best first.
        let titled: Vec<i64> = db
            .prepare_cached(
                "SELECT rowid FROM find WHERE find MATCH ? ORDER BY bm25(find,10,8,1), rowid",
            )?
            .query_map([format!("title : ({query})")], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        let core: Vec<i64> = titled
            .into_iter()
            .filter(|n| notes.get(n).is_some_and(|n| n.kind == Kind::Note))
            .collect();
        let core_ids: HashSet<&str> = core.iter().map(|n| notes[n].id.as_str()).collect();
        let mut rest: HashSet<i64> = rows_of(db, &query)?.into_iter().collect();
        let near = notes.iter().filter(|(_, n)| {
            n.kind != Kind::Note && n.near.iter().any(|id| core_ids.contains(id.as_str()))
        });
        rest.extend(near.map(|(row, _)| *row));
        for id in led_to(words, &all) {
            rest.extend(ids.get(id.as_str()));
        }
        for n in &core {
            rest.remove(n);
        }
        let mut rest: Vec<&Brief> = rest.iter().filter_map(|n| notes.get(n)).collect();
        rest.sort_by(|a, b| {
            let order = |n: &Brief| (n.kind != Kind::Note, Reverse(n.date.clone()));
            order(a)
                .cmp(&order(b))
                .then_with(|| names::order(&a.id, &b.id))
        });
        let has = |own: &[String]| all.iter().all(|w| own.iter().any(|t| w.is(t)));
        out.push(Gathered {
            core: core.iter().map(|n| notes[n].id.clone()).collect(),
            rest: rest.iter().map(|n| n.id.clone()).collect(),
            questions: questions
                .iter()
                .filter(|q| has(&q.1))
                .map(|q| q.0.clone())
                .collect(),
        });
    }
    Ok(out)
}

/// The notes an index word leads to, also by way of its "see others".
fn led_to(words: &Words, all: &[Wanted]) -> Vec<String> {
    let mut out = vec![];
    let same = |e: &&Entry| {
        e.tokens.len() == all.len() && all.iter().all(|w| e.tokens.iter().any(|t| w.is(t)))
    };
    for e in words.index.iter().filter(same) {
        let see = |x: &&Entry| {
            let key = names::key(&x.word.term);
            e.word.refs.is_empty() && e.word.see.iter().any(|s| names::key(s) == key)
        };
        let others = words.index.iter().filter(see);
        for r in [e].into_iter().chain(others).flat_map(|e| &e.word.refs) {
            out.extend(words.names.resolve(&r.to).map(str::to_string));
        }
    }
    out
}

/// In the order of the rows.
fn rows_of(db: &Connection, query: &str) -> R<Vec<i64>> {
    let mut found = db.prepare_cached("SELECT rowid FROM find WHERE find MATCH ?")?;
    let rows = found.query_map([query], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// "This may belong with": notes that share the text's unusual words. A word in the title or the index counts for more,
/// and one or two in the text alone are chance.
pub fn related(
    db: &Connection,
    words: &mut Words,
    text: &str,
    count: usize,
    except: Option<&str>,
) -> R<Vec<String>> {
    let now = db.unchecked_transaction()?;
    let db: &Connection = &now;
    words.refresh(db)?;
    let total: u32 = db
        .prepare_cached("SELECT count(*) FROM find")?
        .query_row([], |r| r.get(0))?;
    let usual = (total / 10).max(4);
    let own: HashSet<String> = words
        .tokens(db, format::cut(text, 50_000))?
        .into_iter()
        .collect();
    let mut own: Vec<(u32, String)> = own
        .into_iter()
        .filter(|w| w.chars().count() > if w.is_ascii() { 3 } else { 1 })
        .filter_map(|w| Some((words.all.get(&w)?.0, w)))
        .filter(|(notes, _)| *notes <= usual)
        .collect();
    // The rarest words say most, but the very rarest are often only in the note itself.
    own.sort();
    let mut points: HashMap<i64, (f64, usize)> = HashMap::new();
    for (notes, word) in own.iter().take(60) {
        let weight = (f64::from(total + 1) / f64::from(*notes)).ln().max(0.1);
        let both: [(String, f64, usize); 2] = [
            (format!("\"{word}\""), 1.0, 1),
            (format!("{{title words}} : \"{word}\""), 3.0, 2),
        ];
        for (query, times, places) in both {
            for row in rows_of(db, &query)? {
                let p = points.entry(row).or_default();
                *p = (p.0 + weight * times, p.1 + places);
            }
        }
    }
    let mut found: Vec<(f64, i64)> = points
        .into_iter()
        .filter(|(_, p)| p.1 > 2)
        .map(|(row, p)| (p.0, row))
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    let except = except.map(names::key);
    let mut out = vec![];
    for (_, row) in found {
        if out.len() >= count {
            break;
        }
        let there: Option<(String, String)> = db
            .prepare_cached("SELECT path,info FROM note WHERE id=? AND gone=0")?
            .query_row([row], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let Some((path, info)) = there else { continue };
        let info: Note = serde_json::from_str(&info)?;
        let inbox = names::key(&info.folder).split('/').next() == Some("inbox");
        let id = names::id(&path);
        if info.kind != Kind::News && !inbox && Some(names::key(id)) != except {
            out.push(id.to_string());
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "search_test.rs"]
mod tests;
