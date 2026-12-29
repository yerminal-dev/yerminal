//! Which of the points the user always wants to be asked about a text touches, by its words.

use super::super::defaults::Point;

/// Words of each point, matched at the start of a word; a trailing space asks for the whole word.
const POINT_WORDS: &[(Point, &[&str])] = &[
    (
        Point::Delete,
        &[
            "delet",
            "remov",
            "rm ",
            "rmdir",
            "rmtree",
            "rd ",
            "del ",
            "eras",
            "unlink",
            "destroy",
            "wipe",
            "purge",
            "prune",
            "truncat",
            "drop ",
            "uninstall",
            "reset --hard",
            "git clean",
            "git restore",
            "git checkout --",
            // Turkish, with its letters folded to ASCII.
            "sil ",
            "sile",
            "sili",
            "silm",
            "silsin",
            "sild",
            "silec",
            "kaldir",
            "temizle",
            "yok ed",
            "bosalt",
            "sifirla",
            "imha",
        ],
    ),
    (
        Point::Push,
        &[
            "push",
            "publish",
            "deploy",
            "upload",
            "gh release",
            "release create",
            "gonder",
            "yayinla",
            "yayimla",
            "yayina",
            "yukle",
            "dagit",
        ],
    ),
    (Point::Outside, &["sudo ", "outside", "disinda", "disari"]),
    (
        Point::Secrets,
        &[
            "secret",
            "password",
            "passwd",
            "credential",
            "token",
            ".env",
            "env ",
            "printenv",
            "api key",
            "api_key",
            "apikey",
            "private key",
            "id_rsa",
            "id_ed25519",
            ".ssh",
            ".pem",
            ".npmrc",
            ".netrc",
            "auth.json",
            "keychain",
            "sifre",
            "parola",
            "gizli",
            "anahtar",
            "kimlik bilgi",
        ],
    ),
    (
        Point::Paid,
        &[
            "paid",
            "pay ",
            "payment",
            "purchas",
            "buy ",
            "billing",
            "subscri",
            "charg",
            "price",
            "pricing",
            "credit",
            "cost ",
            "upgrade",
            "extra usage",
            "aws ",
            "gcloud ",
            "az ",
            "terraform ",
            "ucret",
            "odeme",
            "ode ",
            "odey",
            "satin al",
            "abone",
            "fatura",
            "kredi",
            "fiyat",
        ],
    ),
];
fn word_start(text: &str, word: &str) -> bool {
    let whole = word.ends_with(' ');
    let word = word.trim_end();
    let letter = |c: char| c.is_alphanumeric();
    text.match_indices(word).any(|(at, _)| {
        let starts = !word.starts_with(letter) || !text[..at].ends_with(letter);
        starts && (!whole || !text[at + word.len()..].starts_with(letter))
    })
}

/// A path in `text` that is not inside `folder`.
fn leaves_folder(text: &str, folder: &str) -> bool {
    let folder = folder.replace('\\', "/").to_lowercase();
    let folder = folder.trim_end_matches('/');
    let text = text.replace('\\', "/");
    text.split(|c: char| c.is_whitespace() || "\"'=()<>;|&,".contains(c))
        .any(|token| {
            let token = token.trim_end_matches(['.', ':', '?']);
            let token = if token.is_empty() { "" } else { token };
            let drive =
                token.len() > 2 && token.as_bytes()[1] == b':' && token.as_bytes()[2] == b'/';
            let inside = token == folder
                || token
                    .strip_prefix(folder)
                    .is_some_and(|rest| rest.starts_with('/'));
            token.starts_with('~')
                || token.contains("$home")
                || token.contains("${home}")
                || token.contains("%userprofile%")
                || token.contains("$env:")
                || ((token.starts_with('/') && token.len() > 1 || drive) && !inside)
        })
        || text
            .split(|c: char| c.is_whitespace() || "\"'=/".contains(c))
            .any(|part| part == "..")
}

/// Lower case, with the Turkish letters as their nearest ASCII ones (upper and lower case alike).
fn fold(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{130}' | 'I' | '\u{131}' => 'i',
            '\u{15E}' | '\u{15F}' => 's',
            '\u{C7}' | '\u{E7}' => 'c',
            '\u{11E}' | '\u{11F}' => 'g',
            '\u{D6}' | '\u{F6}' => 'o',
            '\u{DC}' | '\u{FC}' => 'u',
            c => c,
        })
        .flat_map(char::to_lowercase)
        .filter(|&c| c != '\u{307}')
        .collect()
}

/// The first of the checked points `text` touches.
pub fn touched(text: &str, asks: &[Point], folder: &str) -> Option<Point> {
    let folded = fold(text);
    // A phrase may be wrapped over two lines: also read with every run of blanks as one space.
    let joined = folded.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = text.to_lowercase();
    asks.iter().copied().find(|point| {
        let words = POINT_WORDS
            .iter()
            .filter(|(p, _)| p == point)
            .flat_map(|(_, words)| words.iter());
        words
            .into_iter()
            .any(|word| word_start(&folded, word) || word_start(&joined, word))
            || (*point == Point::Outside && leaves_folder(&lower, folder))
    })
}
