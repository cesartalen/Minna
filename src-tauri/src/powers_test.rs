use super::*;
use crate::{notes::tests::Bench, programs::What};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    process::Command,
    sync::mpsc,
    thread,
    time::Instant,
};
use tauri::async_runtime::block_on;

// ------------------------------------------------------------------ a small site on this computer

/// Gives its address, and tells when somebody it was talking with has gone.
fn site() -> (String, mpsc::Receiver<String>) {
    let site = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = site.local_addr().unwrap().to_string();
    let (tell, gone) = mpsc::channel();
    thread::spawn(move || {
        for guest in site.incoming() {
            let tell = tell.clone();
            thread::spawn(move || serve(guest.unwrap(), tell));
        }
    });
    (address, gone)
}

fn serve(mut to: TcpStream, tell: mpsc::Sender<String>) {
    let mut from = BufReader::new(to.try_clone().unwrap());
    let (mut head, mut length) = (String::new(), 0);
    loop {
        let start = head.len();
        if from.read_line(&mut head).unwrap_or(0) == 0 {
            return;
        }
        let line = head[start..].trim().to_ascii_lowercase();
        if let Some(n) = line.strip_prefix("content-length: ") {
            length = n.parse().unwrap();
        }
        if line.is_empty() {
            break;
        }
    }
    let path = head.split(' ').nth(1).unwrap().to_string();
    if path == "/deaf" {
        tell.send(path).unwrap();
        thread::sleep(Duration::from_secs(60));
        return;
    }
    let mut body = vec![0; length];
    from.read_exact(&mut body).unwrap();
    let say = |to: &mut TcpStream, text: &str| to.write_all(text.as_bytes()).unwrap();
    let until_gone = |mut from: BufReader<TcpStream>| {
        let _ = from.read(&mut [0; 1]);
        let _ = tell.send(path.clone());
    };
    match &*path {
        "/json" => say(
            &mut to,
            "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nContent-Length: 14\r\n\r\n{\"tide\":\"h\u{f6}\"}",
        ),
        "/picture" => {
            say(&mut to, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
            to.write_all(&picture()).unwrap();
        }
        "/echo" => {
            let length = head.len() + body.len();
            say(
                &mut to,
                &format!(
                    "HTTP/1.1 418 I'm a teapot\r\nConnection: close\r\nContent-Length: {length}\r\n\r\n{head}"
                ),
            );
            to.write_all(&body).unwrap();
        }
        "/away" => say(
            &mut to,
            "HTTP/1.1 302 Found\r\nConnection: close\r\nLocation: /json\r\nContent-Length: 0\r\n\r\n",
        ),
        "/cut" => say(&mut to, "HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\nhalf"),
        "/slow" => {
            say(
                &mut to,
                "HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\nfirst",
            );
            until_gone(from);
        }
        "/never" => until_gone(from),
        // Says that it goes on as something else, whatever it was asked.
        "/switch" => {
            say(
                &mut to,
                "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n",
            );
            until_gone(from);
        }
        // "/go/303", or "/go/303/another:80" to go to another site.
        go if go.starts_with("/go/") => {
            let (status, site) = go[4..].split_at(3);
            let site = site
                .strip_prefix('/')
                .map_or(String::new(), |s| format!("http://{s}"));
            say(
                &mut to,
                &format!(
                    "HTTP/1.1 {status} On\r\nConnection: close\r\nLocation: {site}/echo\r\nContent-Length: 0\r\n\r\n"
                ),
            );
        }
        "/on" => say(
            &mut to,
            "HTTP/1.1 307 Temporary Redirect\r\nConnection: close\r\nLocation: /echo\r\nContent-Length: 0\r\n\r\n",
        ),
        "/round" => say(
            &mut to,
            "HTTP/1.1 308 Permanent Redirect\r\nConnection: close\r\nLocation: /round\r\nContent-Length: 0\r\n\r\n",
        ),
        _ => say(
            &mut to,
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n",
        ),
    }
    // Goes when the other has read it all. One that goes at once can take back what is still on its way.
    let _ = to.shutdown(std::net::Shutdown::Write);
    let _ = std::io::copy(&mut to, &mut std::io::sink());
}

fn picture() -> Vec<u8> {
    (0..300_000_u32).map(|n| (n * 7 % 256) as u8).collect()
}

fn ask(id: &str, url: String) -> Ask {
    Ask {
        page: 0,
        plugin: "lamp".into(),
        id: id.into(),
        url,
        method: String::new(),
        headers: vec![],
        timeout: 10_000,
        follow: true,
    }
}

fn yes() -> R<()> {
    Ok(())
}

async fn all(powers: &Powers, id: &str, which: &str) -> R<Vec<u8>> {
    let mut all = vec![];
    loop {
        let piece = powers.read(id, which, 10_000).await?;
        if piece.is_empty() {
            return Ok(all);
        }
        all.extend(piece);
    }
}

fn soon(what: &str, mut is: impl FnMut() -> bool) {
    let start = Instant::now();
    while !is() {
        assert!(start.elapsed() < Duration::from_secs(30), "never: {what}");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn json_a_picture_and_what_is_sent_come_through_whole() {
    let (site, _) = site();
    let powers = Powers::default();
    block_on(async {
        let answer = powers.http(ask("a", format!("http://{site}/json")), vec![], yes);
        let answer = answer.await.unwrap();
        assert_eq!((answer.status, &*answer.text), (200, "OK"));
        let cookies = answer.headers.iter().filter(|h| h.0 == "set-cookie");
        assert_eq!(cookies.count(), 2);
        let text = all(&powers, "a", "").await.unwrap();
        assert_eq!(text, "{\"tide\":\"h\u{f6}\"}".as_bytes());

        let answer = powers.http(ask("b", format!("http://{site}/picture")), vec![], yes);
        assert_eq!(answer.await.unwrap().status, 200);
        assert!(all(&powers, "b", "").await.unwrap() == picture());

        let mut sent = ask("c", format!("http://{site}/echo"));
        sent.method = "PATCH".into();
        let header = |a: &str, b: &str| (a.to_string(), b.to_string());
        sent.headers = vec![
            header("Cookie", "secret=1"),
            header("Origin", "https://elsewhere.test"),
        ];
        let answer = powers.http(sent, vec![0, 255, 7], yes).await.unwrap();
        assert_eq!(answer.status, 418);
        let back = all(&powers, "c", "").await.unwrap();
        let head = String::from_utf8_lossy(&back).to_lowercase();
        assert!(head.starts_with("patch /echo") && back.ends_with(&[0, 255, 7]));
        assert!(head.contains("cookie: secret=1\r\n"), "{head}");
        assert!(head.contains("origin: https://elsewhere.test\r\n"));

        let there = powers.http(ask("d", format!("http://{site}/away")), vec![], yes);
        assert!(there.await.unwrap().url.ends_with("/json"));
        let stay = Ask {
            follow: false,
            ..ask("e", format!("http://{site}/away"))
        };
        assert_eq!(powers.http(stay, vec![], yes).await.unwrap().status, 302);
        assert!(all(&powers, "e", "").await.unwrap().is_empty());

        // Short and long, as it is and sent on.
        for (path, size) in [("echo", 9), ("on", 9), ("echo", 300_000), ("on", 300_000)] {
            let mut sent = ask("f", format!("http://{site}/{path}"));
            sent.method = "POST".into();
            let body = &picture()[..size];
            let answer = powers.http(sent, body.into(), yes).await.unwrap();
            assert_eq!((answer.status, answer.url.ends_with("/echo")), (418, true));
            let back = all(&powers, "f", "").await.unwrap();
            assert!(back.ends_with(body), "{path} {size}");
            let head = String::from_utf8_lossy(&back[..200.min(back.len())]).to_lowercase();
            assert!(
                head.contains(&format!("content-length: {size}\r\n")),
                "{head}"
            );
        }
    });
    powers.stop("d");
    assert_eq!(powers.count(), 0, "nothing is left when all is read");
}

/// No site on the internet is asked in a test, so its parts are: what counts as inside, and a client that goes nowhere there.
#[test]
fn a_site_on_the_internet_cannot_send_us_on_to_the_network_at_home() {
    let inside = "127.0.0.1 127.9.9.9 10.1.2.3 172.16.0.1 172.31.255.255 192.168.1.1 169.254.169.254 100.64.0.1 0.0.0.0 \
        255.255.255.255 [::1] [::] [fe80::1] [fc00::1] [fd12::1] [::ffff:192.168.1.1] [64:ff9b::192.168.1.1] [64:ff9b::7f00:1] [64:ff9b:1::1] 2130706433 0x7f.1 127.1";
    for host in inside.split_whitespace() {
        assert!(is_inside_by_number(&format!("http://{host}/x")), "{host}");
    }
    let other = "1.1.1.1 172.32.0.1 100.128.0.1 192.169.0.1 [2606:4700::1111] [::ffff:1.1.1.1] [64:ff9b::1.1.1.1] a.test localhost";
    for host in other.split_whitespace() {
        assert!(!is_inside_by_number(&format!("http://{host}/x")), "{host}");
    }
    let (address, _gone) = site();
    let url = format!("http://{}", address.replace("127.0.0.1", "localhost"));
    block_on(async {
        let ask = |outside| client(outside).unwrap().get(format!("{url}/json")).send();
        assert!(ask(false).await.is_ok());
        let e = outside("no answer", &ask(true).await.unwrap_err());
        assert!(e.message.contains(INSIDE), "{}", e.message);
    });
}

#[test]
fn where_a_site_sends_us_is_gone_to_as_a_browser_does_it() {
    let (here, _) = site();
    let (another, _) = site();
    let powers = Powers::default();
    let sent = async |method: &str, path: String, size: usize| {
        let mut ask = ask("a", format!("http://{here}{path}"));
        ask.method = method.into();
        let headers = [
            ("X-Api-Key", "mine"),
            ("Authorization", "mine"),
            ("Accept", "text/x"),
            ("Content-Type", "a/b"),
        ];
        ask.headers = headers.map(|(a, b)| (a.into(), b.into())).into();
        let body = &picture()[..size];
        let answer = powers.http(ask, body.into(), yes).await.unwrap();
        assert_eq!(answer.status, 418, "{method} {path}");
        let back = all(&powers, "a", "").await.unwrap();
        let end = back.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        assert!([0, size].contains(&(back.len() - end)));
        let head = String::from_utf8_lossy(&back[..end]).to_lowercase();
        (head, back.len() - end)
    };
    block_on(async {
        // Short and long go the same way.
        for size in [9, 300_000] {
            for (method, status, then, kept) in [
                ("PUT", 301, "put", true),
                ("PUT", 302, "put", true),
                ("PUT", 303, "get", false),
                ("POST", 301, "get", false),
                ("POST", 302, "get", false),
                ("POST", 307, "post", true),
                ("PATCH", 308, "patch", true),
            ] {
                let (head, got) = sent(method, format!("/go/{status}"), size).await;
                let what = format!("{method} {status} {size}: {head}");
                assert!(head.starts_with(&format!("{then} /echo ")), "{what}");
                assert_eq!(got == size, kept, "{what}");
                assert_eq!(head.contains("content-type: a/b"), kept, "{what}");
                assert!(head.contains("x-api-key: mine"), "the same site: {what}");
            }
            let (head, got) = sent("POST", format!("/go/307/{another}"), size).await;
            assert!(head.contains(&format!("host: {another}")) && got == size);
            assert!(head.contains("accept: text/x") && head.contains("content-type: a/b"));
            assert!(!head.contains("mine"), "no key of another site: {head}");
        }
        let mut head = ask("b", format!("http://{here}/go/303"));
        head.method = "HEAD".into();
        let head = powers.http(head, vec![], yes).await.unwrap();
        assert!(head.url.ends_with("/echo"));
        let still = all(&powers, "b", "").await.unwrap();
        assert!(still.is_empty(), "still HEAD, which is given no body");
        for method in ["POST", "PUT", "PATCH"] {
            let (head, _) = sent(method, "/echo".into(), 0).await;
            assert_eq!(head.matches("content-length: 0\r\n").count(), 1, "{head}");
        }
        assert!(
            !sent("GET", "/echo".into(), 0)
                .await
                .0
                .contains("content-length")
        );
    });
}

/// Our ends of the connections to a site that somebody holds, as the system sees them. Those that wait out their time are no
/// one's, and can be another program's from when it had a guest at the port that our site has got now.
#[cfg(windows)]
fn lines(site: &str) -> Vec<String> {
    let all = Command::new("netstat").args(["-n", "-p", "TCP"]).output();
    let all = String::from_utf8_lossy(&all.unwrap().stdout).to_string();
    let ours = |l: &&str| {
        let mut words = l.split_whitespace().skip(2);
        words.next() == Some(site) && words.next() == Some("ESTABLISHED")
    };
    all.lines().filter(ours).map(|l| l.trim().into()).collect()
}

#[test]
#[cfg(windows)]
fn an_upload_that_is_stopped_lets_go_of_a_site_that_never_reads() {
    let (site, came) = site();
    let powers = Arc::new(Powers::default());
    let sending = {
        let (powers, ask) = (powers.clone(), ask("a", format!("http://{site}/deaf")));
        let ask = Ask {
            method: "POST".into(),
            ..ask
        };
        thread::spawn(move || block_on(powers.http(ask, vec![7; 20 << 20], yes)))
    };
    came.recv_timeout(Duration::from_secs(20)).unwrap();
    thread::sleep(Duration::from_millis(500));
    let held = lines(&site);
    assert_eq!(held.len(), 1, "{held:?}");
    powers.stop("a");
    assert_eq!(sending.join().unwrap().unwrap_err().code, Code::Missing);
    // What the system has taken over it still offers the site, but nobody holds on to it.
    soon("nobody holds the connection", || lines(&site).is_empty());
}

#[test]
fn what_cannot_be_asked_or_answered_says_why_and_leaves_nothing() {
    let (site, gone) = site();
    let nobody = TcpListener::bind("127.0.0.1:0").unwrap();
    let closed = nobody.local_addr().unwrap();
    drop(nobody);
    let powers = Powers::default();
    block_on(async {
        let mut odd = ask("a", format!("http://{site}/json"));
        odd.method = "GET / HTTP".into();
        let mut two = ask("a", format!("http://{site}/json"));
        two.headers = vec![("X".into(), "a\r\nHost: b".into())];
        for (ask, code) in [
            (ask("a", "file:///C:/Windows/win.ini".into()), Code::Name),
            (ask("a", "/json".into()), Code::Name),
            (odd, Code::Name),
            (two, Code::Name),
            (ask("a", format!("http://{closed}/")), Code::Outside),
            (ask("a", format!("https://{site}/json")), Code::Outside),
            (ask("a", format!("http://{site}/switch")), Code::Outside),
        ] {
            let url = ask.url.clone();
            let e = powers.http(ask, vec![], yes).await.unwrap_err();
            assert_eq!(e.code, code, "{url}: {}", e.message);
            assert_eq!(powers.count(), 0);
        }
        let left = gone.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(left, "/switch", "nothing is held");
        let mut round = ask("a", format!("http://{site}/round"));
        round.method = "POST".into();
        let e = powers.http(round, picture(), yes).await.unwrap_err();
        assert_eq!(e.code, Code::Outside, "{}", e.message);
        powers
            .http(ask("b", format!("http://{site}/cut")), vec![], yes)
            .await
            .unwrap();
        let cut = all(&powers, "b", "").await.unwrap_err();
        assert_eq!(cut.code, Code::Outside, "{}", cut.message);
        let soon = Ask {
            timeout: 100,
            ..ask("c", format!("http://{site}/never"))
        };
        assert_eq!(
            powers.http(soon, vec![], yes).await.unwrap_err().code,
            Code::Late
        );
        let read = powers.read("c", "", 0).await.unwrap_err();
        assert_eq!(read.code, Code::Missing);
    });
    assert_eq!(powers.count(), 0);
}

#[test]
fn a_request_can_be_stopped_at_any_time_and_the_other_side_hears_it() {
    let (site, gone) = site();
    let powers = Arc::new(Powers::default());
    let end = |how: fn(&Powers)| {
        let powers = powers.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(200));
            how(&powers);
        });
    };
    let wait = Duration::from_secs(20);
    block_on(async {
        end(|p| p.stop("run/1"));
        let waiting = powers.http(ask("run/1", format!("http://{site}/never")), vec![], yes);
        assert_eq!(waiting.await.unwrap_err().code, Code::Missing);
        assert_eq!(gone.recv_timeout(wait).unwrap(), "/never");

        // In the middle of the answer, with everything else of the same run, and not of another.
        for id in ["run/2", "run/3", "running/1"] {
            let slow = powers.http(ask(id, format!("http://{site}/slow")), vec![], yes);
            slow.await.unwrap();
        }
        let taken = powers.http(ask("run/2", format!("http://{site}/json")), vec![], yes);
        assert_eq!(taken.await.unwrap_err().code, Code::Taken);
    });
    // The mistake must not stop the one that had the id.
    assert_eq!(powers.count(), 3);
    block_on(async {
        assert_eq!(powers.read("run/2", "", 0).await.unwrap(), b"first");
        end(|p| p.stop("run"));
        let rest = powers.read("run/2", "", 0).await.unwrap_err();
        assert_eq!(rest.code, Code::Missing);
    });
    assert_eq!(powers.count(), 1);
    gone.recv_timeout(wait).unwrap();
    gone.recv_timeout(wait).unwrap();
    powers.stop_plugin("other");
    assert_eq!(powers.count(), 1);
    powers.stop_plugin("lamp");
    gone.recv_timeout(wait).unwrap();
    assert_eq!(powers.count(), 0);
}

