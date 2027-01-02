//! What the page asks of the notes: write, create, rename, remove, and the lists it starts from.
//! `seq` in the answers is filled in by `commands.rs`.

use crate::{
    encoding::{self, Encoding},
    files, folder, format,
    names::{self, Names, id, key},
    notes::{Author, Outcome, Put, State, fill, real_path},
    store::{self, Core, Row},
    types::{Code, CoreError, Note, Part, Problem, Question, R, Renamed, Saved, Text, fail},
    wait,
};
use rusqlite::{Connection, OptionalExtension};
use std::path::Path;

impl Core {
    fn row(&self, id: &str) -> Option<&Row> {
        self.files.get(&key(&names::path(id)))
    }

    /// A row that may be changed, looked up by the id now or an earlier one.
    fn known(&self, id: &str) -> R<Row> {
        let row = self.row(id).or_else(|| self.row(self.names.resolve(id)?));
        let row = row.ok_or_else(|| fail(Code::Missing, "no such note").about(id))?;
        if row.problem != Problem::None {
            return Err(fail(Code::Readonly, "the note could not be read").about(id));
        }
        Ok(row.clone())
    }

    /// The answer when somebody else was first. The text the person sent is kept.
    fn conflict(&mut self, id: &str, path: &str) -> R<Saved> {
        let row = self.files.get(&key(path));
        let row = row.or_else(|| self.row(self.names.resolve(id)?)).cloned();
        let text = match &row {
            Some(row) => encoding::decode(&self.state(row.id)?.0.content).map(|d| d.0),
            None => None,
        };
        Ok(Saved {
            ok: false,
            id: row.as_ref().map_or(id, |r| names::id(&r.path)).into(),
            head: row.map_or(0, |r| r.head),
            text: Some(text),
            ..Saved::default()
        })
    }

    fn done(&self, note: i64, version: i64, before: i64) -> R<Saved> {
        let change = match version == before {
            true => String::new(),
            false => self.change_of(version)?.to_string(),
        };
        Ok(Saved {
            ok: true,
            id: id(&self.state(note)?.0.path).into(),
            head: version,
            change: Some(change),
            ..Saved::default()
        })
    }

    pub fn write(&mut self, id: &str, base: i64, text: &str) -> R<Saved> {
        self.write_on(id, base, text, None)
    }

    /// `on`: the change this may go on with, when it is the note's last.
    pub fn write_on(&mut self, id: &str, base: i64, text: &str, on: Option<i64>) -> R<Saved> {
        fits(text.len()).map_err(|e| e.about(id))?;
        let path = names::path(id);
        let row = match self.known(id) {
            Ok(row) => row,
            Err(e) if e.code == Code::Readonly => {
                // It could be read when the person began to write.
                self.hold(&path, Some(b""), text.as_bytes(), true)?;
                return Err(e);
            }
            Err(e) if e.code != Code::Missing => return Err(e),
            Err(e) => {
                let gone = self.gone(&path)?.is_some();
                let ours = key(id).starts_with(".minna/");
                if base == 0 && ours {
                    names::check(id)?;
                    return self.write_new(id, &path, text);
                }
                if base == 0 || !gone {
                    return Err(e);
                }
                self.hold(&path, Some(b""), text.as_bytes(), true)?;
                return self.conflict(id, &path);
            }
        };
        let (now, head) = self.state(row.id)?;
        let (old, how) = encoding::decode(&now.content).unwrap_or((String::new(), Encoding::Utf8));
        // The page's own text, which was on its way when it was told to try again. It has not heard of that change.
        let own = base != head && self.page.is_own(row.id, base, head);
        let (base, on) = match own {
            true => (head, Some(self.change_of(head)?)),
            false => (base, on),
        };
        if old == text && row.head > 0 {
            self.within(|c| c.saved(&row.path, 0, &now.content))?;
            return self.done(row.id, head, if own { 0 } else { head });
        }
        let content = encoding::encode(text, how);
        fits(content.len()).map_err(|e| e.about(id))?;
        if head != base || row.head == 0 {
            self.hold(&row.path, Some(&now.content), &content, true)?;
            return self.conflict(id, &row.path);
        }
        let to = State {
            content,
            ..now.clone()
        };
        let result = self.put(Put {
            on,
            ..Put::new(Some(row.id), base, &to, Author::User)
        });
        if result.as_ref().is_err_and(CoreError::is_away) {
            // The page has the text too, but it may not be there when the drive is.
            self.hold(&row.path, Some(&now.content), &to.content, false)?;
        }
        match result.map_err(|e| e.about(id))? {
            Outcome::Done(version) => self.done(row.id, version, head),
            _ => self.conflict(id, &row.path),
        }
    }

