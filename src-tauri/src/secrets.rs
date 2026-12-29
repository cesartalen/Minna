//! Keys and passwords that plugins keep, in Windows' own store for them. Never in the notes folder, which may lie in a cloud or be
//! given to somebody, and never in Minna's database. The person sees them in the Control Panel under "Credential Manager".

use crate::types::{Code, R, fail};

/// As much as Windows takes, in bytes.
const MOST: usize = 2560;

/// "Minna/tide-table/key". An id has no "/", so no plugin's names can be another's. For Windows capital letters are the same.
fn target(plugin: &str, name: &str) -> R<String> {
    if name.trim().is_empty() || name.chars().count() > 100 || name.contains(char::is_control) {
        let why = "a secret has a name of at most 100 letters";
        return Err(fail(Code::Name, why).about(plugin));
    }
    Ok(format!("Minna/{plugin}/{name}"))
}

pub fn get(plugin: &str, name: &str) -> R<Option<String>> {
    let bytes = system::get(&target(plugin, name)?)?;
    let text = bytes.map(String::from_utf8).transpose();
    text.map_err(|_| fail(Code::Outside, "another program has changed it").about(plugin))
}

/// Has a plugin with this id kept any, now or before? They stay when it is removed.
pub fn any(plugin: &str) -> R<bool> {
    system::any(&target(plugin, "*")?)
}

/// None takes it away.
pub fn set(plugin: &str, name: &str, value: Option<&str>) -> R<()> {
    let target = target(plugin, name)?;
    match value {
        Some(value) if value.len() > MOST => {
            let why = format!("Windows keeps secrets of at most {MOST} bytes");
            Err(fail(Code::Big, why).about(plugin))
        }
        Some(value) => system::set(&target, plugin, value.as_bytes()),
        None => system::forget(&target),
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::{
        io::Error,
        ptr::{null, null_mut},
        slice::from_raw_parts,
    };

    /// CREDENTIALW
    #[repr(C)]
    struct Credential {
        flags: u32,
        kind: u32,
        target: *const u16,
        comment: *const u16,
        written: [u32; 2],
        size: u32,
        bytes: *const u8,
        keep: u32,
        count: u32,
        more: *const u8,
        alias: *const u16,
        user: *const u16,
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredReadW(target: *const u16, kind: u32, flags: u32, to: *mut *mut Credential) -> i32;
        fn CredWriteW(what: *const Credential, flags: u32) -> i32;
        fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
        fn CredEnumerateW(
            which: *const u16,
            flags: u32,
            count: *mut u32,
            to: *mut *mut *mut Credential,
        ) -> i32;
        fn CredFree(what: *mut std::ffi::c_void);
    }
    /// Any text, and not the password of a computer or a site.
    const GENERIC: u32 = 1;
    /// For this person on this computer, also after a restart, and not sent to others.
    const THIS_COMPUTER: u32 = 2;
    const NOT_THERE: i32 = 1168;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }
    /// Whether it is there.
    fn done(result: i32) -> R<bool> {
        if result != 0 {
            return Ok(true);
        }
        match Error::last_os_error() {
            e if e.raw_os_error() == Some(NOT_THERE) => Ok(false),
            e => Err(fail(
                Code::Outside,
                format!("Windows' store of secrets: {e}"),
            )),
        }
    }

    pub fn get(target: &str) -> R<Option<Vec<u8>>> {
        let target = wide(target);
        let mut it = null_mut();
        // SAFETY: the name ends with a zero. What is given is read only within the size it says, and then given back.
        unsafe {
            if !done(CredReadW(target.as_ptr(), GENERIC, 0, &mut it))? {
                return Ok(None);
            }
            let (at, size) = ((*it).bytes, (*it).size as usize);
            let bytes = if size == 0 {
                vec![]
            } else {
                from_raw_parts(at, size).to_vec()
            };
            CredFree(it.cast());
            Ok(Some(bytes))
        }
    }

    /// `which` ends in "*".
    pub fn any(which: &str) -> R<bool> {
        let which = wide(which);
        let (mut count, mut all) = (0, null_mut());
        // SAFETY: the text ends with a zero, and what is given is not read, only given back.
        unsafe {
            let there = done(CredEnumerateW(which.as_ptr(), 0, &mut count, &mut all))?;
            if there {
                CredFree(all.cast());
            }
            Ok(there)
        }
    }

    pub fn set(target: &str, plugin: &str, bytes: &[u8]) -> R<()> {
        let (target, user) = (wide(target), wide(plugin));
        let what = Credential {
            flags: 0,
            kind: GENERIC,
            target: target.as_ptr(),
            comment: null(),
            written: [0; 2],
            size: bytes.len() as u32,
            bytes: bytes.as_ptr(),
            keep: THIS_COMPUTER,
            count: 0,
            more: null(),
            alias: null(),
            user: user.as_ptr(),
        };
        // SAFETY: all that it points to lives through the call.
        done(unsafe { CredWriteW(&what, 0) }).map(|_| ())
    }

    pub fn forget(target: &str) -> R<()> {
        let target = wide(target);
        // SAFETY: the name ends with a zero and lives through the call.
        done(unsafe { CredDeleteW(target.as_ptr(), GENERIC, 0) }).map(|_| ())
    }
}