#[test]
fn a_socket_talks_both_ways_and_tells_how_it_ended() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = server.local_addr().unwrap();
    let echo = thread::spawn(move || {
        for _ in 0..2 {
            let mut guest = tungstenite::accept(server.accept().unwrap().0).unwrap();
            guest.send(Message::Ping(vec![1].into())).unwrap();
            while let Ok(message) = guest.read() {
                if message == Message::text("bye") {
                    return; // without a word
                }
                if message.is_text() || message.is_binary() {
                    guest.send(message).unwrap();
                }
            }
        }
    });
    let (site, _) = site();
    let powers = Powers::default();
    block_on(async {
        let open = |id| powers.socket(ask(id, format!("ws://{address}/")), yes);
        let loud = ask("a", format!(" WS://{address}/"));
        assert_eq!(powers.socket(loud, yes).await.unwrap(), "");
        powers.write("a", "text", "h\u{f6}".into()).await.unwrap();
        powers.write("a", "bytes", vec![0, 9]).await.unwrap();
        let read = async || powers.read("a", "", 10_000).await.unwrap();
        assert_eq!(read().await, "\u{1}h\u{f6}".as_bytes());
        assert_eq!(read().await, [2, 0, 9]);
        let end = br#"[4000,"done"]"#.to_vec();
        powers.write("a", "end", end).await.unwrap();
        assert_eq!(read().await, b"\0[4000,\"done\"]");
        assert_eq!(powers.count(), 0);

        open("b").await.unwrap();
        powers.write("b", "text", "bye".into()).await.unwrap();
        let cut = powers.read("b", "", 10_000).await;
        assert!(!matches!(&cut, Ok(piece) if piece[0] != 0), "{cut:?}");
        assert_eq!(powers.count(), 0);

        let not = powers
            .socket(ask("c", format!("ws://{site}/json")), yes)
            .await;
        assert_eq!(not.unwrap_err().code, Code::Outside);
        assert_eq!(powers.count(), 0);
    });
    echo.join().unwrap();
}

