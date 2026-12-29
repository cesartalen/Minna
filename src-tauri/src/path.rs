//! The person's own PATH, in `HKEY_CURRENT_USER\Environment`. The installer's own language cuts texts at 1,024 letters, and a PATH is
//! often longer, so this is done here. All that is there already stays, letter for letter.

use std::{ffi::c_void, io, os::windows::ffi::OsStrExt, path::Path, ptr::null_mut};

type Key = *mut c_void;
const USER: Key = 0x8000_0001_u32 as i32 as isize as Key;
const READ_WRITE: u32 = 0x2_0019 | 0x2; // KEY_READ and KEY_SET_VALUE
const TEXT: u32 = 1; // REG_SZ
const WITH_NAMES: u32 = 2; // REG_EXPAND_SZ, where %USERPROFILE% and such are filled in
/// Windows has room for 32,767 letters in all that a program is given of this kind.
const MOST: usize = 30_000;
const SEMICOLON: u16 = b';' as u16;

#[link(name = "advapi32")]
unsafe extern "system" {
    fn RegOpenKeyExW(key: Key, name: *const u16, how: u32, access: u32, out: *mut Key) -> i32;
    fn RegCloseKey(key: Key) -> i32;
    fn RegQueryValueExW(
        key: Key,
        name: *const u16,
        none: *mut u32,
        kind: *mut u32,
        data: *mut u8,
        size: *mut u32,
    ) -> i32;
    fn RegSetValueExW(
        key: Key,
        name: *const u16,
        zero: u32,
        kind: u32,
        data: *const u8,
        size: u32,
    ) -> i32;
}

fn check(code: i32) -> io::Result<()> {
    match code {
        0 => Ok(()),
        code => Err(io::Error::from_raw_os_error(code)),
    }
}
fn odd(why: &str) -> io::Error {
    io::Error::other(format!("PATH was left as it is: {why}"))
}
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// Adds the folder last, or takes it away.
pub fn change(folder: &Path, add: bool) -> io::Result<()> {
    let folder: Vec<u16> = folder.as_os_str().encode_wide().collect();
    let mut key = null_mut();
    let name = wide("Environment");
    // SAFETY: the name ends with a zero, and `key` is there to be written to.
    check(unsafe { RegOpenKeyExW(USER, name.as_ptr(), 0, READ_WRITE, &mut key) })?;
    let done = change_in(key, &folder, add);
    // SAFETY: opened above, and used by nobody after this.
    unsafe { RegCloseKey(key) };
    done
}

fn change_in(key: Key, folder: &[u16], add: bool) -> io::Result<()> {
    let (kind, old) = read(key)?;
    let Some(new) = changed(&old, folder, add)? else {
        return Ok(());
    };
    let data: Vec<u16> = new.into_iter().chain([0]).collect();
    let size = (data.len() * 2) as u32;
    // SAFETY: `size` is that of `data` in bytes.
    check(unsafe {
        RegSetValueExW(
            key,
            wide("Path").as_ptr(),
            0,
            kind,
            data.as_ptr().cast(),
            size,
        )
    })
}

/// What kind of text it is, and the text.
fn read(key: Key) -> io::Result<(u32, Vec<u16>)> {
    let name = wide("Path");
    let mut data = vec![0u16; 64 * 1024];
    let (mut kind, mut size) = (0, (data.len() * 2) as u32);
    // SAFETY: `size` is that of `data` in bytes. More than that is an error, and nothing is cut.
    let code = unsafe {
        let to = data.as_mut_ptr().cast();
        RegQueryValueExW(key, name.as_ptr(), null_mut(), &mut kind, to, &mut size)
    };
    if code == 2 {
        return Ok((WITH_NAMES, vec![])); // there is none
    }
    check(code)?;
    if ![TEXT, WITH_NAMES].contains(&kind) || size % 2 != 0 {
        return Err(odd("it is no text"));
    }
    data.truncate(size as usize / 2);
    if data.last() == Some(&0) {
        data.pop();
    }
    match data.contains(&0) {
        true => Err(odd("it has a zero in it")),
        false => Ok((kind, data)),
    }
}

