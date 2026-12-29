//! Runs a tool's own command: no shell, a time limit, and its error text cut short.

use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use super::Env;

/// Longest error text the page gets.
const MAX_TEXT: usize = 300;
const MAX_OUTPUT: u64 = 64 * 1024;

pub(super) fn run(env: &Env, program: &Path, args: &[String]) -> Result<(), String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .env("PATH", &env.path)
        // The same home the result is read from.
        .env(
            if cfg!(windows) { "USERPROFILE" } else { "HOME" },
            &env.home,
        )
        // Not a project folder, so no tool picks up a local config.
        .current_dir(&env.home)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the command: {error}"))?;
    let stdout = collect(child.stdout.take());
    let stderr = collect(child.stderr.take());
    let deadline = Instant::now() + env.limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                stop(&mut child);
                return Err(format!(
                    "The command did not finish within {} seconds and was stopped.",
                    env.limit.as_secs()
                ));
            }
        }
    };
    if status.success() {
        return Ok(());
    }
    // A program the command left behind may hold a pipe open; do not wait for it.
    let take = |receiver: mpsc::Receiver<Vec<u8>>| {
        receiver
            .recv_timeout(Duration::from_secs(1))
            .unwrap_or_default()
    };
    let mut text = shorten(&take(stderr));
    if text.is_empty() {
        text = shorten(&take(stdout));
    }
    Err(if text.is_empty() {
        format!("The command failed ({status}).")
    } else {
        text
    })
}

fn collect(pipe: Option<impl Read + Send + 'static>) -> mpsc::Receiver<Vec<u8>> {
    let (sender, receiver) = mpsc::channel();
    if let Some(mut pipe) = pipe {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = (&mut pipe).take(MAX_OUTPUT).read_to_end(&mut bytes);
            let _ = sender.send(bytes);
            // Keeps a chatty command from blocking on a full pipe.
            let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        });
    }
    receiver
}

fn stop(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(group) = i32::try_from(child.id()) {
        // SAFETY: the group of a child that is not reaped yet.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// One line without colour codes and warnings, at most [`MAX_TEXT`] characters.
pub(super) fn shorten(bytes: &[u8]) -> String {
    let mut plain = String::new();
    let mut chars = String::from_utf8_lossy(bytes)
        .into_owned()
        .into_bytes()
        .into_iter();
    let mut kept = Vec::new();
    while let Some(byte) = chars.next() {
        if byte == 0x1b {
            chars.by_ref().find(|byte| byte.is_ascii_alphabetic());
        } else {
            kept.push(byte);
        }
    }
    for line in String::from_utf8_lossy(&kept).lines().map(str::trim) {
        if line.is_empty() || line.starts_with("WARNING") {
            continue;
        }
        if !plain.is_empty() {
            plain.push(' ');
        }
        plain.push_str(line);
    }
    match plain.char_indices().nth(MAX_TEXT) {
        Some((end, _)) => format!("{}…", &plain[..end]),
        None => plain,
    }
}