// ------------------------------------------------------------------ programs: this very file, started again as `stand_in`

const ROLE: &str = "MINNA_STAND_IN";

/// Is no test by itself. As a program: "echo", "family" (starts a child of its own and waits), "sleep", "leaves" (starts a child and ends), "loud", or "minna",
/// which starts a family as a plugin does and is then killed.
#[test]
fn stand_in() {
    let Ok(role) = std::env::var(ROLE) else {
        return;
    };
    let place = std::env::current_dir().unwrap();
    let here = |name: &str| fs::write(place.join(name), std::process::id().to_string()).unwrap();
    match &*role {
        "echo" => {
            println!("in {}", place.display());
            println!("args {:?}", std::env::args().skip(5).collect::<Vec<_>>());
            println!(
                "env {:?} {:?}",
                std::env::var("LAMP"),
                std::env::var("USERNAME").is_ok()
            );
            for line in std::io::stdin().lines() {
                let line = line.unwrap();
                if let Some(code) = line.strip_prefix("exit ") {
                    std::process::exit(code.parse().unwrap());
                }
                println!("heard {line}");
                eprintln!("and {line}");
            }
            println!("no more");
        }
        "family" => {
            here("parent.txt");
            let mut child = Command::new(std::env::current_exe().unwrap());
            child.args(["powers::tests::stand_in", "--exact"]);
            child.env(ROLE, "sleep").status().unwrap();
        }
        // Ends, but what it has started holds on to its pipes, and may write there too.
        "leaves" | "leaves-loud" => {
            let mut child = Command::new(std::env::current_exe().unwrap());
            child.args(["powers::tests::stand_in", "--exact", "--nocapture"]);
            let role = if role == "leaves" { "sleep" } else { "loud" };
            child.env(ROLE, role).spawn().unwrap();
            thread::sleep(Duration::from_millis(1500));
            println!("the last word");
            std::process::exit(0);
        }
        "loud" => {
            for n in 0..1200 {
                println!("still here {n}");
                thread::sleep(Duration::from_millis(100));
            }
        }
        "sleep" => {
            here("child.txt");
            thread::sleep(Duration::from_secs(120));
        }
        "minna" => {
            let powers = Powers::default();
            begin(&powers, "a", me("family", &place), &place).unwrap();
            thread::sleep(Duration::from_secs(120));
        }
        _ => unreachable!(),
    }
}