    /// One of Minna's own files, which are made when they are first written.
    fn write_new(&mut self, id: &str, path: &str, text: &str) -> R<Saved> {
        let to = State::there(path, text.as_bytes().to_vec());
        let note = self.gone(path)?;
        let base = self.head(note)?;
        let put = Put::new(note, base, &to, Author::User);
        match self.put(put).map_err(|e| e.about(id))? {
            Outcome::Done(version) => self.done(self.note_of(version)?, version, 0),
            _ => {
                self.hold(path, Some(b""), text.as_bytes(), true)?;
                self.conflict(id, path)
            }
        }
    }

    fn head(&self, note: Option<i64>) -> R<i64> {
        note.map_or(Ok(0), |note| Ok(self.state(note)?.1))
    }

    fn note_of(&self, version: i64) -> R<i64> {
        let mut query = self
            .db
            .prepare_cached("SELECT note FROM version WHERE id=?")?;
        Ok(query.query_row([version], |r| r.get(0))?)
    }

    pub fn create(&mut self, folder: &str, text: &str) -> R<Saved> {
        let sent = text;
        let parsed = format::parse("", text, "").note;
        let name = file_name(&parsed.title);
        let at = |n: usize| {
            let last = if n > 1 {
                format!("{name} {n}")
            } else {
                name.clone()
            };
            if folder.is_empty() {
                last
            } else {
                format!("{folder}/{last}")
            }
        };
        names::check(&at(1))?;
        if names::own(&at(1)) || names::own(&names::path(&at(1))) {
            return Err(fail(Code::Name, "a name with another meaning").about(&at(1)));
        }
        let mut text = text.to_string();
        if format::day(&name).is_none() && !parsed.meta.contains_key("date") {
            let today = store::day(&self.db, self.now() / 1000)?;
            text = with_date(&text, &today);
        }
        fits(text.len())?;
        for n in 1..10_000 {
            let path = names::path(&at(n));
            if self.files.contains_key(&key(&path)) {
                continue;
            }
            if let Some(saved) = self.create_at(&path, sent, &text)? {
                return Ok(saved);
            }
        }
        Err(fail(Code::Taken, "too many notes with this name").about(&at(1)))
    }

    /// A note with this very name and these very letters, without a date of Minna's.
    pub fn create_as(&mut self, new: &str, text: &str) -> R<Saved> {
        names::check(new)?;
        let path = names::path(new);
        if names::own(new) || names::own(&path) {
            return Err(fail(Code::Name, "this name is Minna's own").about(new));
        }
        fits(text.len())?;
        let free = !self.files.contains_key(&key(&path));
        let saved = match free {
            true => self.create_at(&path, text, text)?,
            false => None,
        };
        saved.ok_or_else(|| fail(Code::Taken, "another note has this name").about(new))
    }

    /// None: something is there already. `sent` is the text as it came.
    fn create_at(&mut self, path: &str, sent: &str, text: &str) -> R<Option<Saved>> {
        // Always a note of its own: one that was here before and is gone keeps its own history.
        let to = State::there(path, text.as_bytes().to_vec());
        let put = Put::new(None, 0, &to, Author::User);
        let result = self.put(put);
        // If this was a kept text, it is a note now. And if it is kept once more, once is enough.
        let away = result.as_ref().is_err_and(CoreError::is_away);
        if away || matches!(result, Ok(Outcome::Done(_))) {
            self.drop_texts([sent, text])?;
        }
        if away {
            self.hold(&to.path, None, &to.content, false)?;
        }
        match result? {
            Outcome::Done(version) => Ok(Some(self.done(self.note_of(version)?, version, 0)?)),
            _ => Ok(None),
        }
    }

    /// A pasted or dropped picture, in `pictures/` beside the note. Gives the link to put in the text.
    pub fn save_picture(&mut self, note: &str, bytes: &[u8]) -> R<String> {
        self.here()?;
        if bytes.len() as u64 > files::PICTURE_LIMIT {
            return Err(fail(Code::Big, "a picture may be 10 MB").about(note));
        }
        let ending = files::picture_kind(bytes);
        let ending =
            ending.ok_or_else(|| fail(Code::Name, "not a png, jpg, gif or webp").about(note))?;
        // Without a note it is for the page, and lies at the top.
        let path = match note {
            "" => String::new(),
            _ => self.known(note)?.path,
        };
        if names::own(&path) {
            return Err(fail(Code::Name, "this note is Minna's own").about(note));
        }
        let folder = path[..path.len() - names::leaf(&path).len()].to_string();
        let day = store::day(&self.db, self.now() / 1000)?;
        let (tmp, root, kept) = (self.tmp(0, "new"), self.root.clone(), bytes);
        let (bytes, at) = (bytes.to_vec(), folder.clone());
        let placed = wait::timed(&tmp.clone(), move |go| {
            files::write_flushed(&tmp, &bytes)?;
            go.on()?;
            let result = place_picture(&root, &tmp, &folder, &day, ending);
            if result.is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
            Ok(result)
        });
        let link = placed
            .map_err(CoreError::from)
            .flatten()
            .map_err(|e| e.about(note))?;
        // Otherwise it would look like somebody else's.
        if let Err(e) = self.own_picture(&format!("{at}{link}"), kept) {
            eprintln!("a picture of one's own: {}", e.message);
        }
        Ok(link)
    }

