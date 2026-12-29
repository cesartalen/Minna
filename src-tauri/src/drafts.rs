//! What somebody has typed and that is not saved yet, as the page tells it at once and then a few times a second. It is in a file beside
//! the database, so it is there whatever goes down: the page, the browser, Minna or the computer. It goes when the page says that all
//! of it is saved. Which text is the newer one is never a guess: the page tells of what it is about to save first, so when that is done
//! only what has been told since is not saved, and here it is known from what.

use crate::{files, watch::lock};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{MapAccess, Visitor},
};
use std::{
    collections::{BTreeMap, HashMap},
    fmt, fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    /// None: it is no note yet.
    pub id: Option<String>,
    /// What the folder had when this was typed, and its `head`.
    pub base: String,
    pub text: String,
    pub folder: String,
    pub head: i64,
}

/// What was saved last with a key: the note, its head and the text.
struct Saved {
    id: String,
    head: i64,
    text: String,
    is_new: bool,
}
impl Saved {
    /// The page may not have heard of it when it told.
    fn put_in(&self, draft: &mut Draft) {
        if draft.head < self.head {
            draft.id = Some(self.id.clone());
            draft.base = self.text.clone();
            // A new one was given a date too, which the page is to read.
            draft.head = if self.is_new { 0 } else { self.head };
        }
    }
}

#[derive(Default)]
struct All {
    drafts: BTreeMap<String, Draft>,
    saved: HashMap<String, Saved>,
    told: Option<Instant>,
    /// The file does not have the last of it.
    behind: bool,
    /// Nor does the new one beside it.
    lost: bool,
    /// What the person has not been told yet.
    news: Option<String>,
}

/// Takes one after the other, so that what was read is there also when the rest cannot be. Gives whether all of it could.
struct Each<'a>(&'a mut BTreeMap<String, Draft>);
impl<'de> Visitor<'de> for Each<'_> {
    type Value = bool;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("what was typed")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<bool, A::Error> {
        let mut whole = true;
        while let Some((key, one)) = map.next_entry::<String, serde_json::Value>()? {
            match serde_json::from_value(one) {
                Ok(draft) => drop(self.0.insert(key, draft)),
                Err(_) => whole = false,
            }
        }
        Ok(whole)
    }
}
fn parse(read: &[u8]) -> (BTreeMap<String, Draft>, bool) {
    let mut drafts = BTreeMap::new();
    // Some editors put a mark first.
    let read = read.strip_prefix(b"\xef\xbb\xbf").unwrap_or(read);
    let mut from = serde_json::Deserializer::from_slice(read);
    let whole = from.deserialize_map(Each(&mut drafts)).unwrap_or(false) && from.end().is_ok();
    (drafts, whole)
}

/// So many files that could not be read are kept.
const BAD: usize = 5;
/// Where the next one goes: a new name, or that of the oldest.
fn bad(data: &Path) -> PathBuf {
    let all = (1..=BAD).map(|n| data.join(format!("drafts-{n}.bad")));
    all.min_by_key(|f| fs::metadata(f).and_then(|m| m.modified()).ok())
        .unwrap_or_default()
}

pub struct Drafts {
    file: PathBuf,
    all: Mutex<All>,
}

impl Drafts {
    pub fn new(data: &Path) -> Drafts {
        let file = data.join("drafts.json");
        let mut all = All::default();
        // One that is whole and still has this name could not take the place of the other, which is then older.
        let new = fs::read(new(&file)).map(|read| parse(&read));
        let is_new = matches!(new, Ok((_, true)));
        if let (Ok((drafts, _)), true) = (new, is_new) {
            (all.drafts, all.behind) = (drafts, true);
        } else {
            let read = files::patiently(|| fs::read(&file)).unwrap_or_default();
            let (drafts, whole) = parse(&read);
            all.drafts = drafts;
            if !whole && !read.is_empty() {
                let bad = bad(data);
                let bad = fs::write(&bad, &read).map(|_| bad);
                all.news = Some(match &bad {
                    Ok(bad) => format!(
                        "some of what you typed last could not be read. It is kept in {}",
                        bad.display()
                    ),
                    Err(_) => "some of what you typed last could not be read".into(),
                });
                // Else the file stays as it is for as long as it can.
                all.behind = bad.is_ok();
            }
        }
        let drafts = Drafts {
            file,
            all: Mutex::new(all),
        };
        drafts.end();
        drafts
    }

    /// To be told once.
    pub fn news(&self) -> Option<String> {
        lock(&self.all).news.take()
    }

    pub fn all(&self) -> BTreeMap<String, Draft> {
        lock(&self.all).drafts.clone()
    }

    /// None: all of it is saved. An error: it is only here, and not on the disk.
    pub fn tell(&self, key: String, draft: Option<Draft>) -> io::Result<()> {
        let all = &mut *lock(&self.all);
        match draft {
            Some(mut draft) => {
                if let Some(saved) = all.saved.get(&key) {
                    saved.put_in(&mut draft);
                }
                all.told = Some(Instant::now());
                all.drafts.insert(key, draft);
            }
            None => {
                all.saved.remove(&key);
                if all.drafts.remove(&key).is_none() && !all.behind {
                    return Ok(());
                }
            }
        }
        self.write(all)
    }