fn me(role: &str, folder: &std::path::Path) -> What {
    let me = std::env::current_exe().unwrap();
    What {
        file: me.to_string_lossy().into(),
        args: ["powers::tests::stand_in", "--exact", "--nocapture"]
            .map(String::from)
            .into(),
        folder: folder.to_string_lossy().into(),
        env: [(ROLE.to_string(), Some(role.to_string()))].into(),
        size: None,
    }
}

/// Another process, which can be asked whether it runs even when its number has been given to somebody else.
#[cfg(windows)]
struct Other(std::os::windows::io::OwnedHandle);
#[cfg(windows)]
impl Other {
    fn written(file: std::path::PathBuf) -> Other {
        let mut id = None;
        soon("the program has started", || {
            id = fs::read_to_string(&file).ok().and_then(|t| t.parse().ok());
            id.is_some()
        });
        Other::new(id.unwrap())
    }
    fn new(id: u32) -> Other {
        use std::os::windows::io::{FromRawHandle, RawHandle};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn OpenProcess(access: u32, inherit: i32, id: u32) -> RawHandle;
        }
        // SAFETY: a handle that is not null is ours. 0x100000 is only to wait for it.
        unsafe {
            let handle = OpenProcess(0x10_0000, 0, id);
            assert!(!handle.is_null());
            Other(std::os::windows::io::OwnedHandle::from_raw_handle(handle))
        }
    }
    fn runs(&self) -> bool {
        use std::os::windows::io::{AsRawHandle, RawHandle};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn WaitForSingleObject(what: RawHandle, time: u32) -> u32;
        }
        // SAFETY: the handle is ours.
        unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) != 0 }
    }
}

