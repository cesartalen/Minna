//! Days in what somebody searches for: "july", "14 october", "2025", "last week".

use crate::types::R;
use rusqlite::Connection;
use std::ops::Range;

#[derive(Debug, PartialEq)]
pub enum When {
    /// From and to, as "2026-12-14". Every month may have 31 days here.
    Days(String, String),
    /// "july", "14 october": in any year.
    EachYear(usize, Option<usize>),
}

/// What was asked about time, and which of the words said so.
#[derive(Debug, PartialEq)]
pub struct Asked {
    pub when: When,
    pub at: Range<usize>,
    /// False for "mar" or "dec", which may be the beginning of something else.
    pub sure: bool,
    /// Said from today, as "last week" is.
    pub near: bool,
}

const MONTHS: [&str; 12] = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

impl When {
    /// `date` as notes have it: "2026-12-14".
    pub fn has(&self, date: &str) -> bool {
        let number = |r: Range<usize>| date.get(r).and_then(|n| n.parse::<usize>().ok());
        match self {
            When::Days(from, to) => (from.as_str()..=to.as_str()).contains(&date),
            When::EachYear(month, day) => {
                number(5..7) == Some(*month) && (day.is_none() || number(8..10) == *day)
            }
        }
    }
}

/// "14 October 2026"
pub fn said(date: &str) -> Option<String> {
    let mut parts = date.splitn(3, '-').map(|p| p.parse::<usize>().ok());
    let (year, month, day) = (parts.next()??, parts.next()??, parts.next()??);
    let name = MONTHS.get(month.checked_sub(1)?)?;
    Some(format!(
        "{day} {}{} {year}",
        name[..1].to_uppercase(),
        &name[1..]
    ))
}

/// The first time that the words speak of. `open`: the last word may be half typed.
pub fn asked(db: &Connection, words: &[String], open: bool, today: &str) -> R<Option<Asked>> {
    for from in 0..words.len() {
        let near = relative(db, &words[from..], today)?;
        let is_near = near.is_some();
        let found = near
            .or(numbers(&words[from..]))
            .or(named(words, from, open));
        if let Some((when, count, sure)) = found {
            return Ok(Some(Asked {
                when,
                at: from..from + count,
                sure,
                near: is_near,
            }));
        }
    }
    Ok(None)
}

/// How many words it took, and if it is surely about time.
type Found = Option<(When, usize, bool)>;

/// "yesterday", "last week"
fn relative(db: &Connection, words: &[String], today: &str) -> R<Found> {
    let two = words.get(1).map(String::as_str);
    let (from, to, count) = match (words[0].as_str(), two) {
        ("today", _) => ("+0 days", "+0 days", 1),
        ("yesterday", _) => ("-1 days", "-1 days", 1),
        ("this", Some("week")) => ("-6 days,weekday 1", "-6 days,weekday 1,+6 days", 2),
        ("last", Some("week")) => ("-13 days,weekday 1", "-13 days,weekday 1,+6 days", 2),
        ("this", Some("month")) => ("start of month", "start of month,+1 month,-1 day", 2),
        ("last", Some("month")) => ("start of month,-1 month", "start of month,-1 day", 2),
        ("this", Some("year")) => ("start of year", "start of year,+1 year,-1 day", 2),
        ("last", Some("year")) => ("start of year,-1 year", "start of year,-1 day", 2),
        _ => return Ok(None),
    };
    let day = |how: &str| -> R<String> {
        let mut how = how.split(',').map(String::from).collect::<Vec<_>>();
        how.resize(3, "+0 days".into());
        let mut query = db.prepare_cached("SELECT date(?,?,?,?)")?;
        Ok(query.query_row((today, &how[0], &how[1], &how[2]), |r| r.get(0))?)
    };
    Ok(Some((When::Days(day(from)?, day(to)?), count, true)))
}

/// "2025", "2026-10", "2026-10-14"
fn numbers(words: &[String]) -> Found {
    let year = year(words.first())?;
    let part = |n: usize| {
        let word = words.get(n).filter(|w| w.len() == 2)?;
        word.parse::<usize>().ok()
    };
    let Some(month) = part(1).filter(|m| (1..=12).contains(m)) else {
        return Some((days(year, 1, 1, 12, 31), 1, true));
    };
    Some(match part(2).filter(|d| (1..=31).contains(d)) {
        Some(day) => (days(year, month, day, month, day), 3, true),
        None => (days(year, month, 1, month, 31), 2, true),
    })
}