    /// The page told of `text`, or more than that, before it was saved in the note `id`.
    pub fn saved(&self, key: String, id: &str, head: i64, text: &str, is_new: bool) {
        let all = &mut *lock(&self.all);
        let saved = Saved {
            id: id.into(),
            head,
            text: text.into(),
            is_new,
        };
        if let Some(draft) = all.drafts.get_mut(&key) {
            saved.put_in(draft);
        }
        all.saved.insert(key, saved);
        let _ = self.write(all); // `behind` knows
    }

    /// Was somebody typing just now, and is not all of it saved? The page tells five times a second.
    pub fn typing(&self) -> bool {
        let all = lock(&self.all);
        let just = |told: Instant| told.elapsed() < Duration::from_millis(1500);
        !all.drafts.is_empty() && all.told.is_some_and(just)
    }

    /// Before the program ends, and when it begins.
    pub fn end(&self) {
        let all = &mut *lock(&self.all);
        if all.behind {
            let _ = self.write(all);
        }
    }

    /// Something else may hold the file for a moment.
    fn write(&self, all: &mut All) -> io::Result<()> {
        let new = new(&self.file);
        let kept = again(|| {
            fs::create_dir_all(self.file.parent().unwrap_or(Path::new("")))?;
            files::write_flushed(&new, &serde_json::to_vec(&all.drafts)?)
        });
        // If it cannot be put in its place, the next start finds it where it is.
        all.behind = kept.is_err() || again(|| fs::rename(&new, &self.file)).is_err();
        if let Err(e) = &kept {
            eprintln!("what is typed cannot be kept: {e}");
            if !all.lost {
                all.news = Some(format!(
                    "what you type cannot be kept on this device until it is saved. {e}"
                ));
            }
        }
        all.lost = kept.is_err();
        kept.map(|_| ())
    }
}

fn new(file: &Path) -> PathBuf {
    file.with_extension("json.tmp")
}

