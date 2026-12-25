use super::*;
use crate::{folder::sample, notes::tests::Bench};
use std::time::Instant;

struct Rng(u64);
impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 8) % n as u64) as usize
    }
}

fn sample_core() -> (Bench, Core, Words) {
    let bench = Bench::new("search");
    for (path, text) in sample::now() {
        bench.write(&path, text);
        from(&bench, &path, 1_716_000_000);
    }
    let core = bench.ready();
    (bench, core, Words::default())
}
/// Gives a file its own date: seconds, 1,716,000,000 is 18 May 2024.
fn from(bench: &Bench, path: &str, at: u64) {
    let file = std::fs::File::options()
        .write(true)
        .open(bench.root().join(path));
    let at = std::time::UNIX_EPOCH + std::time::Duration::from_secs(at);
    file.unwrap().set_modified(at).unwrap();
}
fn ids(found: &Found) -> Vec<&str> {
    found.hits.iter().map(|h| h.note.as_str()).collect()
}
fn part(text: &str, r: Range) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16(&units[r[0]..r[1]]).unwrap()
}
fn marked(h: &Hit) -> Vec<String> {
    h.marks.iter().map(|r| part(&h.text, *r)).collect()
}

/// The same words, however they are asked for.
#[test]
fn letters_are_seen_as_the_database_sees_them() {
    let (_b, core, mut words) = sample_core();
    let db = &core.db;
    db.execute_batch(
        "CREATE VIRTUAL TABLE temp.t USING fts5(x, tokenize='unicode61 remove_diacritics 2');
         CREATE VIRTUAL TABLE temp.tv USING fts5vocab(temp, t, 'instance');",
    )
    .unwrap();
    let odd = "Ordering at a CAFÉ, cafe\u{301}! Smørrebrød straße 日本語 x_y a-b l'addition İstanbul ǅ ½ 3² «ö» 😀e\u{301} \u{301}a ﬁ E4; no\u{a0}break";
    let mut all: Vec<String> = sample::now().into_values().collect();
    all.push(odd.into());
    for text in all {
        db.execute("DELETE FROM temp.t", []).unwrap();
        db.execute("INSERT INTO temp.t(rowid,x) VALUES(1,?)", [&text])
            .unwrap();
        let mut q = db
            .prepare("SELECT term FROM temp.tv ORDER BY offset")
            .unwrap();
        let theirs: Vec<String> = q
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(words.tokens(db, &text).unwrap(), theirs);
    }
}

