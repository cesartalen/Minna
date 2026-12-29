use super::*;
use crate::powers::{Powers, Thing};
use std::{
    io::{Read, Write},
    net::TcpStream,
    thread,
};
use tauri::async_runtime::block_on;

const KEY: &str = "a-made-up-key-of-the-test-0123456789";

/// The plugin: answers each question with this, until it is stopped.
fn answers(powers: &Arc<Powers>, body: Vec<u8>) -> thread::JoinHandle<usize> {
    let powers = powers.clone();
    thread::spawn(move || {
        let mut most = 0;
        while let Ok(piece) = block_on(powers.read("a", "", 0)) {
            let length = u32::from_le_bytes(piece[..4].try_into().unwrap()) as usize;
            let head: serde_json::Value = serde_json::from_slice(&piece[4..4 + length]).unwrap();
            most = most.max(piece.len() - 4 - length);
            let told =
                serde_json::json!({ "number": head["number"], "status": 200, "headers": [] });
            block_on(powers.write("a", "bytes", framed(&told, &body).unwrap())).unwrap();
        }
        most
    })
}
fn head(port: u16, what: &str, more: &str) -> String {
    format!(
        "{what} / HTTP/1.1\r\nHost: localhost:{port}\r\nAuthorization: Bearer {KEY}\r\n{more}\r\n"
    )
}

#[test]
fn whoever_has_no_key_keeps_nobody_out() {
    let (powers, port) = (Arc::new(Powers::default()), free());
    begin(&powers, "a", port).unwrap();
    let plugin = answers(&powers, b"yes".to_vec());
    let begun = std::time::Instant::now();
    // Nothing is said on some, half a question on others.
    let mut strangers: Vec<_> = (0..1000)
        .filter_map(|i| {
            let mut line = TcpStream::connect(("127.0.0.1", port)).ok()?;
            let _ = line.write_all(["", "GET / HTTP/1.1\r\nHost: "][i % 2].as_bytes());
            Some(line)
        })
        .collect();
    assert!(strangers.len() > 500, "{}", strangers.len());
    let asked = std::time::Instant::now();
    for _ in 0..20 {
        let got = ask(port, &head(port, "GET", ""));
        assert!(got.ends_with("yes"), "{got}");
    }
    assert!(
        asked.elapsed() < Duration::from_secs(3),
        "{:?}",
        asked.elapsed()
    );
    // The last ones too are gone soon.
    let last = strangers.last_mut().unwrap();
    last.set_read_timeout(Some(HEAD * 3)).unwrap();
    let left = last.read(&mut [0; 9]);
    let over = |e: &std::io::Error| {
        e.kind() == ErrorKind::ConnectionReset || e.kind() == ErrorKind::ConnectionAborted
    };
    assert!(left.as_ref().map_or_else(over, |n| *n == 0), "{left:?}");
    assert!(begun.elapsed() >= HEAD);
    powers.stop("a");
    plugin.join().unwrap();
}

#[test]
fn a_program_that_asks_much_at_once_loses_nothing() {
    let (powers, port) = (Arc::new(Powers::default()), free());
    begin(&powers, "a", port).unwrap();
    let plugin = answers(&powers, b"yes".to_vec());
    let connect = |_| TcpStream::connect(("127.0.0.1", port)).unwrap();
    let mut all: Vec<_> = (0..200).map(connect).collect();
    for line in &mut all {
        line.write_all(head(port, "GET", "").as_bytes()).unwrap();
    }
    for line in &mut all {
        let mut got = String::new();
        line.read_to_string(&mut got).unwrap();
        assert!(got.ends_with("yes"), "{got}");
    }
    powers.stop("a");
    plugin.join().unwrap();
}

