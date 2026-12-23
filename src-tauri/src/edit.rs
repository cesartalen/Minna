//! What the page asks of the notes: write, create, rename, remove, and the lists it starts from.
//! `seq` in the answers is filled in by `commands.rs`.

use crate::{
    files::{self, Encoding},
    format,
    look::is_away,
    names::{self, Names, id, key},
    notes::{Author, Outcome, Put, State, fill},
    store::{self, Core, Row},
    types::{Code, Note, Part, Problem, Question, R, Renamed, Saved, Text, Unsaved, fail},
};
use rusqlite::{Connection, OptionalExtension};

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
            Some(row) => files::decode(&self.state(row.id)?.0.content).map(|d| d.0),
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
        if text.len() as u64 > files::LIMIT {
            return Err(fail(Code::Big, "a note may be 4 MB").about(id));
        }
        let path = names::path(id);
        let row = match self.known(id) {
            Ok(row) => row,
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
        let (old, how) = files::decode(&now.content).unwrap_or((String::new(), Encoding::Utf8));
        if old == text && row.head > 0 {
            self.within(|c| c.saved(&row.path, 0, &now.content))?;
            return self.done(row.id, head, head);
        }
        let content = files::encode(text, how);
        if content.len() as u64 > files::LIMIT {
            return Err(fail(Code::Big, "a note may be 4 MB").about(id));
        }
        if head != base || row.head == 0 {
            self.hold(&row.path, Some(&now.content), &content, true)?;
            return self.conflict(id, &row.path);
        }
        let to = State {
            content,
            ..now.clone()
        };
        let put = Put {
            note: Some(row.id),
            base,
            to: &to,
            author: Author::User,
            part_of: None,
            undoes: None,
        };
        let result = self.put(put);
        if result.as_ref().is_err_and(is_away) {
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
        let to = State {
            path: path.into(),
            gone: false,
            content: text.as_bytes().to_vec(),
        };
        let note = self.gone(path)?;
        let base = self.head(note)?;
        let put = Put {
            note,
            base,
            to: &to,
            author: Author::User,
            part_of: None,
            undoes: None,
        };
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
        if !begins_with_day(&name) && !parsed.meta.contains_key("date") {
            let today = store::day(&self.db, self.now() / 1000)?;
            text = with_date(&text, &today);
        }
        if text.len() as u64 > files::LIMIT {
            return Err(fail(Code::Big, "a note may be 4 MB"));
        }
        for n in 1..10_000 {
            let path = names::path(&at(n));
            if self.files.contains_key(&key(&path)) {
                continue;
            }
            // Always a note of its own: one that was here before and is gone keeps its own history.
            let to = State {
                path,
                gone: false,
                content: text.clone().into_bytes(),
            };
            let put = Put {
                note: None,
                base: 0,
                to: &to,
                author: Author::User,
                part_of: None,
                undoes: None,
            };
            if let Outcome::Done(version) = self.put(put)? {
                // If this was a kept text, it is a note now.
                self.db
                    .execute("DELETE FROM unsaved WHERE content=?", [sent.as_bytes()])?;
                return self.done(self.note_of(version)?, version, 0);
            }
        }
        Err(fail(Code::Taken, "too many notes with this name").about(&at(1)))
    }

    /// The person said no to a text that was kept.
    pub fn forget(&mut self, kept: &str) -> R<()> {
        let row: i64 = kept
            .parse()
            .map_err(|_| fail(Code::Missing, "no such text"))?;
        self.db.execute("DELETE FROM unsaved WHERE id=?", [row])?;
        self.told.retain(|_, r| *r != row);
        Ok(())
    }

    pub fn set_parts(&mut self, base: i64, list: &[Part]) -> R<Saved> {
        const PARTS: &str = ".minna/parts";
        let old = match self.row(PARTS).map(|r| r.id) {
            Some(note) => {
                files::decode(&self.state(note)?.0.content).map_or(String::new(), |d| d.0)
            }
            None => String::new(),
        };
        self.write(PARTS, base, &format::write_parts(&old, list))
    }

    /// Err(Saved): somebody else was first. Ok: the change, for `undo`.
    pub fn remove(&mut self, id: &str, base: i64) -> R<Result<String, Saved>> {
        let row = self.known(id)?;
        let (now, _) = self.state(row.id)?;
        let to = State { gone: true, ..now };
        let put = Put {
            note: Some(row.id),
            base,
            to: &to,
            author: Author::User,
            part_of: None,
            undoes: None,
        };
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
        let put = Put {
            note: Some(row.id),
            base: head,
            to: &to,
            author: Author::User,
            part_of: None,
            undoes: None,
        };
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
            .map(|r| (r.id, id(&r.path).to_string()))
            .collect();
        others.sort_by(|a, b| a.1.cmp(&b.1));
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
        let Some((text, how)) = files::decode(&now.content) else {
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
                    && self.root.join(link.to.replace('/', "\\")).exists() =>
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
            content: files::encode(&out, how),
            ..now
        };
        let put = Put {
            note: Some(note),
            base: head,
            to: &to,
            author: Author::User,
            part_of: Some(change),
            undoes: None,
        };
        let saved = self.put(put)?;
        if matches!(saved, Outcome::Conflict) {
            // This text was ours, not the person's: nothing to offer them.
            if let Some(row) = self.told.remove(&key(&to.path)) {
                self.db.execute("DELETE FROM unsaved WHERE id=?", [row])?;
            }
        }
        Ok(Some(matches!(saved, Outcome::Done(_))))
    }
}