#[test]
fn searches_in_the_sample_folder() {
    let (b, core, mut words) = sample_core();
    let mut find = |q: &str| search(&core.db, &mut words, q).unwrap();
    for (query, first) in [
        ("boiler", "The house/Boiler service"),
        ("E4", "The house/Boiler service"),
        ("sourdough", "The kitchen/Sourdough routine"),
        (
            "how do i order politely",
            "Learning Italian/Ordering at a café",
        ),
        (
            "how long does money take to double",
            "How things work/Compound interest",
        ),
        ("cafe", "Learning Italian/Ordering at a café"),
        ("ragu", "The kitchen/Sunday ragù"),
        ("giulia birthday", "People and places/Giulia"),
        ("dense loaves", "The kitchen/Why bread rises"),
        ("tides", "How things work/Why there are two tides"),
        ("ordering at a", "Learning Italian/Ordering at a café"),
    ] {
        let found = find(query);
        assert_eq!(
            ids(&found).first(),
            Some(&first),
            "{query}: {:?}",
            ids(&found)
        );
        assert!(!found.loose, "{query}");
        let unique: HashSet<&str> = ids(&found).into_iter().collect();
        assert_eq!(unique.len(), found.hits.len(), "{query}");
        for h in &found.hits {
            assert!(
                h.text.chars().count() <= 300 && !h.text.contains('\n'),
                "{h:?}"
            );
            if let Some(at) = h.at {
                part(&b.read(&format!("{}.md", h.note)).unwrap(), at);
            }
            marked(h);
        }
    }
    // Forgiven spelling.
    for (query, first) in [
        ("bioler", "The house/Boiler service"),
        ("sourdogh", "The kitchen/Sourdough routine"),
        ("adenosin receptros", "Sleep and health/How caffeine works"),
    ] {
        let found = find(query);
        assert!(
            found.loose && ids(&found).iter().take(2).any(|n| *n == first),
            "{query}: {:?}",
            ids(&found)
        );
    }
    // Part of a word, also inside it.
    assert!(ids(&find("dishwash")).contains(&"The house/Warranties and receipts"));
    assert!(
        ids(&find("turbin"))
            .iter()
            .any(|n| n.contains("Tidal turbine"))
    );

    // The sentence, its words and where it is.
    let found = find("expansion tank");
    let hit = found
        .hits
        .iter()
        .find(|h| h.note == "The house/Boiler service")
        .unwrap();
    assert_eq!(
        hit.text,
        "She said to replace the expansion tank if it happens more than twice a year."
    );
    assert_eq!(marked(hit), ["expansion", "tank"]);
    let text = b.read("The house/Boiler service.md").unwrap();
    assert_eq!(part(&text, hit.at.unwrap()).trim(), hit.text);

    // A phrase is shown as itself.
    let found = find("the bill");
    let phrase = found
        .hits
        .iter()
        .find(|h| h.note == "Learning Italian/Phrases")
        .unwrap();
    assert!(
        phrase.question.is_some() && phrase.text.starts_with("Il conto"),
        "{phrase:?}"
    );

    // Only in the index.
    let found = find("Heating man");
    let via = found.via.as_ref().unwrap();
    assert_eq!(
        (via.term.as_str(), via.see.as_slice()),
        ("Heating man", &["Lena".to_string(), "Boiler".into()][..])
    );
    assert_eq!(ids(&found)[0], "The house/Boiler service");
    assert!(!found.loose);
    // The agent's own words for a place, which the note does not have.
    let found = find("basement knots");
    assert_eq!(ids(&found)[0], "People and places/Books people recommended");
    assert!(found.hits[0].at.is_some() && find("boiler").via.is_none());
}

#[test]
fn nothing_typed_can_break_it() {
    let (_b, core, mut words) = sample_core();
    let long = "x".repeat(5000);
    let many = "word ".repeat(3000);
    for q in [
        "",
        " ",
        "\"",
        "\"\"",
        "*",
        "a*",
        "AND",
        "OR OR",
        "NOT x",
        "NEAR(a b)",
        "title:x",
        "-",
        "c++",
        "^a",
        "{a b}",
        "((",
        "'",
        "\0",
        "a\0b",
        "😀",
        "e4;",
        "l'addition",
        "\u{301}",
        "a\u{301}\u{301}",
        "%_%",
        long.as_str(),
        many.as_str(),
    ] {
        search(&core.db, &mut words, q).unwrap();
        gather(&core.db, &mut words, &[q.to_string()]).unwrap();
        related(&core.db, &mut words, q, 3, Some(q)).unwrap();
    }
    assert_eq!(
        gather(&core.db, &mut words, &vec![String::new(); 101])
            .unwrap_err()
            .code,
        Code::Big
    );
    // An empty folder has an empty answer.
    let bench = Bench::new("nothing");
    let core = bench.ready();
    let found = search(&core.db, &mut Words::default(), "boiler").unwrap();
    assert_eq!(found, Found::default());
    assert_eq!(index(&core.db).unwrap(), Index::default());
    assert_eq!(
        gather(&core.db, &mut Words::default(), &["x".into()]).unwrap(),
        [Gathered::default()]
    );
}

