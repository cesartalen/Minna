use super::*;
use crate::notes::tests::Bench;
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
fn what_is_opened_is_never_a_program() {
    let bench = Bench::new("open");
    let file = |name: &str| {
        let path = bench.base.join(name);
        std::fs::write(&path, "").unwrap();
        path.to_string_lossy().into_owned()
    };
    for good in [
        "https://minna.test/a?b=c,d",
        "mailto:a@b.test",
        "HTTP://a.test/\"x\"",
    ] {
        assert!(!openable(good).unwrap().contains('"'), "{good}");
    }
    openable(&bench.base.to_string_lossy()).unwrap();
    for good in ["a.txt", "b.pdf", "c.jpg", "no ending", "d.docx", "e.html"] {
        assert!(openable(&file(good)).is_ok(), "{good}");
    }
    for bad in [
        "file:///C:/a.txt",
        "ms-settings:about",
        "a.txt",
        "javascript:1",
        "calc",
        "",
        "https:",
        "\\\\.\\C:",
    ] {
        assert_eq!(openable(bad).unwrap_err().code, Code::Name, "{bad}");
    }
    let none = bench.base.join("none.txt");
    let none = openable(&none.to_string_lossy()).unwrap_err();
    assert_eq!(none.code, Code::Missing);
    if cfg!(windows) {
        for ending in [
            "exe",
            "EXE",
            "com",
            "bat",
            "cmd",
            "ps1",
            "vbs",
            "js",
            "jse",
            "wsf",
            "hta",
            "msi",
            "scr",
            "pif",
            "lnk",
            "url",
            "reg",
            "cpl",
            "msc",
            "py",
            "jar",
            "sh",
            "chm",
            "iso",
            "application",
        ] {
            let done = openable(&file(&format!("x.{ending}")));
            assert_eq!(done.err().map(|e| e.code), Some(Code::Name), "{ending}");
        }
        let dotted = file("y.bat");
        assert!(openable(&format!("{dotted}.")).is_err());
        assert!(openable(&format!("{dotted} ")).is_err());
    }
}
