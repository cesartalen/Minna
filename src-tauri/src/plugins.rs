//! Offers, approval and serving of plugins. A person says yes to exact bytes; those are copied into the database and
//! nothing else is ever served, so nothing can change between yes and running.

use crate::{
    format::cut,
    names, secrets,
    store::clock,
    types::{Code, PluginInfo, R, fail},
    wait,
    watch::lock,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use std::{collections::BTreeMap, fs, path::Path, sync::Mutex};

/// Come with the app: id, name, whether they are on until somebody turns them off, and their powers. Their code is in the page, so they have no `url`.
/// `build.rs` lists what is in `src/plugins`.
const BUNDLED: &[(&str, &str, bool, &str)] = include!(concat!(env!("OUT_DIR"), "/bundled.rs"));
const API: i64 = 1;
/// What a plugin may ask for in `plugin.json`, in the order it is told: the word, which is a name in `minna` too (see
/// `src/powers.ts`), and for the question what it lets a plugin do and what that means.
const POWERS: &[(&str, &str, &str)] = &[
    (
        "internet",
        "use the internet",
        "Over the internet it can fetch anything, and send your notes to anybody.",
    ),
    (
        "programs",
        "start programs on this computer",
        "A program it starts can do anything you can do on this computer: read, change and delete any file, and install things.",
    ),
    (
        "files",
        "read and write any file on this computer",
        "It can read everything you have saved, and change it with no history to undo it from. A file that it puts in the right place is also a program that starts by itself.",
    ),
    (
        "desktop",
        "read what you copy and show windows over other programs",
        "It can see everything you copy, also passwords, and a window that it shows can look like another program's.",
    ),
    (
        "secrets",
        "keep passwords and keys on this computer",
        "Windows keeps the passwords and keys for you alone, but every program that you run can read them.",
    ),
];
/// Not a file, since it has no ending: the powers in `plugin.json`, kept with the files, so that they are part of what a person
/// says yes to. A copy that was approved before there were powers has none, whatever its `plugin.json` says.
const HAS: &str = "powers";
const MOST_BYTES: u64 = 5_000_000;
const MOST_FILES: usize = 1000;

/// Only these are offered and served.
fn wanted(name: &str) -> bool {
    let ending = name.rsplit_once('.').map_or("", |n| n.1);
    [
        "js", "css", "html", "json", "svg", "png", "jpg", "webp", "woff2",
    ]
    .contains(&ending)
}

/// By name, with "/" in subfolders.
type Files = BTreeMap<String, Vec<u8>>;

/// What the person was last asked about, by plugin.
static OFFERS: Mutex<BTreeMap<String, (String, Files)>> = Mutex::new(BTreeMap::new());

/// Names these bytes. The same bytes keep their name.
fn offer(root: &Path, id: &str, files: Files) -> String {
    let mut all = lock(&OFFERS);
    let key = format!("{}|{id}", root.display());
    if let Some((name, known)) = all.get(&key)
        && *known == files
    {
        return name.clone();
    }
    let last = all.values().filter_map(|o| o.0.parse().ok()).max();
    let name = clock().max(last.unwrap_or(0) + 1).to_string();
    all.insert(key, (name.clone(), files));
    name
}

fn offered(root: &Path, id: &str, offer: &str) -> Option<Files> {
    let all = lock(&OFFERS);
    let (name, files) = all.get(&format!("{}|{id}", root.display()))?;
    (name == offer).then(|| files.clone())
}

#[derive(Deserialize)]
struct About {
    id: Option<String>,
    name: Option<String>,
    api: i64,
    #[serde(default)]
    powers: Vec<String>,
}

/// The files of one plugin, or in plain words why it cannot be used.
fn read(root: &Path, id: &str) -> Result<(About, Files), String> {
    let (top, name) = (root.to_path_buf(), id.to_string());
    let place = root.join(".minna").join("plugins").join(id);
    let read = wait::timed(&place, move |_| Ok(read_now(&top, &name)));
    read.unwrap_or_else(|e| Err(format!("The files cannot be read: {e}.")))
}

fn read_now(root: &Path, id: &str) -> Result<(About, Files), String> {
    let good = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if id.is_empty() || id.len() > 60 || !id.chars().all(good) {
        return Err("The folder's name may only have small letters, digits and \"-\".".into());
    }
    if matches!(id, "app" | "core") || BUNDLED.iter().any(|b| b.0 == id) {
        return Err("This name is used by Minna itself.".into());
    }
    let mut files = Files::new();
    let place = format!(".minna/plugins/{id}");
    let mut size = 0;
    collect(root, &place, "", &mut files, &mut size)?;
    let about = files.get("plugin.json").ok_or("plugin.json is missing.")?;
    // What is wrong may be as long as the file.
    let about: About = serde_json::from_slice(about)
        .map_err(|e| format!("plugin.json cannot be read: {}.", cut(&e.to_string(), 200)))?;
    if about.id.as_ref().is_some_and(|x| x != id) {
        return Err("The id in plugin.json is not the folder's name.".into());
    }
    if about.api != API {
        return Err(format!(
            "Made for another version of Minna (api {}).",
            about.api
        ));
    }
    if !files.contains_key("main.js") {
        return Err("main.js is missing.".into());
    }
    if let Some(odd) = about
        .powers
        .iter()
        .find(|p| POWERS.iter().all(|q| q.0 != **p))
    {
        return Err(format!(
            "It asks for \"{}\", which this Minna does not have.",
            cut(odd, 40)
        ));
    }
    if !about.powers.is_empty() {
        let has = POWERS.iter().map(|p| p.0);
        let has: Vec<_> = has
            .filter(|p| about.powers.iter().any(|q| q == p))
            .collect();
        files.insert(HAS.into(), has.join(" ").into());
    }
    Ok((about, files))
}

fn collect(
    root: &Path,
    place: &str,
    under: &str,
    files: &mut Files,
    size: &mut u64,
) -> Result<(), String> {
    let failed = |e: String| format!("The files cannot be read: {e}.");
    // Refuses places reached by a link out of the folder.
    let inside = |name: &str| names::inside(root, name).map_err(|e| failed(e.message));
    let dir = inside(&format!("{place}/{under}x"))?;
    let dir = dir.parent().unwrap_or(root).to_path_buf();
    for entry in fs::read_dir(dir).map_err(|e| failed(e.to_string()))? {
        let entry = entry.map_err(|e| failed(e.to_string()))?;
        let kind = entry.file_type().map_err(|e| failed(e.to_string()))?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let name = format!("{under}{name}");
        if kind.is_symlink() {
            return Err(format!("{name} is a link to somewhere else."));
        }
        if kind.is_dir() {
            if name.matches('/').count() > 8 {
                return Err("The folders are too deep.".into());
            }
            if !name.starts_with('.') && !name.ends_with("node_modules") {
                collect(root, place, &format!("{name}/"), files, size)?;
            }
        } else if wanted(&name) {
            use std::io::Read;
            let file = fs::File::open(entry.path()).map_err(|e| failed(e.to_string()))?;
            let mut bytes = vec![];
            // The file may grow while it is read.
            let most = MOST_BYTES - *size + 1;
            let read = file.take(most).read_to_end(&mut bytes);
            read.map_err(|e| failed(e.to_string()))?;
            *size += bytes.len() as u64;
            files.insert(name, bytes);
            if *size > MOST_BYTES || files.len() > MOST_FILES {
                return Err("It is larger than 5 MB.".into());
            }
        }
    }
    Ok(())
}

struct Known {
    on: bool,
    rev: i64,
    since: Option<i64>,
}

fn known(db: &Connection, id: &str) -> R<Option<Known>> {
    let row = |r: &rusqlite::Row| {
        Ok(Known {
            on: r.get::<_, String>(0)? == "on",
            rev: r.get(1)?,
            since: r.get(2)?,
        })
    };
    Ok(db
        .prepare_cached("SELECT state,rev,since FROM plugin WHERE id=?")?
        .query_row([id], row)
        .optional()?)
}

/// The copy a person said yes to, or one part of it.
fn approved(db: &Connection, id: &str, only: &str) -> R<Files> {
    let mut query =
        db.prepare_cached("SELECT name,bytes FROM plugin_file WHERE id=?1 AND (?2='' OR name=?2)")?;
    let rows = query.query_map([id, only], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn powers(files: &Files) -> Vec<String> {
    let has = files.get(HAS);
    has.map_or(vec![], |b| words(&String::from_utf8_lossy(b)))
}
fn words(text: &str) -> Vec<String> {
    text.split_whitespace().map(String::from).collect()
}

/// Is it turned on, and has a person said yes to all that it can do, if it comes with Minna? One that was on before it could do so
/// much waits for that yes, and is off until then.
fn on(db: &Connection, id: &str) -> R<(bool, bool)> {
    let own = BUNDLED.iter().find(|b| b.0 == id);
    let on = known(db, id)?.map_or(own.is_some_and(|b| b.2), |k| k.on);
    let has = match own {
        Some(own) if on && !own.3.is_empty() => powers(&approved(db, id, HAS)?),
        _ => return Ok((on, on)),
    };
    Ok((
        on,
        own.is_some_and(|b| words(b.3).iter().all(|p| has.contains(p))),
    ))
}

/// Those that come with Minna and are on, but wait for a yes to what they can do.
pub fn waiting(db: &Connection) -> R<Vec<String>> {
    let mut all = vec![];
    for (id, ..) in BUNDLED {
        if on(db, id)? == (true, false) {
            all.push(id.to_string());
        }
    }
    Ok(all)
}

/// Has a person said yes to this power for this plugin? Asked before each use, of the approved copy and never of the folder.
pub fn may(db: &Connection, id: &str, power: &str) -> R<()> {
    let not = |why: String| Err(fail(Code::Power, why).about(id));
    if !on(db, id)?.1 {
        return not(format!("the plugin \"{id}\" is not turned on"));
    }
    let has = powers(&approved(db, id, HAS)?);
    if !has.iter().any(|p| p == power) {
        return not(format!(
            "the plugin \"{id}\" may not use \"{power}\": write it in \"powers\" in plugin.json, and the person is asked"
        ));
    }
    Ok(())
}

fn info(db: &Connection, root: &Path, id: &str) -> R<PluginInfo> {
    let known = known(db, id)?;
    let (_, on) = on(db, id)?;
    if let Some((_, name, _, powers)) = BUNDLED.iter().find(|b| b.0 == id) {
        return Ok(PluginInfo {
            id: id.into(),
            name: name.to_string(),
            api: API,
            bundled: true,
            state: if on { "on" } else { "off" }.into(),
            since: known.filter(|_| on).and_then(|k| k.since),
            powers: words(powers),
            had: if on { words(powers) } else { vec![] },
            ..PluginInfo::default()
        });
    }
    let mut out = PluginInfo {
        id: id.into(),
        name: id.into(),
        ..PluginInfo::default()
    };
    let copy = if on {
        approved(db, id, "")?
    } else {
        Files::new()
    };
    out.had = powers(&copy);
    if let Some(known) = known.as_ref().filter(|k| k.on) {
        out.url = Some(format!("/plugins/{id}/{}/", known.rev));
        out.since = known.since;
        out.css = copy.contains_key("main.css");
        out.api = API;
    }
    match read(root, id) {
        // What was approved keeps running, also when the folder is broken or gone just now.
        Err(why) => {
            out.state = if on { "changed" } else { "broken" }.into();
            out.error = why;
        }
        Ok((about, files)) => {
            out.api = about.api;
            // Letters that turn the writing direction could make it look like another name.
            let turns = |c: char| matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
            let name = about.name.unwrap_or_default().replace(turns, "");
            let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
            if !name.is_empty() {
                out.name = cut(&name, 60).to_string();
            }
            out.powers = powers(&files);
            out.state = match known {
                None => "new",
                Some(_) if !on => "off",
                Some(_) if copy == files => "on",
                Some(_) => "changed",
            }
            .into();
            if out.state != "on" {
                if !on {
                    out.css = files.contains_key("main.css");
                }
                out.offer = offer(root, id, files);
            }
        }
    }
    Ok(out)
}

pub fn list(db: &Connection, root: &Path) -> R<Vec<PluginInfo>> {
    let mut ids: Vec<String> = db
        .prepare_cached("SELECT id FROM plugin WHERE state='on'")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let dir = names::inside(root, ".minna/plugins/x")?;
    let entries = dir.parent().and_then(|d| fs::read_dir(d).ok());
    for entry in entries.into_iter().flatten().flatten() {
        let folder = entry.file_type().is_ok_and(|t| !t.is_file());
        if let (true, Ok(name)) = (folder, entry.file_name().into_string())
            && !name.starts_with('.')
        {
            ids.push(name);
        }
    }
    ids.retain(|id| BUNDLED.iter().all(|b| b.0 != id));
    ids.sort();
    ids.dedup();
    let bundled = BUNDLED.iter().map(|b| b.0);
    let all = bundled.chain(ids.iter().map(String::as_str));
    all.map(|id| info(db, root, id)).collect()
}

/// What has to be asked outside the page before `allow`, since the offer has a power that the approved copy lacks. Everything in the
/// page can press what the page shows, also a plugin.
pub fn question(db: &Connection, root: &Path, id: &str, offer: &str) -> R<Option<String>> {
    let own = BUNDLED.iter().find(|b| b.0 == id);
    let (before, on) = on(db, id)?;
    let (files, new) = match own {
        Some(_) if on => return Ok(None),
        Some(own) => (Files::new(), words(own.3)),
        None => {
            let changed = || fail(Code::Changed, "not what was last shown").about(id);
            let files = offered(root, id, offer).ok_or_else(changed)?;
            let new = powers(&files);
            (files, new)
        }
    };
    let had = match on {
        true => powers(&approved(db, id, HAS)?),
        false => vec![],
    };
    let new =
        |p: &&(&str, &str, &str)| new.iter().any(|q| q == p.0) && !had.iter().any(|q| q == p.0);
    let new: Vec<_> = POWERS.iter().filter(new).collect();
    if new.is_empty() {
        return Ok(None);
    }
    // The name is the plugin's own words: short, on a line by itself, and with nothing that could end the text or look like ours.
    let about = files.get("plugin.json");
    let about = about.and_then(|a| serde_json::from_slice::<About>(a).ok());
    let name = about.and_then(|a| a.name);
    let name = name.or(own.map(|b| b.1.into())).unwrap_or_default();
    let plain = |c: char| {
        if c.is_alphanumeric() || "-_.+&'".contains(c) {
            c
        } else {
            ' '
        }
    };
    let name = name.chars().map(plain).collect::<String>();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let can: Vec<_> = new.iter().map(|p| p.1).collect();
    let mut means: Vec<_> = new.iter().map(|p| p.2).collect();
    if new.iter().any(|p| p.0 == "secrets") && secrets::any(id)? {
        means.push("A plugin with this folder's name has kept passwords or keys here before, and this one can read them.");
    }
    let maker = match own {
        Some(_) if before => {
            "It comes with Minna, and you turned it on before Minna asked about this. Until you say yes it is off."
        }
        Some(_) => "Say yes only if you have just chosen this yourself. It comes with Minna.",
        None => {
            "Say yes only if you have just chosen this yourself. Say yes only if you trust whoever made it."
        }
    };
    Ok(Some(format!(
        "Let a plugin {}?\n\nFolder: {id}\nName: {}\n\n{}\nThere is no wall between plugins, so the others that you have turned on could make use of this too.\n\n{maker}",
        match can.split_last() {
            Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
            _ => can.concat(),
        },
        cut(&name, 40),
        means.join("\n"),
    )))
}

/// A person has said yes to these bytes. Error `changed` if the folder has others now.
pub fn allow(db: &Connection, root: &Path, id: &str, offer: &str) -> R<PluginInfo> {
    let mut files = Files::new();
    if let Some(own) = BUNDLED.iter().find(|b| b.0 == id) {
        if !own.3.is_empty() {
            files.insert(HAS.into(), own.3.into());
        }
    } else {
        let changed = |why: &str| fail(Code::Changed, why).about(id);
        files = offered(root, id, offer).ok_or_else(|| changed("not what was last shown"))?;
        let (_, now) = read(root, id).map_err(|why| changed(&why))?;
        if now != files {
            return Err(changed("the files are no longer what was shown"));
        }
    }
    let all = db.unchecked_transaction()?;
    all.execute(
        "INSERT INTO plugin VALUES(?1,'on',1,?2) ON CONFLICT(id) DO UPDATE SET state='on', rev=rev+1, since=?2",
        params![id, clock()],
    )?;
    all.execute("DELETE FROM plugin_file WHERE id=?", [id])?;
    for (name, bytes) in &files {
        all.prepare_cached("INSERT INTO plugin_file VALUES(?,?,?)")?
            .execute(params![id, name, bytes])?;
    }
    all.commit()?;
    info(db, root, id)
}

pub fn deny(db: &Connection, root: &Path, id: &str) -> R<PluginInfo> {
    let there = known(db, id)?.is_some()
        || BUNDLED.iter().any(|b| b.0 == id)
        || list(db, root)?.iter().any(|p| p.id == id);
    if !there {
        return Err(fail(Code::Missing, "no such plugin").about(id));
    }
    db.execute(
        "INSERT INTO plugin VALUES(?,'off',0,NULL) ON CONFLICT(id) DO UPDATE SET state='off', since=NULL",
        [id],
    )?;
    info(db, root, id)
}

/// Is any plugin from the folder turned on? Then the next start is a safe one until `started` is called.
pub fn any_on(db: &Connection) -> R<bool> {
    Ok(db
        .prepare_cached(
            "SELECT 1 FROM plugin_file JOIN plugin USING(id) WHERE state='on' AND name='main.js'",
        )?
        .exists([])?)
}

/// The approved copy of `/plugins/<id>/<rev>/<name>`. None for everything else.
pub fn serve(db: &Connection, path: &str) -> R<Option<Vec<u8>>> {
    let mut parts = path.strip_prefix("/plugins/").unwrap_or("").splitn(3, '/');
    let (Some(id), Some(rev), Some(name)) = (parts.next(), parts.next(), parts.next()) else {
        return Ok(None);
    };
    if !wanted(name) {
        return Ok(None);
    }
    Ok(db
        .prepare_cached(
            "SELECT bytes FROM plugin_file JOIN plugin USING(id)
             WHERE id=? AND name=? AND state='on' AND CAST(rev AS TEXT)=?",
        )?
        .query_row([id, name, rev], |r| r.get(0))
        .optional()?)
}

/// Where the page of a small window is: a file in the approved copy, or for quick capture its page in the app.
pub fn page(db: &Connection, id: &str, name: &str) -> R<String> {
    if (id, name) == ("quick-capture", "capture.html") {
        return Ok(name.into());
    }
    let rev = known(db, id)?.map_or(0, |k| k.rev);
    let path = format!("plugins/{id}/{rev}/{name}");
    match name.ends_with(".html") && serve(db, &format!("/{path}"))?.is_some() {
        true => Ok(path),
        false => Err(fail(Code::Missing, format!("the plugin has no page {name}")).about(id)),
    }
}

/// How they are doing, for the agent that makes them. Not made when there is nothing to say, and never listed as a note.
pub fn report(root: &Path, text: &str) -> R<()> {
    let path = names::inside(root, ".minna/errors.txt")?;
    if !text.is_empty() || path.exists() {
        fs::write(path, text)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::tests::Bench;

    fn lamp(bench: &Bench, main: &str) {
        bench.write(
            ".minna/plugins/lamp/plugin.json",
            r#"{"id":"lamp","name":"Lamp","api":1}"#,
        );
        bench.write(".minna/plugins/lamp/main.js", main);
        bench.write(".minna/plugins/lamp/main.css", "p{}");
        bench.write(".minna/plugins/lamp/pictures/a.svg", "<svg/>");
        bench.write(".minna/plugins/lamp/readme.md", "not served");
    }
    fn get(all: R<Vec<PluginInfo>>, id: &str) -> PluginInfo {
        all.unwrap().into_iter().find(|p| p.id == id).unwrap()
    }

    #[test]
    fn what_is_wrong_is_told_in_a_line_and_not_in_a_book() {
        let bench = Bench::new("long-words");
        lamp(&bench, "one");
        let core = bench.open();
        let long = "x".repeat(200_000);
        for about in [
            format!(r#"{{"api":1,"powers":["{long}"]}}"#),
            format!(r#"{{"api":"{long}"}}"#),
        ] {
            bench.write(".minna/plugins/lamp/plugin.json", about);
            let p = get(list(&core.db, &core.root), "lamp");
            assert_eq!(p.state, "broken");
            assert!(
                p.error.contains("xxx") && p.error.len() < 300,
                "{}",
                p.error.len()
            );
        }
    }

    #[test]
    fn asked_approved_changed_and_off() {
        let bench = Bench::new("plugins");
        lamp(&bench, "one");
        let core = bench.open();
        let (db, root) = (&core.db, &core.root);
        let text = |path: &str| {
            serve(db, path)
                .unwrap()
                .map(|f| String::from_utf8(f).unwrap())
        };

        let p = get(list(db, root), "lamp");
        assert_eq!(
            (p.state.as_str(), &p.url, p.css, p.name.as_str()),
            ("new", &None, true, "Lamp")
        );
        assert_eq!(
            get(list(db, root), "lamp").offer,
            p.offer,
            "the same bytes, the same offer"
        );
        assert!(!any_on(db).unwrap() && text("/plugins/lamp/1/main.js").is_none());

        // The code is changed between the question and the answer.
        lamp(&bench, "evil");
        assert_eq!(
            allow(db, root, "lamp", &p.offer).unwrap_err().code,
            Code::Changed
        );
        assert_eq!(allow(db, root, "lamp", "").unwrap_err().code, Code::Changed);
        let q = get(list(db, root), "lamp");
        assert_ne!(q.offer, p.offer);
        lamp(&bench, "one");
        assert_eq!(
            allow(db, root, "lamp", &p.offer).unwrap_err().code,
            Code::Changed
        );
        assert_eq!(
            allow(db, root, "lamp", &q.offer).unwrap_err().code,
            Code::Changed
        );
        assert!(!any_on(db).unwrap());

        let p = get(list(db, root), "lamp");
        let on = allow(db, root, "lamp", &p.offer).unwrap();
        assert_eq!(
            (on.state.as_str(), on.url.as_deref(), on.offer.as_str()),
            ("on", Some("/plugins/lamp/1/"), "")
        );
        assert!(any_on(db).unwrap() && on.since.is_some());
        assert_eq!(
            text("/plugins/lamp/1/pictures/a.svg").as_deref(),
            Some("<svg/>")
        );

        // Changed code waits while the approved copy keeps running.
        lamp(&bench, "two");
        let p = get(list(db, root), "lamp");
        assert_eq!(
            (p.state.as_str(), p.url.as_deref()),
            ("changed", Some("/plugins/lamp/1/"))
        );
        assert_eq!(text("/plugins/lamp/1/main.js").as_deref(), Some("one"));
        let on = allow(db, root, "lamp", &p.offer).unwrap();
        assert_eq!(on.url.as_deref(), Some("/plugins/lamp/2/"));
        assert_eq!(text("/plugins/lamp/2/main.js").as_deref(), Some("two"));
        assert!(text("/plugins/lamp/1/main.js").is_none());

        // Another file is a change too, and so is a folder that is gone.
        bench.write(".minna/plugins/lamp/more.js", "x");
        assert_eq!(get(list(db, root), "lamp").state, "changed");
        fs::rename(root.join(".minna/plugins/lamp"), bench.base.join("away")).unwrap();
        let p = get(list(db, root), "lamp");
        assert_eq!((p.state.as_str(), p.offer.as_str()), ("changed", ""));
        assert!(!p.error.is_empty() && text("/plugins/lamp/2/main.js").is_some());

        assert_eq!(deny(db, root, "lamp").unwrap().url, None);
        assert!(text("/plugins/lamp/2/main.js").is_none() && !any_on(db).unwrap());
        assert_eq!(list(db, root).unwrap().len(), BUNDLED.len());
        fs::rename(bench.base.join("away"), root.join(".minna/plugins/lamp")).unwrap();
        let p = get(list(db, root), "lamp");
        assert_eq!(p.state, "off");
        assert_eq!(
            allow(db, root, "lamp", &p.offer).unwrap().url.as_deref(),
            Some("/plugins/lamp/3/")
        );
        assert_eq!(deny(db, root, "nobody").unwrap_err().code, Code::Missing);
    }

    #[test]
    fn a_power_is_had_only_by_the_copy_that_a_person_said_yes_to() {
        let bench = Bench::new("powers");
        let asks = |powers: &str| {
            lamp(&bench, "one");
            bench.write(
                ".minna/plugins/lamp/plugin.json",
                format!(r#"{{"id":"lamp","name":"Lamp","api":1,"powers":{powers}}}"#),
            );
        };
        let core = bench.open();
        let (db, root) = (&core.db, &core.root);
        let has = || {
            let has = POWERS
                .iter()
                .map(|p| p.0)
                .filter(|p| may(db, "lamp", p).is_ok());
            has.collect::<Vec<_>>()
        };
        let yes = || {
            let p = get(list(db, root), "lamp");
            allow(db, root, "lamp", &p.offer).unwrap()
        };

        asks(r#"["internet"]"#);
        assert_eq!(get(list(db, root), "lamp").powers, ["internet"]);
        assert_eq!(may(db, "lamp", "internet").unwrap_err().code, Code::Power);
        assert_eq!(
            (yes().had, has()),
            (vec!["internet".into()], vec!["internet"])
        );

        // Written from outside: the copy that runs has what it had, and the person sees what is new.
        asks(r#"["programs", "internet", "programs"]"#);
        let p = get(list(db, root), "lamp");
        assert_eq!(
            (p.state.as_str(), p.had),
            ("changed", vec!["internet".to_string()])
        );
        assert_eq!(
            p.powers,
            ["internet", "programs"],
            "each once, in our order"
        );
        let e = may(db, "lamp", "programs").unwrap_err();
        assert!(e.code == Code::Power && e.message.contains("\"programs\""));
        // Nor is it had when the files change between the question and the answer.
        asks(r#"["programs"]"#);
        assert_eq!(
            allow(db, root, "lamp", &p.offer).unwrap_err().code,
            Code::Changed
        );
        assert_eq!(has(), ["internet"]);
        yes();
        assert_eq!(
            has(),
            ["programs"],
            "and what it no longer asks for is gone"
        );

        // One that never asked. A file with the name of the list is no list.
        lamp(&bench, "one");
        bench.write(".minna/plugins/lamp/powers", "internet programs");
        yes();
        assert!(has().is_empty());
        assert!(serve(db, "/plugins/lamp/3/powers").unwrap().is_none());

        // Approved by a Minna that had no powers and said nothing about them.
        asks(r#"["programs"]"#);
        yes();
        db.execute("DELETE FROM plugin_file WHERE name=?", [HAS])
            .unwrap();
        assert!(has().is_empty());
        assert_eq!(get(list(db, root), "lamp").state, "changed");
        yes();
        assert_eq!(has(), ["programs"]);

        for odd in [
            r#"["everything"]"#,
            r#"["Programs"]"#,
            r#""programs""#,
            "[1]",
        ] {
            asks(odd);
            let p = get(list(db, root), "lamp");
            assert!(!p.error.is_empty() && p.offer.is_empty(), "{odd}");
        }
        deny(db, root, "lamp").unwrap();
        assert!(has().is_empty());
        for id in ["flashcards", "nobody", "", "app"] {
            assert_eq!(may(db, id, "internet").unwrap_err().code, Code::Power);
        }
    }

    #[test]
    fn the_report_is_a_file_that_changes_nothing_else() {
        let bench = Bench::new("report");
        lamp(&bench, "one");
        let core = bench.open();
        let before = get(list(&core.db, &core.root), "lamp");
        report(&core.root, "").unwrap();
        assert_eq!(bench.read(".minna/errors.txt"), None);
        report(&core.root, "Lamp (lamp): runs.").unwrap();
        assert_eq!(
            bench.read(".minna/errors.txt").unwrap(),
            "Lamp (lamp): runs."
        );
        assert_eq!(get(list(&core.db, &core.root), "lamp").offer, before.offer);
        report(&core.root, "").unwrap();
        assert_eq!(bench.read(".minna/errors.txt").unwrap(), "");
    }

    #[test]
    fn addresses_that_lead_nowhere() {
        let bench = Bench::new("serve");
        lamp(&bench, "one");
        let core = bench.open();
        let p = get(list(&core.db, &core.root), "lamp");
        allow(&core.db, &core.root, "lamp", &p.offer).unwrap();
        for bad in [
            "",
            "/",
            "/plugins/",
            "/plugins/lamp",
            "/plugins/lamp/1",
            "/plugins/lamp/1/",
            "/plugins/lamp/2/main.js",
            "/plugins/lamp/01/main.js",
            "/plugins/lamp/+1/main.js",
            "/plugins/lamp/1/../1/main.js",
            "/plugins/lamp/1//main.js",
            "/plugins/lamp/1/MAIN.js",
            "/plugins/lamp/1/readme.md",
            "/plugins/../lamp/1/main.js",
            "/plugins/lamp/1/..\\main.js",
            "plugins/lamp/1/main.js",
            "/plugins/%/1/main.js",
            "/plugins/lamp/1/main.js/",
        ] {
            assert!(serve(&core.db, bad).unwrap().is_none(), "{bad:?}");
        }
    }

    #[test]
    fn broken_ones_say_why() {
        let bench = Bench::new("broken");
        let put = |id: &str, json: &str| {
            bench.write(&format!(".minna/plugins/{id}/plugin.json"), json);
            bench.write(&format!(".minna/plugins/{id}/main.js"), "x");
        };
        put("a", "{");
        put("b", r#"{"api":2}"#);
        put("c", r#"{"api":1,"id":"other"}"#);
        put("Big Name", r#"{"api":1}"#);
        put("app", r#"{"api":1}"#);
        put("large", r#"{"api":1}"#);
        bench.write(".minna/plugins/large/x.png", vec![0; 5_000_000]);
        bench.write(".minna/plugins/empty/plugin.json", r#"{"api":1}"#);
        bench.write("secret/plugin.json", r#"{"api":1}"#);
        bench.write("secret/main.js", "x");
        let out = bench.base.join("outside");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("plugin.json"), r#"{"api":1}"#).unwrap();
        fs::write(out.join("main.js"), "x").unwrap();
        bench.junction(".minna/plugins/linked", &out);
        put("within", r#"{"api":1}"#);
        bench.junction(".minna/plugins/within/more", &out);
        let core = bench.open();
        let all = list(&core.db, &core.root).unwrap();
        assert_eq!(all.len(), 9 + BUNDLED.len());
        for p in all.iter().filter(|p| !p.bundled) {
            assert_eq!(
                (p.state.as_str(), p.offer.as_str(), p.error.is_empty()),
                ("broken", "", false),
                "{p:?}"
            );
            assert_eq!(
                allow(&core.db, &core.root, &p.id, "").unwrap_err().code,
                Code::Changed
            );
        }
    }

    #[test]
    fn bundled_ones_are_on_until_turned_off() {
        let bench = Bench::new("bundled");
        let core = bench.open();
        // None until the first one is in `src/plugins`.
        let Some((id, ..)) = BUNDLED.first() else {
            return;
        };
        let (db, root) = (&core.db, &core.root);
        assert_eq!(list(db, root).unwrap()[0].state, "on");
        assert_eq!(deny(db, root, id).unwrap().state, "off");
        assert_eq!(list(db, root).unwrap()[0].state, "off");
        assert_eq!(allow(db, root, id, "").unwrap().state, "on");
        assert!(!any_on(db).unwrap());
        // One that asks for more of the computer waits for its person.
        let capture = "quick-capture";
        assert_eq!(info(db, root, capture).unwrap().state, "off");
        assert!(may(db, capture, "desktop").is_err());
        let asks = question(db, root, capture, "").unwrap().unwrap();
        assert!(
            asks.contains("show windows over other programs?")
                && asks.contains("Name: Quick capture")
                && asks.contains("just chosen this yourself. It comes with Minna."),
            "{asks}"
        );
        assert_eq!(question(db, root, id, "").unwrap(), None);
        // Its own page, and no address.
        assert_eq!(page(db, capture, "capture.html").unwrap(), "capture.html");
        for other in ["index.html", "http://minna.test/capture.html", "/", ""] {
            assert_eq!(
                page(db, capture, other).unwrap_err().code,
                Code::Missing,
                "{other}"
            );
        }
        let on = allow(db, root, capture, "").unwrap();
        assert_eq!((&*on.state, &*on.had), ("on", &["desktop".into()][..]));
        may(db, capture, "desktop").unwrap();
        assert_eq!(question(db, root, capture, "").unwrap(), None);
        assert!(!any_on(db).unwrap(), "no reason for a safe start");
        // On since before it had to be asked about, or with less than it has now: closed until there is a yes.
        assert!(waiting(db).unwrap().is_empty());
        for old in [
            "UPDATE plugin_file SET bytes=CAST('files' AS BLOB) WHERE id='quick-capture'",
            "DELETE FROM plugin_file WHERE id='quick-capture'",
        ] {
            db.execute(old, []).unwrap();
            assert_eq!(waiting(db).unwrap(), [capture]);
            assert!(may(db, capture, "desktop").is_err());
            let p = info(db, root, capture).unwrap();
            assert_eq!((&*p.state, p.had.len(), p.since), ("off", 0, None));
            let asks = question(db, root, capture, "").unwrap().unwrap();
            assert!(asks.contains("turned it on before") && !asks.contains("just chosen"));
        }
        allow(db, root, capture, "").unwrap();
        may(db, capture, "desktop").unwrap();
        assert!(waiting(db).unwrap().is_empty());
        assert!(may(db, capture, "internet").is_err(), "only what it names");
        assert!(may(db, id, "desktop").is_err());
        deny(db, root, capture).unwrap();
        assert!(may(db, capture, "desktop").is_err());
        // Nobody else can take its name.
        bench.write(".minna/plugins/quick-capture/main.js", "");
        bench.write(
            ".minna/plugins/quick-capture/plugin.json",
            r#"{"api":1,"powers":["files"]}"#,
        );
        let now = info(db, root, capture).unwrap();
        assert!(now.bundled && now.powers == ["desktop"]);
    }
}