#[test]
fn the_index_and_its_places() {
    let (b, mut core, mut words) = sample_core();
    let all = index(&core.db).unwrap();
    assert_eq!((all.list.len(), all.bad.len()), (66, 0));
    let refs = || all.list.iter().flat_map(|t| &t.refs);
    assert_eq!(
        (refs().count(), refs().filter(|r| r.at.is_none()).count()),
        (106, 0)
    );
    let man = all.list.iter().find(|t| t.term == "Heating man").unwrap();
    assert_eq!((man.refs.len(), man.see.len()), (0, 2));
    // A quoted sentence that is gone, a note that is gone, a second file, and a line that is no line.
    let text = b.read("The house/Boiler service.md").unwrap();
    b.write(
        "The house/Boiler service.md",
        text.replace("The boiler showed E4 again.", "It did."),
    );
    b.write(".minna/index-a.md", "- Zebra: stripes [[Giulia]] \"her birthday is 3 march\"\n- boiler: also [[Paint colours]]\n");
    let old = b.read(".minna/index.md").unwrap();
    b.write(
        ".minna/index.md",
        format!("- Nothing: here [[No such note]]\n- odd\n{old}"),
    );
    core.look_now().unwrap();
    let all = index(&core.db).unwrap();
    assert_eq!(all.bad, [1, 2]);
    let term = |t: &str| all.list.iter().find(|x| x.term == t).unwrap();
    assert_eq!(term("Boiler").refs[0].at, None);
    assert_eq!(
        term("Boiler").refs.last().unwrap().note,
        "The house/Paint colours"
    );
    assert!(term("Zebra").refs[0].at.is_some());
    // Search follows at once, both ways.
    let found = search(&core.db, &mut words, "zebra").unwrap();
    assert_eq!(ids(&found), ["People and places/Giulia"]);
    assert!(found.hits[0].text.contains("3 March"), "{found:?}");
    b.write(".minna/index-a.md", "");
    core.look_now().unwrap();
    assert_eq!(search(&core.db, &mut words, "zebra").unwrap().hits, []);
}

#[test]
fn everything_about_lisbon() {
    let (_b, core, mut words) = sample_core();
    let all = gather(
        &core.db,
        &mut words,
        &["Lisbon".into(), "italian".into(), "".into()],
    )
    .unwrap();
    let g = &all[0];
    assert_eq!(g.core, ["People and places/A week in Lisbon"]);
    for id in [
        "Diary/2026-06-28",
        "Diary/2026-07-02",
        "Diary/2026-07-05",
        "News/2026-12-21 Lisbon adds early ferries across the river",
    ] {
        assert!(g.rest.contains(&id.to_string()), "{id}: {:?}", g.rest);
    }
    let days = g
        .rest
        .iter()
        .position(|n| n.starts_with("Diary") || n.starts_with("News"))
        .unwrap();
    assert!(
        g.rest[days..]
            .iter()
            .all(|n| n.starts_with("Diary") || n.starts_with("News")),
        "days and news last"
    );
    assert!(!all[1].questions.is_empty() || !all[1].rest.is_empty());
    assert_eq!(all[2], Gathered::default());
}

#[test]
fn what_a_new_note_may_belong_with() {
    let (_b, core, mut words) = sample_core();
    let mut ask =
        |t: &str, except: Option<&str>| related(&core.db, &mut words, t, 3, except).unwrap();
    let text = "The boiler shows a code again, and the pressure on the gauge is low. Ask Lena about the valve.";
    let found = ask(text, None);
    assert_eq!(found[0], "The house/Boiler service", "{found:?}");
    assert!(
        found.len() <= 3
            && !found
                .iter()
                .any(|n| n.starts_with("News") || n.starts_with("inbox"))
    );
    assert!(
        !ask(text, Some("the house/boiler SERVICE")).contains(&"The house/Boiler service".into())
    );
    assert_eq!(
        ask("Bake the sourdough starter in the fridge overnight", None)[0],
        "The kitchen/Sourdough routine"
    );
    assert_eq!(ask("and then what about it", None), Vec::<String>::new());
}

#[test]
fn new_words_are_found_at_once() {
    let (b, mut core, mut words) = sample_core();
    search(&core.db, &mut words, "x").unwrap();
    b.write("Diary/2026-12-23.md", "A quokka called Blåbärspaj.");
    core.look_now().unwrap();
    let mut find = |core: &Core, q: &str| search(&core.db, &mut words, q).unwrap();
    let found = find(&core, "quoka");
    assert!(found.loose && ids(&found) == ["Diary/2026-12-23"]);
    assert_eq!(
        ids(&find(&core, "barspaj")),
        ["Diary/2026-12-23"],
        "inside a word"
    );
    b.write("Diary/2026-12-23.md", "Nothing.");
    core.look_now().unwrap();
    assert_eq!(find(&core, "quokka").hits, []);
    b.take_out("Diary/2026-12-23.md");
    core.look_now().unwrap();
    let live: i64 = core
        .db
        .query_row("SELECT count(*) FROM find", [], |r| r.get(0))
        .unwrap();
    assert_eq!(live, 45);
}

