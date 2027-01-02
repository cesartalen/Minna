//! What other programs ask the page: links that begin with minna://, and `minna run` in a terminal. They wait here until the page
//! takes them, so none is lost while Minna starts or the page is loaded again.

use crate::{types::*, watch::lock};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{
        Mutex,
        mpsc::{self, RecvTimeoutError, Sender},
    },
    time::Duration,
};

/// How long a plugin may think.
const THINKING: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Call {
    pub number: u64,
    /// "" when it is from a terminal.
    pub link: String,
    pub words: Vec<String>,
}

#[derive(Default)]
struct Line {
    last: u64,
    waits: Vec<Call>,
    /// Those in a terminal who wait for an answer.
    terminals: HashMap<u64, Sender<(i32, String)>>,
}
#[derive(Default)]
pub struct Calls(Mutex<Line>);

impl Calls {
    fn add(&self, link: String, words: Vec<String>, to: Option<Sender<(i32, String)>>) -> u64 {
        let mut line = lock(&self.0);
        line.last += 1;
        let number = line.last;
        line.waits.push(Call {
            number,
            link,
            words,
        });
        line.terminals.extend(to.map(|to| (number, to)));
        number
    }
    pub fn link(&self, link: String) {
        self.add(link, vec![], None);
    }
    /// Waits for the plugin's answer. `wake` tells the page that there is something to take.
    pub fn ask(&self, words: Vec<String>, wake: impl FnOnce()) -> R<(i32, String)> {
        self.ask_for(words, wake, THINKING)
    }
    fn ask_for(&self, words: Vec<String>, wake: impl FnOnce(), most: Duration) -> R<(i32, String)> {
        let (to, told) = mpsc::channel();
        let number = self.add(String::new(), words, Some(to));
        wake();
        told.recv_timeout(most).map_err(|e| {
            let mut line = lock(&self.0);
            line.waits.retain(|c| c.number != number); // it is not done later
            line.terminals.remove(&number);
            match e {
                RecvTimeoutError::Timeout => {
                    fail(Code::Late, "It took too long. It may have been done all the same.")
                }
                RecvTimeoutError::Disconnected => fail(
                    Code::Outside,
                    "Minna's window was loaded again before it had answered. It may have been done all the same.",
                ),
            }
        })
    }
    pub fn take(&self) -> Vec<Call> {
        std::mem::take(&mut lock(&self.0).waits)
    }
    /// That whoever asked has gone is no error.
    pub fn answer(&self, number: u64, code: i32, text: String) {
        if let Some(to) = lock(&self.0).terminals.remove(&number) {
            let _ = to.send((code, text));
        }
    }
    /// The page that took them has gone, and answers none of them.
    pub fn new_page(&self) {
        let mut line = lock(&self.0);
        let Line {
            waits, terminals, ..
        } = &mut *line;
        terminals.retain(|number, _| waits.iter().any(|c| c.number == *number));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Arc, thread};

    const SOON: Duration = Duration::from_millis(50);
    const LONG: Duration = Duration::from_secs(20);

    #[test]
    fn each_gets_its_own_answer_and_a_link_waits_for_a_page() {
        let calls = Arc::new(Calls::default());
        calls.link("minna://open".into());
        calls.new_page();
        let all: Vec<_> = ["a", "b"]
            .map(|w| {
                let calls = calls.clone();
                thread::spawn(move || calls.ask_for(vec![w.into()], || {}, LONG).unwrap())
            })
            .into();
        let mut taken = vec![];
        while taken.len() < 3 {
            taken.extend(calls.take());
        }
        assert_eq!((&*taken[0].link, taken[0].words.len()), ("minna://open", 0));
        for call in taken.iter().skip(1).rev() {
            calls.answer(call.number, 0, format!("{}!", call.words[0]));
        }
        let told = all.into_iter().map(|t| t.join().unwrap().1);
        assert_eq!(told.collect::<Vec<_>>(), ["a!", "b!"]);
        calls.answer(99, 0, "nobody asked".into());
        assert_eq!(calls.take(), []);
    }

    #[test]
    fn nobody_waits_for_ever() {
        let calls = Calls::default();
        let late = calls.ask_for(vec![], || {}, SOON).unwrap_err();
        assert_eq!(late.code, Code::Late);
        assert_eq!(calls.take(), [], "it is not done later");
        let gone = calls.ask_for(
            vec![],
            || {
                calls.new_page(); // not taken yet, so the new page gets it
                assert_eq!(calls.take().len(), 1);
                calls.new_page();
            },
            LONG,
        );
        assert_eq!(gone.unwrap_err().code, Code::Outside);
    }
}