    pub fn set_parts(&mut self, base: i64, list: &[Part]) -> R<Saved> {
        const PARTS: &str = ".minna/parts";
        let old = match self.row(PARTS).map(|r| r.id) {
            Some(note) => encoding::text(&self.state(note)?.0.content),
            None => String::new(),
        };
        let saved = self.write(PARTS, base, &format::write_parts(&old, list))?;
        if !saved.ok
            && let Some(row) = self.page.sent.remove(&names::path(PARTS))
        {
            // Not something the person has written, so nothing to offer them.
            self.drop_kept(row)?;
        }
        Ok(saved)
    }

    /// Err(Saved): somebody else was first. Ok: the change, for `undo`.
    pub fn remove(&mut self, id: &str, base: i64) -> R<Result<String, Saved>> {
        let row = self.known(id)?;
        let (now, _) = self.state(row.id)?;
        let to = State { gone: true, ..now };
        let put = Put::new(Some(row.id), base, &to, Author::User);
        match self.put(put).map_err(|e| e.about(id))? {
            Outcome::Done(version) => Ok(Ok(self.change_of(version)?.to_string())),
            _ => Ok(Err(self.conflict(id, &row.path)?)),
        }
    }

    pub fn rename(&mut self, old: &str, new: &str) -> R<Renamed> {
        names::check(new)?;
        let path = names::path(new);
        let row = self.known(old)?;
        if names::own(&row.path) || names::own(&path) {
            return Err(fail(Code::Name, "this name is Minna's own").about(new));
        }
        // What others wrote a moment ago is recorded first, so it cannot stand in the way.
        self.look_at(&row.path)?;
        let row = self.known(id(&row.path))?;
        let before = self.names.clone();
        let (now, head) = self.state(row.id)?;
        let to = State {
            path,
            ..now.clone()
        };
        let put = Put::new(Some(row.id), head, &to, Author::User);
        let moved = match self.put(put).map_err(|e| e.about(new))? {
            Outcome::Done(version) => version,
            Outcome::Taken => {
                return Err(fail(Code::Taken, "another note has this name").about(new));
            }
            Outcome::Conflict => {
                return Err(fail(Code::Busy, "somebody is changing the note").about(old));
            }
        };
        let mut answer = Renamed {
            id: id(&self.state(row.id)?.0.path).into(),
            ..Renamed::default()
        };
        if moved == head {
            return Ok(answer);
        }
        let change = self.change_of(moved)?;
        answer.change = change.to_string();

        let old_id = id(&now.path).to_string();
        let leads =
            |r: &&Row| r.id == row.id || r.near.iter().any(|l| before.resolve(l) == Some(&old_id));
        let mut others: Vec<(i64, String)> = self
            .files
            .values()
            .filter(leads)
            .filter(|r| !folder::GUIDES.iter().any(|(guide, _)| r.path == *guide))
            .map(|r| (r.id, id(&r.path).to_string()))
            .collect();
        others.sort_by(|a, b| names::order(&a.1, &b.1));
        for (note, name) in others {
            // The folder may go away halfway. The rest still work, through the earlier name.
            match self.follow(note, &before, &old_id, &answer.id, change) {
                Ok(Some(true)) => answer.updated.push(name),
                Ok(Some(false)) | Err(_) => answer.left.push(name),
                Ok(None) => {}
            }
        }
        Ok(answer)
    }