#[test]
fn sentences_find_what_their_word_finds() {
    let (_b, core, mut words) = sample_core();
    let mut find = |q: &str| search(&core.db, &mut words, q).unwrap();
    let boiler = find("boiler");
    for query in [
        "what did I write about the boiler",
        "What did I write about the boiler?",
        "find boiler",
        "about the boiler",
        "show me notes about the boiler",
        "everything about my boiler",
        "the boiler",
    ] {
        assert_eq!(find(query).hits, boiler.hits, "{query}");
    }
    // Small words are all there is, or are said with others in another language.
    assert!(!find("what").hits.is_empty());
    let mut other = find("vad skrev jag om boiler").hits;
    other.sort_by(|a, b| a.note.cmp(&b.note));
    let mut same = boiler.hits.clone();
    same.sort_by(|a, b| a.note.cmp(&b.note));
    assert_eq!(other, same);
    assert_eq!(
        told(["vitamin".into(), "d".into()].into()),
        ["vitamin", "d"]
    );
    let gathered = |words: &mut Words, about: &str| {
        gather(&core.db, words, &[about.to_string()])
            .unwrap()
            .remove(0)
    };
    let mut words = Words::default();
    assert_eq!(
        gathered(&mut words, "about the boiler"),
        gathered(&mut words, "boiler")
    );
}

/// Nearly the same days, of different length and read in no order.
#[test]
fn the_newest_comes_first_among_those_as_good() {
    let bench = Bench::new("newest");
    for i in 0..60 {
        let day = i * 7 % 60; // 0 to 59, mixed
        let date = format!("2026-{:02}-{:02}", day / 28 + 1, day % 28 + 1);
        let more = "word ".repeat(20 + i % 3);
        bench.write(
            &format!("Days/N{i:02}.md"),
            format!("---\ndate: {date}\n---\n# A walk\n\nSaw the heron. {more}\n"),
        );
    }
    bench.write(
        "Heron.md",
        "---\ndate: 2020-01-01\n---\n# Heron\n\nA grey bird.\n",
    );
    let core = bench.ready();
    let found = search(&core.db, &mut Words::default(), "heron").unwrap();
    assert_eq!((found.hits.len(), found.total), (50, 61));
    // The best is still first, however old it is.
    assert_eq!(found.hits[0].note, "Heron");
    let day = |id: &str| id[6..].parse::<usize>().unwrap() * 7 % 60;
    let days: Vec<usize> = ids(&found)[1..].iter().map(|id| day(id)).collect();
    assert_eq!(days, (11..60).rev().collect::<Vec<_>>());
}

#[test]
fn a_note_comes_before_news_that_says_as_much() {
    let bench = Bench::new("weigh");
    let same = "# The harbour\n\nThe harbour is closed.\n";
    for i in 0..3 {
        bench.write(
            &format!("A{i}.md"),
            format!("---\nsource: The Post\n---\n{same}"),
        );
        bench.write(&format!("B{i}.md"), same);
    }
    let core = bench.ready();
    let found = search(&core.db, &mut Words::default(), "harbour").unwrap();
    assert_eq!(ids(&found), ["B0", "B1", "B2", "A0", "A1", "A2"]);
}

