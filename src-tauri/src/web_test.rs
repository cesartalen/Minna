use super::*;

#[test]
fn a_page_is_never_one_of_our_own() {
    for good in [
        "https://example.com/",
        "http://localhost:8080/x",
        "about:blank",
        "https://tauri.localhost.example.com/",
        "https://notauri.localhost/",
    ] {
        assert!(allowed(good), "{good}");
    }
    for bad in [
        "http://tauri.localhost/",
        "https://TAURI.localhost:81/index.html",
        "http://tauri.localhost./",
        "http://tauri.localhost../",
        "http://x.ipc.localhost/start",
        "http://ta%75ri.localhost/",
        "http://ｔauri.localhost/",
        "http://asset.localhost/C:/",
        "tauri://localhost/",
        "file:///C:/Windows/win.ini",
        "javascript:alert(1)",
        "data:text/html,x",
        "about:srcdoc",
        "edge://settings",
        "blob:https://example.com/x",
        "view-source:https://example.com",
        "minna",
        "",
    ] {
        assert!(!allowed(bad), "{bad}");
    }
    assert!(address("javascript:1").is_err());
    assert_eq!(
        address("HTTPS://Example.com").unwrap(),
        "https://example.com/"
    );
}

#[test]
fn nothing_before_an_at_sign_hides_where_a_page_is() {
    for (from, to) in [
        (
            "http://www.mybank.example.com:account-login@127.0.0.1/",
            "http://127.0.0.1/",
        ),
        (
            "https://me@example.com/a@b?c=d@e",
            "https://example.com/a@b?c=d@e",
        ),
        ("https://example.com/a@b", "https://example.com/a@b"),
        ("about:blank", "about:blank"),
        ("", ""),
    ] {
        assert_eq!(bare(from), to);
    }
    assert_eq!(address("https://me:pw@a.test").unwrap(), "https://a.test/");
}

