use super::*;
use crate::notes::tests::Bench;
use std::io::Write;
use tauri::async_runtime::block_on;

#[test]
fn a_key_has_two_that_are_held_and_one_that_is_pressed() {
    for (name, with, code) in [
        ("Alt Shift N", 5, 0x4e),
        ("ctrl+alt+f5", 3, 0x74),
        ("Win Shift ArrowUp", 12, 0x26),
        ("Ctrl Shift 7", 6, 0x37),
        ("Ctrl Alt Shift F24", 7, 0x87),
        ("Alt Win Space", 9, 0x20),
    ] {
        assert_eq!(key(name).unwrap(), (with, code), "{name}");
    }
    // Neither what one writes with nor what one copies with.
    for name in [
        "N",
        "Shift N",
        "Ctrl C",
        "Alt F4",
        "",
        "Ctrl Alt",
        "Ctrl Alt N M",
        "Ctrl Ctrl N",
        "Ctrl Alt F25",
        "Ctrl Alt F0",
        "Ctrl Alt \u{e5}",
        "Ctrl Alt Delete",
    ] {
        assert_eq!(key(name).unwrap_err().code, Code::Name, "{name}");
    }
}

/// With a key that no keyboard has, so that nobody misses it meanwhile, and a press that is only told.
#[test]
#[cfg(windows)]
fn a_key_is_told_each_time_and_free_again_afterwards() {
    const NOBODYS: &str = "Ctrl Alt Shift Win F23";
    let news = Arc::new(News::default());
    let first = take(NOBODYS, news.clone()).unwrap();
    let second = take(NOBODYS, news.clone()).err().unwrap();
    assert_eq!(second.code, Code::Taken);
    assert_eq!(second.message, format!("another program uses {NOBODYS}"));
    for _ in 0..2 {
        system::press(&first);
        assert_eq!(block_on(news.read()), ["pressed"]);
    }
    drop(first);
    drop(take(NOBODYS, news).unwrap());
}

/// The clipboard belongs to a "window station". This process moves to the one for programs without a window, so it never sees or changes
/// the person's.
#[cfg(windows)]
fn with_a_clipboard_of_its_own() {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn CreateWindowStationW(name: *const u16, how: u32, may: u32, who: *const u8) -> isize;
        fn SetProcessWindowStation(station: isize) -> i32;
        fn GetProcessWindowStation() -> isize;
        fn CreateDesktopW(
            name: *const u16,
            device: *const u16,
            mode: *const u8,
            how: u32,
            may: u32,
            who: *const u8,
        ) -> isize;
        fn SetThreadDesktop(desktop: isize) -> i32;
        fn GetUserObjectInformationW(
            it: isize,
            what: i32,
            to: *mut u16,
            size: u32,
            needed: *mut u32,
        ) -> i32;
    }
    use std::ptr::{null, null_mut};
    let name: Vec<u16> = "minna-test\0".encode_utf16().collect();
    let mut now = [0u16; 100];
    // SAFETY: the name ends with a zero, and `now` has the room that is said.
    unsafe {
        let own = CreateWindowStationW(null(), 0, 0x37f, null());
        assert!(own != 0 && SetProcessWindowStation(own) != 0);
        let desktop = CreateDesktopW(name.as_ptr(), null(), null(), 0, 0x1ff, null());
        assert!(desktop != 0 && SetThreadDesktop(desktop) != 0);
        let done = GetUserObjectInformationW(
            GetProcessWindowStation(),
            2,
            now.as_mut_ptr(),
            200,
            null_mut(),
        );
        assert!(done != 0);
    }
    let now = String::from_utf16_lossy(&now);
    assert!(
        !now.to_lowercase().starts_with("winsta0"),
        "the person's own: {now}"
    );
}

#[test]
#[cfg(windows)]
fn a_text_goes_to_the_clipboard_and_back() {
    if Bench::given().is_some() {
        with_a_clipboard_of_its_own();
        #[link(name = "user32")]
        unsafe extern "system" {
            fn OpenClipboard(window: isize) -> i32;
            fn CloseClipboard() -> i32;
        }
        const DENIED: i32 = 5;
        // SAFETY: they take no pointer.
        if unsafe { OpenClipboard(0) } != 0 {
            unsafe { CloseClipboard() };
        } else if std::io::Error::last_os_error().raw_os_error() == Some(DENIED) {
            let _ = std::io::stdout().write_all(b"SKIPPED\n"); // `println` is not heard from a test that passes
            return;
        }
        let long = "\u{e5}\u{1f600} ".repeat(100_000);
        for text in ["one\ntwo", "\u{e5}\u{1f600}", "", &long, "last\r\nline"] {
            copy(text).unwrap();
            assert_eq!(copied().unwrap(), text.replace("\r\n", "\n"));
        }
        assert_eq!(
            system::copied().unwrap(),
            "last\r\nline",
            "as Windows has them"
        );
        return;
    }
    let bench = Bench::new("clipboard");
    let done = bench
        .process("desktop::tests::a_text_goes_to_the_clipboard_and_back")
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&done.stdout).to_string();
    assert!(done.status.success() && said.contains("1 passed"), "{said}");
    if said.contains("SKIPPED") {
        let why = "SKIPPED, not tested: Windows denies every clipboard just now (error 5), as while the computer is locked";
        let _ = writeln!(
            std::io::stderr(),
            "\na_text_goes_to_the_clipboard_and_back: {why}"
        );
    }
}