#[test]
fn times_find_their_notes() {
    let (b, mut core, mut words) = sample_core();
    let mut find = |q: &str| search_on(&core.db, &mut words, q, "2026-12-24").unwrap();
    let july = find("july");
    assert_eq!(
        ids(&july),
        [
            "Diary/2026-07-05",
            "Diary/2026-07-02",
            "News/2026-12-22 Tidal turbine passes its first full year under water",
            "How things work/Why there are two tides",
            "People and places/A week in Lisbon",
        ]
    );
    assert!(july.hits[1].text.starts_with("2 July 2026: Took the ferry"));
    assert_eq!(marked(&july.hits[1]), ["July"]);
    for (query, first) in [
        ("december", "Diary/2026-12-20"),
        ("last week", "Diary/2026-12-20"),
        ("what did I write last week", "Diary/2026-12-20"),
        ("14 october", "Diary/2026-10-14"),
        ("2026-10-14", "Diary/2026-10-14"),
        ("notes from july", "Diary/2026-07-05"),
        ("boiler in october", "The house/Boiler service"),
        ("boiler last week", "The house/Boiler service"),
        ("sardines in july", "Diary/2026-07-02"),
        ("2026", "Diary/2026-12-20"),
        ("may", "Diary/2026-05-15"),
        ("steak in 2026", "Diary/2026-08-21"),
    ] {
        let found = find(query);
        assert_eq!(
            ids(&found).first(),
            Some(&first),
            "{query}: {:?}",
            ids(&found)
        );
        assert_eq!(found.loose, query == "boiler last week", "{query}");
    }
    assert!(!ids(&find("2025")).iter().any(|n| n.starts_with("Diary")));
    assert_eq!(find("today").hits, []);
    // A date follows its note.
    let mut on = |core: &Core| {
        let found = search_on(&core.db, &mut words, "3 february 2024", "2026-12-24").unwrap();
        ids(&found).join(" ")
    };
    assert_eq!(on(&core), "");
    b.write("When.md", "---\ndate: 2024-02-03\n---\n# When\n");
    core.look_now().unwrap();
    assert_eq!(on(&core), "When");
    b.write("When.md", "---\ndate: 2024-02-04\n---\n# When\n");
    core.look_now().unwrap();
    assert_eq!(on(&core), "");
    b.write("When.md", "---\ndate: 2024-02-03\n---\n# When\n");
    core.look_now().unwrap();
    b.take_out("When.md");
    core.look_now().unwrap();
    assert_eq!(on(&core), "");
}

/// A note without a date of its own shows the day of its file, and is found by that too.
#[test]
fn notes_are_found_by_the_day_of_their_file() {
    let b = Bench::new("file-days");
    let day = 86_400;
    // 18 May 2024, and a folder that was copied on 24 December 2026.
    b.write("Old/Boiler.md", "The old boiler.");
    from(&b, "Old/Boiler.md", 1_716_000_000);
    b.write("Old/Said.md", "In May 2024 it leaked.");
    from(&b, "Old/Said.md", 1_716_000_000 - 90 * day);
    b.write("Old/Dated.md", "---\ndate: 2024-05-02\n---\nBoiler.");
    for i in 0..=COPIED {
        b.write(&format!("Copied/{i}.md"), "A boiler.");
        from(&b, &format!("Copied/{i}.md"), 1_798_100_000);
    }
    b.write("Today.md", "Mine.");
    from(&b, "Today.md", 1_798_100_000 - day);
    let core = b.ready();
    let mut words = Words::default();
    let mut find = |q: &str| {
        let found = search_on(&core.db, &mut words, q, "2026-12-24").unwrap();
        found
            .hits
            .into_iter()
            .map(|h| (h.note, h.text))
            .collect::<Vec<_>>()
    };
    let names =
        |found: &[(String, String)]| -> Vec<String> { found.iter().map(|h| h.0.clone()).collect() };
    let may = find("may 2024");
    assert_eq!(names(&may), ["Old/Said", "Old/Dated", "Old/Boiler"]);
    assert_eq!(may[2].1, "18 May 2024");
    assert_eq!(names(&find("18 may 2024")), ["Old/Boiler"]);
    assert_eq!(names(&find("boiler may 2024")), ["Old/Dated", "Old/Boiler"]);
    // What came with many others is found by the day it shows, and not by "today".
    assert_eq!(find("24 december 2026").len(), COPIED + 1);
    assert_eq!(names(&find("today")), [""; 0]);
    assert_eq!(names(&find("yesterday")), ["Today"]);
    assert_eq!(names(&find("this week")), ["Today"]);
}