/// "july", "july 2025", "14 october", "october 14 2025"
fn named(words: &[String], from: usize, open: bool) -> Found {
    let month_at = |n: usize| {
        let word = words.get(n)?.as_str();
        let month = MONTHS.iter().position(|m| {
            *m == word
                || word == "sept" && *m == "september"
                || word.len() == 3 && m.starts_with(word)
                || word.len() > 3 && open && n + 1 == words.len() && m.starts_with(word)
        })?;
        Some((month + 1, MONTHS[month] == word))
    };
    let day_at = |n: usize| {
        let word = words.get(n)?;
        let day = ["st", "nd", "rd", "th"]
            .iter()
            .find_map(|e| word.strip_suffix(e));
        let day = day.unwrap_or(word);
        let day = day.parse::<usize>().ok().filter(|_| day.len() < 3)?;
        (1..=31).contains(&day).then_some(day)
    };
    let (month, whole, day, mut next) = match (day_at(from), month_at(from)) {
        (Some(day), _) => {
            let (month, whole) = month_at(from + 1)?;
            (month, whole, Some(day), from + 2)
        }
        (None, Some((month, whole))) => {
            let day = day_at(from + 1);
            (month, whole, day, from + 1 + usize::from(day.is_some()))
        }
        _ => return None,
    };
    let year = year(words.get(next));
    next += usize::from(year.is_some());
    // "may" and "march" are words of their own, and "dec" is the beginning of others.
    let own = whole && !matches!(month, 3 | 5);
    let leads = |w: &String| matches!(&**w, "in" | "of" | "since" | "from" | "during" | "last");
    let told = day.is_some() || year.is_some() || from > 0 && leads(&words[from - 1]);
    let alone = from == 0 && next == words.len();
    if !(own || told || alone) {
        return None;
    }
    let when = match (year, day) {
        (Some(year), Some(day)) => days(year, month, day, month, day),
        (Some(year), None) => days(year, month, 1, month, 31),
        (None, day) => When::EachYear(month, day),
    };
    Some((when, next - from, whole || told))
}

fn year(word: Option<&String>) -> Option<usize> {
    let year = word?.parse().ok()?;
    (1900..2100).contains(&year).then_some(year)
}

fn days(year: usize, month: usize, day: usize, to_month: usize, to_day: usize) -> When {
    let one = |month, day| format!("{year}-{month:02}-{day:02}");
    When::Days(one(month, day), one(to_month, to_day))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_that_people_write() {
        let db = Connection::open_in_memory().unwrap();
        let ask = |text: &str| {
            let words: Vec<String> = text.split([' ', '-']).map(String::from).collect();
            // A Thursday.
            asked(&db, &words, true, "2026-12-24").unwrap()
        };
        let days = |from: &str, to: &str| When::Days(from.into(), to.into());
        for (text, when) in [
            ("today", days("2026-12-24", "2026-12-24")),
            ("yesterday", days("2026-12-23", "2026-12-23")),
            ("this week", days("2026-12-21", "2026-12-27")),
            ("last week", days("2026-12-14", "2026-12-20")),
            ("last month", days("2026-11-01", "2026-11-30")),
            ("this month", days("2026-12-01", "2026-12-31")),
            ("last year", days("2025-01-01", "2025-12-31")),
            ("2025", days("2025-01-01", "2025-12-31")),
            ("2026-10", days("2026-10-01", "2026-10-31")),
            ("2026-10-14", days("2026-10-14", "2026-10-14")),
            ("july 2025", days("2025-07-01", "2025-07-31")),
            ("october 14th 2025", days("2025-10-14", "2025-10-14")),
            ("july", When::EachYear(7, None)),
            ("may", When::EachYear(5, None)),
            ("octo", When::EachYear(10, None)),
            ("14 october", When::EachYear(10, Some(14))),
            ("the boiler in march", When::EachYear(3, None)),
        ] {
            assert_eq!(ask(text).map(|a| a.when), Some(when), "{text}");
        }
        let at = ask("the boiler in july 2025 or so").unwrap().at;
        assert_eq!(at, 3..5);
        assert!(!ask("dec").unwrap().sure && ask("july").unwrap().sure);
        for text in [
            "what may help",
            "march on",
            "14",
            "a mar b",
            "week",
            "3 cups",
            "1234",
        ] {
            assert_eq!(ask(text), None, "{text}");
        }
        assert!(When::EachYear(7, None).has("2024-07-31"));
        assert!(!When::EachYear(7, Some(3)).has("2024-07-31") && !When::EachYear(7, None).has(""));
        assert_eq!(said("2026-07-02").as_deref(), Some("2 July 2026"));
    }

    /// Of every weekday, the week begins on the Monday before it or the same day.
    #[test]
    fn weeks_begin_on_mondays() {
        let db = Connection::open_in_memory().unwrap();
        for day in 21..=27 {
            let words = ["this".to_string(), "week".into()];
            let when = asked(&db, &words, true, &format!("2026-12-{day}")).unwrap();
            let whole = When::Days("2026-12-21".into(), "2026-12-27".into());
            assert_eq!(when.unwrap().when, whole, "{day}");
        }
    }
}