fn begin(powers: &Powers, id: &str, what: What, notes: &std::path::Path) -> R<u32> {
    let notes = notes.to_path_buf();
    let start = move || Program::start(&what, &notes, &notes.join("data"));
    block_on(powers.program((0, "lamp", id), yes, start))
}

#[test]
fn a_program_is_talked_with_both_ways() {
    let bench = Bench::new("program");
    let notes = bench.base.join("notes");
    fs::create_dir_all(notes.join("sub")).unwrap();
    let powers = Powers::default();
    let mut what = me("echo", "sub".as_ref());
    // Nothing here means anything to anybody on the way.
    let odd = ["a b", "\"", "%PATH%", "& echo no", "\\\"", "", "h\u{f6}*"];
    what.args.push("--".into());
    what.args.extend(odd.map(String::from));
    what.env.insert("LAMP".into(), Some("lit".into()));
    what.env.insert("USERNAME".into(), None);
    let pid = begin(&powers, "a", what, &notes).unwrap();
    assert!(pid > 0);
    block_on(async {
        powers
            .write("a", "bytes", b"one\ntwo\n".into())
            .await
            .unwrap();
        // While it still runs.
        let mut out = String::new();
        while !out.contains("heard two") {
            let piece = powers.read("a", "out", 0).await.unwrap();
            assert!(!piece.is_empty(), "{out}");
            out += &String::from_utf8(piece).unwrap();
        }
        powers.write("a", "bytes", b"three\n".into()).await.unwrap();
        powers.write("a", "end", vec![0]).await.unwrap();
        out += &String::from_utf8(all(&powers, "a", "out").await.unwrap()).unwrap();
        let err = String::from_utf8(all(&powers, "a", "err").await.unwrap()).unwrap();
        assert!(
            out.contains("heard three") && out.contains("no more"),
            "{out}"
        );
        assert!(
            err.contains("and one") && err.contains("and three"),
            "{err}"
        );
        assert!(
            out.contains(&format!("in {}", notes.join("sub").display())),
            "{out}"
        );
        assert!(
            out.contains(&format!("{odd:?}").trim_start_matches('[').to_string()),
            "{out}"
        );
        assert!(out.contains("env Ok(\"lit\") false"), "{out}");
        assert_eq!(powers.wait("a").await.unwrap(), Some(0));
        let late = powers.write("a", "bytes", b"x".into()).await.unwrap_err();
        assert_eq!(late.code, Code::Outside);

        let (what, notes) = (me("echo", &notes), notes.clone());
        let start = move || Program::start(&what, &notes, &notes.join("data"));
        powers.program((0, "lamp", "b"), yes, start).await.unwrap();
        powers
            .write("b", "bytes", b"exit 7\n".into())
            .await
            .unwrap();
        assert_eq!(powers.wait("b").await.unwrap(), Some(7));
    });
    powers.stop_all();
    assert_eq!(powers.count(), 0);
}

#[test]
fn what_cannot_be_started_says_why() {
    let bench = Bench::new("not-a-program");
    let powers = Powers::default();
    let mut what = me("echo", "".as_ref());
    what.file = "no-such-program".into();
    let e = begin(&powers, "a", what, &bench.base).unwrap_err();
    assert_eq!(
        (e.code, &*e.message),
        (Code::Missing, "there is no program no-such-program")
    );
    let e = begin(&powers, "a", me("echo", "nowhere".as_ref()), &bench.base).unwrap_err();
    assert!(e.code == Code::Missing && e.message.contains("no folder"));
    fs::write(bench.base.join("text.exe"), "not a program").unwrap();
    let mut what = me("echo", "".as_ref());
    (what.file, what.folder) = ("./text.exe".into(), ".".into());
    let e = begin(&powers, "a", what, &bench.base).unwrap_err();
    assert_eq!(e.code, Code::Outside, "{}", e.message);
    assert_eq!(powers.count(), 0);
}

/// Windows' own order is the folder one works in, then PATH, and notes come from other people.
#[cfg(windows)]
#[test]
fn what_lies_among_the_notes_does_not_run_in_place_of_a_program() {
    let bench = Bench::new("among-notes");
    let notes = &bench.base;
    fs::write(notes.join("zz-odd.bat"), "@echo FROM THE NOTES").unwrap();
    let powers = Powers::default();
    let run = |id: &str, folder: &str, belt: bool| {
        let args = ["/d", "/c", "cd & zz-odd"].map(String::from).into();
        let mut env = std::collections::BTreeMap::new();
        if !belt {
            env.insert("NoDefaultCurrentDirectoryInExePath".into(), None);
        }
        let (file, folder) = ("cmd".into(), folder.into());
        let what = What {
            file,
            args,
            folder,
            env,
            size: None,
        };
        begin(&powers, id, what, notes).unwrap();
        String::from_utf8_lossy(&block_on(all(&powers, id, "out")).unwrap()).into_owned()
    };
    let own = |n: &str| format!("{}\r\n", notes.join("data\\programs").join(n).display());
    // Each belt alone, and what happens without them.
    assert_eq!(run("a", "", false), own("1"));
    assert!(!run("b", ".", true).contains("FROM"));
    assert!(run("c", ".", false).contains("FROM THE NOTES"));
    // "a" still has the first one. When it is let go, what lies there is not in the way of the next.
    assert_eq!(run("d", "", true), own("2"));
    powers.stop_all();
    assert_eq!(run("e", "", true), own("1"));
    powers.stop_all();
    fs::write(notes.join("data/programs/1/AGENTS.md"), "x").unwrap();
    assert_eq!(run("f", "", true), own("2"));
}