/// Every answer shows why it is one, in words without Markdown.
#[test]
fn every_answer_says_why() {
    let (b, mut core, mut words) = sample_core();
    b.write(
        "raw.md",
        "# Raw\n\n![The quay. At dawn](x.svg) and [a quay. Again](y.md)\n\n| quay | **4** |\n|---|---|\n",
    );
    core.look_now().unwrap();
    let mut all: Vec<String> = index(&core.db)
        .unwrap()
        .list
        .into_iter()
        .map(|t| t.term)
        .collect();
    let texts = sample::now().into_values().flat_map(|t| {
        let found: Vec<String> = t.split_whitespace().step_by(7).map(String::from).collect();
        found
    });
    all.extend(texts.take(400));
    all.extend(["quay", "italian", "july", "lingua weekly"].map(String::from));
    for query in all {
        let found = search(&core.db, &mut words, &query).unwrap();
        for hit in &found.hits {
            let title = words.names.resolve(&hit.note).is_some() && {
                let info: String = core
                    .db
                    .query_row(
                        "SELECT json_extract(info,'$.title') FROM note WHERE key=?",
                        [names::key(&names::path(&hit.note))],
                        |r| r.get(0),
                    )
                    .unwrap();
                !info.is_empty()
            };
            assert!(!hit.marks.is_empty() || title, "{query}: {hit:?}");
            for raw in ["](", "![", "**", "[[", " | ", "```", "## "] {
                assert!(!hit.text.contains(raw), "{query}: {hit:?}");
            }
        }
    }
    let why = |words: &mut Words, query: &str, note: &str| {
        let found = search(&core.db, words, query).unwrap();
        found
            .hits
            .into_iter()
            .find(|h| h.note == note)
            .unwrap()
            .text
    };
    assert_eq!(
        why(&mut words, "coffee", "Sleep and health/How caffeine works"),
        "Coffee: how it works. Adenosine builds up during the day and makes you sleepy."
    );
    assert_eq!(
        why(&mut words, "quay", "raw"),
        "The quay. At dawn and a quay. Again"
    );
    assert!(
        !ids(&search(&core.db, &mut words, "boiler").unwrap())
            .contains(&"People and places/Books people recommended")
    );
}

// ---------------------------------------------------------------- 5,000 notes

/// Made-up words with the lengths and frequencies of a language: the n-th most common is n times rarer than the first.
fn lexicon(r: &mut Rng, n: usize) -> Vec<String> {
    let start = [
        "b", "br", "c", "d", "dr", "f", "g", "h", "k", "kl", "l", "m", "n", "p", "pr", "r", "s",
        "st", "t", "tr", "v", "w", "",
    ];
    let middle = ["a", "e", "i", "o", "u", "ai", "ea", "ou", "å", "ö", "é"];
    let end = ["", "n", "r", "s", "t", "l", "nd", "ck", "m"];
    let mut seen = HashSet::new();
    let mut out = vec![];
    while out.len() < n {
        let parts = 1
            + r.below(2)
            + usize::from(out.len() > 200)
            + usize::from(out.len() > 5000) * r.below(2);
        let word: String = (0..parts)
            .map(|_| {
                let vowel = if r.below(12) == 0 { 11 } else { 8 };
                let vowel = r.below(vowel);
                format!(
                    "{}{}{}",
                    start[r.below(start.len())],
                    middle[vowel],
                    end[r.below(end.len())]
                )
            })
            .collect();
        if word.len() > 1 && seen.insert(word.clone()) {
            out.push(word);
        }
    }
    out
}