/// None: it is as it should be already.
fn changed(old: &[u16], folder: &[u16], add: bool) -> io::Result<Option<Vec<u16>>> {
    let is_it = |one: &[u16]| {
        let plain = |t: &[u16]| {
            let text = String::from_utf16_lossy(t).to_lowercase();
            text.trim_end_matches('\\').to_string()
        };
        plain(one) == plain(folder)
    };
    let is_there = old.split(|c| *c == SEMICOLON).any(is_it);
    if is_there == add {
        return Ok(None);
    }
    if !add {
        let rest: Vec<_> = old
            .split(|c| *c == SEMICOLON)
            .filter(|one| !is_it(one))
            .collect();
        return Ok(Some(rest.join(&SEMICOLON)));
    }
    if folder.iter().any(|c| [SEMICOLON, b'%' as u16].contains(c)) {
        return Err(odd("the folder has a ; or a % in its name"));
    }
    let mut new = old.to_vec();
    if !matches!(new.last(), None | Some(&SEMICOLON)) {
        new.push(SEMICOLON);
    }
    new.extend(folder);
    match new.len() > MOST {
        true => Err(odd("it is too long already")),
        false => Ok(Some(new)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        /// A file as a registry of its own, which nobody else sees.
        fn RegLoadAppKeyW(file: *const u16, out: *mut Key, access: u32, how: u32, no: u32) -> i32;
    }

    const FOLDER: &str = r"C:\Users\Åsa\AppData\Local\Minna";
    fn text(t: &str) -> Vec<u16> {
        t.encode_utf16().collect()
    }

    #[test]
    fn everything_else_in_a_path_stays_letter_for_letter() {
        let long = format!(r"%USERPROFILE%\bin;;C:\{};D:\x y\", "long ".repeat(3000));
        for old in ["", r"C:\a", r"C:\a;", r#";;"C:\b";%X%\c ;c:\A"#, &long] {
            let old = text(old);
            let run = |old: &[u16], add| changed(old, &text(FOLDER), add).unwrap();
            assert_eq!(run(&old, false), None);
            let new = run(&old, true).unwrap();
            assert!(new.starts_with(&old) && new.ends_with(&text(FOLDER)));
            assert_eq!(run(&new, true), None, "once is enough");
            let back = run(&new, false).unwrap();
            let end = text(";");
            assert_eq!(
                back.strip_suffix(&*end).unwrap_or(&back),
                old.strip_suffix(&*end).unwrap_or(&old)
            );
            // In the middle, written in another way.
            let other = format!(r"{}\;C:\last", FOLDER.to_uppercase());
            let middle = [&*text(r"C:\first;"), &text(&other)].concat();
            assert_eq!(run(&middle, false).unwrap(), text(r"C:\first;C:\last"));
        }
        // Half a letter, which is no text to Rust, stays too.
        let half = [0xd800, 59, 65];
        assert!(
            changed(&half, &text(FOLDER), true)
                .unwrap()
                .unwrap()
                .starts_with(&half)
        );
        assert!(changed(&text(&"x".repeat(MOST)), &text(FOLDER), true).is_err());
        assert!(changed(&[], &text(r"C:\a;b"), true).is_err());
        // One that only begins like it is another.
        let like = text(&format!(r"{FOLDER}2;{FOLDER}\bin"));
        assert_eq!(changed(&like, &text(FOLDER), false).unwrap(), None);
    }

    #[test]
    fn read_and_written_in_a_registry_of_its_own() {
        let file = std::env::temp_dir().join(format!("minna-path-{}", std::process::id()));
        let mut key = null_mut();
        let name = wide(file.to_str().unwrap());
        // SAFETY: as above.
        check(unsafe { RegLoadAppKeyW(name.as_ptr(), &mut key, 0xf_003f, 0, 0) }).unwrap();
        let put = |kind: u32, data: &[u16]| {
            let (name, size) = (wide("Path"), (data.len() * 2) as u32);
            // SAFETY: as above.
            check(unsafe {
                RegSetValueExW(key, name.as_ptr(), 0, kind, data.as_ptr().cast(), size)
            })
            .unwrap();
        };
        let folder = text(FOLDER);
        change_in(key, &folder, false).unwrap();
        change_in(key, &folder, true).unwrap();
        assert_eq!(
            read(key).unwrap(),
            (WITH_NAMES, folder.clone()),
            "there was none"
        );
        let long = format!(r"%USERPROFILE%\bin;C:\{}", "long".repeat(5000));
        for kind in [TEXT, WITH_NAMES] {
            put(kind, &wide(&long));
            change_in(key, &folder, true).unwrap();
            assert_eq!(
                read(key).unwrap(),
                (kind, text(&format!("{long};{FOLDER}")))
            );
            change_in(key, &folder, false).unwrap();
            assert_eq!(read(key).unwrap(), (kind, text(&long)));
        }
        // What is not understood is left alone.
        for (kind, data) in [(3, text("bytes")), (TEXT, vec![65, 0, 66, 0])] {
            put(kind, &data);
            assert!(change_in(key, &folder, true).is_err());
        }
        // SAFETY: as above.
        unsafe { RegCloseKey(key) };
        for end in ["", ".LOG1", ".LOG2"] {
            let _ = std::fs::remove_file(format!("{}{end}", file.display()));
        }
    }
}
