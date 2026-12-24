//! How texts are written as bytes, so that they can be saved the way they were.

/// How a text is written on disk, so it can be saved the same way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Windows1252,
}
use Encoding::*;

/// None: not a text, since it could not be written back as it was.
pub fn decode(bytes: &[u8]) -> Option<(String, Encoding)> {
    let wide = |rest: &[u8], unit: fn([u8; 2]) -> u16| {
        let (pairs, odd) = rest.as_chunks::<2>();
        let units: Vec<u16> = pairs.iter().map(|c| unit(*c)).collect();
        odd.is_empty().then_some(())?;
        String::from_utf16(&units).ok()
    };
    match bytes {
        [0xff, 0xfe, rest @ ..] => return Some((wide(rest, u16::from_le_bytes)?, Utf16Le)),
        [0xfe, 0xff, rest @ ..] => return Some((wide(rest, u16::from_be_bytes)?, Utf16Be)),
        _ => {}
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some(match text.strip_prefix('\u{feff}') {
            Some(text) => (text.into(), Utf8Bom),
            None => (text.into(), Utf8),
        });
    }
    // Every byte means something in Windows-1252, so this is where files that are no text have to be told apart.
    if bytes.contains(&0) {
        return None;
    }
    let text: Option<String> = bytes.iter().map(|b| from_1252(*b)).collect();
    Some((text?, Windows1252))
}

/// For showing: nothing if it is not a text.
pub fn text(bytes: &[u8]) -> String {
    decode(bytes).map_or(String::new(), |d| d.0)
}

/// What somebody has typed: all that can be read of it.
pub fn typed(bytes: &[u8]) -> String {
    decode(bytes).map_or_else(|| String::from_utf8_lossy(bytes).into_owned(), |d| d.0)
}

/// The bytes for a text, in the way asked for if every letter fits and it reads back the same, else as UTF-8.
pub fn encode(text: &str, how: Encoding) -> Vec<u8> {
    let bytes = match how {
        Utf8 => Some(text.as_bytes().to_vec()),
        Utf8Bom => Some(["\u{feff}", text].concat().into_bytes()),
        Utf16Le => Some(
            [0xff, 0xfe]
                .into_iter()
                .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
                .collect(),
        ),
        Utf16Be => Some(
            [0xfe, 0xff]
                .into_iter()
                .chain(text.encode_utf16().flat_map(u16::to_be_bytes))
                .collect(),
        ),
        Windows1252 => text.chars().map(to_1252).collect(),
    };
    match bytes {
        Some(bytes) if decode(&bytes).is_some_and(|x| x.0 == text) => bytes,
        // A text that itself begins with a mark needs one more.
        _ if text.starts_with('\u{feff}') => encode(text, Utf8Bom),
        _ => text.as_bytes().to_vec(),
    }
}

/// 0x80 to 0x9f. '\0' is not in use.
const WINDOWS_1252: [char; 32] = [
    '€', '\0', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\0', 'Ž', '\0', '\0', '‘',
    '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\0', 'ž', 'Ÿ',
];

fn from_1252(byte: u8) -> Option<char> {
    match byte {
        0x80..=0x9f => Some(WINDOWS_1252[byte as usize - 0x80]).filter(|c| *c != '\0'),
        _ => Some(byte as char),
    }
}

fn to_1252(letter: char) -> Option<u8> {
    match letter as u32 {
        code @ (0x01..=0x7f | 0xa0..=0xff) => Some(code as u8),
        0 => None,
        _ => {
            let at = WINDOWS_1252.iter().position(|c| *c == letter)?;
            Some(0x80 + at as u8)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodings_there_and_back() {
        let text = "# Påsk\r\n\nmåndag – 5 € …\n";
        for how in [Utf8, Utf8Bom, Utf16Le, Utf16Be, Windows1252] {
            let bytes = encode(text, how);
            assert_eq!(decode(&bytes), Some((text.into(), how)));
            // A letter that does not fit: as UTF-8, nothing lost.
            let more = format!("{text}日本 😀");
            let bytes = encode(&more, how);
            let expect = if how == Windows1252 { Utf8 } else { how };
            assert_eq!(decode(&bytes), Some((more, expect)));
        }
        assert_eq!(decode(b"p\xe5sk"), Some(("påsk".into(), Windows1252)));
        // These letters, written as Windows-1252, would be read as UTF-8 and turn into something else.
        assert_eq!(decode(&encode("Ã¥", Windows1252)).unwrap().0, "Ã¥");
        // A text beginning with a mark keeps it.
        assert_eq!(decode(&encode("\u{feff}a", Utf8)).unwrap().0, "\u{feff}a");
        assert_eq!(decode(b""), Some((String::new(), Utf8)));
    }

    #[test]
    fn every_byte_pair_reads_back_or_is_no_text() {
        for a in 0..=255u8 {
            for b in 0..=255u8 {
                for bytes in [
                    vec![a, b],
                    vec![b'x', a, b, b'y'],
                    vec![0xff, 0xfe, a, b],
                    vec![0xfe, 0xff, a, b, 0],
                ] {
                    if let Some((text, how)) = decode(&bytes) {
                        assert_eq!(encode(&text, how), bytes);
                    }
                }
            }
        }
        for bad in [
            &b"\xff\xfe\x00"[..],
            b"\xff\xfe\x00\xd8",
            b"\x89PNG\0\0",
            b"a\x81",
        ] {
            assert_eq!(decode(bad), None, "{bad:?}");
        }
    }
}