#[test]
fn answers_that_nobody_reads_hold_nobody_up() {
    let (powers, port) = (Arc::new(Powers::default()), free());
    begin(&powers, "a", port).unwrap();
    let plugin = answers(&powers, vec![b'y'; 3 << 20]);
    let _unread: Vec<_> = (0..LINES + 10)
        .map(|_| {
            let mut line = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(line, "{}", head(port, "GET", "")).unwrap();
            line
        })
        .collect();
    let got = ask(port, &head(port, "GET", ""));
    assert!(got.starts_with("HTTP/1.1 200") && got.ends_with("yyy"));
    powers.stop("a");
    plugin.join().unwrap();
}

#[test]
fn many_large_ones_come_a_few_at_a_time() {
    let (powers, port) = (Arc::new(Powers::default()), free());
    begin(&powers, "a", port).unwrap();
    // Nobody reads what is asked yet: only as much as there is room for has been taken in.
    let size = 10 << 20;
    let all: Vec<_> = (0..12)
        .map(|_| {
            thread::spawn(move || {
                let mut line = TcpStream::connect(("127.0.0.1", port)).unwrap();
                line.set_write_timeout(Some(Duration::from_secs(20)))
                    .unwrap();
                write!(
                    line,
                    "{}",
                    head(port, "POST", &format!("Content-Length: {size}\r\n"))
                )
                .unwrap();
                line.write_all(&vec![7; size]).unwrap();
                let mut all = String::new();
                line.read_to_string(&mut all).unwrap();
                all
            })
        })
        .collect();
    let mut come = vec![];
    while let Ok(Ok(piece)) =
        block_on(async { timeout(Duration::from_secs(3), powers.read("a", "", 0)).await })
    {
        let length = u32::from_le_bytes(piece[..4].try_into().unwrap()) as usize;
        let head: serde_json::Value = serde_json::from_slice(&piece[4..4 + length]).unwrap();
        come.push(head["number"].clone());
    }
    assert_eq!(come.len(), TOGETHER * 1024 / size);
    for number in come {
        let told = serde_json::json!({ "number": number, "status": 200, "headers": [] });
        block_on(powers.write("a", "bytes", framed(&told, b"yes").unwrap())).unwrap();
    }
    let plugin = answers(&powers, b"yes".to_vec());
    for one in all {
        assert!(one.join().unwrap().ends_with("yes"));
    }
    powers.stop("a");
    assert_eq!(plugin.join().unwrap(), size);
}

/// What comes back on one line, whole. The line is closed for writing, so that it ends.
fn ask(port: u16, text: &str) -> String {
    let mut line = TcpStream::connect(("127.0.0.1", port)).unwrap();
    line.set_read_timeout(Some(Duration::from_secs(20)))
        .unwrap();
    line.write_all(text.as_bytes()).unwrap();
    let mut all = vec![];
    let _ = line.read_to_end(&mut all);
    String::from_utf8_lossy(&all).into_owned()
}
fn free() -> u16 {
    let one = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    one.local_addr().unwrap().port()
}
fn begin(powers: &Powers, id: &str, port: u16) -> R<()> {
    let make = move || {
        Ok(Thing::Listener(Box::new(Listener::start(
            port,
            KEY.into(),
        )?)))
    };
    block_on(powers.begin((0, "lamp", id), || Ok(()), make))
}