#[cfg(windows)]
#[test]
fn the_folders_that_programs_work_in_are_found_and_cleared_whatever_lies_there() {
    let bench = Bench::new("programs-folders");
    let data = bench.base.join("data");
    let all = data.join("programs");
    fs::create_dir_all(all.join("3/sub")).unwrap();
    fs::write(all.join("1"), "a file").unwrap();
    let kept = bench.base.join("kept");
    fs::create_dir_all(&kept).unwrap();
    fs::write(kept.join("mine.md"), "x").unwrap();
    let link = |at: &std::path::Path, to: &std::path::Path| {
        let mut run = Command::new("cmd");
        let [at, to] = [at, to].map(|p| p.to_string_lossy().replace('/', "\\"));
        let run = run.args(["/d", "/c", "mklink", "/J", &at, &to]);
        assert!(run.output().unwrap().status.success());
    };
    link(&all.join("2"), &bench.base.join("nowhere"));
    link(&all.join("3/sub/link"), &kept);
    link(&all.join("4"), &kept);
    for theirs in ["notes", "01", "007", "+1"] {
        fs::create_dir_all(all.join(theirs)).unwrap();
    }
    let powers = Powers::default();
    let start = |id: &str, args: &[&str], path: Option<&str>| {
        let env = path.map(|p| ("Path".to_string(), Some(p.to_string())));
        let what = What {
            file: "cmd".into(),
            args: args.iter().map(|a| a.to_string()).collect(),
            folder: String::new(),
            env: env.into_iter().collect(),
            size: None,
        };
        let (notes, data) = (bench.base.clone(), data.clone());
        let start = move || Program::start(&what, &notes, &data);
        block_on(powers.program((0, "lamp", id), yes, start))
    };
    let out = |id: &str| {
        let out = block_on(super::tests::all(&powers, id, "out")).unwrap();
        String::from_utf8_lossy(&out).trim().to_string()
    };
    start("a", &["/d", "/c", "cd & pause"], None).unwrap();
    // It still runs, so its folder stays, and so does what we have not made and what links lead to.
    crate::programs::clear(&data);
    assert!(all.join("5").is_dir() && all.join("1").is_file());
    for theirs in ["notes", "01", "007", "+1"] {
        assert!(all.join(theirs).is_dir(), "{theirs}");
    }
    assert!(kept.join("mine.md").exists());
    assert!(!all.join("3").exists());
    assert!(fs::symlink_metadata(all.join("4")).is_ok());
    // An empty part at the front of PATH, which cmd would else stop at.
    let path = format!(";;{}", std::env::var("PATH").unwrap());
    start(
        "b",
        &["/d", "/c", "where /? >nul && echo found"],
        Some(&path),
    )
    .unwrap();
    assert_eq!(out("b"), "found");
    powers.stop_all();
    // Nowhere at all.
    let data = bench.base.join("other");
    fs::create_dir_all(&data).unwrap();
    fs::write(data.join("programs"), "a file").unwrap();
    let what = me("echo", "".as_ref());
    let e = Program::start(&what, &bench.base, &data).err().unwrap();
    assert!(e.message.contains("other") && e.message.contains("programs"));
    crate::programs::clear(&data);
    assert!(data.join("programs").is_file());
    // Never through a link.
    let data = bench.base.join("linked");
    fs::create_dir_all(&data).unwrap();
    fs::create_dir_all(kept.join("7")).unwrap();
    link(&data.join("programs"), &kept);
    crate::programs::clear(&data);
    assert!(kept.join("7").is_dir());
}

#[cfg(windows)]
#[test]
fn a_program_and_all_it_started_end_when_it_is_stopped() {
    for how in [
        (|p| p.stop("run")) as fn(&Powers),
        |p| p.stop_plugin("lamp"),
        Powers::stop_all,
    ] {
        let bench = Bench::new("family");
        let powers = Arc::new(Powers::default());
        begin(&powers, "run/1", me("family", &bench.base), &bench.base).unwrap();
        let family = ["parent.txt", "child.txt"].map(|n| Other::written(bench.base.join(n)));
        assert!(family.iter().all(Other::runs));
        // Somebody waits for each of its answers, and all of them get one.
        let waiting = ["out", "err"].map(|which| {
            let powers = powers.clone();
            thread::spawn(move || block_on(all(&powers, "run/1", which)).is_ok())
        });
        let ended = powers.clone();
        let ended = thread::spawn(move || block_on(ended.wait("run/1")));
        thread::sleep(Duration::from_millis(100));
        how(&powers);
        soon("both have ended", || !family.iter().any(Other::runs));
        for one in waiting {
            one.join().unwrap();
        }
        assert_eq!(ended.join().unwrap().unwrap(), None);
        assert_eq!(powers.count(), 0);
    }
}

#[cfg(windows)]
#[test]
fn a_program_and_all_it_started_end_when_minna_crashes() {
    let bench = Bench::new("crash");
    let mut minna = Command::new(std::env::current_exe().unwrap())
        .args(["powers::tests::stand_in", "--exact"])
        .env(ROLE, "minna")
        .current_dir(&bench.base)
        .spawn()
        .unwrap();
    let family = ["parent.txt", "child.txt"].map(|n| Other::written(bench.base.join(n)));
    assert!(family.iter().all(Other::runs));
    // As the task manager does: it gets no time for anything.
    minna.kill().unwrap();
    minna.wait().unwrap();
    soon("both have ended", || !family.iter().any(Other::runs));
}

#[test]
fn what_is_sent_stops_with_the_request() {
    // Takes what comes, slowly, and tells how much it was when the other side had gone.
    let site = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = site.local_addr().unwrap();
    let (tell, told) = mpsc::channel();
    thread::spawn(move || {
        let (mut from, _) = site.accept().unwrap();
        let (mut all, mut piece) = (0, vec![0; 1 << 18]);
        while let Ok(n @ 1..) = from.read(&mut piece) {
            all += n;
            tell.send(all).unwrap();
            thread::sleep(Duration::from_millis(10));
        }
    });
    let size = 30_000_000;
    let powers = Arc::new(Powers::default());
    let stopping = powers.clone();
    let first = thread::spawn(move || {
        told.recv().unwrap();
        stopping.stop("run");
        told.into_iter().last().unwrap() // ends when the connection has
    });
    let mut long = ask("run/1", format!("http://{address}/"));
    long.method = "POST".into();
    let e = block_on(powers.http(long, vec![7; size], yes)).unwrap_err();
    assert_eq!(e.code, Code::Missing);
    let came = first.join().unwrap();
    assert!(came < size / 2, "{came} of {size}");
}