fn big(bench: &Bench, n: usize) -> Vec<(String, String)> {
    let mut r = Rng(42);
    let lexicon = lexicon(&mut r, 29_000);
    let mut out = vec![];
    for i in 0..n {
        let words = [40, 80, 120, 200, 300, 500, 900][r.below(7)];
        let mut body = String::new();
        for w in 0..words {
            let pick = (29_000f64.powf(r.below(100_000) as f64 / 100_000.0)) as usize - 1;
            body.push_str(&lexicon[pick.min(28_999)]);
            body.push_str(if w % 60 == 59 {
                ".\n\n"
            } else if w % 12 == 11 {
                ". "
            } else {
                " "
            });
        }
        let folder = [
            "Diary",
            "News",
            "Learning Italian",
            "The house",
            "Work",
            "Books/2026",
        ][r.below(6)];
        let near = if i > 0 {
            format!("near: Note {}\n", r.below(i))
        } else {
            String::new()
        };
        let text = format!(
            "---\ndate: 2026-{:02}-{:02}\n{near}---\n# Note {i} about {}\n\n{body}\n",
            1 + r.below(12),
            1 + r.below(28),
            lexicon[r.below(29_000)]
        );
        let path = format!("{folder}/Note {i}.md");
        bench.write(&path, &text);
        out.push((path, text));
    }
    out
}

fn typo(w: &str, r: &mut Rng) -> String {
    let mut c: Vec<char> = w.chars().collect();
    let i = r.below(c.len());
    let l = (b'a' + r.below(26) as u8) as char;
    match r.below(4) {
        0 => c[i] = l,
        1 => c.insert(i, l),
        2 => drop(c.remove(i)),
        _ => {
            let i = i.min(c.len() - 2);
            c.swap(i, i + 1);
        }
    }
    c.into_iter().collect()
}