#[test]
fn programs_with_the_key_are_answered_and_nobody_else() {
    let (powers, port) = (Arc::new(Powers::default()), free());
    begin(&powers, "a", port).unwrap();
    // The plugin: says back what it was asked.
    let its = powers.clone();
    let plugin = thread::spawn(move || {
        let mut asked = vec![];
        while let Ok(piece) = block_on(its.read("a", "", 0)) {
            let length = u32::from_le_bytes(piece[..4].try_into().unwrap()) as usize;
            let head: serde_json::Value = serde_json::from_slice(&piece[4..4 + length]).unwrap();
            let body = String::from_utf8_lossy(&piece[4 + length..]).into_owned();
            let text = format!("{} {} {body}", head["method"], head["path"]);
            asked.push(head.to_string());
            let told = serde_json::json!({ "number": head["number"], "status": 201, "headers": [
                ["content-type", "text/x"], ["Access-Control-Allow-Origin", "*"], ["Content-Length", "1"], ["transfer-encoding", "x"],
            ] });
            let told = framed(&told, text.as_bytes()).unwrap();
            block_on(its.write("a", "bytes", told)).unwrap();
        }
        asked
    });
    let with = |first: &str, host: &str, more: &str, body: &str| {
        ask(
            port,
            &format!("{first} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n{more}\r\n{body}"),
        )
    };
    let (own, auth) = (
        format!("127.0.0.1:{port}"),
        format!("Authorization: Bearer {KEY}\r\n"),
    );
    let good = with("GET /notes?find=a%20b", &own, &auth, "");
    assert!(
        good.starts_with("HTTP/1.1 201 ") && good.ends_with("\"GET\" \"/notes?find=a%20b\" "),
        "{good}"
    );
    let small = good.to_lowercase();
    assert!(
        small.contains("content-type: text/x") && !small.contains("access-control"),
        "{good}"
    );
    let body = with(
        "POST /x",
        &format!("LOCALHOST:{port}"),
        &format!("{auth}Content-Length: 5\r\n"),
        "h\u{f6}!!",
    );
    assert!(body.ends_with("\"POST\" \"/x\" h\u{f6}!!"), "{body}");
    assert!(with("HEAD /", &own, &auth, "").ends_with("\r\n\r\n"));
    // Nobody else, and the plugin never hears of it.
    let key = |key: &str| format!("Authorization: {key}\r\n");
    for (host, more, status) in [
        (&*own, String::new(), "401"),
        (&own, key("Bearer wrong"), "401"),
        (&own, key(&format!("Bearer {KEY}x")), "401"),
        (&own, key(KEY), "401"),
        (&own, format!("{auth}{auth}"), "401"),
        // A page whose own name leads here, and names that only look like ours.
        ("evil.test", auth.clone(), "421"),
        (&format!("evil.test:{port}"), auth.clone(), "421"),
        ("127.0.0.1", auth.clone(), "421"),
        (&format!("127.0.0.1.evil.test:{port}"), auth.clone(), "421"),
        (&own, format!("Host: evil.test\r\n{auth}"), "4"),
        // Any page, also our own, one without an origin, and one that only opens the address.
        (&own, format!("{auth}Origin: https://evil.test\r\n"), "403"),
        (&own, format!("{auth}Origin: null\r\n"), "403"),
        (&own, format!("{auth}Origin: http://{own}\r\n"), "403"),
        (&own, format!("{auth}Sec-Fetch-Mode: navigate\r\n"), "403"),
    ] {
        let got = with("GET /never", host, &more, "");
        assert!(
            got.starts_with(&format!("HTTP/1.1 {status}")),
            "{host} {more} {got}"
        );
        assert!(!got.contains(KEY));
    }
    assert!(with("GET http://evil.test/never", &own, &auth, "").starts_with("HTTP/1.1 421"));
    assert!(ask(port, &format!("GET /never HTTP/1.0\r\n{auth}\r\n")).contains(" 421 "));
    let before = "Origin: https://evil.test\r\nAccess-Control-Request-Method: GET\r\nAccess-Control-Request-Headers: authorization\r\n";
    let before = with("OPTIONS /never", &own, before, "").to_lowercase();
    assert!(before.starts_with("http/1.1 403") && !before.contains("access-control"));
    assert!(with("TRACE /never", &own, &auth, "").starts_with("HTTP/1.1 405"));
    assert!(
        with(
            "POST /never",
            &own,
            &format!("{auth}Content-Length: 99999999\r\n"),
            ""
        )
        .starts_with("HTTP/1.1 413")
    );
    // The port is ours alone while it is on, and free afterwards.
    assert!(matches!(begin(&powers, "b", port), Err(e) if e.code == Code::Taken));
    assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err());
    assert!(matches!(begin(&powers, "c", 80), Err(e) if e.code == Code::Name));
    powers.stop("a");
    let asked = plugin.join().unwrap();
    assert_eq!(asked.len(), 3, "{asked:?}");
    assert!(
        !asked
            .iter()
            .any(|one| one.contains(KEY) || one.contains("never"))
    );
    for _ in 0..100 {
        if begin(&powers, "d", port).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    panic!("the port is not free");
}