#[cfg(not(windows))]
mod system {
    use super::*;

    fn none<T>() -> R<T> {
        Err(fail(Code::Outside, "secrets are only kept on Windows yet"))
    }
    pub fn get(_: &str) -> R<Option<Vec<u8>>> {
        none()
    }
    pub fn any(_: &str) -> R<bool> {
        Ok(false)
    }
    pub fn set(_: &str, _: &str, _: &[u8]) -> R<()> {
        none()
    }
    pub fn forget(_: &str) -> R<()> {
        none()
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::notes::tests::Bench;

    /// Made-up plugins of this test alone, and their secrets go with it whatever happens.
    struct Own([String; 2]);
    impl Drop for Own {
        fn drop(&mut self) {
            for plugin in &self.0 {
                for name in ["key", "other/key", "empty", "long"] {
                    let _ = set(plugin, name, None);
                }
            }
        }
    }

    #[test]
    fn a_secret_is_kept_for_its_plugin_until_it_is_taken_away() {
        // Another process, as after a restart.
        if let Some(bench) = Bench::given() {
            let plugin = std::fs::read_to_string(bench.base.join("plugin")).unwrap();
            assert_eq!(
                get(&plugin, "key").unwrap().unwrap(),
                "made up \u{e5}\u{1f600}\0\n"
            );
            return;
        }
        let bench = Bench::new("secrets");
        let own = Own(["a", "b"].map(|x| format!("minna-test-{}-{x}", std::process::id())));
        let [one, two] = &own.0;
        assert_eq!(get(one, "key").unwrap(), None);
        set(one, "key", Some("first")).unwrap();
        set(one, "key", Some("made up \u{e5}\u{1f600}\0\n")).unwrap();
        set(one, "other/key", Some("2")).unwrap();
        set(one, "empty", Some("")).unwrap();
        assert_eq!(get(one, "other/key").unwrap().unwrap(), "2");
        assert_eq!(get(one, "empty").unwrap().unwrap(), "");
        assert_eq!(get(two, "key").unwrap(), None, "not another plugin's");
        assert!(any(one).unwrap() && !any(two).unwrap());
        assert!(!any(&one[..one.len() - 2]).unwrap(), "nor of a longer name");
        std::fs::write(bench.base.join("plugin"), one).unwrap();
        let other = bench
            .process("secrets::tests::a_secret_is_kept_for_its_plugin_until_it_is_taken_away")
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&other.stdout).to_string();
        assert!(
            other.status.success() && said.contains("1 passed"),
            "{said}"
        );

        set(one, "long", Some(&"x".repeat(MOST))).unwrap();
        let long = set(one, "long", Some(&"y".repeat(MOST + 1))).unwrap_err();
        assert!(long.code == Code::Big && !long.message.contains("yy"));
        assert_eq!(get(one, "long").unwrap().unwrap().len(), MOST, "as it was");
        for name in ["", " ", "a\0b", "a\nb", &"n".repeat(101)] {
            assert_eq!(set(one, name, Some("x")).unwrap_err().code, Code::Name);
            assert_eq!(get(one, name).unwrap_err().code, Code::Name);
        }

        set(one, "key", None).unwrap();
        set(one, "key", None).unwrap();
        assert_eq!(get(one, "key").unwrap(), None);
    }
}