fn again<T>(run: impl Fn() -> io::Result<T>) -> io::Result<T> {
    let mut done = run();
    for _ in 0..5 {
        if done.is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(20));
        done = run();
    }
    done
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::tests::Bench;

    fn draft(id: Option<&str>, base: &str, text: &str, head: i64) -> Draft {
        Draft {
            id: id.map(Into::into),
            base: base.into(),
            text: text.into(),
            folder: "inbox".into(),
            head,
        }
    }

    #[test]
    fn what_was_typed_is_there_until_it_is_saved_whatever_goes_down() {
        let bench = Bench::new("drafts");
        let drafts = Drafts::new(&bench.data());
        drafts
            .tell("a".into(), Some(draft(Some("n"), "one", "one two", 3)))
            .unwrap();
        assert!(drafts.typing());
        // As after a fall, and once more before anybody has done anything about it.
        for _ in 0..2 {
            let next = Drafts::new(&bench.data());
            assert_eq!(next.all()["a"], draft(Some("n"), "one", "one two", 3));
            assert!(!next.typing());
        }
        Drafts::new(&bench.data()).tell("a".into(), None).unwrap();
        assert!(Drafts::new(&bench.data()).all().is_empty());
    }

    #[test]
    fn what_is_typed_after_a_save_goes_on_from_what_was_saved() {
        let bench = Bench::new("drafts-saved");
        let drafts = Drafts::new(&bench.data());
        let typed = |text, head| {
            let draft = draft(Some("n"), "one", text, head);
            drafts.tell("a".into(), Some(draft)).unwrap();
        };
        typed("one two", 3);
        typed("one three", 3); // while it is saved
        drafts.saved("a".into(), "n", 4, "one two", false);
        assert_eq!(
            drafts.all()["a"],
            draft(Some("n"), "one two", "one three", 4)
        );
        typed("one three four", 3); // the page has not heard of it yet
        let known = draft(Some("n"), "one two", "one three four", 4);
        assert_eq!(drafts.all()["a"], known);
        // And now it has, with what somebody else did after that.
        typed("one five", 6);
        assert_eq!(drafts.all()["a"], draft(Some("n"), "one", "one five", 6));
        assert_eq!(Drafts::new(&bench.data()).all(), drafts.all());
    }

    #[test]
    fn a_new_note_is_known_as_soon_as_it_is_made() {
        let bench = Bench::new("drafts-new");
        let drafts = Drafts::new(&bench.data());
        drafts
            .tell("a".into(), Some(draft(None, "", "Ask Al", 0)))
            .unwrap();
        drafts.saved("a".into(), "inbox/Ask Al", 1, "Ask Al", true);
        drafts
            .tell("a".into(), Some(draft(None, "", "Ask Alice", 0)))
            .unwrap();
        let known = draft(Some("inbox/Ask Al"), "Ask Al", "Ask Alice", 0);
        assert_eq!(drafts.all()["a"], known);
    }

    #[test]
    fn of_a_damaged_file_all_that_can_be_read_is_taken_and_the_file_is_kept() {
        let bench = Bench::new("drafts-bad");
        let (data, file) = (bench.data(), bench.data().join("drafts.json"));
        let drafts = Drafts::new(&data);
        for key in ["a", "b"] {
            let one = draft(Some("n"), "one", key, 3);
            drafts.tell(key.into(), Some(one)).unwrap();
        }
        let good = fs::read_to_string(&file).unwrap();
        let start = |text: &str| {
            fs::write(&file, text).unwrap();
            let next = Drafts::new(&data);
            let keys: String = next.all().into_keys().collect();
            let again = Drafts::new(&data);
            assert_eq!((again.all(), again.news()), (next.all(), None), "{text}");
            (keys, next.news())
        };
        assert_eq!(start(&format!("\u{feff}{good}")), ("ab".into(), None));
        assert_eq!(start(""), ("".into(), None));
        let odd = good.replacen('{', r#"{"0":{"id":"x"},"#, 1);
        let cut = &good[..good.len() - 40];
        let all = [&odd, cut, "{\"a\": 1", "no", &format!("{good}x")];
        for (n, (text, keys)) in all.iter().zip(["ab", "a", "", "", "ab"]).enumerate() {
            let (read, news) = start(text);
            assert_eq!(read, keys, "{text}");
            let bad = data.join(format!("drafts-{}.bad", n + 1));
            assert!(news.unwrap().contains(&*bad.to_string_lossy()));
            assert_eq!(fs::read_to_string(bad).unwrap(), *text);
        }
        // The next takes the place of the oldest.
        start("sixth");
        let first = fs::read_to_string(data.join("drafts-1.bad")).unwrap();
        assert_eq!(first, "sixth");
        assert!(!data.join("drafts-6.bad").exists());
    }

    #[cfg(windows)]
    #[test]
    fn words_that_were_erased_do_not_come_back_when_the_file_was_held() {
        use std::os::windows::fs::OpenOptionsExt;
        let bench = Bench::new("drafts-held");
        let file = bench.data().join("drafts.json");
        let drafts = Drafts::new(&bench.data());
        let tell = |text| drafts.tell("a".into(), Some(draft(Some("n"), "one", text, 3)));
        tell("one late").unwrap();
        let held = fs::File::options().read(true).share_mode(1).open(&file);
        tell("one la").unwrap();
        drafts.saved("a".into(), "n", 5, "one", false);
        drafts.tell("a".into(), None).unwrap();
        drafts.end();
        assert!(fs::read_to_string(&file).unwrap().contains("late"));
        assert!(Drafts::new(&bench.data()).all().is_empty(), "still held");
        drop(held);
        assert!(Drafts::new(&bench.data()).all().is_empty());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{}");
    }

    #[test]
    fn a_file_that_may_only_be_read_does_not_lose_what_is_typed() {
        let bench = Bench::new("drafts-readonly");
        let file = bench.data().join("drafts.json");
        let drafts = Drafts::new(&bench.data());
        let tell = |text| drafts.tell("a".into(), Some(draft(Some("n"), "one", text, 3)));
        tell("one two").unwrap();
        let may = fs::metadata(&file).unwrap().permissions();
        let mut not = may.clone();
        not.set_readonly(true);
        fs::set_permissions(&file, not).unwrap();
        tell("one two three").unwrap();
        let next = Drafts::new(&bench.data());
        assert_eq!(next.all()["a"].text, "one two three");
        assert_eq!(next.news(), None);
        let _ = fs::set_permissions(&file, may); // for the end of the test
    }

    #[test]
    fn a_new_file_that_was_never_whole_does_not_count() {
        let bench = Bench::new("drafts-half");
        let one = draft(Some("n"), "one", "one two", 3);
        Drafts::new(&bench.data())
            .tell("a".into(), Some(one))
            .unwrap();
        fs::write(bench.data().join("drafts.json.tmp"), "{\"a\":{").unwrap();
        let next = Drafts::new(&bench.data());
        assert_eq!((next.all().len(), next.news()), (1, None));
    }

    #[test]
    fn what_the_disk_does_not_take_is_said_not_to_be_kept() {
        let bench = Bench::new("drafts-none");
        let drafts = Drafts::new(&bench.data());
        let tell = |text| drafts.tell("a".into(), Some(draft(Some("n"), "one", text, 3)));
        // Nothing can be written where a folder is in the way.
        let new = bench.data().join("drafts.json.tmp");
        fs::create_dir_all(&new).unwrap();
        assert!(tell("one two").is_err());
        assert!(drafts.news().unwrap().contains("cannot be kept"));
        assert!(tell("one two").is_err());
        assert_eq!(drafts.news(), None, "once is enough");
        assert_eq!(drafts.all()["a"].text, "one two", "the next page gets it");
        fs::remove_dir(&new).unwrap();
        drafts.end();
        assert_eq!(Drafts::new(&bench.data()).all()["a"].text, "one two");
        tell("one two three").unwrap();
    }
}
