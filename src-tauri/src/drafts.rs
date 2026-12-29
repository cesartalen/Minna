//! What somebody has typed and that is not saved yet, as the page tells it at once and then a few times a second. It is in a file beside
//! the database, so it is there whatever goes down: the page, the browser, Minna or the computer. It goes when the page says that all
//! of it is saved. Which text is the newer one is never a guess: the page tells of what it is about to save first, so when that is done
//! only what has been told since is not saved, and here it is known from what.

use crate::{files, watch::lock};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs, io,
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
}

pub struct Drafts {
    file: PathBuf,
    all: Mutex<All>,
}

impl Drafts {
    pub fn new(data: &Path) -> Drafts {
        let file = data.join("drafts.json");
        let read = fs::read(&file).unwrap_or_default();
        let drafts = serde_json::from_slice(&read).unwrap_or_else(|e| {
            if !read.is_empty() {
                eprintln!("what was typed cannot be read: {e}");
                let _ = fs::rename(&file, data.join("drafts.bad"));
            }
            BTreeMap::new()
        });
        let all = All {
            drafts,
            ..All::default()
        };
        Drafts {
            file,
            all: Mutex::new(all),
        }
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

    /// Before the program ends.
    pub fn end(&self) {
        let all = &mut *lock(&self.all);
        if all.behind {
            let _ = self.write(all);
        }
    }

    /// Something else may hold the file for a moment.
    fn write(&self, all: &mut All) -> io::Result<()> {
        let new = self.file.with_extension("json.tmp");
        let write = || {
            fs::create_dir_all(self.file.parent().unwrap_or(Path::new("")))?;
            files::write_flushed(&new, &serde_json::to_vec(&all.drafts)?)?;
            fs::rename(&new, &self.file)
        };
        let mut done = write();
        for _ in 0..5 {
            if done.is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
            done = write();
        }
        if let Err(e) = &done {
            eprintln!("what is typed cannot be kept: {e}");
        }
        all.behind = done.is_err();
        done
    }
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
    fn a_file_that_cannot_be_read_is_kept_and_does_not_stop_the_start() {
        let bench = Bench::new("drafts-bad");
        fs::create_dir_all(bench.data()).unwrap();
        fs::write(bench.data().join("drafts.json"), "{\"a\": 1").unwrap();
        assert!(Drafts::new(&bench.data()).all().is_empty());
        assert!(bench.data().join("drafts.bad").exists());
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
        assert_eq!(drafts.all()["a"].text, "one two", "the next page gets it");
        fs::remove_dir(&new).unwrap();
        drafts.end();
        assert_eq!(Drafts::new(&bench.data()).all()["a"].text, "one two");
        tell("one two three").unwrap();
    }
}
