//! JSON with comments and trailing commas, and taking one object member out of it while every other
//! byte stays as it was.

use serde_json::Value;

/// `text` with comments turned into spaces; offsets stay the same.
fn without_comments(text: &str) -> Vec<u8> {
    let mut bytes = text.as_bytes().to_vec();
    let mut at = 0;
    while at < bytes.len() {
        match (bytes[at], bytes.get(at + 1)) {
            (b'"', _) => at = string_end(&bytes, at),
            (b'/', Some(b'/')) => {
                while at < bytes.len() && bytes[at] != b'\n' {
                    bytes[at] = b' ';
                    at += 1;
                }
            }
            (b'/', Some(b'*')) => {
                let end = bytes[at + 2..]
                    .windows(2)
                    .position(|pair| pair == b"*/")
                    .map(|found| at + found + 4);
                // An unclosed comment stays, so the parser refuses the file.
                let Some(end) = end else { break };
                bytes[at..end]
                    .iter_mut()
                    .filter(|byte| **byte != b'\n')
                    .for_each(|byte| *byte = b' ');
                at = end;
            }
            _ => at += 1,
        }
    }
    bytes
}

/// The position after the string that starts at `at`.
fn string_end(bytes: &[u8], at: usize) -> usize {
    let mut at = at + 1;
    while at < bytes.len() {
        match bytes[at] {
            b'\\' => at += 2,
            b'"' => return at + 1,
            _ => at += 1,
        }
    }
    bytes.len()
}

fn skip_space(bytes: &[u8], mut at: usize) -> usize {
    while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
        at += 1;
    }
    at
}

/// Plain JSON of the same length: comments and trailing commas blanked.
pub(super) fn to_json(text: &str) -> String {
    let mut bytes = without_comments(text);
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'"' => at = string_end(&bytes, at),
            b',' => {
                if matches!(bytes.get(skip_space(&bytes, at + 1)), Some(b'}' | b']')) {
                    bytes[at] = b' ';
                }
                at += 1;
            }
            _ => at += 1,
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

struct Member {
    key: String,
    start: usize,
    value: usize,
    end: usize,
    comma_before: Option<usize>,
    comma_after: Option<usize>,
}

fn value_end(bytes: &[u8], at: usize) -> usize {
    let mut depth = 0usize;
    let mut at = at;
    while at < bytes.len() {
        match bytes[at] {
            b'"' => {
                at = string_end(bytes, at);
                if depth == 0 {
                    return at;
                }
                continue;
            }
            b'{' | b'[' => depth += 1,
            b'}' | b']' if depth == 0 => return at,
            b'}' | b']' => {
                depth -= 1;
                if depth == 0 {
                    return at + 1;
                }
            }
            b',' | b' ' | b'\t' | b'\r' | b'\n' if depth == 0 => return at,
            _ => {}
        }
        at += 1;
    }
    at
}

/// The members of the object opening at `open`.
fn members(bytes: &[u8], open: usize) -> Vec<Member> {
    let mut all = Vec::new();
    if bytes.get(open) != Some(&b'{') {
        return all;
    }
    let mut at = skip_space(bytes, open + 1);
    let mut comma_before = None;
    while bytes.get(at) == Some(&b'"') {
        let key_end = string_end(bytes, at);
        let key = serde_json::from_slice::<String>(&bytes[at..key_end]).unwrap_or_default();
        let colon = skip_space(bytes, key_end);
        let value = skip_space(bytes, colon + 1);
        let end = value_end(bytes, value);
        let next = skip_space(bytes, end);
        let comma_after = (bytes.get(next) == Some(&b',')).then_some(next);
        all.push(Member {
            key,
            start: at,
            value,
            end,
            comma_before,
            comma_after,
        });
        let Some(comma) = comma_after else { break };
        comma_before = Some(comma);
        at = skip_space(bytes, comma + 1);
    }
    all
}

/// The first member `name` of the object at `path`.
fn find(bytes: &[u8], path: &[&str], name: &str) -> Option<Member> {
    let mut open = skip_space(
        bytes,
        if bytes.starts_with(b"\xEF\xBB\xBF") {
            3
        } else {
            0
        },
    );
    for step in path {
        open = members(bytes, open)
            .into_iter()
            .find(|member| member.key == *step)?
            .value;
    }
    members(bytes, open)
        .into_iter()
        .find(|member| member.key == name)
}

/// The text without `member`. With `tidy` its own line goes with it.
fn cut(text: &str, member: &Member, tidy: bool) -> String {
    let bytes = text.as_bytes();
    let line_start = text[..member.start]
        .rfind('\n')
        .map_or(0, |found| found + 1);
    let alone = tidy && text[line_start..member.start].trim().is_empty();
    let mut out = text.to_owned();
    if let Some(comma) = member.comma_after {
        let (mut from, mut to) = (member.start, comma + 1);
        if alone {
            let mut rest = to;
            while matches!(bytes.get(rest), Some(b' ' | b'\t' | b'\r')) {
                rest += 1;
            }
            if bytes.get(rest) == Some(&b'\n') {
                (from, to) = (line_start, rest + 1);
            }
        }
        out.replace_range(from..to, "");
    } else {
        let mut from = member.start;
        if alone && line_start > 0 {
            from = line_start - 1;
            if from > 0 && bytes[from - 1] == b'\r' {
                from -= 1;
            }
        }
        out.replace_range(from..member.end, "");
        if let Some(comma) = member.comma_before {
            out.replace_range(comma..comma + 1, "");
        }
    }
    out
}

/// The parsed file without any `name` at any of `paths`: what must not change.
fn rest(text: &str, paths: &[&[&str]], name: &str) -> Option<Value> {
    let mut value: Value =
        serde_json::from_str(&to_json(text.trim_start_matches('\u{feff}'))).ok()?;
    for path in paths {
        let mut at = Some(&mut value);
        for step in *path {
            at = at.and_then(|value| value.get_mut(*step));
        }
        if let Some(object) = at.and_then(Value::as_object_mut) {
            object.remove(name);
        }
    }
    Some(value)
}

/// Where the entry sits: the first of `paths` that holds `name`.
pub(super) fn location<'a>(
    text: &str,
    paths: &[&'a [&'a str]],
    name: &str,
) -> Option<&'a [&'a str]> {
    let bytes = without_comments(text);
    paths
        .iter()
        .find(|path| find(&bytes, path, name).is_some())
        .copied()
}

/// `text` without the entry `name`; `None` when it is not there or cannot be taken out cleanly.
pub(super) fn remove(text: &str, paths: &[&[&str]], name: &str) -> Option<String> {
    let before = rest(text, paths, name)?;
    let mut out = text.to_owned();
    let mut removed = false;
    while let Some(path) = location(&out, paths, name) {
        let member = find(&without_comments(&out), path, name)?;
        out = [true, false]
            .into_iter()
            .map(|tidy| cut(&out, &member, tidy))
            .find(|next| rest(next, paths, name).as_ref() == Some(&before))?;
        removed = true;
    }
    removed.then_some(out)
}