/// `cargo test --release five_thousand -- --ignored --nocapture`
#[test]
#[ignore = "takes a minute; run in release"]
fn five_thousand_notes_within_the_budget() {
    let bench = Bench::new("budget");
    let mut r = Rng(7);
    let mut index_text = String::from("# Index\n");
    let notes = big(&bench, 5000);
    for (path, _) in notes.iter().take(3000) {
        index_text.push_str(&format!(
            "- Term {}: said [[{}]]\n",
            r.below(1500),
            names::id(path)
        ));
    }
    bench.write(".minna/index.md", index_text);
    let at = Instant::now();
    let mut core = bench.ready();
    println!("first reading: {:.1} s", at.elapsed().as_secs_f64());
    let db = crate::store::connect(&core.dir.join("minna.db")).unwrap();
    let mut words = Words::default();
    let ms = |at: Instant| at.elapsed().as_secs_f64() * 1000.0;
    let at = Instant::now();
    words.refresh(&db).unwrap();
    println!("all words: {:.0} ms, {} words", ms(at), words.all.len());

    let mut known: Vec<String> = words
        .all
        .iter()
        .filter(|(w, x)| {
            (2..=200).contains(&x.0)
                && (5..=14).contains(&w.len())
                && w.bytes().all(|b| b.is_ascii_lowercase())
        })
        .map(|(w, _)| w.clone())
        .collect();
    known.sort();
    let mut every: Vec<f64> = vec![];
    let report = |name: &str, v: &mut Vec<f64>, every: &mut Vec<f64>| {
        every.extend(v.iter());
        v.sort_by(f64::total_cmp);
        let p = |x: f64| v[((v.len() - 1) as f64 * x) as usize];
        println!(
            "{name}: p50 {:.1}, p95 {:.1}, max {:.1} ms ({} queries)",
            p(0.5),
            p(0.95),
            p(1.0),
            v.len()
        );
    };
    let time = |q: &str, words: &mut Words, v: &mut Vec<f64>| {
        let at = Instant::now();
        let found = search(&db, words, q).unwrap();
        v.push(ms(at));
        found
    };
    for (name, errors, cut) in [
        ("one error", 1, false),
        ("two errors, 8 letters or more", 2, false),
        ("one error, half typed", 1, true),
    ] {
        let (mut v, mut right, mut n) = (vec![], 0, 0);
        while n < 500 {
            let word = &known[r.below(known.len())];
            if (errors == 2 || cut) && word.len() < 8 {
                continue;
            }
            let mut q = if cut {
                word[..word.len() - 2].to_string()
            } else {
                word.clone()
            };
            for _ in 0..errors {
                q = typo(&q, &mut r);
            }
            if words.all.contains_key(&q) || word.starts_with(&q) || q.contains(word.as_str()) {
                continue;
            }
            n += 1;
            let found = time(&q, &mut words, &mut v);
            let holds: HashSet<i64> = rows_of(&db, &format!("\"{word}\""))
                .unwrap()
                .into_iter()
                .collect();
            let top = found
                .hits
                .iter()
                .take(10)
                .filter_map(|h| row_of(&db, &h.note).unwrap());
            right += usize::from(top.into_iter().any(|n| holds.contains(&n)));
        }
        println!(
            "{name}: the right note among the first ten {:.1} %",
            right as f64 / 5.0
        );
        report(name, &mut v, &mut every);
        assert!(right > 425, "{name}");
    }
    let mut v = vec![];
    for _ in 0..200 {
        let word = known[r.below(known.len())].clone();
        for end in 1..=word.len() {
            time(&word[..end], &mut words, &mut v);
        }
    }
    report("letter by letter", &mut v, &mut every);
    let mut v = vec![];
    for _ in 0..500 {
        let text = &notes[r.below(5000)].1;
        let at = r.below(20);
        let q: Vec<&str> = text.split_whitespace().skip(12 + at).take(3).collect();
        time(&q.join(" "), &mut words, &mut v);
    }
    report("three words", &mut v, &mut every);
    let mut common: Vec<(&String, u32)> = words.all.iter().map(|(w, x)| (w, x.0)).collect();
    common.sort_by_key(|x| Reverse(x.1));
    let common: Vec<String> = common.iter().take(12).map(|x| x.0.clone()).collect();
    let mut v = vec![];
    for _ in 0..10 {
        for q in &common[..8] {
            time(q, &mut words, &mut v);
        }
        time(&common[..8].join(" "), &mut words, &mut v);
        time("e a s t", &mut words, &mut v);
    }
    report("the most common words", &mut v, &mut every);
    let mut v = vec![];
    for i in 0..100 {
        let word = &known[r.below(known.len())];
        time(
            ["july", "2026", "14 october", "last week", "decem"][i % 5],
            &mut words,
            &mut v,
        );
        time(&format!("{word} in july"), &mut words, &mut v);
        time(&format!("{} in 2026", common[i % 8]), &mut words, &mut v);
        time(
            &format!("what did I write about the {word}"),
            &mut words,
            &mut v,
        );
        time(&format!("vad skrev jag om {word}"), &mut words, &mut v);
    }
    report("times and sentences", &mut v, &mut every);
    v.sort_by(f64::total_cmp);
    assert!(v[v.len() * 95 / 100] < 50.0);
    every.sort_by(f64::total_cmp);
    let p95 = every[every.len() * 95 / 100];
    println!("all: p95 {p95:.1} ms");
    assert!(p95 < 50.0);

    let at = Instant::now();
    let g = gather(&db, &mut words, &[known[0].clone(), "Term 3".into()]).unwrap();
    println!(
        "gather two: {:.0} ms, {} and {}",
        ms(at),
        g[0].rest.len(),
        g[1].rest.len()
    );
    let mut v = vec![];
    for (_, text) in notes.iter().take(50) {
        let at = Instant::now();
        related(&db, &mut words, text, 3, None).unwrap();
        v.push(ms(at));
    }
    report("related", &mut v, &mut vec![]);
    let at = Instant::now();
    println!(
        "index: {} words, {:.0} ms",
        index(&db).unwrap().list.len(),
        ms(at)
    );

    let mut v = vec![];
    for (i, (path, text)) in notes.iter().take(50).enumerate() {
        let head = core.files[&names::key(path)].head;
        core.write(names::id(path), head, &format!("{text}\nglimmerstone{i}\n"))
            .unwrap();
        let found = time(&format!("glimerstone{i}"), &mut words, &mut v);
        assert!(found.hits.iter().any(|h| h.note == names::id(path)));
    }
    report("a new word after each save", &mut v, &mut vec![]);
    db.execute_batch("INSERT INTO find(find) VALUES('integrity-check')")
        .unwrap();
}
