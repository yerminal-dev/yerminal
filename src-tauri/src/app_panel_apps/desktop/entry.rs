use std::path::{Path, PathBuf};

/// The parts of a `.desktop` file (Desktop Entry Specification) that yerminal uses.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DesktopEntry {
    /// Desktop file id: the path below the `applications` folder, `/` written as `-`.
    pub id: String,
    pub path: PathBuf,
    pub name: String,
    /// The `Exec` value with the string escapes resolved, quoting and field codes still in it.
    pub exec: String,
    pub try_exec: String,
    pub icon: String,
    /// Working directory (`Path`), empty when the file names none.
    pub dir: String,
    pub wm_class: String,
    /// Flatpak app id the exporter wrote (`X-Flatpak`).
    pub flatpak: String,
    pub mime_types: Vec<String>,
    pub only_show_in: Vec<String>,
    pub not_show_in: Vec<String>,
    pub hidden: bool,
    pub no_display: bool,
    pub terminal: bool,
}

impl DesktopEntry {
    /// Reads the `[Desktop Entry]` group of `text`; actions and other groups are ignored. None when it
    /// is no application. A `Hidden` file counts as deleted and needs no other key.
    pub fn parse(id: &str, path: &Path, text: &str) -> Option<DesktopEntry> {
        let mut entry = DesktopEntry {
            id: id.to_owned(),
            path: path.to_owned(),
            ..Default::default()
        };
        let mut kind = String::new();
        let mut inside = false;
        for line in text.trim_start_matches('\u{feff}').lines() {
            let line = line.trim();
            if line.starts_with('[') {
                if inside {
                    break;
                }
                inside = line == "[Desktop Entry]";
                continue;
            }
            if !inside || line.starts_with('#') {
                continue;
            }
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            let value = value.trim_start();
            match key.trim_end() {
                "Type" => kind = unescape(value),
                "Name" => entry.name = unescape(value),
                "Exec" => entry.exec = unescape(value),
                "TryExec" => entry.try_exec = unescape(value),
                "Icon" => entry.icon = unescape(value),
                "Path" => entry.dir = unescape(value),
                "StartupWMClass" => entry.wm_class = unescape(value),
                "X-Flatpak" => entry.flatpak = unescape(value),
                "MimeType" => entry.mime_types = list(value),
                "OnlyShowIn" => entry.only_show_in = list(value),
                "NotShowIn" => entry.not_show_in = list(value),
                "Hidden" => entry.hidden = value == "true",
                "NoDisplay" => entry.no_display = value == "true",
                "Terminal" => entry.terminal = value == "true",
                _ => {}
            }
        }
        (entry.hidden || kind == "Application").then_some(entry)
    }

    /// The argument list of this entry. `target` takes the place of the file or address the `Exec`
    /// line asks for and is added at the end when it asks for none; without one the
    /// placeholder is left out.
    pub fn argv(&self, target: Option<&str>) -> Result<Vec<String>, String> {
        let words = split_exec(&self.exec)?;
        let words = match flatpak_run(&words) {
            Some(_) => without_forwarding_marks(words),
            None => words,
        };
        let mut argv = Vec::new();
        let mut placed = false;
        for word in &words {
            match word.as_str() {
                "%u" | "%U" | "%f" | "%F" => {
                    if !placed {
                        argv.extend(target.map(str::to_owned));
                        placed = true;
                    }
                }
                "%i" if self.icon.is_empty() => {}
                "%i" => argv.extend(["--icon".to_owned(), self.icon.clone()]),
                _ => {
                    let expanded = self.expand(word)?;
                    // A word that held nothing but codes without a value is no argument.
                    if !expanded.is_empty() || word.is_empty() {
                        argv.push(expanded);
                    }
                }
            }
        }
        if !placed {
            argv.extend(target.map(str::to_owned));
        }
        match argv.first() {
            Some(program) if !program.is_empty() && !program.contains('=') => Ok(argv),
            _ => Err("The desktop file starts no program".to_owned()),
        }
    }