#[test]
fn many_at_once_and_those_that_go_before_they_are_answered() {
    let (powers, port) = (Arc::new(Powers::default()), free());
    begin(&powers, "a", port).unwrap();
    let text = format!(
        "GET / HTTP/1.1\r\nHost: localhost:{port}\r\nAuthorization: Bearer {KEY}\r\nConnection: close\r\n\r\n"
    );
    // It asks and goes. What the plugin says to that goes nowhere, and is no error.
    let mut gone = TcpStream::connect(("127.0.0.1", port)).unwrap();
    gone.write_all(text.as_bytes()).unwrap();
    let number = |piece: Vec<u8>| {
        let length = u32::from_le_bytes(piece[..4].try_into().unwrap()) as usize;
        let head: serde_json::Value = serde_json::from_slice(&piece[4..4 + length]).unwrap();
        head["number"].as_u64().unwrap()
    };
    let tell = |number: u64| {
        let told = serde_json::json!({ "number": number, "status": 200, "headers": [] });
        block_on(powers.write(
            "a",
            "bytes",
            framed(&told, number.to_string().as_bytes()).unwrap(),
        ))
    };
    let first = number(block_on(powers.read("a", "", 0)).unwrap());
    drop(gone);
    thread::sleep(Duration::from_millis(100));
    tell(first).unwrap();
    // Pages that are refused take no line from anybody, also when they do not close it themselves.
    let refused: Vec<_> = (0..LINES * 2)
        .map(|_| {
            let mut page = TcpStream::connect(("127.0.0.1", port)).unwrap();
            page.set_read_timeout(Some(Duration::from_secs(20)))
                .unwrap();
            write!(
                page,
                "GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.test\r\n\r\n"
            )
            .unwrap();
            let mut all = String::new();
            page.read_to_string(&mut all).unwrap();
            assert!(all.starts_with("HTTP/1.1 403"), "{all}");
            page
        })
        .collect();
    // Sixty, answered in another order than they came.
    let all: Vec<_> = (0..60)
        .map(|_| {
            let text = text.clone();
            thread::spawn(move || ask(port, &text))
        })
        .collect();
    let mut left = 60;
    while left > 0 {
        let some = left.min(5);
        let mut numbers: Vec<_> = (0..some)
            .map(|_| number(block_on(powers.read("a", "", 0)).unwrap()))
            .collect();
        numbers.reverse();
        numbers.into_iter().for_each(|n| tell(n).unwrap());
        left -= some;
    }
    let mut got: Vec<String> = all.into_iter().map(|one| one.join().unwrap()).collect();
    assert!(
        got.iter().all(|one| one.starts_with("HTTP/1.1 200")),
        "{got:?}"
    );
    got.sort();
    got.dedup_by_key(|one| one.rsplit("\r\n").next().unwrap().to_string());
    assert_eq!(got.len(), 60, "each its own");
    assert!(block_on(powers.write("a", "bytes", vec![9, 0, 0, 0, 1])).is_err());
    // Those that wait when it is stopped hear that it is over.
    drop(refused);
    let last = thread::spawn(move || ask(port, &text));
    let _ = block_on(powers.read("a", "", 0)).unwrap();
    powers.stop("a");
    let _ = last.join().unwrap();
    assert_ne!(key(), key());
    assert!(
        key().len() >= 40
            && key()
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
    );
}