    /// Changes the references in one text after a rename. None: there was nothing to change. false: it could not be done.
    fn follow(
        &mut self,
        note: i64,
        before: &Names,
        old: &str,
        new: &str,
        change: i64,
    ) -> R<Option<bool>> {
        let (now, head) = self.state(note)?;
        let Some((text, how)) = encoding::decode(&now.content) else {
            return Ok(Some(false));
        };
        let me = id(&now.path).to_string();
        // Links from the moved note's own folder start somewhere else now.
        let own = me == new;
        let was_me = if own { old } else { &*me };
        let mut out = String::with_capacity(text.len() + 100);
        let mut done = 0;
        let mut expect = vec![];
        for link in format::links(was_me, &text) {
            let target = before.resolve(&link.to);
            let to = match target {
                Some(t) if t == old => new,
                Some(t) if own && link.relative => t,
                None if own
                    && link.relative
                    && files::is_there(&names::full(&self.root, &link.to)) =>
                {
                    &link.to
                }
                _ => continue,
            };
            // Still right by itself, as a name alone after a move to another folder.
            if !link.relative && self.names.leads_now(&link.to) == Some(to) {
                continue;
            }
            let Some(written) = text.get(link.at.clone()) else {
                return Ok(Some(false));
            };
            let reference = write_link(written, to, &me, link.relative, &self.names);
            if reference == written {
                continue;
            }
            out.push_str(&text[done..link.at.start]);
            out.push_str(&reference);
            done = link.at.end;
            expect.push(to.to_string());
        }
        if expect.is_empty() {
            return Ok(None);
        }
        out.push_str(&text[done..]);
        // Read back: a comma in the new name, say, must not have turned one reference into two that lead nowhere.
        let found = format::links(&me, &out);
        for to in &expect {
            let leads = |l: &format::Link| self.names.leads_now(&l.to) == Some(to) || l.to == *to;
            if !found.iter().any(leads) {
                return Ok(Some(false));
            }
        }
        if found.len() != format::links(was_me, &text).len() {
            return Ok(Some(false));
        }
        let to = State {
            content: encoding::encode(&out, how),
            ..now
        };
        let put = Put {
            note: Some(note),
            base: head,
            to: &to,
            author: Author::User,
            part_of: Some(change),
            undoes: None,
            on: None,
        };
        let saved = self.put(put)?;
        Ok(Some(matches!(saved, Outcome::Done(_))))
    }
}

fn fits(size: usize) -> R<()> {
    match size as u64 > files::LIMIT {
        true => Err(fail(Code::Big, "a note may be 4 MB")),
        false => Ok(()),
    }
}

fn place_picture(root: &Path, tmp: &Path, folder: &str, day: &str, ending: &str) -> R<String> {
    for n in 1..10_000 {
        let last = if n > 1 {
            format!("-{n}")
        } else {
            String::new()
        };
        let path = real_path(root, &format!("{folder}pictures/{day}{last}.{ending}"))?;
        // `pictures` may be a link to another place in the folder. Then it is not beside the note.
        let link = match path.get(folder.len()..) {
            Some(link)
                if key(&path).starts_with(&key(folder)) && link.matches('/').count() == 1 =>
            {
                link
            }
            _ => {
                return Err(fail(
                    Code::Name,
                    "the folder for pictures is somewhere else",
                ));
            }
        };
        let to = names::inside(root, &path)?;
        if to.exists() {
            continue;
        }
        match files::patiently(|| files::move_new(tmp, &to)) {
            Ok(()) => return Ok(link.to_string()),
            // Somebody else was first.
            Err(_) if to.exists() => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(fail(Code::Taken, "too many pictures from one day"))
}

/// A reference in the way it was written: from the note's folder, a name alone, or a path from the top.
fn write_link(written: &str, to: &str, me: &str, relative: bool, names: &Names) -> String {
    let ending = if key(written).ends_with(".md") {
        ".md"
    } else {
        ""
    };
    if !relative {
        let leaf = names::leaf(to);
        let short = !written.contains('/') && names.leads_now(leaf) == Some(to);
        return format!("{}{ending}", if short { leaf } else { to });
    }
    let from: Vec<&str> = me.split('/').collect();
    let from = &from[..from.len() - 1];
    let path: Vec<&str> = to.split('/').collect();
    let same = from
        .iter()
        .zip(&path[..path.len() - 1])
        .take_while(|(a, b)| key(a) == key(b))
        .count();
    let up = vec![".."; from.len() - same];
    let all: Vec<String> = up.iter().chain(&path[same..]).map(|p| escape(p)).collect();
    let dot = if written.starts_with("./") && same == from.len() {
        "./"
    } else {
        ""
    };
    format!("{dot}{}{ending}", all.join("/"))
}

/// What would end a Markdown link too early, or be read as something else.
fn escape(part: &str) -> String {
    let mut out = String::with_capacity(part.len());
    for c in part.chars() {
        match c {
            ' ' | '(' | ')' | '%' | '#' | '?' | '<' | '>' | '[' | ']' | '"' => {
                out.push_str(&format!("%{:02X}", c as u32))
            }
            _ => out.push(c),
        }
    }
    out
}

/// A file name from a title: what names cannot have becomes a space.
fn file_name(title: &str) -> String {
    let odd = |c: char| c.is_control() || "<>:\"/\\|?*[]#^".contains(c);
    let clean: String = title
        .chars()
        .map(|c| if odd(c) { ' ' } else { c })
        .collect();
    let mut name = String::new();
    for word in clean.split_whitespace() {
        // Room for " 2", and for letters that take two units.
        if name.encode_utf16().count() + word.encode_utf16().count() > 80 {
            break;
        }
        if !name.is_empty() {
            name.push(' ');
        }
        name.push_str(word);
    }
    if name.is_empty() {
        name = clean.trim().chars().take(40).collect();
    }
    let name = name
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' ']);
    if name.is_empty() {
        return "Untitled".into();
    }
    if names::check(name).is_ok() && !names::own(&names::path(name)) {
        return name.into();
    }
    // CON, NUL and the like.
    format!("Note {name}")
}

