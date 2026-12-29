//! Start-up replacement of an `agents.toml` that is an earlier bundled text. A file that is byte for
//! byte (line endings aside) one of the texts a release bundled is replaced with the current bundled
//! text, and the earlier copy is kept beside it under a name no older copy has. Any other file stays
//! as it is: one changed by a single character, one with a change not yet answered in the settings
//! guard, and one whose current text gives a profile more permission than the earlier one did.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{merged_profiles, AgentProfile};
use crate::agents::permission::{Level, PermissionArgs, PermissionEnv};
use crate::settings_guard::{check, guarded_write, CheckResult};

const FILE: &str = "agents.toml";
const CURRENT: &str = include_str!("../../../agents.toml");
/// Every text a released version bundled, as `<sha256> <label>` lines (see the file for the rules).
const RELEASED: &str = include_str!("../../../agents-released.sha256");
/// The last release. Its bundled text must be listed (a test checks it).
#[cfg_attr(not(test), allow(dead_code))]
pub const LAST_RELEASE: &str = "v0.8.9-build.13";

/// What [`take_over_bundled`] did.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing to do: no file, the current text already, or a text that is not a released one.
    Untouched,
    /// An earlier released text, replaced with the current one; its copy is at `kept`.
    Replaced { label: String, kept: PathBuf },
    /// An earlier released text that stays, because the current text grants `profiles` more.
    Kept { label: String, profiles: Vec<String> },
}

/// SHA-256 (lowercase hex) of `bytes` with every CRLF read as LF.
pub fn text_hash(bytes: &[u8]) -> String {
    let mut lf = Vec::with_capacity(bytes.len());
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
            continue;
        }
        lf.push(*byte);
    }
    Sha256::digest(&lf).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The released texts as (hash, label), the label being the last release that carried the text.
pub fn released() -> Vec<(&'static str, &'static str)> {
    RELEASED
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| line.split_once(' '))
        .map(|(hash, label)| (hash, label.trim()))
        .collect()
}

/// Replaces `agents.toml` in `dir` when it is an earlier released text (see the module comment).
/// Called once at start, before the settings guard looks at the folder.
pub fn take_over_bundled(dir: &Path) -> io::Result<Outcome> {
    take_over_from(dir, CURRENT, &released())
}

/// What a profile grants: how it starts and which tools it pre-approves. Compared between an
/// earlier text and the current one.
#[derive(Debug, PartialEq)]
struct Grant {
    command: String,
    args: Vec<String>,
    permission_args: Option<PermissionArgs>,
    permission_env: PermissionEnv,
    approve_args: Vec<String>,
    max_permission: Option<Level>,
}

fn grant_of(id: &str, profiles: &[AgentProfile]) -> Option<Grant> {
    profiles.iter().find(|profile| profile.id == id).map(|profile| Grant {
        command: profile.command.clone(),
        args: profile.args.clone(),
        permission_args: profile.permission_args.clone(),
        permission_env: profile.permission_env.clone(),
        approve_args: profile.approve_args.clone(),
        max_permission: profile.max_permission,
    })
}

/// The ids whose grant differs between the earlier text and the current one, as the app loads
/// both (the built-in profiles merged in). Any difference counts: a change that gives less is
/// still a change of the user's file that the user has not approved.
fn differing_profiles(earlier: &str, current: &str) -> Result<Vec<String>, String> {
    let before = merged_profiles(earlier)?;
    let after = merged_profiles(current)?;
    let mut ids: Vec<String> = before.iter().chain(after.iter()).map(|profile| profile.id.clone()).collect();
    ids.sort();
    ids.dedup();
    Ok(ids
        .into_iter()
        .filter(|id| grant_of(id, &before) != grant_of(id, &after))
        .collect())
}

pub(crate) fn take_over_from(dir: &Path, current: &str, released: &[(&str, &str)]) -> io::Result<Outcome> {
    let path = dir.join(FILE);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Outcome::Untouched),
        Err(error) => return Err(error),
    };
    let hash = text_hash(&bytes);
    if hash == text_hash(current.as_bytes()) {
        return Ok(Outcome::Untouched);
    }
    let Some(&(_, label)) = released.iter().find(|(known, _)| *known == hash) else {
        return Ok(Outcome::Untouched);
    };
    // A change the user has not answered yet stays a question; it is not decided here.
    if matches!(check(dir, FILE), CheckResult::Changed { .. }) {
        return Ok(Outcome::Untouched);
    }
    let Ok(earlier) = std::str::from_utf8(&bytes) else {
        return Ok(Outcome::Untouched);
    };
    let profiles = differing_profiles(earlier, current).map_err(io::Error::other)?;
    if !profiles.is_empty() {
        eprintln!("[agent-profiles] agents.toml is the bundled text of {label}; kept, the current text changes the permissions of {}", profiles.join(", "));
        return Ok(Outcome::Kept { label: label.to_owned(), profiles });
    }
    let kept = keep_copy(dir, label, &bytes)?;
    guarded_write(dir, FILE, current.as_bytes())?;
    eprintln!("[agent-profiles] agents.toml was the bundled text of {label}; replaced with the current one, the old copy is {}", kept.display());
    Ok(Outcome::Replaced { label: label.to_owned(), kept })
}

/// Writes `bytes` to a new `agents.toml.replaced-<label>` (with `-2`, `-3`, ... when taken).
fn keep_copy(dir: &Path, label: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    let mut number = 1_u32;
    loop {
        let name = match number {
            1 => format!("{FILE}.replaced-{label}"),
            _ => format!("{FILE}.replaced-{label}-{number}"),
        };
        let path = dir.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(bytes)?;
                return Ok(path);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => number += 1,
            Err(error) => return Err(error),
        }
    }
}