#[test]
fn a_key_is_never_one_that_somebody_writes_with() {
    assert_eq!(key("Ctrl Shift t").unwrap(), (CTRL | SHIFT, 0x54));
    assert_eq!(key("Escape").unwrap(), (0, 27));
    assert_eq!(key("F5").unwrap(), (0, 0x74));
    assert_eq!(key("Ctrl +").unwrap(), (CTRL, 0xbb));
    for bad in [
        "a",
        "Shift a",
        "Enter",
        "Tab",
        "Ctrl",
        "",
        "Ctrl å",
        "Ctrl T",
        "F25",
        "F0",
        "ctrl t",
        "Ctrl Alt e",
        "Backspace",
        "Ctrl  t",
    ] {
        assert!(key(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn a_turn_of_the_wheel_is_three_numbers_and_nothing_else() {
    assert_eq!(
        wheel("-3 0.5 2"),
        Some(json!({ "by": -3.0, "x": 0.5, "y": 1.0 }))
    );
    assert_eq!(wheel("1e300 0 0").unwrap()["by"], 1000.0);
    for bad in [
        "",
        "1",
        "1 2",
        "1 2 3 4",
        "NaN 0 0",
        "inf 0 0",
        "{\"by\":1}",
        "key Ctrl",
        &"1".repeat(300),
    ] {
        assert_eq!(wheel(bad), None, "{bad}");
    }
}

#[test]
fn a_place_is_five_numbers_and_nothing_else() {
    let good = Some([17592186044415.0, 0.0, 12.0, -3.5, 1200.0]);
    assert_eq!(reads_at("17592186044415 0 12 -3.5 1200", ' '), good);
    assert_eq!(reads_at("17592186044415,0,12,-3.5,1200", ','), good);
    for bad in [
        "",
        "1 2 3 4",
        "1 2 3 4 5 6",
        "1 2 3 4 NaN",
        "1 2 3 4 inf",
        "1 2 3 4 1e300",
        "1 2 3 4 x",
        &"1".repeat(300),
    ] {
        assert_eq!(reads_at(bad, ' '), None, "{bad}");
    }
}

#[test]
fn what_is_told_does_not_grow_with_what_a_page_does() {
    let told = Told::default();
    for n in 0..10_000 {
        told.tell("title", json!(n));
        told.tell("wheel", json!({ "by": 1.0, "x": 0.0, "y": 0.0 }));
        told.tell("refused", json!(n));
        told.tell("key", json!("F5"));
        told.tell("download", json!(n));
    }
    let all = lock(&told.all);
    assert!(all.len() <= 100, "{}", all.len());
    assert!(all.contains(&("title", json!(9999))));
}

#[test]
fn only_what_is_inside_the_cut_is_seen() {
    let at = [10, 20, 110, 220];
    assert_eq!(frame(at, None), (at, [0, 0, 100, 200]));
    let (seen, inner) = frame(at, Some([50, 0, 90, 100]));
    assert_eq!(seen, [50, 20, 90, 100]);
    assert_eq!(inner, [-40, 0, 60, 200]);
    // Outside altogether it is nothing, and never less.
    assert_eq!(
        frame(at, Some([500, 500, 600, 600])).0,
        [500, 500, 500, 500]
    );
    let odd = Rect {
        x: f64::NAN,
        y: 1e300,
        width: -5.0,
        height: f64::INFINITY,
    };
    let [x, y, right, bottom] = edges(&odd, 1.5);
    assert!(x <= right && y <= bottom);
}

#[test]
fn no_site_may_have_the_camera_or_the_place() {
    use PermissionKind::*;
    for what in [
        Camera,
        Microphone,
        Geolocation,
        Notifications,
        ClipboardRead,
    ] {
        assert!(!may(what));
    }
}

#[test]
fn a_question_shows_what_kind_of_file_it_is() {
    assert_eq!(asked("Invoice.pdf", 80), "Invoice.pdf");
    let spaces = " ".repeat(110);
    assert_eq!(
        asked(&format!("Invoice.pdf{spaces}x.exe"), 80),
        "Invoice.pdf x.exe"
    );
    for odd in [
        "\u{a0}", "\u{3164}", "\u{200b}", "\u{2800}", "\u{3000}", "\t",
    ] {
        assert_eq!(
            asked(&format!("a.pdf{}x.exe", odd.repeat(90)), 80),
            "a.pdf x.exe",
            "{odd:?}"
        );
    }
    // As it is read, and not turned round to "Invoice exe.pdf".
    assert_eq!(asked("Invoice \u{202e}fdp.exe", 80), "Invoice fdp.exe");
    let long = asked(&format!("Invoice.pdf{}.exe", "_".repeat(300)), 80);
    assert_eq!(long.chars().count(), 80);
    assert!(long.starts_with("Invoice.pdf") && long.contains('…') && long.ends_with("_.exe"));
}

#[test]
fn a_file_goes_over_no_other_and_what_nobody_wanted_is_cleared() {
    let bench = crate::notes::tests::Bench::new("downloads");
    let folder = bench.data().join(FOLDER).join(UNASKED);
    std::fs::create_dir_all(&folder).unwrap();
    let put = |name: &str| std::fs::write(folder.join(name), "x").unwrap();
    let next = |name: &str, going: &[std::path::PathBuf]| {
        let path = free(&folder, name, going);
        path.file_name().unwrap().to_str().unwrap().to_string()
    };
    assert_eq!(next("a.tar.gz", &[]), "a.tar.gz");
    put("a.tar.gz");
    assert_eq!(next("a.tar.gz", &[]), "a.tar (1).gz");
    let going = [folder.join("a.tar (1).gz")];
    assert_eq!(next("a.tar.gz", &going), "a.tar (2).gz");
    put(".x");
    assert_eq!(next(".x", &[]), ".x (1)");
    put("b.tmp");
    std::fs::write(folder.join("c.crdownload"), [0; 3000]).unwrap();
    assert_eq!(size(&folder), 3003);
    let left = || std::fs::read_dir(&folder).unwrap().count();
    clear(&folder, false);
    assert_eq!(left(), 2);
    clear(&folder, true);
    assert_eq!(left(), 0);
    clear(&folder.join("nothing"), true);
    let theirs = bench.base.join("theirs");
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::write(theirs.join("kept.txt"), "x").unwrap();
    bench.junction("link", &theirs);
    clear(&bench.root().join("link"), true);
    assert_eq!(size(&bench.root().join("link")), 0);
    assert!(theirs.join("kept.txt").exists());
}