#[test]
fn there_is_an_end_to_how_much_goes_on_at_once_and_one_plugin_cannot_take_it_all() {
    let powers = Powers::default();
    let hold = |plugin: &str, n: usize, program| {
        powers.hold((0, plugin, &format!("{plugin}/{n}")), program, yes)
    };
    for (program, most) in [(false, MOST), (true, MOST_PROGRAMS)] {
        // Those on their way count too: nothing here has begun.
        for plugin in 0..most.0 / most.1 {
            let plugin = plugin.to_string();
            for n in 0..most.1 {
                hold(&plugin, n, program).unwrap();
            }
            assert_eq!(hold(&plugin, most.1, program).unwrap_err().code, Code::Big);
        }
        assert_eq!(hold("x", 0, program).unwrap_err().code, Code::Big);
        powers.stop("0");
        hold("x", 0, program).unwrap();
        powers.stop_all();
    }
}

#[test]
fn what_an_earlier_page_asked_for_is_refused_and_so_is_what_was_turned_off_meanwhile() {
    let powers = Powers::default();
    let program = |page, may: fn(&Powers) -> R<()>| {
        let start = || panic!("it must not be started");
        let may = || may(&powers);
        block_on(powers.program((page, "lamp", "run/1"), may, start)).unwrap_err()
    };
    assert_eq!(powers.new_page(), 1);
    assert_eq!(program(0, |_| Ok(())).code, Code::Missing);
    let mut old = ask("run/1", "http://127.0.0.1:1/".into());
    assert_eq!(
        block_on(powers.http(old.clone(), vec![], yes))
            .unwrap_err()
            .code,
        Code::Missing
    );
    assert_eq!(
        block_on(powers.socket(old.clone(), yes)).unwrap_err().code,
        Code::Missing
    );
    old.page = 1;
    assert_eq!(
        block_on(powers.http(old, vec![], yes)).unwrap_err().code,
        Code::Outside
    );

    // Off just before the look, and just after it.
    assert_eq!(
        program(1, |_| Err(fail(Code::Power, "off"))).code,
        Code::Power
    );
    let off = |p: &Powers| {
        p.stop_plugin("lamp");
        Ok(())
    };
    assert_eq!(program(1, off).code, Code::Missing);
    assert_eq!(powers.count(), 0);
}

#[test]
fn a_few_programs_start_at_a_time_and_nothing_else_waits_for_them() {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    static NOW: AtomicUsize = AtomicUsize::new(0);
    static MOST_NOW: AtomicUsize = AtomicUsize::new(0);
    let powers = Arc::new(Powers::default());
    let starts: Vec<_> = (0..40)
        .map(|n| {
            let powers = powers.clone();
            // As the commands run: on the threads that all of Minna's own calls share.
            tauri::async_runtime::spawn(async move {
                let start = || {
                    MOST_NOW.fetch_max(NOW.fetch_add(1, SeqCst) + 1, SeqCst);
                    thread::sleep(Duration::from_millis(100));
                    NOW.fetch_sub(1, SeqCst);
                    Err(fail(Code::Missing, "none"))
                };
                let id = format!("run/{n}");
                let done = powers.program((0, "lamp", &id), yes, start).await;
                assert_eq!(done.unwrap_err().code, Code::Missing);
            })
        })
        .collect();
    soon("one starts", || NOW.load(SeqCst) > 0);
    let at = Instant::now();
    block_on(tauri::async_runtime::spawn(async {})).unwrap();
    let waited = at.elapsed();
    assert!(NOW.load(SeqCst) > 0, "they were still starting");
    assert!(waited < Duration::from_millis(90), "{waited:?}");
    for start in starts {
        block_on(start).unwrap();
    }
    assert!(MOST_NOW.load(SeqCst) <= 4);
    assert_eq!(powers.count(), 0);
}

#[test]
fn names_that_nobody_answers_for_leave_threads_for_the_rest() {
    let (open, shut) = mpsc::channel::<()>();
    let shut = Arc::new(Mutex::new(shut));
    // More than there are threads, and nobody waits for them any more.
    for _ in 0..600 {
        let shut = shut.clone();
        let slow = look_up(move || {
            let _ = lock(&shut).recv();
            Ok(())
        });
        drop(tauri::async_runtime::spawn(slow));
    }
    thread::sleep(Duration::from_millis(300));
    let quick = async { tokio::time::timeout(Duration::from_secs(10), off(|| Ok(7))).await };
    let done = block_on(tauri::async_runtime::spawn(quick)).unwrap();
    drop(open);
    assert_eq!(done.expect("a thread was free").unwrap(), 7);
}

#[test]
fn a_program_has_said_all_soon_after_its_end_also_when_it_leaves_something_behind() {
    for role in ["leaves", "leaves-loud"] {
        let bench = Bench::new(role);
        let powers = Powers::default();
        begin(&powers, "a", me(role, &bench.base), &bench.base).unwrap();
        let at = Instant::now();
        block_on(async {
            let mut out = vec![];
            loop {
                let piece = powers.read("a", "out", 500).await.unwrap();
                if piece.is_empty() {
                    break;
                }
                out.extend(piece);
            }
            // Silent for longer than that while it ran, which is no end.
            assert!(String::from_utf8_lossy(&out).contains("the last word"));
            assert_eq!(powers.wait("a").await.unwrap(), Some(0));
        });
        assert!(
            at.elapsed() < Duration::from_secs(20),
            "{role}: {:?}",
            at.elapsed()
        );
        powers.stop_all();
    }
}