/// Adds `date:` to the front matter, which is made if there is none.
fn with_date(text: &str, day: &str) -> String {
    let end = if text.split('\n').next().is_some_and(|l| l.ends_with('\r')) {
        "\r\n"
    } else {
        "\n"
    };
    if let Some((first, rest)) = text.split_once('\n')
        && first.trim_end() == "---"
    {
        let more = format!("{first}\ndate: {day}{end}{rest}");
        // Only if it is front matter: a line of its own may also be a rule across the page.
        if format::parse("", &more, "").note.meta.contains_key("date") {
            return more;
        }
    }
    format!("---{end}date: {day}{end}---{end}{text}")
}

// ---- for the reading side

/// Every note, from what is stored: nothing is read from the folder and no text is parsed.
pub fn notes(db: &Connection) -> R<Vec<Note>> {
    let mut query =
        db.prepare_cached("SELECT info,path,head,was FROM note WHERE gone=0 ORDER BY key")?;
    let mut rows = query.query([])?;
    let mut all: Vec<(String, String, i64, Vec<String>)> = vec![];
    while let Some(row) = rows.next()? {
        let was = serde_json::from_str(row.get_ref(3)?.as_str().map_err(store::odd)?)?;
        all.push((row.get(0)?, row.get(1)?, row.get(2)?, was));
    }
    let names = Names::of(all.iter().map(|(_, path, _, was)| (&**path, &**was)));
    let notes = all.iter().filter(|(_, path, ..)| !names::own(path));
    notes
        .map(|(info, path, head, was)| fill(info, path, *head, was, &names))
        .collect()
}

/// The texts in the order asked for, and the ids of those that have not been read yet.
pub fn texts(db: &Connection, ids: &[String]) -> R<(Vec<Option<Text>>, Vec<String>)> {
    if ids.len() > 1000 {
        return Err(fail(Code::Big, "at most 1,000 notes at once"));
    }
    let mut query = db.prepare_cached(
        "SELECT path,head,content,info->>'problem' FROM note WHERE key=? AND gone=0",
    )?;
    let (mut all, mut unread) = (vec![], vec![]);
    for asked in ids {
        let row: Option<(String, i64, Vec<u8>, String)> = query
            .query_row([key(&names::path(asked))], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?;
        let mut text = None;
        if let Some((path, head, content, problem)) = row {
            if problem.is_empty() && head > 0 {
                let decoded = encoding::decode(&content);
                text = decoded.map(|(text, _)| Text {
                    id: id(&path).into(),
                    head,
                    text,
                });
            } else if matches!(&*problem, "" | "cloud" | "refused") {
                unread.push(asked.clone());
            }
        }
        all.push(text);
    }
    Ok((all, unread))
}

pub fn questions(db: &Connection) -> R<Vec<Question>> {
    let names = Names::load(db)?;
    let mut query = db.prepare_cached(
        "SELECT q.id,n.path,q.info FROM question q JOIN note n ON n.id=q.note WHERE q.gone=0 AND n.gone=0
         ORDER BY n.key, q.info->>'$.at[0]', q.id",
    )?;
    let mut rows = query.query([])?;
    let mut all = vec![];
    while let Some(row) = rows.next()? {
        let mut question: Question = serde_json::from_str(&row.get::<_, String>(2)?)?;
        question.id = row.get::<_, i64>(0)?.to_string();
        question.note = id(&row.get::<_, String>(1)?).into();
        question.near = names.resolve_all(&question.near, "");
        all.push(question);
    }
    Ok(all)
}

#[cfg(test)]
#[path = "edit_test.rs"]
mod tests;