/// Hidden, so nobody sees it. That a message is shown, and what a press on it does, no test can see without showing one.
#[test]
#[cfg(windows)]
fn the_system_takes_the_icon_that_a_message_comes_from() {
    let icon = system::icon("\u{1f600}".repeat(60).as_str(), &"text ".repeat(99), true);
    let Some(icon) = icon else {
        println!("there is no taskbar here");
        return;
    };
    system::take_away(icon);
}

#[test]
fn no_small_window_is_shown_while_the_person_is_asked_something() {
    drop(may_show().unwrap());
    let alone = Alone(());
    *lock(&ASKS) = Some(vec![]);
    assert_eq!(may_show().err().unwrap().code, Code::Busy);
    drop(alone);
    drop(may_show().unwrap());
}

#[test]
fn a_link_leads_to_the_web_and_says_where() {
    let long = |n: usize| format!("https://minna.test/{}", "a".repeat(n));
    for (link, to) in [
        ("https://minna.test/a?b=c&d", "https://minna.test/a?b=c&d"),
        ("HTTP://A.test", "http://a.test/"),
        (&long(1981), &long(1981)),
        (&long(1982), ""),
        ("https://bank.test@minna.test/", ""),
        ("https://:b@minna.test/", ""),
        ("mailto:a@b.test", ""),
        ("file:///C:/a.txt", ""),
        ("javascript:1", ""),
        ("about:blank", ""),
        ("", ""),
    ] {
        assert_eq!(web(link).unwrap_or_default(), to, "{link}");
    }
}

#[test]
fn one_press_opens_one_link_whatever_the_page_says() {
    let (start, mut presses) = (Instant::now(), Presses::default());
    let mut opens = |press: &str, ms: u64| presses.opens(press, start + Duration::from_millis(ms));
    assert!(opens("1", 0));
    assert!(!opens("1", 10) && !opens("1", 5000), "the same press");
    assert!(opens("2", 5001));
    assert!(!opens("3", 5300), "too soon");
    assert!(!opens("3", 9000), "and its turn has gone");
    assert!(opens("4", 9001));
    // A page that names a new press each time, for a second.
    let many = (0..1000).filter(|n| opens(&format!("n{n}"), 20_000 + n));
    assert_eq!(many.count(), 4);
}

#[test]
fn only_what_is_known_is_opened_and_the_rest_is_shown_in_its_folder() {
    let bench = Bench::new("open");
    let file = |name: &str| {
        let path = bench.base.join(name);
        std::fs::write(&path, "").unwrap();
        path.to_string_lossy().into_owned()
    };
    let opened = |what: &str| matches!(way(what).unwrap(), Way::Open(_));
    for good in ["https://minna.test/a?b=c,d", "HTTP://a.test/\"x\""] {
        assert!(
            matches!(way(good).unwrap(), Way::Open(url) if !url.contains('"')),
            "{good}"
        );
    }
    assert!(!opened(&bench.base.to_string_lossy()));
    for good in ["a.txt", "b.PDF", "c.d.jpg", "d.docx", "e.mp3", "f.webm"] {
        assert!(opened(&file(good)), "{good}");
    }
    for bad in [
        "file:///C:/a.txt",
        "ms-settings:about",
        "mailto:a@b.test",
        "a.txt",
        "javascript:1",
        "calc",
        "",
        "https:",
        "\\\\.\\C:",
    ] {
        assert_eq!(way(bad).unwrap_err().code, Code::Name, "{bad}");
    }
    let none = bench.base.join("none.txt");
    let none = way(&none.to_string_lossy()).unwrap_err();
    assert_eq!(none.code, Code::Missing);
    // Programs, what makes one start, and what nobody has heard of.
    for name in "x.exe x.bat x.cmd x.ps1 x.vbs x.js x.lnk x.url x.reg x.py x.pyc x.pyo x.pyzw x.jar x.jnlp x.vsto x.diagcab x.chm x.docm \
                 x.doc x.svg x.html x.none x txt .txt.exe x.txt.lnk"
        .split_whitespace()
    {
        assert!(!opened(&file(name)), "{name}");
    }
    let folder = bench.base.join("a folder.txt");
    std::fs::create_dir(&folder).unwrap();
    assert!(!opened(&folder.to_string_lossy()));
    if cfg!(windows) {
        let program = file("y.bat");
        assert!(!opened(&format!("{program}.")));
        assert!(!opened(&format!("{program} ")));
        // What is hidden in a program is a part of it.
        let hidden = file("y.bat:z.txt");
        assert!(way(&hidden).map_or(true, |w| !matches!(w, Way::Open(_))));
    }
}