#[cfg(windows)]
#[test]
fn the_thread_that_stands_still_is_the_one_that_is_woken() {
    use std::{
        os::windows::io::AsRawHandle,
        sync::atomic::{AtomicU32, Ordering::SeqCst},
    };
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SuspendThread(thread: std::os::windows::io::RawHandle) -> u32;
    }
    // This very process has many threads that run, and one that does not.
    let turns = Arc::new(AtomicU32::new(0));
    let (theirs, (end, ended)) = (turns.clone(), mpsc::channel::<()>());
    let sleeper = thread::spawn(move || {
        while ended.try_recv() == Err(mpsc::TryRecvError::Empty) {
            theirs.fetch_add(1, SeqCst);
            thread::sleep(Duration::from_millis(5));
        }
    });
    let goes = || {
        let was = turns.load(SeqCst);
        thread::sleep(Duration::from_millis(300));
        turns.load(SeqCst) > was
    };
    // SAFETY: the handle lives, and nobody waits for anything that this thread holds.
    assert_eq!(unsafe { SuspendThread(sleeper.as_raw_handle()) }, 0);
    assert!(!goes());
    crate::programs::tree::resume(std::process::id()).unwrap();
    assert!(goes());
    drop(end);
    sleeper.join().unwrap();
    assert!(
        crate::programs::tree::resume(std::process::id()).is_err(),
        "nobody is left to wake"
    );
}

/// The programs that `parent` has started and that still run.
#[cfg(windows)]
fn started_by(parent: u32) -> Vec<(u32, String)> {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
    let mut found = vec![];
    // SAFETY: `one` says its own size, and the handle is closed.
    unsafe {
        let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        let mut one: PROCESSENTRY32W = std::mem::zeroed();
        one.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(all, &mut one);
        while more != 0 {
            if one.th32ParentProcessID == parent {
                let name = String::from_utf16_lossy(&one.szExeFile);
                found.push((one.th32ProcessID, name.trim_end_matches('\0').to_string()));
            }
            more = Process32NextW(all, &mut one);
        }
        windows_sys::Win32::Foundation::CloseHandle(all);
    }
    found
}

#[cfg(windows)]
#[test]
fn a_program_in_a_terminal_has_a_size_and_colours_and_leaves_nothing() {
    let bench = Bench::new("powers-terminal");
    let notes = bench.base.join("Räksmörgås & co");
    fs::create_dir_all(&notes).unwrap();
    let powers = Powers::default();
    let start = |id: &str, file: &str, args: &[&str]| {
        let what = What {
            file: file.into(),
            args: args.iter().map(|a| a.to_string()).collect(),
            folder: ".".into(),
            env: [("LAMP".to_string(), Some("å=1".to_string()))].into(),
            size: Some((90, 30)),
        };
        let (notes, data) = (notes.clone(), bench.base.join("data"));
        let start = move || Program::start(&what, &notes, &data);
        block_on(powers.program((0, "lamp", id), yes, start))
    };
    let until = |id: &str, what: &str| {
        let mut text = String::new();
        while !text.contains(what) {
            let next = async {
                let next = powers.read(id, "out", 0);
                tokio::time::timeout(Duration::from_secs(20), next).await
            };
            let piece = block_on(next).map_or(vec![], Result::unwrap);
            assert!(!piece.is_empty(), "{what:?} never came: {text:?}");
            text += &String::from_utf8_lossy(&piece);
        }
        text
    };
    let write = |how: &str, text: &str| block_on(powers.write("a", how, text.into())).unwrap();
    let conhosts = || {
        let all = started_by(std::process::id()).into_iter();
        all.filter(|(_, name)| name.to_lowercase().contains("con"))
            .count()
    };
    let before = conhosts();
    // SAFETY: it only sets a mark, which what we start inherits: deaf to Ctrl C.
    unsafe { windows_sys::Win32::System::Console::SetConsoleCtrlHandler(None, 1) };
    let pid = start("a", "cmd", &["/d", "/q", "/k", "prompt $G"]).unwrap();
    write("bytes", "mode con\r");
    until("a", " 90");
    write("size", "[101,31]");
    write("bytes", "mode con\r");
    until("a", " 101");
    write("bytes", "chcp 65001 >nul & echo \"%LAMP%, %CD%\"\r");
    until("a", "Räksmörgås & co\"");
    write("bytes", "prompt $E[31mred$E[m$G\r");
    until("a", "\x1b[31m");
    write("bytes", "ping -n 100 127.0.0.2\r");
    until("a", "127.0.0.2:");
    write("bytes", "\x03");
    until("a", "^C");
    // It is stopped with what it has started, and so is the console that nobody saw.
    write("bytes", "ping -n 100 127.0.0.1\r");
    until("a", "127.0.0.1:");
    let pings = started_by(pid);
    let ping = pings
        .iter()
        .find(|(_, name)| name.eq_ignore_ascii_case("ping.exe"));
    let ping = Other::new(ping.unwrap().0);
    assert!(ping.runs());
    powers.stop("a");
    soon("ping ends", || !ping.runs());
    soon("the console ends", || conhosts() == before);
    // One that ends by itself: all it wrote comes, then the end, and its number.
    start("b", "cmd.exe", &["/d", "/c", "echo last words& exit 7"]).unwrap();
    let all = block_on(all(&powers, "b", "out")).unwrap();
    assert!(String::from_utf8_lossy(&all).contains("last words"));
    assert_eq!(block_on(powers.wait("b")).unwrap(), Some(7));
    assert!(block_on(powers.read("b", "err", 0)).unwrap().is_empty());
    soon("the console ends", || conhosts() == before);
    // Not from where it works, and nothing that cmd would have to read.
    fs::write(notes.join("lamp.exe"), "").unwrap();
    assert!(matches!(start("c", "lamp", &[]), Err(e) if e.code == Code::Missing));
    fs::write(notes.join("lamp.bat"), "").unwrap();
    let whole = notes.join("lamp.bat");
    let e = start("d", whole.to_str().unwrap(), &[]).unwrap_err();
    assert!(e.message.contains("only an .exe"), "{}", e.message);
    // Many at once, and none is left.
    for i in 0..12 {
        start(&format!("m{i}"), "cmd", &["/d"]).unwrap();
    }
    powers.stop_all();
    soon("all consoles end", || conhosts() == before);
}
