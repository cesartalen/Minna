//! Notes and their versions: recording, saving, recovery, looking at the folder, create, rename, remove.

use crate::{
    store::Core,
    types::{Code, R, fail},
};

/// What a note is, or was, at one version.
#[derive(Clone, Debug, PartialEq)]
pub struct State {
    pub path: String,
    pub gone: bool,
    /// Exact bytes. A gone note keeps its last text. `files::decode` gives the text.
    pub content: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Author {
    User,
    Outside,
    Undo,
    Found,
}

/// One change made here.
pub struct Put<'a> {
    /// None: a new note.
    pub note: Option<i64>,
    /// The head it is based on.
    pub base: i64,
    pub to: &'a State,
    pub author: Author,
    /// The change this belongs to, when one change has several parts: the first part's `change_of`. None: a change of its own.
    pub part_of: Option<i64>,
    /// The change this one undoes.
    pub undoes: Option<i64>,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// The new head, which is the new version's id.
    Done(i64),
    /// The note or the file is not what `base` says. What the disk holds has been recorded.
    Conflict,
    /// Another note has the name.
    Taken,
}

/// Collected during a change, turned into events by `commands.rs`.
#[derive(Default)]
pub struct Delta;

impl Core {
    /// Edits, moves, removes and brings back. The disk is checked first, and nothing unseen is overwritten.
    /// Errors (busy, full, readonly, name, folder) mean that nothing has changed.
    pub fn put(&mut self, _put: Put) -> R<Outcome> {
        Err(fail(Code::Inside, "not written yet"))
    }

    /// Records what others have done to the folder, now. Call before deciding on an undo.
    pub fn look_now(&mut self) -> R<()> {
        Ok(())
    }

    /// The state now, and its head. Also for a gone note.
    pub fn state(&self, note: i64) -> R<(State, i64)> {
        let mut query = self
            .db
            .prepare_cached("SELECT path,gone,content,head FROM note WHERE id=?")?;
        let state = query.query_row([note], |r| {
            let state = State {
                path: r.get(0)?,
                gone: r.get(1)?,
                content: r.get(2)?,
            };
            Ok((state, r.get(3)?))
        })?;
        Ok(state)
    }

    /// The change a version belongs to. Its id as text is what the page gives to `undo`.
    pub fn change_of(&self, version: i64) -> R<i64> {
        let mut query = self
            .db
            .prepare_cached("SELECT change FROM version WHERE id=?")?;
        Ok(query.query_row([version], |r| r.get(0))?)
    }
}

/// The bytes that `new` replaced: old = new[..pre] + mid + new[len-suf..].
pub fn patch<'a>(old: &'a [u8], new: &[u8]) -> (usize, usize, &'a [u8]) {
    let pre = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[pre..].iter().rev().zip(new[pre..].iter().rev());
    let suf = tail.take_while(|(a, b)| a == b).count();
    (pre, suf, &old[pre..old.len() - suf])
}

/// None: the numbers do not fit, so the history is damaged.
pub fn unpatch(new: &[u8], pre: usize, suf: usize, mid: &[u8]) -> Option<Vec<u8>> {
    let end = new.len().checked_sub(suf)?;
    Some([new.get(..pre)?, mid, &new[end..]].concat())
}

/// Things only tests set.
#[cfg(test)]
#[derive(Default)]
pub struct Test {
    /// Milliseconds since 1970, instead of the real clock.
    pub clock: Option<i64>,
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::{
        fs,
        path::{Path, PathBuf},
    };

    /// A folder of notes and a place for databases, in a new directory under `target/bench` that is removed afterwards.
    pub struct Bench {
        pub base: PathBuf,
    }

    impl Bench {
        pub fn new(name: &str) -> Bench {
            use std::sync::atomic::{AtomicU32, Ordering};
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let n = NEXT.fetch_add(1, Ordering::Relaxed);
            let base = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join(format!("target/bench/{name}-{}-{n}", std::process::id()));
            fs::create_dir_all(base.join("notes")).unwrap();
            Bench { base }
        }
        pub fn root(&self) -> PathBuf {
            self.base.join("notes")
        }
        pub fn data(&self) -> PathBuf {
            self.base.join("data")
        }
        pub fn open(&self) -> Core {
            crate::store::open(&self.data(), &self.root()).unwrap()
        }
        pub fn write(&self, path: &str, text: impl AsRef<[u8]>) {
            let full = self.root().join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, text).unwrap();
        }
        pub fn read(&self, path: &str) -> Option<String> {
            fs::read_to_string(self.root().join(path)).ok()
        }
        #[cfg(windows)]
        pub fn junction(&self, name: &str, target: &Path) {
            let tidy = |p: &Path| p.to_string_lossy().replace('/', "\\");
            let made = std::process::Command::new("cmd")
                .args([
                    "/c",
                    "mklink",
                    "/J",
                    &tidy(&self.root().join(name)),
                    &tidy(target),
                ])
                .output()
                .unwrap();
            assert!(made.status.success(), "{made:?}");
        }
        #[cfg(not(windows))]
        pub fn junction(&self, name: &str, target: &Path) {
            std::os::unix::fs::symlink(target, self.root().join(name)).unwrap();
        }
    }

    impl Drop for Bench {
        fn drop(&mut self) {
            // Kept when a test fails, to look at.
            if !std::thread::panicking() {
                let _ = fs::remove_dir_all(&self.base);
            }
        }
    }

    #[test]
    fn patches() {
        for (old, new) in [
            ("", ""),
            ("a", ""),
            ("", "a"),
            ("aaa", "aa"),
            ("abcabc", "abc"),
            ("one two", "one 2 two"),
            ("x", "y"),
        ] {
            let (pre, suf, mid) = patch(old.as_bytes(), new.as_bytes());
            assert_eq!(
                unpatch(new.as_bytes(), pre, suf, mid).unwrap(),
                old.as_bytes()
            );
        }
        assert_eq!(unpatch(b"ab", 3, 0, b""), None);
        assert_eq!(unpatch(b"ab", 0, 3, b""), None);
    }
}