/// A reference in the way it was written: from the note's folder, a name alone, or a path from the top.
fn write_link(written: &str, to: &str, me: &str, relative: bool, names: &Names) -> String {
    let ending = if key(written).ends_with(".md") {
        ".md"
    } else {
        ""
    };
    if !relative {
        let leaf = to.rsplit('/').next().unwrap_or(to);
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

fn begins_with_day(name: &str) -> bool {
    let day = name.as_bytes().get(..10);
    let digit = |(i, b): (usize, &u8)| {
        if i == 4 || i == 7 {
            *b == b'-'
        } else {
            b.is_ascii_digit()
        }
    };
    day.is_some_and(|d| d.iter().enumerate().all(digit))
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
    let names = Names::load(db)?;
    let mut query =
        db.prepare_cached("SELECT info,path,head,was FROM note WHERE gone=0 ORDER BY key")?;
    let mut rows = query.query([])?;
    let mut all = vec![];
    while let Some(row) = rows.next()? {
        let (info, path, was): (String, String, String) = (row.get(0)?, row.get(1)?, row.get(3)?);
        if !names::own(&path) {
            all.push(fill(&info, &path, row.get(2)?, &was, &names)?);
        }
    }
    Ok(all)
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
                let decoded = files::decode(&content);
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

/// Texts that were typed but could not be saved, oldest first.
pub fn unsaved(db: &Connection) -> R<Vec<Unsaved>> {
    let names = Names::load(db)?;
    let mut query =
        db.prepare_cached("SELECT id,path,base IS NULL,content,at FROM unsaved ORDER BY id")?;
    let mut rows = query.query([])?;
    let mut all = vec![];
    while let Some(row) = rows.next()? {
        let path: String = row.get(1)?;
        let id = id(&path);
        let new: bool = row.get(2)?;
        let content: Vec<u8> = row.get(3)?;
        all.push(Unsaved {
            key: row.get::<_, i64>(0)?.to_string(),
            id: (!new).then(|| names.resolve(id).unwrap_or(id).to_string()),
            text: files::decode(&content)
                .map_or_else(|| String::from_utf8_lossy(&content).into_owned(), |d| d.0),
            at: row.get(4)?,
        });
    }
    Ok(all)
}

#[cfg(test)]
#[path = "edit_test.rs"]
mod tests;