    /// Field codes inside a longer word. File and address codes have no value here.
    fn expand(&self, word: &str) -> Result<String, String> {
        let mut out = String::new();
        let mut chars = word.chars();
        while let Some(c) = chars.next() {
            if c != '%' {
                out.push(c);
                continue;
            }
            match chars.next() {
                Some('%') => out.push('%'),
                Some('c') => out.push_str(&self.name),
                Some('k') => out.push_str(&self.path.to_string_lossy()),
                // The second row is deprecated and always removed.
                Some('f' | 'F' | 'u' | 'U' | 'i' | 'd' | 'D' | 'n' | 'N' | 'v' | 'm') => {}
                _ => return Err("The desktop file has an unknown field code".to_owned()),
            }
        }
        Ok(out)
    }
}

/// Position of the program in an argument list: `env` and its assignments are skipped.
pub fn program_index(argv: &[String]) -> usize {
    if argv.first().is_none_or(|p| file_name(p) != "env") {
        return 0;
    }
    let after = argv.iter().skip(1).position(|a| !a.contains('='));
    after.map_or(0, |i| i + 1)
}

/// The app id of a `flatpak run` command line.
pub fn flatpak_run(argv: &[String]) -> Option<&str> {
    let rest = &argv[program_index(argv).min(argv.len())..];
    if rest.len() < 2 || file_name(&rest[0]) != "flatpak" || rest[1] != "run" {
        return None;
    }
    rest[2..]
        .iter()
        .find(|a| !a.starts_with('-'))
        .map(String::as_str)
}

/// `@@ %f @@` and `@@u %U @@` tell flatpak which arguments are files to hand into the sandbox. The
/// address goes in as an option, so there is nothing to forward and the marks must not reach the app.
fn without_forwarding_marks(words: Vec<String>) -> Vec<String> {
    let is_mark = |w: &String| w == "@@" || w == "@@u";
    words.into_iter().filter(|w| !is_mark(w)).collect()
}

pub fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Escapes of a string value: `\s`, `\n`, `\t`, `\r`, `\\`. Any other backslash stays for the
/// `Exec` quoting rules.
fn unescape(value: &str) -> String {
    let mut out = String::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('s') => out.push(' '),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some('\\') => out.push('\\'),
            Some(other) => out.extend(['\\', other]),
            None => out.push('\\'),
        }
    }
    out
}

fn list(value: &str) -> Vec<String> {
    let parts = value.split(';').map(str::trim);
    parts.filter(|p| !p.is_empty()).map(str::to_owned).collect()
}

/// Splits an `Exec` value into words. Double quotes group, and a backslash in them escapes only
/// `"`, `` ` ``, `$` and `\`. Outside the specification but common in real files: quotes in the
/// middle of a word, single quotes, and a backslash outside quotes. Nothing else is special: no shell
/// ever sees the text.
pub fn split_exec(exec: &str) -> Result<Vec<String>, String> {
    let unfinished = || "The desktop file has an unfinished quote".to_owned();
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut chars = exec.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' | '\n' | '\r' => words.extend(word.take()),
            '"' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next().ok_or_else(unfinished)? {
                        '"' => break,
                        '\\' => match chars.next().ok_or_else(unfinished)? {
                            escaped @ ('"' | '`' | '$' | '\\') => word.push(escaped),
                            other => word.extend(['\\', other]),
                        },
                        plain => word.push(plain),
                    }
                }
            }
            '\'' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next().ok_or_else(unfinished)? {
                        '\'' => break,
                        plain => word.push(plain),
                    }
                }
            }
            '\\' => {
                let next = chars.next().ok_or_else(unfinished)?;
                word.get_or_insert_default().push(next);
            }
            plain => word.get_or_insert_default().push(plain),
        }
    }
    words.extend(word);
    Ok(words)
}
