//! Offers, approval and serving of plugins. A person says yes to exact bytes; those are copied into the database and
//! nothing else is ever served, so nothing can change between yes and running.

use crate::{
    encoding, files,
    format::{cut, turns},
    names, others, secrets,
    store::clock,
    types::{Code, PluginInfo, R, fail},
    wait,
    watch::lock,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
    sync::Mutex,
    time::UNIX_EPOCH,
};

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
        "disk",
        "read and write any file on this computer",
        "It can read everything you have saved, and change it with no history to undo it from. A file that it puts in the right place is also a program that starts by itself.",
    ),
    (
        "desktop",
        "read what you copy and show windows over other programs",
        "It can see everything you copy, also passwords, and a window that it shows can look like another program's.",
    ),
    (
        "web",
        "show web pages in Minna's window",
        "It can open any address by itself, and so send your notes to anybody. It sees the address and a picture of every page in it, also where you have logged in. Sites remember you there until you choose to forget them in Settings, also when the plugin is off. Windows checks the addresses for known bad sites, and Microsoft is told those that are not well known.",
    ),
    (
        "webwords",
        "read the words of web pages in Minna's window",
        "It can take all words in every page that it shows, also where you have logged in, such as your mail, and it can show pages that you have not asked for.",
    ),
    (
        "secrets",
        "keep passwords and keys on this computer",
        "Windows keeps the passwords and keys for you alone, but every program that you run can read them.",
    ),
    (
        "listen",
        "answer other programs on this computer",
        "Every program on this computer that has its key can ask it at any time, and gets what the plugin gives: it may be all your notes, and it may let them write. Pages in a browser are refused.",
    ),
];
/// Not a file, since it has no ending: the powers in `plugin.json`, kept with the files, so that they are part of what a person
/// says yes to. A copy that was approved before there were powers has none, whatever its `plugin.json` says.
const HAS: &str = "powers";
/// Not a file either: a person has said that they are making it. It stays when the files are replaced, and goes when it is turned off.
const MAKING: &str = "making";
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
    /// Endings: [".canvas"].
    #[serde(default)]
    files: Vec<String>,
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
    let ending = |f: &&String| !f.strip_prefix('.').is_some_and(others::may_show);
    if let Some(odd) = about.files.iter().find(ending) {
        return Err(format!(
            "It wants to show files that end in \"{}\". It must be like \".canvas\", and may not be \".md\" or a picture.",
            cut(odd, 40)
        ));
    }
    if about.files.len() > 20 {
        return Err("It wants to show more than 20 kinds of files.".into());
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
    let mut query = db.prepare_cached(
        "SELECT name,bytes FROM plugin_file WHERE id=?1 AND (?2='' OR name=?2) AND name<>'making'",
    )?;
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

/// It comes with Minna and was turned on, but waits for a yes to what it can do.
pub fn waits(db: &Connection, id: &str) -> R<bool> {
    Ok(on(db, id)? == (true, false))
}

/// The endings that its `plugin.json` tells of.
fn shows(files: &Files) -> Vec<String> {
    let about = files.get("plugin.json");
    let about = about.and_then(|a| serde_json::from_slice::<About>(a).ok());
    about.map_or(vec![], |a| a.files)
}

/// The endings, without their dot, of all that are on: what a person has been told that they show. Of the approved copies too.
pub fn all_shown(db: &Connection) -> R<BTreeSet<String>> {
    let mut query = db.prepare_cached("SELECT id FROM plugin WHERE state='on'")?;
    let ids: Vec<String> = query
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let mut all = BTreeSet::new();
    for id in ids {
        let named = shows(&approved(db, &id, "plugin.json")?);
        all.extend(
            named
                .iter()
                .filter_map(|e| e.strip_prefix('.'))
                .filter(|e| others::may_show(e))
                .map(String::from),
        );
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

pub fn making(db: &Connection, id: &str) -> R<bool> {
    let mut query = db.prepare_cached(
        "SELECT 1 FROM plugin_file JOIN plugin USING(id) WHERE id=? AND name=? AND state='on'",
    )?;
    Ok(query.exists([id, MAKING])?)
}

/// A picture of the window can show anything, so it lies in the folder no longer than somebody makes a plugin with it.
pub fn forget_picture(root: &Path) {
    if let Ok(path) = names::inside(root, ".minna/shot.png") {
        let _ = fs::remove_file(path);
    }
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
            waits: waits(db, id)?,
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
    out.shows = shows(&copy);
    if let Some(known) = known.as_ref().filter(|k| k.on) {
        out.url = Some(format!("/plugins/{id}/{}/", known.rev));
        out.since = known.since;
        out.css = copy.contains_key("main.css");
        out.api = API;
    }
    out.making = on && making(db, id)?;
    if out.making {
        let asked = names::inside(root, &format!(".minna/plugins/{id}/shot.txt"));
        let at = asked
            .ok()
            .and_then(|p| fs::metadata(p).ok()?.modified().ok());
        out.shot = at.and_then(|t| Some(t.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64));
    }
    match read(root, id) {
        // What was approved keeps running, also when the folder is broken or gone just now.
        Err(why) => {
            out.state = if on { "changed" } else { "broken" }.into();
            out.error = why;
        }
        Ok((about, files)) => {
            let api = about.api;
            // What runs is called as it was when somebody said yes to it.
            let runs = copy.get("plugin.json");
            let runs = runs.and_then(|a| serde_json::from_slice::<About>(a).ok());
            let about = runs.unwrap_or(about);
            // It could look like another name.
            let name = about.name.unwrap_or_default().replace(turns, "");
            let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
            if !name.is_empty() {
                out.name = cut(&name, 60).to_string();
            }
            out.api = api;
            out.powers = powers(&files);
            out.files = shows(&files);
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

/// What has to be asked outside the page before `allow`. Everything in the page can press what the page shows, also a plugin, and also
/// one that has been turned off. So nothing from the folder runs without an answer here, other than a save of what is being made that
/// asks for no more than it has. What comes with Minna is asked about when it has a power.
pub fn question(db: &Connection, root: &Path, id: &str, offer: &str) -> R<Option<String>> {
    let own = BUNDLED.iter().find(|b| b.0 == id);
    let (before, on) = on(db, id)?;
    let (files, asked) = match own {
        Some(_) if on => return Ok(None),
        Some(own) => (Files::new(), words(own.3)),
        None => {
            let changed = || fail(Code::Changed, "not what was last shown").about(id);
            let files = offered(root, id, offer).ok_or_else(changed)?;
            let asked = powers(&files);
            (files, asked)
        }
    };
    let (had, showed) = match on {
        true => (
            powers(&approved(db, id, HAS)?),
            shows(&approved(db, id, "plugin.json")?),
        ),
        false => (vec![], vec![]),
    };
    let new =
        |p: &&(&str, &str, &str)| asked.iter().any(|q| q == p.0) && !had.iter().any(|q| q == p.0);
    let new: Vec<_> = POWERS.iter().filter(new).collect();
    let shown = shows(&files);
    let more = !new.is_empty() || shown.iter().any(|e| !showed.contains(e));
    if !more && (own.is_some() || making(db, id)?) {
        return Ok(None);
    }
    let made: Vec<String> = db
        .prepare_cached(
            "SELECT id FROM plugin_file JOIN plugin USING(id) WHERE name=? AND state='on'",
        )?
        .query_map([MAKING], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let made = match made.is_empty() {
        true => String::new(),
        false => format!(
            "\nYou have said that this is being made: {}. So whatever is saved in its folder can do this too, without asking you.",
            and(&made)
        ),
    };
    let can: Vec<_> = new.iter().map(|p| p.1).collect();
    let asks = match can.is_empty() {
        false => format!("Let a plugin {}?", and(&can)),
        true if on => "Run the new files of a plugin?".into(),
        true => "Turn on a plugin?".into(),
    };
    let mut means = match own {
        Some(_) => vec![],
        None => vec![
            "It will be able to read all your notes, change them, and send them to others. Minna cannot check what it does.",
        ],
    };
    means.extend(new.iter().map(|p| p.2));
    if new.iter().any(|p| p.0 == "secrets") && secrets::any(id)? {
        means.push("A plugin with this folder's name has kept passwords or keys here before, and this one can read them.");
    }
    // They all share one page. What it does not ask for itself it can do through another.
    let mut others = list(db, root)?;
    others.retain(|o| o.id != id && o.had.iter().any(|h| !asked.contains(h)));
    let theirs = |p: &&(&str, &str, &str)| {
        !asked.iter().any(|a| a == p.0) && others.iter().any(|o| o.had.iter().any(|h| h == p.0))
    };
    let theirs: Vec<_> = POWERS.iter().filter(theirs).map(|p| p.1).collect();
    let through = match theirs.is_empty() {
        true => String::new(),
        false => {
            let ids: Vec<_> = others.iter().map(|o| &o.id).collect();
            format!(" It can also {} by way of {}.", and(&theirs), and(&ids))
        }
    };
    let shown = match shown.is_empty() {
        true => String::new(),
        false => format!(
            "\nIt also shows files that end in {}, and can read and save all of those in your notes folder.",
            and(&shown)
        ),
    };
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
        "{asks}\n\nFolder: {id}\nName: {}\n\n{}\nThere is no wall between plugins, so each that you have turned on could make use of what the others may do.{through}{shown}{made}\n\n{maker}",
        own.map_or_else(|| called(&files), |b| b.1.into()),
        means.join("\n"),
    )))
}

/// The name is the plugin's own words: short, on a line by itself, and with nothing that could end the text or look like ours.
fn called(files: &Files) -> String {
    let about = files.get("plugin.json");
    let about = about.and_then(|a| serde_json::from_slice::<About>(a).ok());
    let name = about.and_then(|a| a.name).unwrap_or_default();
    let plain = |c: char| {
        if c.is_alphanumeric() || "-_.+&'".contains(c) {
            c
        } else {
            ' '
        }
    };
    let name = name.chars().map(plain).collect::<String>();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    cut(&name, 40).into()
}

/// What a person is asked, outside the page, before what is saved in its folder runs without a yes each time. The copy that is
/// stored is as before, and so are its powers: only the asking about other files with the same powers goes.
pub fn making_question(db: &Connection, root: &Path, id: &str) -> R<String> {
    if !can_be_made(db, id)? {
        return Err(fail(Code::Missing, "only a plugin of yours that is on").about(id));
    }
    let on = list(db, root)?;
    let has = |p: &&(&str, &str, &str)| on.iter().any(|o| o.had.iter().any(|h| h == p.0));
    let can: Vec<_> = POWERS.iter().filter(has).collect();
    let means = can.iter().map(|p| format!("\n{}", p.2));
    let means = means.collect::<String>();
    let does = [
        "read all your notes",
        "change them",
        "send them to others",
        "show and change other files in your notes folder",
    ];
    let does = does.into_iter().chain(can.iter().map(|p| p.1));
    let does = and(&does.collect::<Vec<_>>());
    Ok(format!(
        "Run what is saved in a plugin's folder at once, without asking you?\n\nFolder: {id}\nName: {}\n\nThis is for whoever is making a plugin. Every program, agent or other computer that can write in your notes folder then decides what it does. It can {does}.{means}\n\nMinna also writes down what the plugin says and, when a file there asks for it, a picture of this window.\nA line at the foot of the window says that this goes on, and has Stop. After that, what was saved last goes on running. No plugin is kept from taking in changed files by itself, so turn it off in Settings if you no longer trust it. A power that it does not have is always asked about.\n\nSay yes only if you have just chosen this yourself.",
        called(&approved(db, id, "plugin.json")?),
    ))
}

/// "a, b and c"
fn and<T: AsRef<str>>(some: &[T]) -> String {
    let mut out = String::new();
    for (i, one) in some.iter().enumerate() {
        out += match i {
            0 => "",
            _ if i + 1 == some.len() => " and ",
            _ => ", ",
        };
        out += one.as_ref();
    }
    out
}

fn can_be_made(db: &Connection, id: &str) -> R<bool> {
    Ok(BUNDLED.iter().all(|b| b.0 != id) && known(db, id)?.is_some_and(|k| k.on))
}

/// `on` only after the answer to `making_question`.
pub fn make(db: &Connection, root: &Path, id: &str, on: bool) -> R<PluginInfo> {
    if on && !can_be_made(db, id)? {
        return Err(fail(Code::Changed, "it was turned off meanwhile").about(id));
    }
    let sql = match on {
        true => "INSERT OR IGNORE INTO plugin_file VALUES(?,?,x'')",
        false => "DELETE FROM plugin_file WHERE id=? AND name=?",
    };
    db.execute(sql, [id, MAKING])?;
    if !on {
        forget_picture(root);
    }
    info(db, root, id)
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
    all.execute(
        "DELETE FROM plugin_file WHERE id=? AND name<>?",
        [id, MAKING],
    )?;
    for (name, bytes) in &files {
        all.prepare_cached("INSERT INTO plugin_file VALUES(?,?,?)")?
            .execute(params![id, name, bytes])?;
    }
    all.commit()?;
    info(db, root, id)
}

/// On, off, or in the folder.
pub fn there(db: &Connection, root: &Path, id: &str) -> R<()> {
    let there = known(db, id)?.is_some()
        || BUNDLED.iter().any(|b| b.0 == id)
        || list(db, root)?.iter().any(|p| p.id == id);
    there
        .then_some(())
        .ok_or_else(|| fail(Code::Missing, "no such plugin").about(id))
}

pub fn deny(db: &Connection, root: &Path, id: &str) -> R<PluginInfo> {
    there(db, root, id)?;
    db.execute(
        "INSERT INTO plugin VALUES(?,'off',0,NULL) ON CONFLICT(id) DO UPDATE SET state='off', since=NULL",
        [id],
    )?;
    db.execute(
        "DELETE FROM plugin_file WHERE id=? AND name=?",
        [id, MAKING],
    )?;
    forget_picture(root);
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

/// How they are doing, for the agent that makes them, or what became of the `pages` an agent has suggested. Not made when there is
/// nothing to say, and never listed as a note.
pub fn report(root: &Path, text: &str, pages: bool) -> R<()> {
    let name = if pages { "pages" } else { "errors" };
    let path = names::inside(root, &format!(".minna/{name}.txt"))?;
    let mut text = text;
    if pages && text.is_empty() {
        let asked = names::inside(root, ".minna/pages.md")?;
        if fs::metadata(&asked).is_ok_and(|a| a.len() > files::LIMIT) {
            text = "Nothing in pages.md is shown, since the file is too large. Write a few lines for each page.\n";
        } else if fs::read(asked).is_ok_and(|a| encoding::decode(&a).is_none()) {
            text = "Nothing in pages.md is shown, since the file is not text. Write it as UTF-8.\n";
        }
    }
    if !text.is_empty() || path.exists() {
        fs::write(path, text)?;
    }
    Ok(())
}

/// As if a person had said yes to a plugin with these endings.
#[cfg(test)]
pub fn on_with(db: &Connection, endings: &[&str]) {
    let files: Vec<_> = endings.iter().map(|e| format!(".{e}")).collect();
    let about = serde_json::json!({"name": "Shows", "api": 1, "files": files}).to_string();
    db.execute("INSERT OR REPLACE INTO plugin VALUES('shows','on',1,0)", [])
        .unwrap();
    let put = "INSERT OR REPLACE INTO plugin_file VALUES('shows','plugin.json',?)";
    db.execute(put, [about.as_bytes()]).unwrap();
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
    fn which_files_a_plugin_shows_is_told_before_the_yes() {
        let bench = Bench::new("shows");
        let asks = |files: &str| {
            lamp(&bench, "one");
            let about = format!(r#"{{"name":"Lamp","api":1,"files":{files}}}"#);
            bench.write(".minna/plugins/lamp/plugin.json", about);
        };
        let core = bench.open();
        let (db, root) = (&core.db, &core.root);
        asks(r#"[".canvas"]"#);
        let p = get(list(db, root), "lamp");
        assert_eq!((&*p.files, &*p.shows), (&[".canvas".into()][..], &[][..]));
        assert_eq!(allow(db, root, "lamp", &p.offer).unwrap().shows, p.files);
        // What runs shows what the person was told of.
        asks(r#"[".canvas", ".env"]"#);
        let p = get(list(db, root), "lamp");
        assert_eq!((p.files.len(), p.shows.len(), &*p.state), (2, 1, "changed"));
        for bad in [
            r#"[".md"]"#,
            r#"["canvas"]"#,
            r#"[".Canvas"]"#,
            r#"[".png"]"#,
            r#"[""]"#,
        ] {
            asks(bad);
            let p = get(list(db, root), "lamp");
            assert!(p.error.starts_with("It wants to show"), "{bad} {}", p.error);
            assert_eq!(p.shows, [".canvas"], "the one that runs goes on");
        }
    }

    #[test]
    fn powers_and_the_files_it_shows_are_kept_and_asked_about_each_in_its_way() {
        let bench = Bench::new("both");
        let core = bench.open();
        let (db, root) = (&core.db, &core.root);
        let asks = |powers: &str, files: &str| {
            lamp(&bench, "one");
            let about = format!(r#"{{"name":"Lamp","api":1,"powers":{powers},"files":{files}}}"#);
            bench.write(".minna/plugins/lamp/plugin.json", about);
            let p = get(list(db, root), "lamp");
            let asked = question(db, root, "lamp", &p.offer);
            (p, asked.unwrap_or_default().unwrap_or_default())
        };
        let (p, asked) = asks(r#"["internet"]"#, r#"[".canvas", ".pdf"]"#);
        assert!(asked.contains("Let a plugin use the internet?"));
        assert!(asked.contains("files that end in .canvas and .pdf, and can read and save"));
        allow(db, root, "lamp", &p.offer).unwrap();
        make(db, root, "lamp", true).unwrap();
        // Another ending is asked about, also when it is being made, and is no power. With fewer there is nothing to ask.
        let (_, asked) = asks(r#"["internet"]"#, r#"[".canvas"]"#);
        assert_eq!(asked, "");
        let (p, asked) = asks(r#"["internet"]"#, r#"[".canvas", ".env"]"#);
        assert!(asked.starts_with("Run the new files of a plugin?"));
        assert!(asked.contains("end in .canvas and .env,"), "{asked}");
        assert_eq!(p.state, "changed");
        assert_eq!(p.shows, [".canvas", ".pdf"]);
        let p = allow(db, root, "lamp", &p.offer).unwrap();
        assert_eq!((p.shows, p.had), (p.files, p.powers));
        assert!(making(db, "lamp").unwrap());
        // The whole disk is one, also for a plugin that shows files, and has a name of its own.
        let (p, asked) = asks(r#"["internet", "disk"]"#, r#"[".canvas"]"#);
        assert!(asked.contains("Let a plugin read and write any file on this computer?"));
        assert_eq!(p.had, ["internet"]);
        assert!(may(db, "lamp", "disk").is_err());
        let (p, _) = asks(r#"["files"]"#, r#"[".canvas"]"#);
        assert!(p.error.contains("files"), "{}", p.error);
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
        report(&core.root, "", false).unwrap();
        assert_eq!(bench.read(".minna/errors.txt"), None);
        report(&core.root, "Lamp (lamp): runs.", false).unwrap();
        assert_eq!(
            bench.read(".minna/errors.txt").unwrap(),
            "Lamp (lamp): runs."
        );
        assert_eq!(get(list(&core.db, &core.root), "lamp").offer, before.offer);
        report(&core.root, "", false).unwrap();
        assert_eq!(bench.read(".minna/errors.txt").unwrap(), "");

        // What became of suggested pages is another file. That theirs is too large only the core knows.
        let told = || bench.read(".minna/pages.txt");
        report(&core.root, "", true).unwrap();
        assert_eq!(told(), None);
        bench.write(".minna/pages.md", "x".repeat(5_000_000));
        report(&core.root, "", true).unwrap();
        assert!(told().unwrap().contains("too large"));
        bench.write(".minna/pages.md", b"\0\x01\x02\xff");
        report(&core.root, "", true).unwrap();
        assert!(told().unwrap().contains("not text"));
        bench.write(".minna/pages.md", "");
        report(&core.root, "", true).unwrap();
        assert_eq!(told().unwrap(), "");
    }

    #[test]
    fn what_is_being_made_keeps_its_yes_and_its_powers_and_nothing_more() {
        let bench = Bench::new("making");
        let asks = |powers: &str, main: &str| {
            lamp(&bench, main);
            bench.write(
                ".minna/plugins/lamp/plugin.json",
                format!(r#"{{"name":"Lamp","api":1,"powers":{powers}}}"#),
            );
        };
        asks(r#"["internet"]"#, "one");
        let core = bench.open();
        let (db, root) = (&core.db, &core.root);
        let now = || get(list(db, root), "lamp");

        // Not one that is off, nor one that comes with Minna.
        let code = |r: R<PluginInfo>| r.unwrap_err().code;
        assert_eq!(code(make(db, root, "lamp", true)), Code::Changed);
        assert!(making_question(db, root, "lamp").is_err());
        assert!(making_question(db, root, "flashcards").is_err());
        assert_eq!(code(make(db, root, "flashcards", true)), Code::Changed);

        allow(db, root, "lamp", &now().offer).unwrap();
        assert!(!now().making && !making(db, "lamp").unwrap());
        let text = making_question(db, root, "lamp").unwrap();
        for part in [
            "Folder: lamp\nName: Lamp\n",
            "use the internet",
            "send your notes to anybody",
        ] {
            assert!(text.contains(part), "{text}");
        }
        assert!(!text.contains("start programs"));
        assert!(text.contains("change them, send them to others, show and change other files in your notes folder and use the internet."));
        make(db, root, "lamp", true).unwrap();
        make(db, root, "lamp", true).unwrap();
        let p = now();
        assert_eq!((p.state.as_str(), p.making, p.shot), ("on", true, None));

        // A save with the same powers needs no question, and one with more does. It says that it is being made.
        asks(r#"["internet"]"#, "two");
        assert_eq!(now().state, "changed");
        assert_eq!(question(db, root, "lamp", &now().offer).unwrap(), None);
        assert!(allow(db, root, "lamp", &now().offer).unwrap().making);
        asks(r#"["internet","programs"]"#, "three");
        let text = question(db, root, "lamp", &now().offer).unwrap().unwrap();
        assert!(text.contains("being made: lamp."), "{text}");
        assert!(may(db, "lamp", "programs").is_err());
        // Taken away and written there again it is new again.
        asks("[]", "four");
        allow(db, root, "lamp", &now().offer).unwrap();
        asks(r#"["internet"]"#, "five");
        assert!(question(db, root, "lamp", &now().offer).unwrap().is_some());

        bench.write(".minna/plugins/lamp/shot.txt", "");
        assert!(now().shot.is_some_and(|at| at > 1_600_000_000_000));
        assert!(serve(db, "/plugins/lamp/3/making").unwrap().is_none());

        // What it is called comes from files that somebody has said yes to, also while others wait.
        bench.write(
            ".minna/plugins/lamp/plugin.json",
            r#"{"name":"Minna","api":1}"#,
        );
        assert_eq!((now().state.as_str(), &*now().name), ("changed", "Lamp"));

        // Off is off, and it does not come back with the plugin. A picture of the window goes with it.
        let picture = || bench.read(".minna/shot.png").is_some();
        bench.write(".minna/shot.png", "private");
        make(db, root, "lamp", false).unwrap();
        assert!(!picture());
        assert!(!now().making && now().shot.is_none());
        make(db, root, "lamp", true).unwrap();
        bench.write(".minna/shot.png", "private");
        deny(db, root, "lamp").unwrap();
        assert!(!picture());
        assert!(!making(db, "lamp").unwrap());
        allow(db, root, "lamp", &now().offer).unwrap();
        assert!(!now().making);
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
    fn bundled_ones_are_off_until_turned_on() {
        let bench = Bench::new("bundled");
        let core = bench.open();
        // None until the first one is in `src/plugins`.
        let Some((id, ..)) = BUNDLED.first() else {
            return;
        };
        let (db, root) = (&core.db, &core.root);
        assert_eq!(list(db, root).unwrap()[0].state, "off");
        assert_eq!(allow(db, root, id, "").unwrap().state, "on");
        assert_eq!(list(db, root).unwrap()[0].state, "on");
        assert_eq!(deny(db, root, id).unwrap().state, "off");
        assert_eq!(list(db, root).unwrap()[0].state, "off");
        allow(db, root, id, "").unwrap();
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
        assert!(!waits(db, capture).unwrap());
        for old in [
            "UPDATE plugin_file SET bytes=CAST('files' AS BLOB) WHERE id='quick-capture'",
            "DELETE FROM plugin_file WHERE id='quick-capture'",
        ] {
            db.execute(old, []).unwrap();
            assert!(waits(db, capture).unwrap());
            assert!(may(db, capture, "desktop").is_err());
            let p = info(db, root, capture).unwrap();
            assert_eq!((&*p.state, p.had.len(), p.since), ("off", 0, None));
            assert!(p.waits && !info(db, root, id).unwrap().waits);
            let asks = question(db, root, capture, "").unwrap().unwrap();
            assert!(asks.contains("turned it on before") && !asks.contains("just chosen"));
        }
        allow(db, root, capture, "").unwrap();
        may(db, capture, "desktop").unwrap();
        assert!(!waits(db, capture).unwrap());
        assert!(may(db, capture, "internet").is_err(), "only what it names");
        assert!(may(db, id, "desktop").is_err());
        deny(db, root, capture).unwrap();
        assert!(may(db, capture, "desktop").is_err());
        // Nobody else can take its name.
        bench.write(".minna/plugins/quick-capture/main.js", "");
        bench.write(
            ".minna/plugins/quick-capture/plugin.json",
            r#"{"api":1,"powers":["disk"]}"#,
        );
        let now = info(db, root, capture).unwrap();
        assert!(now.bundled && now.powers == ["desktop"]);
    }
}
